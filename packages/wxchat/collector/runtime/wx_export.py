#!/usr/bin/env python3
"""
微信本地采集运行时 —— 由 @deepseek-ai/dsh-wxchat-collector 以子进程方式调用（python3 wx_export.py <子命令>）。
所有子命令都输出机器可读的 JSON：普通结果是一行一个 JSON 对象；带 --progress 的长任务在 stdout 逐行输出事件对象，
以 {"type": "done"｜"error", ...} 结束。人类可读的进度写到 stderr。

子命令：
  status                                    环境、微信安装/运行状态、账号、密钥覆盖、镜像、wxkit
  keys [--progress]                         抓取数据库密钥（要求微信已完全退出；会临时启动微信，扫码或自动登录）
  list   --account <id> [--source wechat|wecom]   列出该账号本地会话（消息数、最近时间、类型、昵称）
  collect --account <id> [--source wechat|wecom] --conversations a,b --out <dir> [--with-media] [--progress]
  export  --account <id> [--source wechat|wecom] --conversations a,b --out <dir> [--progress]
                                            导出所选会话为 HTML + 解密媒体 + 可播放语音（个人微信）/ HTML+TXT+CSV（企业微信）
                                            刷新镜像 → wxkit 导出 JSONL → 转为工作台行 → 每个会话一个分片文件

环境变量：WX_EXPORT_HOME 工作目录（密钥、转储、报告、镜像；默认脚本目录）· WXKIT_BIN wxkit 路径 · WX_EXPORT_MIRROR 镜像目录
退出码：0 成功 · 2 参数/环境错误 · 3 微信正在运行 · 4 缺少密钥 · 5 wxkit 缺失或失败
"""
import argparse
import contextlib
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ARGV = sys.argv[1:]        # wxmirror/wxprobe 导入时会把 sys.argv 重置为占位值，先保存
sys.path.insert(0, str(Path(__file__).resolve().parent))
import wxmirror  # noqa: E402
import wxprobe  # noqa: E402

HUB_PLACEHOLDER = {"image": "[图片]", "voice": "[语音]", "emoji": "[表情]", "video": "[视频]", "file": "[文件]",
                   "card": "[名片]", "sticker": "[表情]", "location": "[位置]", "other": "[其他]"}
EXIT_ENV, EXIT_RUNNING, EXIT_NO_KEYS, EXIT_WXKIT = 2, 3, 4, 5


STDOUT = sys.stdout   # 启动时绑定真实 stdout；之后 redirect_stdout(sys.stderr) 只影响 print，不影响事件帧


def emit(obj):
    """一行 JSON 到 stdout（事件流）。写入启动时绑定的真实 stdout。"""
    STDOUT.write(json.dumps(obj, ensure_ascii=False) + "\n")
    STDOUT.flush()


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def result(obj):
    """单结果输出。"""
    emit(obj)


def fail(code, message, **extra):
    result({"type": "error", "code": code, "message": message, **extra})
    sys.exit(code)


# ───────────────────────── 环境探测 ─────────────────────────
def find_wxkit():
    exe = os.environ.get("WXKIT_BIN") or shutil.which("wxkit")
    if not exe:
        return None
    try:
        ver = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=20).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        ver = ""
    return {"path": exe, "version": ver}


def wechat_installed():
    return Path(wxprobe.WECHAT_BIN).exists() or shutil.which("wechat") is not None


def load_keys():
    """合并工作目录与 WX_EXPORT_KEY_FILES（冒号分隔）中的 keys_found.json；工作目录优先。"""
    merged = {}
    files = [p for p in os.environ.get("WX_EXPORT_KEY_FILES", "").split(os.pathsep) if p]
    for p in files + [str(wxprobe.KEYS_JSON)]:
        try:
            data = json.loads(Path(p).read_text())
        except (OSError, json.JSONDecodeError):
            continue
        if isinstance(data, dict):
            merged.update(data)
    return merged


