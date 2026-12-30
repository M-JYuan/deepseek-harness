#!/usr/bin/env python3
"""
wxkit Linux 密钥抓取探针（只读，不改微信数据）

  ./probe.py capture   以父进程启动微信 → 你扫码登录 → 落盘内存快照 → 关闭微信
  ./probe.py analyze   离线分析快照：① 明文 x'<hex>'  ② Windows 掩码 XOR 解码  ③ 掩码无关反推
  ./probe.py all       capture + analyze
  ./probe.py selftest  用合成数据自检分析逻辑

为什么需要它：wxkit 0.10.1 的 linux.rs 只做 ①，而 windows.rs 还做了 ②（微信 4.1+ 把 key 以
x'<64hex key><32hex salt>' 存在 WCDB Config.Cipher 对象里并与 32 字节掩码 XOR）。
"""
import hashlib
import hmac
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import aes  # noqa: E402  同目录

WECHAT_BIN = "/opt/wechat/wechat"
INSTALL_ROOT = "/opt/wechat"
TOKEN_ENV = "WXKIT_PROBE_TOKEN"
BASE = Path(__file__).resolve().parent
HOME = Path(os.path.expandvars(os.path.expanduser(os.environ.get("WX_EXPORT_HOME") or BASE)))   # 工作目录：密钥、转储、报告
DUMP_DIR = HOME / "dump"
INDEX = DUMP_DIR / "index.jsonl"
REPORT = HOME / "report.json"
KEYS_JSON = HOME / "keys_found.json"
KEEP_DUMP = "--keep-dump" in sys.argv

# 来自 wxkit src/platform/windows.rs CONFIG_CIPHER_XOR_MASK
WIN_MASK = bytes([
    0xd2, 0xc7, 0x44, 0x24, 0x58, 0x02, 0x00, 0x00, 0x00, 0x48, 0x89, 0x44, 0x24, 0x50, 0x48, 0x8b,
    0x45, 0x00, 0x48, 0x84, 0x4c, 0x24, 0x48, 0x48, 0x89, 0x44, 0x25, 0x40, 0x48, 0x58, 0x4c, 0x24])

PAGE = 4096
MAC_OFF = PAGE - 64
IV_OFF = PAGE - 80
HEXSET = set(b"0123456789abcdefABCDEF")
SKIP_PREFIX = ("/dev/", "/sys/", "/proc/", "[vvar]", "[vsyscall]", "[vdso]")
CHUNK = 64 << 20
OVERLAP = 512
PLAIN_RE = re.compile(rb"[xX]'([0-9a-fA-F]{64,192})'")
# T[i] = M[i]^M[i+32]：blob 内两个 hex 字符异或，高半字节 ∈ {0,2,5,7}（覆盖大小写 hex）
RUN_RE = re.compile(rb"[\x00-\x0f\x20-\x2f\x50-\x5f\x70-\x7f]{32,96}")
JUNK_RE = re.compile(rb"\x00{64,}")   # ≥64 字节的全零段；99 字节的 blob 不含全零段
CIPHER_NAME = b"com.Tencent.WCDB.Config.Cipher"
PROGRESS = None   # 可选回调：analyze() 每扫完一块调用一次，参数为进度字典
DUMP_PROGRESS = None   # 可选回调：capture() 等待登录/转储期间调用，参数为进度字典
# 签名字节：T[0] = 'x'^hex, T[1] = '\''^hex, T[66] = '\''^hex（与具体数据库无关）
SIG_X = frozenset(ord("x") ^ h for h in b"0123456789abcdefABCDEF")
SIG_Q = frozenset(ord("'") ^ h for h in b"0123456789abcdefABCDEF")

# ---------------------------------------------------------------- /proc helpers

def proc_pids():
    for e in os.listdir("/proc"):
        if e.isdigit():
            yield int(e)

def read_comm(pid):
    try:
        return Path(f"/proc/{pid}/comm").read_text().strip()
    except OSError:
        return ""

