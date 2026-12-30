"""
企业微信（Windows/Wine 版 5.x）本地采集：解密 + 会话枚举 + 按会话导出工作台行。
复用包内 wxwork_decrypt.py（AES-128-CBC 逐页，页密钥 MD5(master16‖LE32(p)‖"sAlT")）与
wxwork_export.py 的解析函数（用户/会话/应用/消息体渲染），不导出媒体。
"""
import contextlib
import datetime
import hashlib
import io
import os
import re
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wxwork_decrypt as wd  # noqa: E402
wd = wd  # 兼容 wx_export.py 中的 wd.resolve_master 调用
import wxwork_export as we  # noqa: E402

HUB_PLACEHOLDER = {"image": "[图片]", "voice": "[语音]", "emoji": "[表情]", "video": "[视频]", "file": "[文件]",
                   "card": "[名片]", "location": "[位置]", "link": "[链接]", "other": "[其他]"}
MIRROR = Path(os.environ.get("WXWORK_MIRROR") or (Path(os.environ.get("WX_EXPORT_HOME") or Path.home()) / "wxwork-mirror"))


def log(msg):
    print(msg, file=sys.stderr, flush=True)


PROGRESS = None   # 可选回调：解密镜像期间调用，参数为进度字典
done_list = []


# ───────────────────────── 账号与密钥 ─────────────────────────
def accounts():
    """返回 [{account, dataDir, hasKey, masterOk}]；无密钥的账号 hasKey=False。"""
    out = []
    for acc, data_dir in sorted(wd.discover_accounts().items()):
        entry = {"account": acc, "dataDir": str(data_dir), "hasKey": False, "masterOk": False, "error": ""}
        try:
            master, _src = wd.resolve_master(acc, os.environ.get("WXWORK_MASTER"), os.environ.get("WXWORK_MASTER_FILE"))
            entry["hasKey"] = True
        except SystemExit as e:
            entry["error"] = str(e).strip()
            out.append(entry)
            continue
        try:
            wd.decrypt_page1(wd.wal_merged(data_dir / "message.db")[:wd.PAGE], master)
            entry["masterOk"] = True
        except Exception as e:  # noqa: BLE001
            entry["error"] = f"主密钥校验失败: {type(e).__name__}"
        out.append(entry)
    return out


def ensure_plain(acc, data_dir, master):
    """把该账号 Data/ 下全部库解密到镜像（源文件更新时才重做）。返回镜像 Data 目录。"""
    dst = MIRROR / acc / "Data"
    dst.mkdir(parents=True, exist_ok=True, mode=0o700)
    changed = False
    todo = [db for db in sorted(data_dir.glob("*.db")) if db.stat().st_size >= wd.PAGE
            and (not (dst / db.name).exists() or (dst / db.name).stat().st_mtime < db.stat().st_mtime)
            and not db.read_bytes()[:16].startswith(b"SQLite format 3\x00")]
    total_bytes = sum(db.stat().st_size for db in todo) or 1
    done_bytes = [0]
    done_list.clear()
    for db in todo:
        raw = wd.wal_merged(db)
        n_all = len(raw) // wd.PAGE

        def on_page(pages_done, _total, _db=db, _len=len(raw)):
            if PROGRESS:
                PROGRESS({"stage": "decrypt", "db": _db.name, "percent": round((done_bytes[0] + _len * pages_done / n_all) / total_bytes * 100, 1),
                          "done": len(done_list), "total": len(todo)})
        wd.DECRYPT_PROGRESS = on_page
        try:
            plain = wd.decrypt_db(raw, master)
        finally:
            wd.DECRYPT_PROGRESS = None
        done_bytes[0] += len(raw)
        done_list.append(db.name)
        wd.write_private(dst / db.name, plain)
        changed = True
    if changed:
        log(f"  [{acc}] 镜像已刷新 → {dst}")
    return dst


# ───────────────────────── 会话枚举 ─────────────────────────
def load_context(plain, me):
    users = we.load_users(plain / "user.db")
    apps = we.load_apps(plain / "company.db")
    convs, nicks, type_blobs, members = we.load_convs(plain / "session.db")
    for uid, nick in nicks.items():
        users.setdefault(uid, nick)
    for aid, aname in apps.items():
        users.setdefault(aid, aname)
    for cid, cname in convs.items():
        if cid.startswith("O:"):
            users.setdefault(cid[2:], cname)
    doc_titles = {}
    for cid, blob in type_blobs.items():
        if cid.startswith("M:"):
            t = we.doc_title_from_blob(blob)
            if t:
                doc_titles[cid] = t
                doc_titles[cid[2:]] = t
    return users, apps, convs, members, doc_titles


