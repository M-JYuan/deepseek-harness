#!/usr/bin/env python3
"""
用探针从内存找到的密钥，解密 xwechat_files 下全部数据库（含 WAL 回放），生成"明文镜像目录"供 wxkit 直接读取。
- 镜像中 *.db 为解密后的明文；*-wal/-shm 不复制（已回放）；其余文件/目录一律软链接到原位置。
- 密钥来源：主进程快照中的 XOR 掩码 blob（掩码同 Windows）；也可从 keys_found.json 读取。
"""
import json
import os
import shutil
import struct
import sys
import tempfile
from pathlib import Path

sys.argv, _saved = ["x"], sys.argv
import aes  # noqa: E402
import wxprobe as probe  # noqa: E402

PAGE = 4096
IV_OFF = PAGE - 80
HEADER = b"SQLite format 3\x00"
SNAP = Path(tempfile.gettempdir()) / "wxkit-snap"

def read_snapshot(path: Path) -> bytes:
    """微信运行中也能读到单文件一致快照：先复制再读。"""
    SNAP.mkdir(exist_ok=True)
    dst = SNAP / path.name
    shutil.copy2(path, dst)
    return dst.read_bytes()
KEYS_JSON = probe.KEYS_JSON
MIRROR_ROOT = Path(os.path.expandvars(os.path.expanduser(os.environ.get("WX_EXPORT_MIRROR") or (probe.HOME / "mirror"))))
def src_root():
    """找到含有 */db_storage 的 xwechat_files 目录（支持多账号）。"""
    accs = probe.accounts()
    if not accs:
        raise SystemExit("找不到微信数据目录 xwechat_files（已尝试 XDG 文档目录、~/文档、~/Documents）。请先在本机登录过微信。")
    return accs[0][0]


def find_keys():
    """扫描主进程快照，返回 {salt_hex: (key_hex, rel_path_or_None)}"""
    if KEYS_JSON.exists():
        return json.loads(KEYS_JSON.read_text())
    if not list(probe.DUMP_DIR.glob("*-wechat.bin")):
        raise SystemExit(f"没有密钥文件 {KEYS_JSON}。请先完全退出微信，然后运行:\n  python3 {Path(__file__).resolve().parent / 'probe.py'} all\n（会启动微信并自动抓取密钥，弹出二维码请扫码登录）")
    dbs = probe.load_dbs()
    by_salt = {db["salt"].hex(): db["rel"] for db in dbs}
    dump = sorted(probe.DUMP_DIR.glob("*-wechat.bin"))[0]
    data = dump.read_bytes()
    found = {}
    for base in range(0, len(data), probe.CHUNK):
        chunk = data[base:base + probe.CHUNK + probe.OVERLAP]
        for dec, off, ctx in probe.masked_candidates(chunk, probe.WIN_MASK, base, 0):
            h = dec.decode()
            salt_hex, key_hex = h[64:96], h[:64]
            if salt_hex in by_salt and salt_hex not in found:
                found[salt_hex] = [key_hex, by_salt[salt_hex]]
    fd = os.open(KEYS_JSON, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(found, indent=2))
    return found

def decrypt_page(pg, key, page_no):
    off = 16 if page_no == 1 else 0
    return (HEADER if page_no == 1 else b"") + aes.decrypt_cbc(key, pg[IV_OFF:IV_OFF + 16], pg[off:IV_OFF]) + bytes(80)

DECRYPT_PROGRESS = None   # 可选回调：build_mirror 解密期间调用，参数为进度字典


def decrypt_db(raw, key, on_page=None):
    out = bytearray()
    n = len(raw) // PAGE
    for i in range(n):
        out += decrypt_page(raw[i * PAGE:(i + 1) * PAGE], key, i + 1)
        if on_page and (i & 0x3F) == 0x3F:
            on_page(i + 1, n)
    return out

def replay_wal(db, wal, key):
    """返回应用的提交事务数。仅按 salt 匹配帧，不校验 checksum（对正确性足够）。"""
    if len(wal) < 32:
        return 0
    magic, _ver, psize, _ckpt, salt1, salt2, _c1, _c2 = struct.unpack(">8I", wal[:32])
    if magic not in (0x377F0682, 0x377F0683) or psize != PAGE:
        return 0
    pos, pending, commits = 32, {}, 0
    while pos + 24 + PAGE <= len(wal):
        pgno, dbsize, s1, s2, _c1, _c2 = struct.unpack(">6I", wal[pos:pos + 24])
        if s1 != salt1 or s2 != salt2:
            break
        pending[pgno] = decrypt_page(wal[pos + 24:pos + 24 + PAGE], key, pgno)
        if dbsize:
            for p, page in pending.items():
                need = p * PAGE
                if len(db) < need:
                    db.extend(bytes(need - len(db)))
                db[(p - 1) * PAGE:p * PAGE] = page
            if dbsize * PAGE < len(db):
                del db[dbsize * PAGE:]
            commits += 1
            pending = {}
        pos += 24 + PAGE
    return commits