def same_user(pid):
    try:
        return os.stat(f"/proc/{pid}").st_uid == os.getuid()
    except OSError:
        return False

def read_exe(pid):
    try:
        return os.readlink(f"/proc/{pid}/exe")
    except OSError:
        return ""

def has_token(pid, token):
    try:
        env = Path(f"/proc/{pid}/environ").read_bytes()
    except OSError:
        return False
    return f"{TOKEN_ENV}={token}".encode() in env.split(b"\0")

def wechat_running():
    return [p for p in proc_pids()
            if same_user(p) and read_comm(p).lower() in {"wechat", "wechatappex", "weixin"}]

def session_members(token, pgid):
    members = []
    for p in proc_pids():
        if not same_user(p) or not read_exe(p).startswith(INSTALL_ROOT):
            continue
        try:
            same_group = os.getpgid(p) == pgid
        except OSError:
            same_group = False
        if same_group or has_token(p, token):
            members.append(p)
    return sorted(members)

# ---------------------------------------------------------------- capture

def dump_process(pid, idx):
    comm = read_comm(pid)
    out = DUMP_DIR / f"{pid}-{comm}.bin"
    try:
        fd = os.open(f"/proc/{pid}/mem", os.O_RDONLY)
    except OSError as ex:
        return comm, -1, str(ex)
    try:
        return _dump_body(fd, pid, comm, out, idx)
    finally:
        os.close(fd)


def _dump_body(fd, pid, comm, out, idx):
    maps = Path(f"/proc/{pid}/maps").read_text().splitlines()
    segments, total, zeros = [], 0, 0
    readable = sum(int(l.split()[0].split("-")[1], 16) - int(l.split()[0].split("-")[0], 16)
                   for l in maps if l.split()[1].startswith("r") and not (l.split(None, 5)[5] if len(l.split(None, 5)) > 5 else "").startswith(SKIP_PREFIX)
                   and int(l.split()[0].split("-")[1], 16) - int(l.split()[0].split("-")[0], 16) <= 4 << 30)
    scanned_bytes = 0
    fod = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fod, "wb") as fo:
        for line in maps:
            parts = line.split(None, 5)
            perms = parts[1]
            path = parts[5] if len(parts) > 5 else ""
            if not perms.startswith("r") or path.startswith(SKIP_PREFIX):
                continue
            start, end = (int(x, 16) for x in parts[0].split("-"))
            if end - start > 4 << 30:
                continue
            fo_start = fo.tell()
            pos, wrote, gaps = start, 0, 0
            while pos < end:
                n = min(1 << 20, end - pos)
                try:
                    blk = os.pread(fd, n, pos)
                except OSError:
                    gaps += 1
                    pos += n
                    scanned_bytes += n
                    continue
                scanned_bytes += n
                if DUMP_PROGRESS:
                    DUMP_PROGRESS({"pid": pid, "comm": comm, "percent": round(scanned_bytes / max(readable, 1) * 100, 1),
                                   "bytes": total + wrote, "stage": "dump"})
                if blk.count(0) == len(blk):  # 跳过全零块，缩小快照
                    zeros += len(blk)
                    pos += n
                    continue
                fo.write(blk)
                wrote += len(blk)
                pos += n
            if wrote:
                segments.append({"start": start, "end": end, "perms": perms, "path": path,
                                 "file_off": fo_start, "file_len": fo.tell() - fo_start, "gaps": gaps})
                total += wrote
    os.close(fd)
    idx.write(json.dumps({"pid": pid, "comm": comm, "file": out.name, "bytes": total,
                          "zero_skipped": zeros, "segments": segments}) + "\n")
    return comm, total, zeros

