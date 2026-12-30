#!/usr/bin/env python3
"""
企业微信（Windows/Wine 版 5.x）数据库离线解密器 —— 无需运行企业微信。

逆向得出的加密方案（WXWork.exe 0x785300 / 0x785180）：
  每页 4096 字节，AES-128-CBC 整页加密。
  页密钥   K(p)   = MD5(master16 || LE32(p) || "sAlT")
  初始向量 IV0(p) = MD5(LE32(v1) || LE32(v2) || LE32(v3) || LE32(v4))
                    v1 = f(p+1), v_{i+1} = f(v_i),  f(x) = ((x * 0x9ef4) mod 2^32) mod 0x7fffff07
  页 1 特殊：磁盘布局含账号标签；解密后整理为可打开的 SQLite 头。

主密钥不要写进脚本或 README。按优先级读取：
  1) --master <hex32>
  2) 环境变量 WXWORK_MASTER
  3) --master-file <path>
  4) 项目 .keys/<账号>.key
  5) ~/.config/wxwork-export/<账号>.key

用法:
  wxwork_decrypt2.py decrypt [--account <id>] [--out DIR] [--data-root DIR]
  wxwork_decrypt2.py master  <dump文件> <K_hex> <页号> [...]
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sqlite3
import struct
import sys
from pathlib import Path

import aes  # noqa: E402  同目录：cryptography 优先，缺失时走 libcrypto

PAGE = 4096
M = 0x7fffff07
PROJECT = Path(os.environ.get("WXWORK_KEYS_DIR") or (Path.home() / ".config" / "wxwork-export"))


def _s32(x):
    x &= 0xffffffff
    return x - (1 << 32) if x & 0x80000000 else x


def _u32(x):
    return x & 0xffffffff


def _step(v):
    edx = _s32(((_s32(0x4f7a09cd) * _s32(v)) >> 32) & 0xffffffff) >> 14
    q = _u32(edx + (1 if _s32(edx) < 0 else 0))
    ecx = _u32(_u32(v * 0x9ef4) - _u32(q * M))
    return ecx if _s32(ecx) >= 0 else _u32(ecx + M)


def page_iv(page):
    v = _step(page + 1)
    vs = [v]
    for _ in range(3):
        v = _step(v)
        vs.append(v)
    return hashlib.md5(b"".join(struct.pack("<I", x) for x in vs)).digest()


def page_key(master, page):
    return hashlib.md5(master + struct.pack("<I", page) + b"sAlT").digest()


def _cbc_dec(key, iv, data):
    return aes.decrypt_cbc(key, iv, data)


def _ecb_enc(key, blk):
    return aes.encrypt_ecb(key, blk)


def _ecb_dec(key, blk):
    return aes.decrypt_ecb(key, blk)


def decrypt_page1(C, master):
    """页 1：磁盘 = C0[0:8] ‖ C1[0:8] ‖ 明文头 P[16:24] ‖ C1[8:16] ‖ C[32:]。"""
    k1, iv1 = page_key(master, 1), page_iv(1)
    c0 = _ecb_enc(k1, bytes(a ^ b for a, b in zip(b"SQLite format 3\x00", iv1)))
    if c0[:8] != C[:8]:
        raise AssertionError("页 1 账号标签不匹配（主密钥不属于该账号）")
    out = bytearray(b"SQLite format 3\x00" + C[16:24] + b"\0" * 8)
    prev = C[8:16] + C[24:32]
    for off in range(32, PAGE, 16):
        blk = _ecb_dec(k1, C[off:off + 16])
        out += bytes(a ^ b for a, b in zip(blk, prev))
        prev = C[off:off + 16]
    return bytes(out)


def fix_header(P, npages):
    p = bytearray(P)
    p[24:28] = p[92:96]
    p[28:32] = struct.pack(">I", npages)
    p[18:20] = b"\x01\x01"
    return bytes(p)


DECRYPT_PROGRESS = None   # 可选回调：decrypt_db 期间调用，参数为 (已解密页, 总页数)


def decrypt_db(raw, master):
    n = len(raw) // PAGE
    out = bytearray()
    for p in range(1, n + 1):
        C = raw[(p - 1) * PAGE:p * PAGE]
        if p == 1:
            out += fix_header(decrypt_page1(C, master), n)
        else:
            out += _cbc_dec(page_key(master, p), page_iv(p), C)
        if DECRYPT_PROGRESS and (p & 0x3F) == 0x3F:
            DECRYPT_PROGRESS(p, n)
    return bytes(out)


def wal_merged(path):
    raw = bytearray(Path(path).read_bytes())
    wal = Path(str(path) + "-wal")
    if wal.exists():
        b = wal.read_bytes()
        if len(b) >= 32:
            magic, _v, ps, _c, s1, s2, _c1, _c2 = struct.unpack(">8I", b[:32])
            if magic in (0x377F0682, 0x377F0683) and ps == PAGE:
                pos, frames = 32, {}
                while pos + 24 + PAGE <= len(b):
                    pgno, dbsz, fs1, fs2, _c1, _c2 = struct.unpack(">6I", b[pos:pos + 24])
                    if (fs1, fs2) != (s1, s2):
                        break
                    frames[pgno] = b[pos + 24:pos + 24 + PAGE]
                    if dbsz:
                        for p, pg in frames.items():
                            need = p * PAGE
                            if len(raw) < need:
                                raw.extend(bytes(need - len(raw)))
                            raw[(p - 1) * PAGE:p * PAGE] = pg
                        frames = {}
                    pos += 24 + PAGE
    return bytes(raw)


def default_wxwork_roots():
    home = Path.home()
    roots = []
    for p in (home / "文档" / "WXWork", home / "文件" / "WXWork", home / "Documents" / "WXWork"):
        if p.is_dir():
            roots.append(p)
    return roots


def discover_accounts(data_roots=None):
    """返回 {account_id: Data目录}，同账号多根时取 message.db 更大（通常更新）的那个。"""
    roots = list(data_roots) if data_roots else default_wxwork_roots()
    best = {}
    for root in roots:
        for msg in root.glob("*/Data/message.db"):
            acc = msg.parent.parent.name
            if acc == "all_users":
                continue
            size = msg.stat().st_size
            mtime = msg.stat().st_mtime
            prev = best.get(acc)
            if prev is None or (size, mtime) > (prev[0], prev[1]):
                best[acc] = (size, mtime, msg.parent)
    return {acc: trip[2] for acc, trip in best.items()}


def account_dir(account, data_roots=None):
    found = discover_accounts(data_roots)
    return found.get(account)


def resolve_master(account, master_hex=None, master_file=None):
    """返回 16 字节主密钥。永不打印密钥内容。"""
    candidates = []
    if master_hex:
        candidates.append(("arg --master", master_hex.strip()))
    env = os.environ.get("WXWORK_MASTER", "").strip()
    if env:
        candidates.append(("env WXWORK_MASTER", env))
    paths = []
    if master_file:
        paths.append(Path(master_file))
    if account:
        paths.append(PROJECT / ".keys" / f"{account}.key")
        paths.append(Path.home() / ".config" / "wxwork-export" / f"{account}.key")
    for p in paths:
        if p.is_file():
            candidates.append((f"file {p}", p.read_text(encoding="utf-8").strip().splitlines()[0].strip()))
    for src, hx in candidates:
        hx = hx.lower().replace(" ", "")
        if len(hx) == 32 and all(c in "0123456789abcdef" for c in hx):
            return bytes.fromhex(hx), src
        if hx:
            raise SystemExit(f"主密钥格式无效（来源: {src}），需要 32 位十六进制")
    hint = (PROJECT / f"{account or '<账号>'}.key")
    raise SystemExit(
        f"未找到账号 {account or '(未指定)'} 的主密钥。\n"
        f"请用 --master / --master-file / 环境变量 WXWORK_MASTER，\n"
        f"或写入 {hint}（权限 0600）。\n"
        f"其他账号的主密钥与主账号不同，不能套用；若尚未抓取，该账号暂不支持解密。"
    )


def mkdir_private(path: Path):
    path.mkdir(parents=True, exist_ok=True)
    try:
        path.chmod(0o700)
    except OSError:
        pass


def write_private(path: Path, data: bytes):
    path.write_bytes(data)
    try:
        path.chmod(0o600)
    except OSError:
        pass


def integrity_report(db_path: Path):
    """返回 (ok|custom_tokenizer|fail, detail)。crm.db 的 fts5word 不算损坏。"""
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        try:
            rows = list(con.execute("PRAGMA integrity_check"))
        finally:
            con.close()
    except sqlite3.Error as e:
        msg = str(e)
        if "fts5word" in msg or "tokenizer" in msg.lower():
            return "custom_tokenizer", msg
        return "fail", msg
    detail = "; ".join(r[0] for r in rows)
    if detail == "ok":
        return "ok", detail
    if "fts5word" in detail or "tokenizer" in detail.lower():
        return "custom_tokenizer", detail
    return "fail", detail


def cmd_decrypt(a):
    data_roots = [Path(a.data_root)] if a.data_root else None
    if data_roots and not data_roots[0].is_dir():
        print(f"数据根不存在: {data_roots[0]}")
        return 1
    accounts_map = discover_accounts(data_roots)
    if a.account:
        if a.account not in accounts_map:
            print(f"未找到账号 {a.account} 的 message.db（已扫描: {', '.join(str(r) for r in (data_roots or default_wxwork_roots()))}）")
            return 1
        wanted = [a.account]
    else:
        wanted = sorted(accounts_map)

    out_root = Path(a.out)
    mkdir_private(out_root)

    ok_acc = fail_acc = skip_acc = 0
    for acc in wanted:
        d = accounts_map[acc]
        try:
            master, src = resolve_master(acc, a.master, a.master_file)
        except SystemExit as e:
            print(f"[{acc}] 跳过：{e}")
            skip_acc += 1
            continue
        try:
            decrypt_page1(wal_merged(d / "message.db")[:PAGE], master)
        except AssertionError:
            print(f"[{acc}] 主密钥与该账号不匹配（页 1 自校验失败，来源 {src}）")
            fail_acc += 1
            continue
        except Exception as e:  # noqa: BLE001
            print(f"[{acc}] 无法读取 message.db：{type(e).__name__}: {e}")
            fail_acc += 1
            continue

        dst = out_root / acc / "Data"
        mkdir_private(out_root / acc)
        mkdir_private(dst)
        print(f"[{acc}] 主密钥校验通过（{src}）→ {dst}")
        db_ok = db_fail = db_tok = 0
        for db in sorted(d.glob("*.db")):
            try:
                if db.stat().st_size < PAGE:
                    continue
                head = db.read_bytes()[:16]
                if head.startswith(b"SQLite format 3\x00"):
                    continue
                plain = decrypt_db(wal_merged(db), master)
                outp = dst / db.name
                write_private(outp, plain)
                status, detail = integrity_report(outp)
                pages = len(plain) // PAGE
                if status == "ok":
                    print(f"    {db.name:<24} {pages:5d} 页  integrity ok")
                    db_ok += 1
                elif status == "custom_tokenizer":
                    print(f"    {db.name:<24} {pages:5d} 页  integrity: 自定义分词器（非损坏）")
                    db_tok += 1
                else:
                    print(f"    {db.name:<24} {pages:5d} 页  integrity FAIL: {detail[:80]}")
                    db_fail += 1
            except Exception as e:  # noqa: BLE001
                print(f"    {db.name:<24} 失败: {type(e).__name__}: {e}")
                db_fail += 1
        print(f"    小结: 成功 {db_ok}，自定义分词器 {db_tok}，失败 {db_fail}")
        if db_ok or db_tok:
            ok_acc += 1
        else:
            fail_acc += 1

    print(f"账号：成功 {ok_acc}，失败 {fail_acc}，无密钥跳过 {skip_acc}")
    return 0 if ok_acc and fail_acc == 0 else (0 if ok_acc else 1)


def cmd_master(a):
    data = Path(a.dump).read_bytes()
    pairs = [(bytes.fromhex(k), int(p)) for k, p in zip(a.keys[0::2], a.keys[1::2])]
    tails = [struct.pack("<I", p) + b"sAlT" for _, p in pairs]
    target = pairs[0][0]
    found = None
    for o in range(0, len(data) - 24):
        if hashlib.md5(data[o:o + 16] + tails[0]).digest() != target:
            continue
        if all(hashlib.md5(data[o:o + 16] + t).digest() == k for (k, _), t in zip(pairs[1:], tails[1:])):
            found = data[o:o + 16]
            print(f"主密钥: {found.hex()}  (转储偏移 0x{o:x})")
            break
    if not found:
        print("未找到")
        return 1
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("decrypt", help="解密账号 Data/ 下全部库")
    d.add_argument("--master", help="32 位十六进制主密钥（优先于文件/环境变量）")
    d.add_argument("--master-file", help="主密钥文件路径")
    d.add_argument("--account", help="只解密该账号")
    d.add_argument("--data-root", help="显式指定 WXWork 数据根（其下为 <账号>/Data/）")
    d.add_argument("--out", default=str(Path.home() / ".cache" / "wxwork-plain"))
    d.set_defaults(fn=cmd_decrypt)
    m = sub.add_parser("master", help="从内存转储反推主密钥")
    m.add_argument("dump")
    m.add_argument("keys", nargs="+", help="K_hex 页号 [K_hex 页号 ...]")
    m.set_defaults(fn=cmd_master)
    a = ap.parse_args()
    sys.exit(a.fn(a) or 0)


if __name__ == "__main__":
    main()