def key_coverage():
    keys = load_keys()
    dbs = wxprobe.load_dbs()
    msg = [d for d in dbs if d["rel"].startswith("message/")]
    return {"databases": len(dbs), "keyed": sum(d["salt"].hex() in keys for d in dbs),
            "messageDatabases": len(msg), "messageKeyed": sum(d["salt"].hex() in keys for d in msg),
            "missing": [d["rel"] for d in dbs if d["salt"].hex() not in keys]}


def wecom_status():
    """企业微信：已安装、账号列表及各自主密钥状态。"""
    import wxwork
    installed = any(Path(p).exists() for p in ("/opt/deepin-wine6-stable", "/usr/bin/deepin-wine", "/opt/apps/com.qq.weixin.work.deepin")) \
        or shutil.which("wxwork") is not None or bool(wd_roots())
    try:
        accs = wxwork.accounts()
    except Exception as e:  # noqa: BLE001
        accs = []
        log(f"wecom status 失败: {type(e).__name__}: {e}")
    return {"installed": installed or bool(accs), "running": 0, "accounts": accs, "mirror": str(wxwork.MIRROR)}


def wd_roots():
    import wxwork_decrypt as wd
    return [str(r) for r in wd.default_wxwork_roots() if Path(r).is_dir()]


def cmd_status(args):
    running = wxprobe.wechat_running() if wechat_installed() else []
    result({
        "type": "status",
        "python": sys.version.split()[0],
        "platform": sys.platform,
        "wechat": {"installed": wechat_installed(), "running": len(running)},
        "accounts": [{"wxid": a[2], "dataDir": str(a[0] / a[1])} for a in wxprobe.accounts()],
        "keys": key_coverage(),
        "wxkit": find_wxkit(),
        "home": str(wxprobe.HOME), "mirror": str(wxmirror.MIRROR_ROOT),
        "wecom": wecom_status(),
    })


# ───────────────────────── 密钥 ─────────────────────────
def cmd_keys(args):
    if not wechat_installed():
        fail(EXIT_ENV, f"未找到微信（{wxprobe.WECHAT_BIN}）")
    running = wxprobe.wechat_running()
    if running:
        fail(EXIT_RUNNING, "微信正在运行，请先完全退出微信（托盘图标也要退出）再获取密钥。", pids=running)
    t0 = time.time()
    last = [0.0]

    def throttle(fn):
        """每秒最多一帧的进度回调。"""
        def wrapped(p):
            now = time.time()
            if now - last[0] < 1.0:
                return
            last[0] = now
            fn(p)
        return wrapped

    def on_dump(p):
        if p["stage"] == "wait":
            emit({"type": "progress", "stage": "wait", "elapsed": round(time.time() - t0), "activity": p["activity"]})
        else:
            emit({"type": "progress", "stage": "dump", "percent": p.get("percent", 0.0), "pid": p.get("pid"),
                  "comm": p.get("comm"), "index": p.get("index"), "count": p.get("count")})

    if args.progress:
        emit({"type": "phase", "phase": "launch"})
        wxprobe.DUMP_PROGRESS = throttle(on_dump)
    with contextlib.redirect_stdout(sys.stderr):      # 探针的人类可读进度全部走 stderr
        rc = wxprobe.capture()
    wxprobe.DUMP_PROGRESS = None
    if rc != 0:
        fail(EXIT_ENV, "无法启动微信或转储内存，详见日志。")
    if args.progress:
        emit({"type": "phase", "phase": "scan"})
    t0 = time.time()
    last = [0.0]
    def on_progress(p):
        now = time.time()
        if now - last[0] < 1.0:   # 每秒最多一帧
            return
        last[0] = now
        emit({"type": "progress", "percent": round(p["scanned"] / max(p["bytes"], 1) * 100, 1), "dump": p["done"] + 1, "dumps": p["dumps"],
              "found": p["found"], "dbs": p["dbs"], "elapsed": round(now - t0)})
    wxprobe.PROGRESS = throttle(on_progress) if args.progress else None
    with contextlib.redirect_stdout(sys.stderr):
        wxprobe.analyze()
    wxprobe.PROGRESS = None
    cov = key_coverage()
    if cov["messageKeyed"] == 0:
        fail(EXIT_NO_KEYS, "未能从内存中找到任何消息库的密钥。请确认抓取时微信已登录并显示会话列表。", coverage=cov)
    result({"type": "done", "coverage": cov})