def data_roots():
    """微信数据目录 xwechat_files 的候选位置：XDG 文档目录（user-dirs.dirs）、~/文档、~/Documents。"""
    roots, home = [], Path.home()
    cfg = Path(os.environ.get("XDG_CONFIG_HOME", home / ".config")) / "user-dirs.dirs"
    try:
        for line in cfg.read_text().splitlines():
            if line.startswith("XDG_DOCUMENTS_DIR="):
                v = line.split("=", 1)[1].strip().strip('"').replace("$HOME", str(home))
                roots.append(Path(v) / "xwechat_files")
    except OSError:
        pass
    roots += [home / "文档" / "xwechat_files", home / "Documents" / "xwechat_files", home / "xwechat_files"]
    seen, out = set(), []
    for r in roots:
        rp = os.path.realpath(r)
        if rp not in seen:
            seen.add(rp)
            out.append(r)
    return out

def accounts():
    """返回 [(xwechat_files 目录, 账号目录名, wxid)]，跳过 all_users。"""
    out = []
    for root in data_roots():
        if not root.is_dir():
            continue
        for acc in sorted(root.iterdir()):
            if acc.name != "all_users" and (acc / "db_storage").is_dir():
                out.append((root, acc.name, acc.name))
    return out

def db_activity_roots():
    roots = []
    for root in data_roots():
        if root.is_dir():
            roots.extend(p for p in root.glob("*/db_storage") if p.is_dir())
    return roots

def changed_files_since(t0):
    n = 0
    for root in db_activity_roots():
        if not root.is_dir():
            continue
        for p in root.rglob("*"):
            try:
                if p.is_file() and p.stat().st_mtime >= t0:
                    n += 1
            except OSError:
                pass
    return n

def wait_for_db_activity(child, t0, max_wait=240, settle=8):
    """轮询 db_storage 下文件的 mtime：微信打开/写入数据库即视为已开库（无论是否扫码）。"""
    seen_at, last_n, stable = None, 0, 0
    deadline = time.time() + max_wait
    while time.time() < deadline:
        if child.poll() is not None:
            print(f"  微信主进程已退出 (code={child.returncode})")
            return False
        n = changed_files_since(t0)
        now = time.time() - t0
        if DUMP_PROGRESS:
            DUMP_PROGRESS({"stage": "wait", "elapsed": round(now), "activity": n, "max": max_wait})
        if n:
            if seen_at is None:
                seen_at = now
                print(f"  [{now:5.1f}s] 检测到数据库活动（{n} 个文件变更）")
            if n != last_n:
                last_n, stable = n, 0
            else:
                stable += 2
                if stable >= settle:
                    print(f"  [{now:5.1f}s] 活动已稳定（{n} 个文件），开始转储")
                    return True
        elif int(now) % 20 == 0:
            print(f"  [{now:5.1f}s] 等待数据库活动…（如弹出二维码请扫码登录）")
        time.sleep(2)
    print(f"  等待超时，{last_n} 个文件变更，仍然尝试转储")
    return True