def build_mirror(keys):
    roots = [root for root in probe.data_roots() if root.is_dir()]
    MIRROR_ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(MIRROR_ROOT, 0o700)
    mirror_xwf = MIRROR_ROOT / "xwechat_files"
    mirror_xwf.mkdir(exist_ok=True)
    stats = {"dbs": 0, "wal_commits": 0, "no_key": [], "not_db": [], "errors": []}
    account_dirs = [root / name for root, name, _ in probe.accounts()]
    for root in roots:
        for entry in root.iterdir():
            if entry.name == "all_users":
                hardlink_tree(entry, mirror_xwf / "all_users")
    todo = []
    for acc in account_dirs:
        for src in (acc / "db_storage").rglob("*.db"):
            if src.stat().st_size < PAGE:
                continue
            with open(src, "rb") as fh:
                head = fh.read(16)
            if head != HEADER and head.hex() in keys:   # 与解密判定一致：按 salt 匹配
                todo.append(src)
    total_bytes = sum(src.stat().st_size for src in todo) or 1
    done_count = [0]
    done_bytes = [0]
    for acc in account_dirs:
        macc = mirror_xwf / acc.name
        macc.mkdir(exist_ok=True)
        for entry in acc.iterdir():
            if entry.name != "db_storage":
                hardlink_tree(entry, macc / entry.name)
        (macc / "db_storage").mkdir(parents=True, exist_ok=True)
        for src in (acc / "db_storage").rglob("*"):
            rel = src.relative_to(acc)
            dst = macc / rel
            if src.is_dir():
                dst.mkdir(parents=True, exist_ok=True)
                continue
            name = src.name
            if name.endswith("-wal") or name.endswith("-shm"):
                continue  # 已回放到 db；shm 是共享内存索引
            if name.endswith(".db") and src.stat().st_size >= PAGE:
                with open(src, "rb") as fh:
                    head = fh.read(16)
                if head == HEADER:
                    if not dst.exists():
                        os.link(src, dst)   # 本来就是明文
                    continue
                salt_hex = head.hex()
                if salt_hex not in keys:
                    stats["no_key"].append(str(rel))
                    continue
                try:
                    key = bytes.fromhex(keys[salt_hex][0])
                    raw = read_snapshot(src)
                    db_len = len(raw)

                    def on_page(pages_done, pages_total, _rel=str(rel).replace("db_storage/", "", 1), _db=db_len):
                        if DECRYPT_PROGRESS:
                            DECRYPT_PROGRESS({"stage": "decrypt", "db": _rel,
                                              "percent": min(100.0, round((done_bytes[0] + _db * pages_done / pages_total) / total_bytes * 100, 1)),
                                              "done": done_count[0], "total": len(todo)})
                    db = decrypt_db(raw, key, on_page)
                    done_bytes[0] += db_len
                    done_count[0] += 1
                    wal = src.with_name(src.name + "-wal")
                    if wal.exists():
                        stats["wal_commits"] += replay_wal(db, read_snapshot(wal), key)
                    db[18:20] = b"\x01\x01"  # 改为 rollback 模式，sqlite3 无需 -wal 即可打开
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                    with os.fdopen(fd, "wb") as f:
                        f.write(db)
                    stats["dbs"] += 1
                except Exception as e:  # noqa: BLE001  单个库失败不影响其他库
                    stats["errors"].append(f"{rel}: {type(e).__name__}: {e}")
            else:
                try:
                    if dst.is_symlink():
                        dst.unlink()
                    if not dst.exists():
                        os.link(src, dst)
                except OSError as e:
                    stats["errors"].append(f"{rel}: {e}")
    return stats

def hardlink_tree(src: Path, dst: Path):
    """cp -al：目录递归硬链接。wxkit 出于安全会跳过软链接的媒体，硬链接则被视为普通文件。"""
    if dst.is_symlink() or dst.is_file():
        dst.unlink()
    if src.is_dir():
        dst.mkdir(exist_ok=True)
        for child in src.iterdir():
            hardlink_tree(child, dst / child.name)
    elif dst.exists() is False:
        os.link(src, dst)

def verify_mirror():
    import sqlite3
    bad = []
    for db in MIRROR_ROOT.rglob("*.db"):
        if db.is_symlink():
            continue
        try:
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
            r = con.execute("PRAGMA integrity_check").fetchone()[0]
            if r != "ok":
                bad.append((str(db.relative_to(MIRROR_ROOT)), r))
            con.close()
        except Exception as ex:  # noqa: BLE001
            bad.append((str(db.relative_to(MIRROR_ROOT)), str(ex)))
    return bad

if __name__ == "__main__":
    keys = find_keys()
    print(f"密钥 {len(keys)} 条（来自 keys_found.json 或主进程快照）")
    stats = build_mirror(keys)
    print(f"镜像目录: {MIRROR_ROOT / 'xwechat_files'}")
    print(f"解密数据库 {stats['dbs']} 个，WAL 回放提交 {stats['wal_commits']} 次")
    if stats["no_key"]:
        print("无密钥:", stats["no_key"])
    bad = verify_mirror()
    print("integrity_check 失败:", bad or "无（全部 ok）")
    print(f"\n使用: wxkit --wechat-data-dir {MIRROR_ROOT / 'xwechat_files'} --wxid <账号目录名> status")