# ───────────────────────── 镜像 ─────────────────────────
def mirror_account_dir(wxid):
    return wxmirror.MIRROR_ROOT / "xwechat_files" / wxid / "db_storage"


def mirror_fresh(keys):
    """镜像里每个有密钥的库都不旧于源文件，且消息分片齐全。"""
    for d in wxprobe.load_dbs():
        if d["salt"].hex() not in keys:
            continue
        m = wxmirror.MIRROR_ROOT / "xwechat_files" / d["wxid"] / "db_storage" / d["rel"]
        if not m.exists() or m.stat().st_mtime < Path(d["path"]).stat().st_mtime:
            return False
    return True


def ensure_mirror(account):
    keys = load_keys()
    cov = key_coverage()
    if cov["messageKeyed"] == 0:
        fail(EXIT_NO_KEYS, "没有任何消息库的密钥。请先获取密钥（需完全退出微信）。", coverage=cov)
    if not mirror_fresh(keys):
        log("刷新明文镜像…")
        last = [0.0]

        def on_decrypt(p):
            now = time.time()
            if now - last[0] < 1.0:
                return
            last[0] = now
            emit({"type": "progress", "stage": "decrypt", "percent": p["percent"], "db": p["db"], "done": p["done"], "total": p["total"]})
        wxmirror.DECRYPT_PROGRESS = on_decrypt
        try:
            stats = wxmirror.build_mirror(keys)
        finally:
            wxmirror.DECRYPT_PROGRESS = None
        log(f"解密 {stats['dbs']} 个库，WAL 回放 {stats['wal_commits']} 次")
    if not (mirror_account_dir(account) / "message").is_dir():
        fail(EXIT_ENV, f"镜像中没有账号 {account} 的消息库。")


# ───────────────────────── 会话枚举 ─────────────────────────
def hub_label(v, limit=256):
    if not isinstance(v, str):
        return ""
    return re.sub(r"[\x00-\x1f\x7f]", " ", v).strip()[:limit]


def list_conversations(account, wxkit):
    base = mirror_account_dir(account)
    tabs, users, rows, last = set(), set(), {}, {}
    for shard in sorted((base / "message").glob("message_*.db")):
        if not shard.stem[len("message_"):].isdigit():
            continue
        con = sqlite3.connect(f"file:{shard}?mode=ro", uri=True)
        for (t,) in con.execute("select name from sqlite_master where type='table' and name like 'Msg_%'"):
            h = t[4:]
            tabs.add(h)
            rows[h] = rows.get(h, 0) + con.execute(f'select count(*) from "{t}"').fetchone()[0]
            lt = con.execute(f'select max(create_time) from "{t}"').fetchone()[0]
            last[h] = max(last.get(h, 0), lt or 0)
        users |= {r[0] for r in con.execute("select distinct user_name from Name2Id") if r[0]}
        con.close()
    names = {}
    for dbname in ("contact/contact.db", "session/session.db"):
        p = base / dbname
        if not p.exists():
            continue
        try:
            con = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
            for (t,) in con.execute("select name from sqlite_master where type='table'"):
                cols = [c[1] for c in con.execute(f'pragma table_info("{t}")')]
                idc = next((c for c in cols if c in ("username", "user_name", "chat_name")), None)
                namec = next((c for c in cols if c in ("nick_name", "nickname", "display_name", "name", "remark")), None)
                if idc and namec:
                    try:
                        for u, n in con.execute(f'select "{idc}", "{namec}" from "{t}"'):
                            if isinstance(u, str) and isinstance(n, str) and n.strip():
                                names.setdefault(u, hub_label(n))
                    except sqlite3.Error:
                        pass
            con.close()
        except sqlite3.Error:
            pass
    active = {}
    if wxkit:
        try:
            r = subprocess.run([wxkit, "--wechat-data-dir", str(wxmirror.MIRROR_ROOT / "xwechat_files"), "--wxid", account,
                                "--no-interactive", "sessions", "list", "--limit", "100000", "--include-hidden", "--json"],
                               capture_output=True, text=True, timeout=120)
            items = json.loads(r.stdout or "[]")
            items = items if isinstance(items, list) else items.get("sessions", items.get("items", []))
            active = {s["username"]: s for s in items if s.get("username")}
        except (subprocess.SubprocessError, json.JSONDecodeError, AttributeError, TypeError):
            active = {}
    by_md5 = {hashlib.md5(u.encode()).hexdigest(): u for u in users}
    out = []
    for h in tabs:
        u = by_md5.get(h)
        if not u:
            continue
        out.append({"user": u, "name": hub_label((active.get(u) or {}).get("display_name")) or names.get(u) or "",
                    "rows": rows.get(h, 0), "lastTime": last.get(h, 0),
                    "kind": "group" if "@chatroom" in u else "chat", "hidden": u not in active})
    out.sort(key=lambda c: (-c["lastTime"], c["user"]))
    return out