def capture():
    running = wechat_running()
    if running:
        print(f"检测到微信仍在运行: {running}，请先完全退出微信再运行探针。")
        return 1
    DUMP_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(DUMP_DIR, 0o700)
    for f in DUMP_DIR.iterdir():
        f.unlink()
    token = f"{os.getpid()}-{time.time_ns()}"
    env = dict(os.environ, **{TOKEN_ENV: token})
    t0 = time.time()
    child = subprocess.Popen([WECHAT_BIN], env=env, cwd="/tmp", start_new_session=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
    print(f"已启动微信 (pid={child.pid})。若弹出二维码请扫码登录；若自动登录则无需操作。")
    sys.stdout.flush()
    try:
        if sys.stdin.isatty():
            try:
                input(">>> 登录完成看到会话列表后等约 5 秒，再按回车开始转储…")
                time.sleep(3)
            except EOFError:
                if not wait_for_db_activity(child, t0):
                    raise RuntimeError("微信主进程在等待登录期间退出")
        else:
            if not wait_for_db_activity(child, t0):
                raise RuntimeError("微信主进程在等待登录期间退出（可能未自动登录或启动失败）")
        members = session_members(token, child.pid)
        print(f"会话进程 {members}，开始转储内存...")
        with open(INDEX, "w") as idx:
            for n_done, pid in enumerate(members):
                if DUMP_PROGRESS:
                    DUMP_PROGRESS({"stage": "dump", "pid": pid, "comm": read_comm(pid), "index": n_done, "count": len(members), "percent": 0.0})
                try:
                    comm, total, zeros = dump_process(pid, idx)
                    if total < 0:
                        print(f"  pid={pid:<8} {comm:<14} 跳过（不可读，非本进程后代: {zeros}）")
                    else:
                        print(f"  pid={pid:<8} {comm:<14} 转储 {total / 1e6:7.0f} MB  (跳过全零 {zeros / 1e6:.0f} MB)")
                except Exception as ex:  # noqa: BLE001
                    print(f"  pid={pid}: 转储失败: {ex}")
    finally:
        # 无论转储是否成功，都关闭临时启动的微信：SIGTERM → 等待 → SIGKILL
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except OSError:
            pass
        for _ in range(25):
            if child.poll() is not None and not session_members(token, child.pid):
                break
            time.sleep(0.2)
        for p in session_members(token, child.pid):
            try:
                os.kill(p, signal.SIGKILL)
            except OSError:
                pass
        child.wait()
        print("临时微信已关闭。")
    return 0

# ---------------------------------------------------------------- 分析：验证与候选

def load_dbs():
    dbs = []
    for root in data_roots():
        if not root.is_dir():
            continue
        for acc in sorted(root.iterdir()):
            ds = acc / "db_storage"
            if acc.name == "all_users" or not ds.is_dir():
                continue
            for db in sorted(ds.rglob("*.db")):
                if db.stat().st_size < PAGE:
                    continue
                with open(db, "rb") as f:
                    page = f.read(PAGE)
                if page.startswith(b"SQLite format 3\x00"):
                    continue
                dbs.append({"wxid": acc.name, "rel": str(db.relative_to(ds)), "path": str(db),
                            "page": page, "salt": page[:16]})
    uniq, seen = [], set()
    for db in dbs:
        rp = os.path.realpath(db["path"])
        if rp not in seen:
            seen.add(rp)
            uniq.append(db)
    return uniq

def verify(page, key, salt, allow_passphrase=True):
    """与 wxkit core/sqlcipher.rs verify_page_key 等价：Raw 优先，其次 Passphrase。"""
    material = page[16:MAC_OFF] + (1).to_bytes(4, "little")
    mac_key = hashlib.pbkdf2_hmac("sha512", key, bytes(b ^ 0x3a for b in salt), 2)
    if hmac.compare_digest(hmac.new(mac_key, material, hashlib.sha512).digest(), page[MAC_OFF:]):
        return "raw"
    if allow_passphrase:
        k2 = hashlib.pbkdf2_hmac("sha512", key, salt, 256_000)
        mk2 = hashlib.pbkdf2_hmac("sha512", k2, bytes(b ^ 0x3a for b in salt), 2)
        if hmac.compare_digest(hmac.new(mk2, material, hashlib.sha512).digest(), page[MAC_OFF:]):
            return "passphrase"
    return None

PAGE_SIZES = {0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x00}


def verify_aes(page, key):
    """微信 4.1.13.29 等版本的页尾 HMAC 是自定义的，wxkit 的 SQLCipher 标准 HMAC 校验永远不通过；
    改用 AES-256-CBC 解密首页首块（IV 在页尾 4016..4032），检查 SQLite 头部第 16..32 字节是否合法。
    误报率约 2^-40，足够作为密钥判定依据。"""
    try:
        pt = aes.decrypt_cbc(key, page[IV_OFF:IV_OFF + 16], page[16:32])
    except (ValueError, RuntimeError):
        return False
    return pt[5:8] == b"\x40\x20\x20" and pt[2] in (1, 2) and pt[3] in (1, 2) and pt[0] in PAGE_SIZES


def extract_key_candidates(value):
    """与 wxkit core/keyscan.rs extract_key_candidates 的切分逻辑等价。value: 64..192 个 hex 字符。"""
    out, seen = [], set()
    starts = [0]
    if len(value) > 96:
        s = 32
        while s + 64 <= len(value):
            starts.append(s)
            s += 32
        tail = len(value) - 64
        if tail not in starts:
            starts.append(tail)
    for st in starts:
        if st + 96 <= len(value):
            salt = value[st + 64:st + 96]
        elif len(value) >= 96 and st == 0:
            salt = value[-32:]
        else:
            salt = None
        c = (value[st:st + 64].lower().decode(), salt.lower().decode() if salt else None)
        if c not in seen:
            seen.add(c)
            out.append(c)
    return out

class Finder:
    def __init__(self, dbs):
        self.dbs = dbs
        self.by_salt = {db["salt"]: db for db in dbs}
        self.found = {}          # rel -> {key, mode, source, where, context}
        self.plain_count = 0
        self.masked_count = 0
        self.passphrase_tries = 0

    def try_candidate(self, key_hex, salt_hex, source, where, context=None):
        key = bytes.fromhex(key_hex)
        if salt_hex is not None:
            db = self.by_salt.get(bytes.fromhex(salt_hex))
            targets = [db] if db else []
        else:
            targets = [d for d in self.dbs if d["rel"] not in self.found]
        hits = []
        for db in targets:
            if db["rel"] in self.found:
                continue
            # 先做 AES 解密首页校验（对标准与自定义 HMAC 的版本都有效），通过后再看 HMAC 是否也匹配以标注模式
            if not verify_aes(db["page"], key):
                continue
            mode = verify(db["page"], key, db["salt"], allow_passphrase=False) or "raw"
            if mode:
                hits.append(db)
                self.found[db["rel"]] = {"key": key.hex(), "mode": mode, "source": source,
                                         "where": where, "context": context}
        return hits

def masked_candidates(data, mask, base, pid):
    """相位无关：在 data 中查找与 32 字节循环掩码 XOR 后的 x'<hex>'。产出 (key_hex, salt_hex, 绝对偏移, 原始上下文)"""
    needles = [bytes([ord("x") ^ mask[p], ord("'") ^ mask[(p + 1) % 32]]) for p in range(32)]
    limit = len(data) - 1
    for p, needle in enumerate(needles):
        pos = data.find(needle)
        while pos != -1 and pos < limit:
            k = pos
            end = 2
            stop = min(2 + 193, len(data) - k)
            while end < stop and (data[k + end] ^ mask[(p + end) % 32]) in HEXSET:
                end += 1
            if 64 <= end - 2 <= 192 and end < stop and (data[k + end] ^ mask[(p + end) % 32]) == ord("'") \
                    and (end - 2) % 2 == 0:
                dec = bytes(data[k + 2 + j] ^ mask[(p + 2 + j) % 32] for j in range(end - 2))
                yield dec, base + k, data[max(0, k - 16):k + 128]
            pos = data.find(needle, pos + 1)

def mask_agnostic_scan(data, base, pid, finder, report):
    """不依赖掩码：T[i]=M[i]^M[i+32] 在 blob 的 hex 区段高半字节 ∈ {0,2,5,7}；命中后用已知 salt 反推掩码。"""
    data = JUNK_RE.sub(b"", data)   # 去掉常量段，否则 T=0 的区域会产生海量匹配
    n = len(data) - 32
    if n <= 0:
        return
    a = int.from_bytes(data[:n], "little")
    b = int.from_bytes(data[32:32 + n], "little")
    t = (a ^ b).to_bytes(n, "little")
    for m in RUN_RE.finditer(t):
        run = m.group()
        if len(run) > 96 or sum(1 for c in run if c >= 0x10) < 8:   # 排除全零/纯同类字符区域
            continue
        q, length = m.start(), len(run)
        off_note = f"pid={pid} compacted~0x{base + q:x}"
        if length < 62:
            report["saltless_runs"] += 1
            continue
        # 真实 blob 的 run 恰为 T[2..65]（64 字节），前后 T[0]/T[1]/T[66] 必为签名字节
        cands = (q - 2,) if length == 64 else range(q - 2, q - 2 + (length - 62) + 1)
        for k in cands:
            if k < 0 or k + 99 > len(data):
                continue
            if t[k] not in SIG_X or t[k + 1] not in SIG_Q or t[k + 66] not in SIG_Q:
                continue
            report["runs"] = report.get("runs", 0) + 1
            for db in finder.dbs:
                if db["rel"] in finder.found:
                    continue
                for salt_hex in (db["salt"].hex().encode(), db["salt"].hex().upper().encode()):
                    mask = bytearray(32)
                    for j in range(32):
                        mask[(66 + j) % 32] = data[k + 66 + j] ^ salt_hex[j]
                    if data[k] ^ mask[0] != ord("x") or data[k + 1] ^ mask[1] != ord("'"):
                        continue
                    key_hex = bytes(data[k + 2 + j] ^ mask[(2 + j) % 32] for j in range(64))
                    if not all(c in HEXSET for c in key_hex) or (data[k + 98] ^ mask[98 % 32]) != ord("'"):
                        continue
                    report["recovered_masks"].add(bytes(mask).hex())
                    finder.try_candidate(key_hex.decode(), salt_hex.decode(), "mask_recovered",
                                         f"{off_note} db={db['rel']}",
                                         data[max(0, k - 16):k + 128].hex())

def scan_chunk(data, base, pid, finder, masks, report, stages=("plain", "masked", "agnostic")):
    if "plain" in stages:
        for m in PLAIN_RE.finditer(data):
            value = m.group(1)
            if len(value) % 2:
                continue
            for key_hex, salt_hex in extract_key_candidates(value):
                finder.plain_count += 1
                finder.try_candidate(key_hex, salt_hex, "plain", f"pid={pid} off=0x{base + m.start():x}",
                                     data[max(0, m.start() - 16):m.start() + 128].hex())
    if "masked" in stages:
        for name, mask in masks.items():
            for dec, off, ctx in masked_candidates(data, mask, base, pid):
                finder.masked_count += 1
                for key_hex, salt_hex in extract_key_candidates(dec):
                    finder.try_candidate(key_hex, salt_hex, f"masked:{name}", f"pid={pid} off=0x{off:x}", ctx.hex())
    if "agnostic" in stages:
        mask_agnostic_scan(data, base, pid, finder, report)

def iter_chunks(path):
    size = path.stat().st_size
    with open(path, "rb") as f:
        base = 0
        while base < size:
            f.seek(base)
            chunk = f.read(CHUNK + OVERLAP)
            if not chunk:
                break
            yield base, chunk
            base += CHUNK

def _write_private(path, text):
    """以 0600 写文本（先按权限建文件，避免 umask 导致 0644）。"""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)