class Namer:
    """与 wxwork_export.export_account 相同的会话/发送者命名规则。"""
    def __init__(self, me, users, apps, convs, members, doc_titles, meeting_titles):
        self.me, self.users, self.apps, self.convs, self.members, self.doc_titles, self.meeting_titles = me, users, apps, convs, members, doc_titles, meeting_titles

    def conv(self, cid):
        users, convs = self.users, self.convs
        if cid in convs and convs[cid]:
            return convs[cid]
        if cid.startswith("M:") and cid in self.doc_titles:
            return self.doc_titles[cid]
        if cid.startswith("T:") and cid in self.meeting_titles:
            return self.meeting_titles[cid]
        if cid.startswith("S:"):
            parts = cid[2:].split("_")
            other = next((p for p in parts if p != self.me), parts[0] if parts else "")
            return users.get(other) or users.get(str(other)) or f"单聊_{other or cid}"
        if cid.startswith("R:"):
            uids = self.members.get(cid) or []
            names = []
            for u in uids:
                n = users.get(u)
                if n and n not in names:
                    names.append(n)
                if len(names) >= 4:
                    break
            if names:
                return f"群聊({'、'.join(names)}{'等' if len(uids) > len(names) else ''})"
            return f"群_{cid[2:]}"
        if cid.startswith("O:"):
            return users.get(cid[2:], f"应用_{cid[2:]}")
        if cid.startswith("Y:"):
            yid = cid[2:]
            return users.get(yid) or self.apps.get(yid) or we.SYSTEM_SENDERS.get(yid) or f"应用_{yid}"
        if cid.startswith("M:"):
            return f"文档_{cid[2:]}"
        if cid.startswith("T:"):
            return f"会议_{cid[2:]}"
        return {"MAIL": "邮件"}.get(cid, f"会话_{cid}")

    def sender(self, vid, cid=""):
        s = str(vid)
        if s == self.me:
            return "我"
        if s in we.SYSTEM_SENDERS:
            return we.SYSTEM_SENDERS[s]
        if s in self.users:
            return self.users[s]
        if s in self.apps:
            return self.apps[s]
        if s in self.meeting_titles:
            return self.meeting_titles[s]
        if s in self.doc_titles:
            return self.doc_titles[s]
        return f"用户{s}"


def list_conversations(plain, me):
    users, apps, convs, members, doc_titles = load_context(plain, me)
    con = sqlite3.connect(f"file:{plain / 'message.db'}?mode=ro", uri=True)
    try:
        agg = con.execute("select conversation_id, count(*), max(send_time) from message_table group by conversation_id").fetchall()
        # 会议标题需要看首条消息内容
        titles = {}
        for cid, in con.execute("select distinct conversation_id from message_table where conversation_id like 'T:%'"):
            row = con.execute("select content from message_table where conversation_id=? and content_type in (516,579,580,503) limit 1", (cid,)).fetchone()
            if row:
                t = we.meeting_title_from_content(row[0])
                if t:
                    titles[cid] = t
    finally:
        con.close()
    namer = Namer(me, users, apps, convs, members, doc_titles, titles)
    out = []
    for cid, n, last in agg:
        kind = "group" if cid.startswith("R:") else "chat"
        out.append({"user": cid, "name": re.sub(r"[\x00-\x1f\x7f]", " ", namer.conv(cid)).strip()[:256] or cid,
                    "rows": int(n), "lastTime": int(last or 0), "kind": kind, "hidden": False})
    out.sort(key=lambda c: (-c["lastTime"], c["user"]))
    return out


# ───────────────────────── 按会话导出 ─────────────────────────
def _label(v, limit=256):
    if not isinstance(v, str):
        return ""
    return re.sub(r"[\x00-\x1f\x7f]", " ", v).strip()[:limit]


def export_conversation(plain, me, conv, out_path):
    """把一个会话写成工作台 JSONL；返回 (写入行数, 跳过行数)。"""
    users, apps, convs, members, doc_titles = load_context(plain, me)
    voice_map = we.load_voice_transcripts(plain / "message.db")
    con = sqlite3.connect(f"file:{plain / 'message.db'}?mode=ro", uri=True)
    try:
        rows = con.execute(
            "select message_id, server_id, sender_id, content_type, send_time, content from message_table "
            "where conversation_id=? order by send_time, message_id", (conv["user"],)).fetchall()
    finally:
        con.close()
    titles = {}
    for mid, server_id, sid, ct, ts, content in rows:
        if ct in {516, 579, 580, 503}:
            t = we.meeting_title_from_content(content)
            if t:
                titles.setdefault(str(sid), t)
    namer = Namer(me, users, apps, convs, members, doc_titles, titles)
    written = skipped = 0
    with open(out_path, "w", encoding="utf-8") as fo:
        for mid, server_id, sid, ct, ts, content in rows:
            ts = int(ts or 0)
            if ts <= 0:
                skipped += 1
                continue
            msg_id = str(server_id) if server_id else str(mid)
            voice_text = ""
            if ct in we.VOICE_TYPES and server_id is not None:
                try:
                    sid_int = int(server_id)
                except (TypeError, ValueError):
                    sid_int = None
                voice_text = (voice_map.get(sid_int, "") if sid_int is not None else "") or voice_map.get(server_id, "")
            with contextlib.redirect_stdout(io.StringIO()):
                text = we.render_body(ct, content, users, None, "", None, voice_text, sid, as_html=False) or ""
            text = _label(text, 65536)
            if not text:
                text = HUB_PLACEHOLDER.get({1: "text", 3: "image", 4: "voice", 5: "link", 6: "file", 7: "emoji", 8: "location", 9: "card"}.get(ct, "other"), "[消息]")
            sender = namer.sender(sid, conv["user"])
            row = {"source": "wecom", "accountId": me, "convId": conv["user"], "convName": conv["name"] or conv["user"],
                   "msgId": msg_id, "timestamp": ts, "senderName": _label(sender, 256) or "—",
                   "isSelf": str(sid) == me, "type": "text", "text": text}
            if voice_text and not text.strip():
                row["voiceTranscript"] = _label(voice_text, 65536)
            fo.write(json_dumps(row) + "\n")
            written += 1
    return written, skipped


def json_dumps(obj):
    import json
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