def cmd_list(args):
    if args.source == "wecom":
        return wecom_list(args.account)
    ensure_mirror(args.account)
    convs = list_conversations(args.account, (find_wxkit() or {}).get("path"))
    result({"type": "conversations", "account": args.account, "conversations": convs})


# ───────────────────────── 采集 ─────────────────────────
def to_hub_row(r, account):
    conv_id = hub_label(r.get("chat_username"))
    msg_id = str(r["server_id"]) if r.get("server_id") else f"{r.get('source_shard', '')}:{r.get('local_id', '')}"
    try:
        ts = int(r.get("create_time") or 0)
    except (TypeError, ValueError):
        ts = 0
    if not conv_id or not msg_id or ts <= 0:
        return None
    kind = hub_label(r.get("msg_type"), 32) or "text"
    text = r.get("content") if isinstance(r.get("content"), str) else ""
    if not text.strip():
        text = HUB_PLACEHOLDER.get(kind, f"[{kind}]") if kind != "text" else ""
        if not text:
            return None
    return {"source": "wechat", "accountId": account, "convId": conv_id, "convName": hub_label(r.get("chat_name")) or conv_id,
            "msgId": msg_id, "timestamp": ts, "senderName": hub_label(r.get("sender_name") or r.get("sender_username")) or "—",
            "isSelf": bool(r.get("is_self")), "type": kind, "text": text[:65536]}


def export_one(wxkit, account, conv, out_dir, seq, with_media=False):
    """返回 (事件字典)。wxkit 原生 JSONL → 工作台行 → out_dir/<seq>.jsonl；带媒体时写出 <seq>_assets/ 与 <seq>.media.json。"""
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "wxkit.jsonl"
        args = [wxkit, "--wechat-data-dir", str(wxmirror.MIRROR_ROOT / "xwechat_files"), "--wxid", account,
                "--no-interactive", "messages", "export", "--chat", conv["user"], "--format", "jsonl", "--out", str(src), "--json"]
        if with_media:
            args.append("--with-media")
        r = subprocess.run(args, capture_output=True, text=True, timeout=600)
        if r.returncode != 0 or not src.exists():
            err = (r.stderr or r.stdout).strip().splitlines()
            return {"type": "skipped", "user": conv["user"], "name": conv["name"],
                    "reason": "没有消息表（系统占位会话）" if "chat_not_found" in (r.stderr + r.stdout) else (err[0][:160] if err else f"wxkit 退出码 {r.returncode}")}
        dst = out_dir / f"{seq:05d}.jsonl"
        media = {}          # msgId → [{file, kind}]
        assets_src = Path(td) / "wxkit_assets"
        assets_dst = out_dir / f"{seq:05d}_assets"
        total = 0
        with src.open(encoding="utf-8", errors="replace") as fi, dst.open("w", encoding="utf-8") as fo:
            for line in fi:
                line = line.strip()
                if not line:
                    continue
                try:
                    raw = json.loads(line)
                    obj = to_hub_row(raw, account)
                except json.JSONDecodeError:
                    obj = None
                if obj is None:
                    continue
                m = raw.get("media") if with_media else None
                if isinstance(m, dict) and m.get("status") == "available" and m.get("relative_path"):
                    rel = Path(m["relative_path"])
                    srcf = Path(td) / rel
                    if srcf.exists():
                        assets_dst.mkdir(exist_ok=True)
                        dstf = assets_dst / rel.name
                        if not dstf.exists():
                            shutil.move(str(srcf), str(dstf))
                        media.setdefault(obj["msgId"], []).append({"file": str(dstf), "kind": m.get("type", "image")})
                fo.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029") + "\n")
                total += 1
        if media:
            (out_dir / f"{seq:05d}.media.json").write_text(json.dumps(media, ensure_ascii=False))
        if total == 0:
            dst.unlink(missing_ok=True)
            return {"type": "skipped", "user": conv["user"], "name": conv["name"], "reason": "没有可导入的消息"}
        ev = {"type": "conversation", "user": conv["user"], "name": conv["name"], "rows": total,
              "file": str(dst), "sourceRows": conv["rows"]}
        if media:
            ev["media"] = str(out_dir / f"{seq:05d}.media.json")
        return ev