_HEX_RUN = re.compile(r"[0-9a-fA-F]{40,}")


def _redact_context(ctx):
    """报告里只保留掩码名与偏移，抹掉任何 ≥40 位 hex 的 blob（可能含完整密钥）。"""
    return _HEX_RUN.sub("<redacted>", ctx) if isinstance(ctx, str) else ctx


def analyze():
    dbs = load_dbs()
    print(f"目标数据库 {len(dbs)} 个（账号 {dbs[0]['wxid'] if dbs else '-'}）")
    if not INDEX.exists():
        print(f"没有快照 {INDEX}，请先运行 capture")
        return 1
    index = [json.loads(l) for l in INDEX.read_text().splitlines()]
    for ent in index:
        print(f"  快照 pid={ent['pid']:<8} {ent['comm']:<14} {ent['bytes'] / 1e6:.0f} MB -> {ent['file']}")
    finder = Finder(dbs)
    report = {"recovered_masks": set(), "saltless_runs": 0, "cipher_name": 0, "runs": 0}
    masks = {"windows": WIN_MASK}
    stages = tuple(a for a in sys.argv[2:] if a in ("plain", "masked", "agnostic")) or ("plain", "masked", "agnostic")
    print(f"阶段: {stages}")
    sys.stdout.flush()

    def run_pass(masks_, stages_):
        live = [ent for ent in index if (DUMP_DIR / ent["file"]).exists()]  # 已按 pid 排序，主进程最先
        total_bytes = sum(ent["bytes"] for ent in live) or 1
        for n, ent in enumerate(live):
            path = DUMP_DIR / ent["file"]
            t0 = time.time()
            for base, chunk in iter_chunks(path):
                report["cipher_name"] += chunk.count(CIPHER_NAME)
                scan_chunk(chunk, base, ent["pid"], finder, masks_, report, stages=stages_)
                if PROGRESS:
                    PROGRESS({"dumps": len(live), "done": n, "bytes": total_bytes, "scanned": sum(e["bytes"] for e in live[:n]) + min(base + len(chunk), ent["bytes"]),
                              "found": len(finder.found), "dbs": len(dbs)})
            print(f"  扫描 pid={ent['pid']} ({ent['bytes'] / 1e6:.0f}MB) 完成 ({time.time() - t0:.1f}s)，已验证密钥 {len(finder.found)}/{len(dbs)}  明文候选={finder.plain_count} 掩码候选={finder.masked_count} runs={report['runs']}")
            sys.stdout.flush()
            if len(finder.found) == len(dbs):
                return True
        return False

    print(f"第一遍: {stages}")
    done = run_pass(masks, stages)
    extra = {m for m in report["recovered_masks"] if m != WIN_MASK.hex()}
    if not done and extra:
        for mh in sorted(extra):
            print(f"第二遍：使用反推出的掩码 {mh}")
            masks = {"recovered": bytes.fromhex(mh)}
            done = run_pass(masks, ("masked",))
            if done:
                break

    print()
    print("=== 结果 ===")
    print(f"明文 x'<hex>' 候选数: {finder.plain_count}   Windows 掩码解码候选数: {finder.masked_count}   "
          f"Config.Cipher 字符串出现: {report['cipher_name']}   疑似无 salt 的掩码 blob: {report['saltless_runs']}")
    print(f"反推出的掩码: {sorted(report['recovered_masks']) or '无'}")
    print(f"反推掩码 == Windows 掩码: {WIN_MASK.hex() in report['recovered_masks']}")
    for db in dbs:
        hit = finder.found.get(db["rel"])
        if hit:
            print(f"  ✓ {db['rel']:<34} {hit['mode']:<10} 来源={hit['source']:<16} {hit['where']}  key={hit['key'][:10]}…")
        else:
            print(f"  ✗ {db['rel']:<34} 未找到")
    if finder.found:
        # 供 decrypt_all.py / export_all.py 使用的密钥文件：salt_hex -> [key_hex, rel_path]
        salt_of = {db["rel"]: db["salt"].hex() for db in dbs}
        keys = {salt_of[rel]: [hit["key"], rel] for rel, hit in finder.found.items()}
        fd = os.open(KEYS_JSON, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(keys, f, indent=2)
        print(f"\n已保存 {len(keys)} 条密钥 → {KEYS_JSON} (0600)")
        print(f"接下来运行: python3 {Path(__file__).resolve().parent / 'export_all.py'}")
    if not KEEP_DUMP:
        shutil.rmtree(DUMP_DIR, ignore_errors=True)
        print(f"已删除内存快照（含密钥与全部内存内容）")
    _write_private(REPORT, json.dumps({
        "dbs": len(dbs), "found": len(finder.found),
        "plain_count": finder.plain_count, "masked_count": finder.masked_count,
        "cipher_name": report["cipher_name"], "saltless_runs": report["saltless_runs"],
        "recovered_masks": sorted(report["recovered_masks"]),
        "windows_mask": WIN_MASK.hex(),
        "hits": {rel: {"mode": h["mode"], "source": h["source"], "where": h["where"],
                       "key_prefix": h["key"][:8], "context": _redact_context(h["context"])}
                 for rel, h in sorted(finder.found.items())},
    }, indent=2, ensure_ascii=False))
    print(f"报告(不含完整密钥) → {REPORT}")
    return 0

# ---------------------------------------------------------------- selftest

def selftest():
    """合成 20 个库：首页用 AES-256-CBC 真实加密（IV 在页尾），一半标准 HMAC、一半随机 HMAC（模拟 4.1.13.29）；
    密钥以 XOR 掩码 blob 形式放在随机内存里，不含明文。"""
    import random
    from aes_test_support import encrypt_cbc
    random.seed(7)
    dbs, heap = [], bytearray(random.randbytes(3 << 20))
    mask = bytes(random.randrange(256) for _ in range(32))
    for i in range(20):
        key, salt = random.randbytes(32), random.randbytes(16)
        iv = random.randbytes(16)
        body = b"\x10\x00\x02\x02\x50\x40\x20\x20" + random.randbytes(PAGE - 80 - 16 - 8)
        page = salt + encrypt_cbc(key, iv, body) + iv + b"\0" * 64
        page = bytearray(page)
        if i % 2 == 0:  # 标准 HMAC
            material = bytes(page[16:MAC_OFF]) + (1).to_bytes(4, "little")
            mac_key = hashlib.pbkdf2_hmac("sha512", key, bytes(b ^ 0x3a for b in salt), 2)
            page[MAC_OFF:] = hmac.new(mac_key, material, hashlib.sha512).digest()
        else:           # 自定义（随机）HMAC
            page[MAC_OFF:] = random.randbytes(64)
        dbs.append({"rel": f"x/db{i}.db", "page": bytes(page), "salt": salt})
        blob = f"x'{key.hex()}{salt.hex()}'".encode()
        off = random.randrange(0, len(heap) - 200)
        phase = random.randrange(32)
        heap[off:off + len(blob)] = bytes(c ^ mask[(phase + j) % 32] for j, c in enumerate(blob))
    finder = Finder(dbs)
    report = {"recovered_masks": set(), "saltless_runs": 0, "runs": 0}
    scan_chunk(bytes(heap), 0, 1, finder, {"windows": WIN_MASK}, report, stages=("plain", "masked"))
    print(f"[Windows 掩码] 命中 {len(finder.found)}/20（预期 0，掩码不同）")
    n1 = len(finder.found)
    finder2 = Finder(dbs)
    report2 = {"recovered_masks": set(), "saltless_runs": 0, "runs": 0}
    scan_chunk(bytes(heap), 0, 1, finder2, {"random": mask}, report2, stages=("masked",))
    print(f"[正确掩码]   命中 {len(finder2.found)}/20（预期 20，含 10 个自定义 HMAC 库）")
    finder3 = Finder(dbs)
    report3 = {"recovered_masks": set(), "saltless_runs": 0, "runs": 0}
    mask_agnostic_scan(bytes(heap), 0, 1, finder3, report3)
    print(f"[掩码无关]   命中 {len(finder3.found)}/20（预期 20）  反推掩码正确: {mask.hex() in report3['recovered_masks']}")
    ok = n1 == 0 and len(finder2.found) == 20 and len(finder3.found) == 20 and mask.hex() in report3["recovered_masks"]
    print("自检", "通过" if ok else "失败")
    return 0 if ok else 1

if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    cmd = args[0] if args else "all"
    if cmd == "capture":
        sys.exit(capture())
    elif cmd == "analyze":
        sys.exit(analyze())
    elif cmd == "selftest":
        sys.exit(selftest())
    else:
        rc = capture()
        sys.exit(analyze() if rc == 0 else rc)