def cmd_collect(args):
    if args.source == "wecom":
        return wecom_collect(args)
    wxkit = find_wxkit()
    if not wxkit:
        fail(EXIT_WXKIT, "找不到 wxkit。请安装 https://github.com/liusheng22/wxkit 并加入 PATH，或在插件配置里设置 wxkitBin。")
    ensure_mirror(args.account)
    convs = list_conversations(args.account, wxkit["path"])
    if args.conversations:
        want = set(args.conversations.split(","))
        convs = [c for c in convs if c["user"] in want]
    if args.progress:
        emit({"type": "phase", "phase": "export", "total": len(convs)})
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    done = skipped = messages = 0
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [(c, ex.submit(export_one, wxkit["path"], args.account, c, out_dir, i + 1, args.with_media)) for i, c in enumerate(convs)]
        for c, f in futs:
            try:
                ev = f.result()
            except Exception as e:  # noqa: BLE001
                ev = {"type": "skipped", "user": c["user"], "name": c["name"], "reason": f"{type(e).__name__}: {e}"[:160]}
            if ev["type"] == "conversation":
                done += 1
                messages += ev["rows"]
            else:
                skipped += 1
            if args.progress:
                emit(ev)
    result({"type": "done", "account": args.account, "conversations": done, "skipped": skipped, "messages": messages,
            "outDir": str(out_dir)})


# ───────────────────────── 导出到磁盘 ─────────────────────────
def wecom_export(args):
    """企业微信：复用 wxwork_export.export_account（HTML/TXT/CSV/JSONL + Cache 媒体），按会话筛选。"""
    import wxwork
    _data, _master, plain = wecom_ready(args.account)
    convs = wxwork.list_conversations(plain, args.account)
    only = set(args.conversations.split(",")) if args.conversations else None
    if only is not None:
        convs = [c for c in convs if c["user"] in only]
    if args.progress:
        emit({"type": "phase", "phase": "export", "total": len(convs)})
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    import wxwork_export as we
    with contextlib.redirect_stdout(sys.stderr):   # export_account 的进度 print 全部走 stderr，stdout 只留事件帧
        r = we.export_account(plain, args.account, out, None, only=only)
    n = r["conversations"] if r else 0
    if args.progress:
        for c in convs:
            emit({"type": "conversation", "user": c["user"], "name": c["name"], "rows": c["rows"], "file": ""})
    result({"type": "done", "account": args.account, "conversations": n, "skipped": len(convs) - n, "messages": r["messages"] if r else 0, "outDir": str(out)})


def cmd_export(args):
    """把所选会话导出为 HTML（含解密媒体、可播放语音）到 --out。个人微信走 wxkit；企业微信走 wxwork_export。"""
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.source == "wecom":
        return wecom_export(args)
    wxkit = find_wxkit()
    if not wxkit:
        fail(EXIT_WXKIT, "找不到 wxkit。")
    ensure_mirror(args.account)
    convs = list_conversations(args.account, wxkit["path"])
    if args.conversations:
        want = set(args.conversations.split(","))
        convs = [c for c in convs if c["user"] in want]
    if args.progress:
        emit({"type": "phase", "phase": "export", "total": len(convs)})
    decoder = ensure_decoder()
    done = skipped = 0
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [(c, ex.submit(export_html_one, wxkit["path"], args.account, c, out, decoder)) for i, c in enumerate(convs)]
        for c, f in futs:
            try:
                n = f.result()
            except Exception as e:  # noqa: BLE001
                n = -1
                if args.progress:
                    emit({"type": "skipped", "user": c["user"], "name": c["name"], "reason": f"{type(e).__name__}: {e}"[:160]})
            if n >= 0:
                done += 1
                if args.progress:
                    emit({"type": "conversation", "user": c["user"], "name": c["name"], "rows": n, "file": ""})
            else:
                skipped += 1
    result({"type": "done", "account": args.account, "conversations": done, "skipped": skipped, "messages": 0, "outDir": str(out)})


def safe_name(s):
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", s)[:40]


def export_html_one(wxkit, account, conv, out, decoder):
    fn = f"{safe_name(conv['name'] or conv['user'])}__{conv['user'].replace('@', '_')}.html"
    dst = out / fn
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "wxkit.html"
        r = subprocess.run([wxkit, "--wechat-data-dir", str(wxmirror.MIRROR_ROOT / "xwechat_files"), "--wxid", account,
                            "--no-interactive", "messages", "export", "--chat", conv["user"], "--format", "html",
                            "--out", str(src), "--with-media", "--json"], capture_output=True, text=True, timeout=600)
        if r.returncode != 0 or not src.exists():
            raise RuntimeError((r.stderr or r.stdout).strip().splitlines()[0][:160] if (r.stderr or r.stdout).strip() else f"wxkit {r.returncode}")
        assets_src = Path(td) / f"{src.stem}_assets"
        assets_dst = out / f"{dst.stem}_assets"
        if assets_src.is_dir():
            if assets_dst.exists():
                shutil.rmtree(assets_dst)
            shutil.move(str(assets_src), str(assets_dst))
        html = src.read_text(encoding="utf-8", errors="replace")
        try:
            n = int(json.loads(r.stdout).get("count", 0))
        except (json.JSONDecodeError, AttributeError):
            n = 0
    # 语音 silk → mp3，并把链接改为可播放
    if decoder and assets_dst.is_dir():
        for p in assets_dst.glob("*.silk"):
            mp3 = p.with_suffix(".mp3")
            if mp3.exists():
                continue
            subprocess.run([decoder, p.name, p.with_suffix(".pcm").name], cwd=p.parent, capture_output=True)
            pcm = p.with_suffix(".pcm")
            if pcm.exists() and pcm.stat().st_size > 0:
                subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", str(pcm), "-b:a", "48k", str(mp3)], capture_output=True)
            pcm.unlink(missing_ok=True)
        if any(assets_dst.glob("*.mp3")):
            html = html.replace(".silk", ".mp3")
            html = re.sub(r'<a href="([^"]+\.mp3)">语音文件</a>',
                          lambda m: f'<audio controls preload="none" src="{m.group(1)}" style="height:28px;vertical-align:middle"></audio>', html)
    dst.write_text(html, encoding="utf-8")
    return n


def ensure_decoder():
    """SILK v3 解码器：优先用系统已有的（wechat-export 编译过的），否则返回 None（语音保留 .silk）。"""
    exe = os.environ.get("SILK_DECODER") or shutil.which("silk-decoder")
    if exe:
        return exe
    for cand in (Path.home() / "Projects" / "wechat-export" / "bin" / "silk-decoder",):
        if cand.exists():
            return str(cand)
    return None


# ───────────────────────── 企业微信 ─────────────────────────
def wecom_ready(account):
    """返回 (data_dir, master, plain)；缺密钥/校验失败以结构化错误退出。"""
    import wxwork
    wxwork.PROGRESS = lambda p: emit({"type": "progress", "stage": "decrypt", "percent": p["percent"], "db": p["db"], "done": p["done"], "total": p["total"]})
    accs = {a["account"]: a for a in wxwork.accounts()}
    if account not in accs:
        fail(EXIT_ENV, f"未找到企业微信账号 {account} 的本地数据")
    entry = accs[account]
    if not entry["hasKey"]:
        fail(EXIT_NO_KEYS, f"企业微信账号 {account} 没有主密钥。请把 32 位十六进制主密钥保存到 {Path.home() / '.config/wxwork-export' / f'{account}.key'}（权限 0600）", account=account)
    if not entry["masterOk"]:
        fail(EXIT_NO_KEYS, f"企业微信账号 {account} 的主密钥与数据不匹配（{entry['error']}）", account=account)
    master, _ = wxwork.wd.resolve_master(account, os.environ.get("WXWORK_MASTER"), os.environ.get("WXWORK_MASTER_FILE"))
    try:
        plain = wxwork.ensure_plain(account, Path(entry["dataDir"]), master)
    finally:
        wxwork.PROGRESS = None
    return Path(entry["dataDir"]), master, plain


def wecom_list(account):
    import wxwork
    _data, _master, plain = wecom_ready(account)
    convs = wxwork.list_conversations(plain, account)
    result({"type": "conversations", "account": account, "conversations": convs})


def wecom_collect(args):
    """顺序导出所选会话；与个人微信一致的事件流。"""
    import wxwork
    _data, _master, plain = wecom_ready(args.account)
    convs = wxwork.list_conversations(plain, args.account)
    if args.conversations:
        want = set(args.conversations.split(","))
        convs = [c for c in convs if c["user"] in want]
    if args.progress:
        emit({"type": "phase", "phase": "export", "total": len(convs)})
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    done = skipped = messages = 0
    for i, c in enumerate(convs):
        dst = out_dir / f"{i + 1:05d}.jsonl"
        try:
            written, _skip = wxwork.export_conversation(plain, args.account, c, dst)
        except Exception as e:  # noqa: BLE001
            written, _skip = 0, 0
            if args.progress:
                emit({"type": "skipped", "user": c["user"], "name": c["name"], "reason": f"{type(e).__name__}: {e}"[:160]})
            skipped += 1
            dst.unlink(missing_ok=True)
            continue
        if written == 0:
            dst.unlink(missing_ok=True)
            skipped += 1
            if args.progress:
                emit({"type": "skipped", "user": c["user"], "name": c["name"], "reason": "没有可导入的消息"})
            continue
        done += 1
        messages += written
        if args.progress:
            emit({"type": "conversation", "user": c["user"], "name": c["name"], "rows": written, "file": str(dst), "sourceRows": c["rows"]})
    result({"type": "done", "account": args.account, "conversations": done, "skipped": skipped, "messages": messages, "outDir": str(out_dir)})


def main(argv):
    ap = argparse.ArgumentParser(prog="wx_export.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    k = sub.add_parser("keys")
    k.add_argument("--progress", action="store_true")
    l = sub.add_parser("list")
    l.add_argument("--account", required=True)
    l.add_argument("--source", choices=("wechat", "wecom"), default="wechat")
    l.add_argument("--progress", action="store_true")
    c = sub.add_parser("collect")
    c.add_argument("--account", required=True)
    c.add_argument("--source", choices=("wechat", "wecom"), default="wechat")
    c.add_argument("--conversations", help="逗号分隔的用户名；省略即全部")
    c.add_argument("--out", required=True)
    c.add_argument("--progress", action="store_true")
    c.add_argument("--with-media", action="store_true", help="同时导出本地图片/视频/语音（个人微信）")
    e = sub.add_parser("export")
    e.add_argument("--account", required=True)
    e.add_argument("--source", choices=("wechat", "wecom"), default="wechat")
    e.add_argument("--conversations")
    e.add_argument("--out", required=True)
    e.add_argument("--progress", action="store_true")
    args = ap.parse_args(argv)
    try:
        {"status": cmd_status, "keys": cmd_keys, "list": cmd_list, "collect": cmd_collect, "export": cmd_export}[args.cmd](args)
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001  任何未预料错误都以结构化形式报告
        fail(EXIT_ENV, f"{type(e).__name__}: {e}")


if __name__ == "__main__":
    main(ARGV)
