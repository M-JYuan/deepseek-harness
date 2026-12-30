#!/usr/bin/env python3
"""
企业微信聊天记录导出器：读取解密后的库，按会话导出 HTML/TXT/CSV/JSONL，并挂载本地媒体。
用法:
  wxwork_export.py [--plain ~/.cache/wxwork-plain] [--account <id>]
                   [--out ~/企业微信聊天导出] [--data-root DIR]
"""
from __future__ import annotations

import argparse
import csv
import datetime
import hashlib
import html
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pb  # noqa: E402

TYPE_TEXT = {0, 2, 132, 1011, 1001, 1055, 1052, 1017, 1051, 1022, 80, 570}
TYPE_LABEL = {
    4: "名片",
    13: "链接",
    14: "图片",
    123: "图片",
    104: "动画表情",
    29: "表情",
    15: "文件",
    101: "文件",
    20: "文件",
    8: "文件",
    102: "文件",
    16: "语音",
    22: "视频",
    23: "视频",
    31: "资讯",
    38: "系统通知",
    561: "打卡",
    503: "会议",
    580: "会议",
    579: "会议",
    516: "日程",
    6: "位置",
    78: "小程序",
    26: "红包/转账",
    40: "提示",
    10: "邮件",
    573: "模板消息",
    80: "应用消息",
    570: "笔记",
    1002: "邀请入群",
    1051: "加入群聊",
    1023: "离开",
}
VOICE_TYPES = {16}
IMAGE_TYPES = {14, 123, 104, 29}
VIDEO_TYPES = {22, 23}
FILE_TYPES = {15, 101, 20, 8, 102}
MEDIA_TYPES = IMAGE_TYPES | VIDEO_TYPES | FILE_TYPES | VOICE_TYPES
SYSTEM_SENDERS = {"10004": "系统", "10024": "系统", "10093": "系统"}

SILK_DECODERS = [
    Path.home() / "Projects" / "wechat-export" / "bin" / "silk-decoder",
    Path(__file__).resolve().parent.parent / "wechat-export" / "bin" / "silk-decoder",
]
FFMPEG_CANDIDATES = [
    Path.home() / ".local" / "bin" / "ffmpeg",
    Path("/usr/bin/ffmpeg"),
]


def mkdir_private(path: Path):
    path.mkdir(parents=True, exist_ok=True)
    try:
        path.chmod(0o700)
    except OSError:
        pass


def write_text_private(path: Path, text: str, encoding="utf-8"):
    path.write_text(text, encoding=encoding)
    try:
        path.chmod(0o600)
    except OSError:
        pass


def clean_text(s: str) -> str:
    return pb.strip_invisible(s).strip()


def try_plain_utf8(content) -> str | None:
    if content is None:
        return None
    if isinstance(content, str):
        return content
    if not isinstance(content, (bytes, bytearray)):
        return None
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        return None


def strings_of(content):
    """提取可读字符串：protobuf（含不可见空白）优先，整段 UTF-8 兜底。"""
    if content is None:
        return []
    if isinstance(content, str):
        s = clean_text(content)
        return [s] if s else []
    out = []
    try:
        out = [clean_text(s) for s in pb.strings(pb.parse(content)) if clean_text(s)]
    except Exception:  # noqa: BLE001
        out = []
    if out:
        return out
    plain = try_plain_utf8(content)
    if plain is not None:
        s = clean_text(plain)
        if s and all(ch.isprintable() or ch in "\n\r\t" for ch in s):
            return [s]
    return []


def pick_name(ss):
    return next(
        (
            x
            for x in ss
            if not x.startswith("http")
            and not x.startswith("*")
            and len(x) < 200
            and re.search(r"\.[A-Za-z0-9]{2,5}$|[\u4e00-\u9fff]", x)
        ),
        ss[0] if ss else "",
    )


def pick_title(ss):
    """优先选含中文、非 URL、非纯数字的标题。"""
    ranked = []
    for x in ss:
        if not x or x.startswith("http") or x.startswith("{"):
            continue
        if re.fullmatch(r"[0-9A-Za-z_.:-]{16,}", x):
            continue
        score = (1 if re.search(r"[\u4e00-\u9fff]", x) else 0, len(x))
        ranked.append((score, x))
    if ranked:
        ranked.sort(reverse=True)
        return ranked[0][1]
    return ss[0] if ss else ""


def default_data_roots():
    home = Path.home()
    return [
        p
        for p in (
            home / "文档" / "WXWork",
            home / "文件" / "WXWork",
            home / "Documents" / "WXWork",
        )
        if p.is_dir()
    ]


def account_roots(account, data_root=None):
    """返回该账号在各数据根下的目录列表（新→旧）。"""
    roots = [Path(data_root)] if data_root else default_data_roots()
    found = []
    for root in roots:
        p = root / account
        if (p / "Data" / "message.db").exists() or (p / "Cache").is_dir():
            found.append(p)
    found.sort(
        key=lambda p: (
            (p / "Data" / "message.db").stat().st_mtime
            if (p / "Data" / "message.db").exists()
            else 0
        ),
        reverse=True,
    )
    return found


def account_data_root(account, data_root=None):
    roots = account_roots(account, data_root)
    return roots[0] if roots else None


def wine_cache_path(file_name: str, account_root: Path) -> Path | None:
    """把 CacheMapping.file_name（Wine 绝对路径或相对路径）解析到 Linux 路径。"""
    if not file_name:
        return None
    norm = file_name.replace("/", "\\")
    if "\\Cache\\" in norm:
        rel = norm.split("\\Cache\\", 1)[1].replace("\\", "/")
        cand = account_root / "Cache" / rel
        if cand.is_file():
            return cand
    rel = file_name.replace("\\", "/")
    for sub in ("Image", "File", "Video", "Voice", "Zip"):
        cand = account_root / "Cache" / sub / rel
        if cand.is_file():
            return cand
    cand = account_root / "Cache" / rel
    if cand.is_file():
        return cand
    base = Path(rel).name
    for sub in ("Image", "File", "Video", "Voice", "Zip"):
        d = account_root / "Cache" / sub
        if not d.is_dir():
            continue
        for p in d.rglob(base):
            if p.is_file():
                return p
    return None


def file_md5(path: Path) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def link_or_copy(src: Path, dst: Path):
    mkdir_private(dst.parent)
    if dst.exists():
        return dst
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)
    try:
        dst.chmod(0o600)
    except OSError:
        pass
    return dst


def find_silk_decoder():
    for p in SILK_DECODERS:
        if p.is_file() and os.access(p, os.X_OK):
            return p
    return None


def find_ffmpeg():
    for p in FFMPEG_CANDIDATES:
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return shutil.which("ffmpeg")


def decode_silk(silk_path: Path, mp3_path: Path, decoder: Path | None):
    if mp3_path.exists():
        return True
    if decoder is None:
        return False
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return False
    work = silk_path.parent
    raw = silk_path.read_bytes()
    if raw[:1] == b"\x02":
        raw = raw[1:]
    # kn007 silk-decoder 需要 #!SILK_V3 头
    if not raw.startswith(b"#!SILK_V3"):
        if raw.startswith(b"SILK_V3") or b"#!SILK" in raw[:16]:
            pass
        elif b"SILK" in raw[:10]:
            raw = b"#!" + raw if raw.startswith(b"SILK") else raw
    tmp_silk = work / (silk_path.stem + "._tmp.silk")
    tmp_pcm = work / (silk_path.stem + "._tmp.pcm")
    try:
        tmp_silk.write_bytes(raw)
        r = subprocess.run(
            [str(decoder), tmp_silk.name, tmp_pcm.name],
            cwd=work,
            capture_output=True,
            timeout=60,
        )
        if r.returncode != 0 or not tmp_pcm.exists() or tmp_pcm.stat().st_size == 0:
            return False
        r2 = subprocess.run(
            [
                ffmpeg,
                "-y",
                "-f",
                "s16le",
                "-ar",
                "24000",
                "-ac",
                "1",
                "-i",
                str(tmp_pcm),
                str(mp3_path),
            ],
            capture_output=True,
            timeout=60,
        )
        if r2.returncode != 0 or not mp3_path.exists():
            return False
        try:
            mp3_path.chmod(0o600)
        except OSError:
            pass
        return True
    except Exception:  # noqa: BLE001
        return False
    finally:
        for p in (tmp_silk, tmp_pcm):
            try:
                p.unlink()
            except OSError:
                pass


class MediaStore:
    def __init__(self, account_roots_list: list[Path], out: Path):
        self.media_dir = out / "media"
        self.by_mid: dict[int, list[tuple[str, str]]] = {}
        self.md5_index: dict[str, list[Path]] = {}
        self.name_index: dict[str, list[Path]] = {}
        self.decoder = find_silk_decoder()
        self.linked = 0
        self.missing = 0
        self.voice_decoded = 0
        self.md5_verified = 0
        self.md5_mismatch = 0
        for root in account_roots_list:
            self._load_cachemapping(root)
            self._index_cache_names(root)

    def _load_cachemapping(self, account_root: Path):
        cm = account_root / "CacheMapping"
        if not cm.is_dir():
            return
        for dbp in cm.glob("*.db"):
            try:
                con = sqlite3.connect(f"file:{dbp}?mode=ro", uri=True)
            except sqlite3.Error:
                continue
            try:
                for file_name, file_md5_val in con.execute(
                    "select file_name, file_md5 from mapping "
                    "where file_md5 is not null and file_md5 != '' "
                    "and file_name is not null and file_name != ''"
                ):
                    path = wine_cache_path(file_name, account_root)
                    if path and path.is_file():
                        self.md5_index.setdefault(file_md5_val.lower(), []).append(path)
            except sqlite3.Error:
                pass
            finally:
                con.close()

    def _index_cache_names(self, account_root: Path):
        cache = account_root / "Cache"
        if not cache.is_dir():
            return
        for sub in ("Image", "File", "Video", "Voice", "Zip"):
            d = cache / sub
            if not d.is_dir():
                continue
            for p in d.rglob("*"):
                if p.is_file():
                    self.name_index.setdefault(p.name.lower(), []).append(p)

    def load_file_db(self, file_db: Path):
        if not file_db.exists():
            return
        con = sqlite3.connect(f"file:{file_db}?mode=ro", uri=True)
        try:
            for mid, name, md5 in con.execute(
                "select message_id, name, md5 from file_table4 "
                "where message_id is not null"
            ):
                self.by_mid.setdefault(mid, []).append((name or "", (md5 or "").lower()))
        except sqlite3.Error:
            pass
        finally:
            con.close()

    def _verify_md5(self, path: Path, expect: str) -> bool:
        if not expect:
            return False
        try:
            ok = file_md5(path).lower() == expect.lower()
        except OSError:
            return False
        if ok:
            self.md5_verified += 1
        else:
            self.md5_mismatch += 1
        return ok

    def resolve_by_md5(self, md5: str) -> Path | None:
        if not md5:
            return None
        for path in self.md5_index.get(md5.lower(), []):
            if self._verify_md5(path, md5):
                return path
        return None

    def resolve_by_name(self, name: str, expect_md5: str = "") -> Path | None:
        if not name:
            return None
        base = Path(name.replace("\\", "/")).name.lower()
        for path in self.name_index.get(base, []):
            if expect_md5:
                if self._verify_md5(path, expect_md5):
                    return path
            else:
                return path
        return None

    def attach(self, mid, content_type, content_strings):
        """返回 (rel_path_or_None, label_name, kind)。仅挂载 md5 校验通过的文件。"""
        entries = self.by_mid.get(mid, [])
        src = None
        chosen = ""
        chosen_md5 = ""

        # 1) message_id -> file_table4.md5 -> CacheMapping
        for name, md5 in entries:
            if md5:
                hit = self.resolve_by_md5(md5)
                if hit:
                    src, chosen, chosen_md5 = hit, Path(name).name if name else hit.name, md5
                    break
        # 2) file_table4 文件名 + md5 校验
        if not src:
            for name, md5 in entries:
                if not name:
                    continue
                hit = self.resolve_by_name(name, expect_md5=md5)
                if hit:
                    src, chosen, chosen_md5 = hit, Path(name).name, md5
                    break
        # 3) 内容字符串里的文件名；有 md5 时必须校验
        if not src:
            expect = entries[0][1] if entries else ""
            for s in content_strings:
                if re.search(r"\.[A-Za-z0-9]{2,5}$", s) or "/" in s or "\\" in s:
                    hit = self.resolve_by_name(s, expect_md5=expect)
                    if hit:
                        src, chosen, chosen_md5 = hit, Path(s.replace("\\", "/")).name, expect
                        break

        if not src:
            self.missing += 1
            return None, pick_name(content_strings) or chosen, None

        kind = "file"
        if content_type in VOICE_TYPES or "Voice" in src.parts:
            kind = "voice"
        elif content_type in IMAGE_TYPES or src.suffix.lower() in {
            ".jpg",
            ".jpeg",
            ".png",
            ".gif",
            ".bmp",
            ".webp",
        }:
            kind = "image"
        elif content_type in VIDEO_TYPES or src.suffix.lower() in {".mp4", ".mov", ".avi"}:
            kind = "video"

        # 语音文件常无扩展名
        out_name = src.name
        if kind == "voice" and not src.suffix:
            out_name = f"{src.name}.silk"

        rel_dir = Path("media") / kind
        dst = self.media_dir / kind / out_name
        link_or_copy(src, dst)
        rel = str(rel_dir / out_name)
        if kind == "voice":
            mp3 = dst.with_suffix(".mp3")
            if decode_silk(dst, mp3, self.decoder):
                rel = str(rel_dir / mp3.name)
                self.voice_decoded += 1
        self.linked += 1
        return rel, chosen or out_name, kind


def load_users(user_db: Path):
    users = {}
    if not user_db.exists():
        return users
    cu = sqlite3.connect(f"file:{user_db}?mode=ro", uri=True)
    try:
        for r in cu.execute("select id, name from user_table"):
            if r[1]:
                users[str(r[0])] = r[1]
        for sql in (
            "select user_id, coalesce(nullif(remarks,''), nullif(real_remarks,'')) from external_user_relation_v3",
            "select wxid, name from wechat_contactV1",
            "select robotid, name from room_robot",
        ):
            try:
                for r in cu.execute(sql):
                    if r[1]:
                        users.setdefault(str(r[0]), r[1])
            except sqlite3.Error:
                pass
    finally:
        cu.close()
    return users


def load_apps(company_db: Path):
    """返回 {id_str: name}，同时按 app_id 与 business_id 建索引。"""
    apps = {}
    if not company_db.exists():
        return apps
    c = sqlite3.connect(f"file:{company_db}?mode=ro", uri=True)
    try:
        for app_id, business_id, blob in c.execute(
            "select app_id, business_id, pb_content from application_info"
        ):
            name = None
            if blob:
                try:
                    ss = pb.strings(pb.parse(blob))
                    name = next(
                        (
                            s
                            for s in ss
                            if s
                            and not s.startswith("http")
                            and len(s) < 40
                            and re.search(r"[\u4e00-\u9fffA-Za-z]", s)
                            and s
                            not in (
                                "system",
                                "腾讯科技股份有限公司",
                                "企微内部管理",
                                "公司内部应用",
                            )
                        ),
                        None,
                    )
                except Exception:  # noqa: BLE001
                    name = None
            label = name or (f"应用{business_id or app_id}")
            if business_id:
                apps.setdefault(str(business_id), label)
            if app_id:
                apps.setdefault(str(app_id), label)
    except sqlite3.Error:
        pass
    finally:
        c.close()
    return apps


def load_convs(session_db: Path):
    convs = {}
    nicks = {}
    type_blobs = {}
    members: dict[str, list[str]] = {}
    if not session_db.exists():
        return convs, nicks, type_blobs, members
    cs = sqlite3.connect(f"file:{session_db}?mode=ro", uri=True)
    # 避免 blob 列 UTF-8 解码失败
    cs.text_factory = lambda b: b.decode("utf-8", errors="ignore") if isinstance(b, bytes) else b
    try:
        for cid, name in cs.execute("select id, name from conversation_table"):
            if name:
                convs[cid] = name
        try:
            for cid, blob in cs.execute("select id, type_content from conversation_table"):
                if blob:
                    if isinstance(blob, str):
                        blob = blob.encode("latin1", errors="ignore")
                    type_blobs[cid] = blob
        except sqlite3.Error:
            pass
        try:
            for cid, uid, nick in cs.execute(
                "select conversation_id, user_id, nick_name from conversation_user_table"
            ):
                if nick:
                    nicks[str(uid)] = nick
                members.setdefault(cid, []).append(str(uid))
        except sqlite3.Error:
            pass
    finally:
        cs.close()
    return convs, nicks, type_blobs, members


def doc_title_from_blob(blob) -> str:
    if not blob:
        return ""
    try:
        node = pb.parse(blob if isinstance(blob, (bytes, bytearray)) else bytes(blob))
        titles = [clean_text(s) for s in pb.field_strings(node, 5) if clean_text(s)]
        # 过滤掉纯数字小数等无意义标题时仍可用
        for t in titles:
            if t and not t.startswith("http"):
                return t
    except Exception:  # noqa: BLE001
        pass
    return ""


def meeting_title_from_content(content) -> str:
    if not content or not isinstance(content, (bytes, bytearray)):
        return ""
    try:
        node = pb.parse(content)
        titles = [clean_text(s) for s in pb.field_strings(node, 8) if clean_text(s)]
        for t in titles:
            if t and not t.startswith("http") and re.search(r"[\u4e00-\u9fffA-Za-z]", t):
                return t
        # 516 日程等：field 5 / 4
        for fno in (5, 4):
            for t in (clean_text(s) for s in pb.field_strings(node, fno)):
                if t and re.search(r"[\u4e00-\u9fff]", t):
                    return t
    except Exception:  # noqa: BLE001
        pass
    return ""


def load_voice_transcripts(message_db: Path) -> dict[int, str]:
    """msg_voice2text.message_id 实际对应 message_table.server_id。"""
    out = {}
    if not message_db.exists():
        return out
    con = sqlite3.connect(f"file:{message_db}?mode=ro", uri=True)
    try:
        for mid, text in con.execute(
            "select message_id, text from msg_voice2text where text is not null and text != ''"
        ):
            out[int(mid)] = text
    except sqlite3.Error:
        pass
    finally:
        con.close()
    return out


def format_invite(ids: list[str], users: dict, inviter: str = "") -> str:
    names = [users.get(i, f"用户{i}") for i in ids if i]
    who = users.get(str(inviter), "") if inviter else ""
    if who and names:
        return f"[邀请入群] {who} 邀请 {('、'.join(names[:12]))}" + (" 等" if len(names) > 12 else "")
    if names:
        return f"[邀请入群] {('、'.join(names[:12]))}" + (" 等" if len(names) > 12 else "")
    return "[邀请入群]"


def format_join(content, users: dict, sender_id) -> str:
    try:
        node = pb.parse(content)
        vals = pb.field_varints(node)
    except Exception:  # noqa: BLE001
        return "[加入群聊]"
    joiners = [str(v) for f, v in vals if f == 3]
    inviter = next((str(v) for f, v in vals if f == 2), str(sender_id))
    names = [users.get(j, f"用户{j}") for j in joiners]
    inv = users.get(inviter, f"用户{inviter}")
    if names:
        return f"[加入群聊] {inv} 邀请 {('、'.join(names))} 加入"
    return f"[加入群聊] {inv}"


def format_leave(content, users: dict, sender_id) -> str:
    try:
        node = pb.parse(content)
        vals = pb.field_varints(node)
        uid = str(vals[0][1]) if vals else str(sender_id)
    except Exception:  # noqa: BLE001
        uid = str(sender_id)
    return f"[离开] {users.get(uid, f'用户{uid}')}"


def render_body(
    content_type,
    content,
    users,
    media_rel=None,
    media_name="",
    media_kind=None,
    voice_text="",
    sender_id="",
    as_html=True,
):
    ss = strings_of(content)
    label = TYPE_LABEL.get(content_type, "消息")

    if content_type == 1002:
        ids = []
        plain = try_plain_utf8(content)
        if plain:
            ids = [x for x in plain.split(";") if x.strip()]
        text = format_invite(ids, users, inviter=str(sender_id))
        return f'<span class="sys">{html.escape(text)}</span>' if as_html else text

    if content_type == 1051 and isinstance(content, (bytes, bytearray)):
        text = format_join(content, users, sender_id)
        return f'<span class="sys">{html.escape(text)}</span>' if as_html else text

    if content_type == 1023 and isinstance(content, (bytes, bytearray)):
        text = format_leave(content, users, sender_id)
        return f'<span class="sys">{html.escape(text)}</span>' if as_html else text

    if content_type == 1011:
        if ss:
            text = ss[0]
            return html.escape(text) if as_html else text
        plain = try_plain_utf8(content)
        if plain and clean_text(plain):
            text = clean_text(plain)
            return html.escape(text) if as_html else text
        # 原文已不在本地：撤回
        text = "该消息已被撤回"
        return f'<span class="sys">{text}</span>' if as_html else text

    # 纯 UTF-8 系统文案
    if content_type in {1001, 1052, 1055, 1017}:
        plain = (ss[0] if ss else None) or clean_text(try_plain_utf8(content) or "")
        if plain:
            if content_type == 1001:
                text = f"[群名] {plain}"
            elif content_type == 1052:
                text = f"{users.get(str(sender_id), '')} {plain}".strip() or plain
            elif content_type == 1055:
                text = f"{users.get(str(sender_id), '')} {plain}".strip() or plain
            else:
                text = plain
            return f'<span class="sys">{html.escape(text)}</span>' if as_html else text

    if media_rel:
        name = media_name or pick_name(ss) or Path(media_rel).name
        extra = f" {voice_text}" if voice_text and media_kind == "voice" else ""
        if as_html:
            esc = html.escape(media_rel)
            title = html.escape(name)
            vt = html.escape(voice_text) if voice_text else ""
            if media_kind == "image":
                return (
                    f'<div class="media"><img src="{esc}" alt="{title}" loading="lazy">'
                    f'<div class="file">[图片] {title}</div></div>'
                )
            if media_kind == "video":
                return (
                    f'<div class="media"><video controls src="{esc}"></video>'
                    f'<div class="file">[视频] {title}</div></div>'
                )
            if media_kind == "voice":
                transcript = f'<div class="sys">转写：{vt}</div>' if vt else ""
                return (
                    f'<div class="media"><audio controls src="{esc}"></audio>'
                    f'<div class="file">[语音] {title}</div>{transcript}</div>'
                )
            return f'<span class="file">[文件] <a href="{esc}">{title}</a></span>'
        if media_kind == "voice" and voice_text:
            return f"[语音] {name} ({media_rel}) 转写：{voice_text}"
        return f"[{label}] {name} ({media_rel}){extra}"

    # 无媒体的语音：至少展示转写
    if content_type in VOICE_TYPES:
        text = f"[语音] {voice_text}" if voice_text else "[语音]"
        return f'<span class="sys">{html.escape(text)}</span>' if as_html else text

    if content_type == 102:
        name = pick_name(ss) or "文件"
        text = f"[文件] {name}"
        return f'<span class="file">{html.escape(text)}</span>' if as_html else text

    if content_type == 80:
        text = ss[0] if ss else "[应用消息]"
        return html.escape(text) if as_html else text

    if content_type == 570:
        # 富文本笔记：拼接可读片段，不在日志中打印正文
        parts = [
            s
            for s in ss
            if s
            and not s.startswith("{")
            and len(s) < 500
            and not all(ord(ch) < 32 for ch in s)
        ]
        # 去重保序
        seen = set()
        ordered = []
        for p in parts:
            if p in seen:
                continue
            seen.add(p)
            ordered.append(p)
        text = "\n".join(ordered[:8]) if ordered else "[笔记]"
        if as_html:
            return html.escape(text).replace("\n", "<br>")
        return text

    if content_type in {579, 516, 503, 580}:
        title = meeting_title_from_content(content) or pick_title(ss)
        lab = TYPE_LABEL.get(content_type, "会议")
        text = f"[{lab}] {title}" if title else f"[{lab}]"
        return f'<span class="sys">{html.escape(text)}</span>' if as_html else text

    if content_type in TYPE_TEXT or content_type in {0, 2, 132}:
        if ss:
            return html.escape(ss[0]) if as_html else ss[0]
        return ""

    if not ss:
        text = f"[{label}]"
        return f'<span class="sys">{text}</span>' if as_html else text

    if label == "链接":
        title = next((x for x in ss if not x.startswith("http")), "")
        url = next((x for x in ss if x.startswith("http")), "")
        if as_html:
            return (
                f'<span class="file">[链接] {html.escape(title)}</span>'
                + (
                    f' <a href="{html.escape(url)}" target="_blank">{html.escape(url[:80])}</a>'
                    if url
                    else ""
                )
            )
        return f"[链接] {title} {url}".strip()

    if label in ("图片", "文件", "视频", "动画表情", "表情", "邮件", "资讯", "名片"):
        name = pick_name(ss)
        if as_html:
            return f'<span class="file">[{label}] {html.escape(name[:120])}</span>'
        return f"[{label}] {name[:120]}"

    if label == "会议":
        text = next((x for x in ss if "通话" in x or "会议" in x or len(x) > 4), ss[0])
        if as_html:
            return f'<span class="sys">[会议] {html.escape(text[:300])}</span>'
        return f"[会议] {text[:300]}"

    text = next(
        (x for x in ss if len(x) > 1 and not x.startswith("{") and not x.startswith("http")),
        ss[0],
    )
    if as_html:
        return f'<span class="sys">[{label}] {html.escape(text[:300])}</span>'
    return f"[{label}] {text[:300]}"


def export_account(plain_data: Path, account: str, out: Path, data_root: str | None, only: set | None = None):
    message_db = plain_data / "message.db"
    if not message_db.exists():
        print(f"[{account}] 缺少明文 message.db，跳过")
        return None

    me = account
    users = load_users(plain_data / "user.db")
    apps = load_apps(plain_data / "company.db")
    convs, nicks, type_blobs, members = load_convs(plain_data / "session.db")
    for uid, nick in nicks.items():
        users.setdefault(uid, nick)
    for aid, aname in apps.items():
        users.setdefault(aid, aname)
    for cid, cname in convs.items():
        if cid.startswith("O:"):
            users.setdefault(cid[2:], cname)

    # 文档 / 会议标题
    doc_titles = {}
    for cid, blob in type_blobs.items():
        if cid.startswith("M:"):
            t = doc_title_from_blob(blob)
            if t:
                doc_titles[cid] = t
                doc_titles[cid[2:]] = t

    roots = account_roots(account, data_root)
    media = MediaStore(roots, out)
    media.load_file_db(plain_data / "file.db")
    voice_map = load_voice_transcripts(message_db)

    con = sqlite3.connect(f"file:{message_db}?mode=ro", uri=True)
    try:
        rows = con.execute(
            "select conversation_id, message_id, server_id, sender_id, content_type, send_time, content "
            "from message_table order by send_time, message_id"
        ).fetchall()
    finally:
        con.close()

    by_conv: dict[str, list] = {}
    meeting_titles: dict[str, str] = {}
    for cid, mid, server_id, sid, ct, ts, content in rows:
        by_conv.setdefault(cid, []).append((mid, server_id, sid, ct, ts, content))
        if cid.startswith("T:") and cid not in meeting_titles:
            t = meeting_title_from_content(content)
            if t:
                meeting_titles[cid] = t
                meeting_titles[cid[2:]] = t
        # 会议/文档 id 作为发送者时也能解析
        if ct in {516, 579, 580, 503}:
            t = meeting_title_from_content(content)
            if t:
                meeting_titles.setdefault(str(sid), t)

    def conv_name(cid):
        if cid in convs and convs[cid]:
            return convs[cid]
        if cid.startswith("M:") and cid in doc_titles:
            return doc_titles[cid]
        if cid.startswith("T:") and cid in meeting_titles:
            return meeting_titles[cid]
        if cid.startswith("S:"):
            parts = cid[2:].split("_")
            other = next((p for p in parts if p != me), parts[0] if parts else "")
            return users.get(other) or users.get(str(other)) or f"单聊_{other or cid}"
        if cid.startswith("R:"):
            uids = members.get(cid) or []
            names = []
            for u in uids:
                n = users.get(u)
                if n and n not in names:
                    names.append(n)
                if len(names) >= 4:
                    break
            if names:
                suffix = "、".join(names) + ("等" if len(uids) > len(names) else "")
                return f"群聊({suffix})"
            return f"群_{cid[2:]}"
        if cid.startswith("O:"):
            return users.get(cid[2:], f"应用_{cid[2:]}")
        if cid.startswith("Y:"):
            yid = cid[2:]
            return (
                users.get(yid)
                or apps.get(yid)
                or SYSTEM_SENDERS.get(yid)
                or f"应用_{yid}"
            )
        if cid.startswith("M:"):
            return f"文档_{cid[2:]}"
        if cid.startswith("T:"):
            return f"会议_{cid[2:]}"
        return {"MAIL": "邮件"}.get(cid, f"会话_{cid}")

    def sender_name(vid, cid=""):
        s = str(vid)
        if s == me:
            return "我"
        if s in SYSTEM_SENDERS:
            return SYSTEM_SENDERS[s]
        if s in users:
            return users[s]
        if s in apps:
            return apps[s]
        if s in meeting_titles:
            return meeting_titles[s]
        if s in doc_titles:
            return doc_titles[s]
        # 会话自身是会议/文档时，用会话标题
        if cid.startswith("T:") and cid in meeting_titles:
            return meeting_titles[cid]
        if cid.startswith("M:") and cid in doc_titles:
            return doc_titles[cid]
        return f"用户{s}"

    index_rows = []
    csv_rows = [("会话ID", "会话", "类型", "时间", "发送者", "发送者ID", "消息类型", "内容", "媒体")]
    jsonl_all = []
    failed_convs = 0
    empty_texts = 0
    bracket_msg = 0

    for cid, msgs in by_conv.items():
        if only is not None and cid not in only:
            continue
        try:
            name = conv_name(cid)
            safe = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name)[:40]
            fn = f"{safe}__{re.sub(r'[^0-9A-Za-z_@.-]', '_', cid)}.html"
            kind = (
                "群聊"
                if cid.startswith("R:")
                else (
                    "单聊"
                    if cid.startswith("S:")
                    else (
                        "应用"
                        if cid.startswith("O:")
                        else (
                            "文档"
                            if cid.startswith("M:")
                            else ("会议" if cid.startswith("T:") else "其他")
                        )
                    )
                )
            )
            parts = []
            txt_lines = [
                f"{name}（{kind}）  id={cid}  {len(msgs)} 条  "
                f"{datetime.datetime.fromtimestamp(msgs[0][4]):%Y-%m-%d} ~ "
                f"{datetime.datetime.fromtimestamp(msgs[-1][4]):%Y-%m-%d}",
                "",
            ]
            last_day = None
            senders = set()
            mine_n = 0
            for mid, server_id, sid, ct, ts, content in msgs:
                t = datetime.datetime.fromtimestamp(ts)
                if t.date() != last_day:
                    last_day = t.date()
                    parts.append(f'<div class="day">{t.strftime("%Y-%m-%d %A")}</div>')
                    txt_lines.append(f"===== {t:%Y-%m-%d %A} =====")
                ss = strings_of(content)
                media_rel = media_name = media_kind = None
                if ct in MEDIA_TYPES:
                    media_rel, media_name, media_kind = media.attach(mid, ct, ss)
                voice_text = ""
                if ct in VOICE_TYPES and server_id is not None:
                    voice_text = voice_map.get(int(server_id), "") or voice_map.get(server_id, "")
                body_html = render_body(
                    ct,
                    content,
                    users,
                    media_rel,
                    media_name,
                    media_kind,
                    voice_text,
                    sid,
                    as_html=True,
                )
                body_txt = render_body(
                    ct,
                    content,
                    users,
                    media_rel,
                    media_name,
                    media_kind,
                    voice_text,
                    sid,
                    as_html=False,
                )
                if not (body_txt or "").strip():
                    empty_texts += 1
                if body_txt.strip() == "[消息]" or "[消息]" in body_txt:
                    bracket_msg += 1
                who = sender_name(sid, cid)
                senders.add(who)
                mine = str(sid) == me
                if mine:
                    mine_n += 1
                parts.append(
                    f'<div class="msg {"me" if mine else ""}"><div class="meta">'
                    f'<span class="who">{html.escape(who)}</span> '
                    f'<span class="t">{t.strftime("%H:%M:%S")}</span></div>'
                    f'<div class="body">{body_html}</div></div>'
                )
                txt_lines.append(
                    f"[{t:%H:%M:%S}] {who}: {body_txt.replace(chr(10), chr(10) + '      ')}"
                )
                csv_rows.append(
                    (
                        cid,
                        name,
                        kind,
                        t.strftime("%Y-%m-%d %H:%M:%S"),
                        who,
                        sid,
                        ct,
                        body_txt.replace("\n", " "),
                        media_rel or "",
                    )
                )
                jsonl_all.append(
                    {
                        "conv_id": cid,
                        "conv": name,
                        "kind": kind,
                        "time": t.strftime("%Y-%m-%d %H:%M:%S"),
                        "ts": ts,
                        "sender": who,
                        "sender_id": sid,
                        "type": ct,
                        "text": body_txt,
                        "media": media_rel,
                    }
                )

            total = len(msgs)
            doc = f"""<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>{html.escape(name)}</title>
<style>body{{font-family:-apple-system,"Noto Sans CJK SC",sans-serif;max-width:860px;margin:0 auto;padding:1rem;color:#222;background:#f7f7f7}}
.day{{text-align:center;color:#888;margin:1rem 0 .4rem;font-size:.85em}} .msg{{margin:.35rem 0;padding:.5rem .8rem;background:#fff;border-radius:8px;max-width:80%}}
.msg.me{{margin-left:auto;background:#d7e9ff}} .meta{{font-size:.78em;color:#777;margin-bottom:.15rem}} .who{{color:#3a6ea5;font-weight:600}}
.sys{{color:#8a6d3b}} .file{{color:#2a7a4b}} h1{{font-size:1.2em}} .info{{color:#777;font-size:.85em}}
.media img,.media video{{max-width:100%;border-radius:6px;display:block;margin:.25rem 0}} audio{{width:100%}}</style></head><body>
<h1>{html.escape(name)}</h1><div class="info">{kind} · id={html.escape(cid)} · {total} 条 · 我发出 {mine_n} 条 · {datetime.datetime.fromtimestamp(msgs[0][4]).strftime("%Y-%m-%d")} ~ {datetime.datetime.fromtimestamp(msgs[-1][4]).strftime("%Y-%m-%d")} · {len(senders)} 位参与者</div>
{''.join(parts)}</body></html>"""
            write_text_private(out / fn, doc)
            write_text_private(out / (fn[:-5] + ".txt"), "\n".join(txt_lines) + "\n")
            index_rows.append((total, name, kind, fn, mine_n, cid))
        except Exception as e:  # noqa: BLE001
            failed_convs += 1
            # 不打印消息正文（可能含登录信息）
            print(f"[{account}] 会话导出失败 {cid}: {type(e).__name__}: {e}")

    index_rows.sort(key=lambda r: -r[0])
    rows_html = "".join(
        f'<tr><td><a href="{html.escape(r[3])}">{html.escape(r[1])}</a></td>'
        f'<td>{r[2]}</td><td class="n">{r[0]}</td><td class="n">{r[4]}</td>'
        f'<td><code>{html.escape(r[5])}</code></td></tr>'
        for r in index_rows
    )
    write_text_private(
        out / "index.html",
        f"""<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>企业微信聊天导出 · 索引</title>
<style>body{{font-family:-apple-system,"Noto Sans CJK SC",sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#222}}
table{{border-collapse:collapse;width:100%}}th,td{{padding:.35rem .6rem;border-bottom:1px solid #eee;text-align:left}}
th{{background:#f6f6f6;position:sticky;top:0}}.n{{text-align:right}}h1{{font-size:1.3rem}}p{{color:#666}}code{{font-size:.8em}}</style></head>
<body><h1>企业微信聊天导出（{html.escape(account)}）</h1>
<p>更新于 {datetime.datetime.now():%Y-%m-%d %H:%M} · {len(index_rows)} 个会话 · {sum(r[0] for r in index_rows)} 条消息 ·
媒体已关联 {media.linked}（md5校验 {media.md5_verified}），缺失 {media.missing}，语音转 mp3 {media.voice_decoded}</p>
<table><tr><th>会话</th><th>类型</th><th class="n">消息数</th><th class="n">我发出</th><th>会话ID</th></tr>{rows_html}</table></body></html>""",
    )

    with open(out / "全部消息.csv", "w", encoding="utf-8-sig", newline="") as f:
        csv.writer(f).writerows(csv_rows)
    try:
        (out / "全部消息.csv").chmod(0o600)
    except OSError:
        pass
    with open(out / "全部消息.jsonl", "w", encoding="utf-8") as f:
        for r in jsonl_all:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    try:
        (out / "全部消息.jsonl").chmod(0o600)
    except OSError:
        pass

    unnamed = sum(
        1
        for r in index_rows
        if r[1].startswith("会话_")
        or r[1].startswith("群_")
        or r[1].startswith("文档_")
        or r[1].startswith("会议_")
    )
    unresolved_senders = sum(1 for r in jsonl_all if str(r["sender"]).startswith("用户"))

    print(
        f"[{account}] 导出 {len(index_rows)} 个会话、{sum(r[0] for r in index_rows)} 条消息 → {out}"
        f"（媒体 {media.linked} 关联/md5 {media.md5_verified}，缺失 {media.missing}，"
        f"语音mp3 {media.voice_decoded}；空正文 {empty_texts}；[消息] {bracket_msg}；"
        f"未解析发送者 {unresolved_senders}；未命名会话 {unnamed}；会话失败 {failed_convs}）"
    )
    return {
        "account": account,
        "conversations": len(index_rows),
        "messages": sum(r[0] for r in index_rows),
        "media_linked": media.linked,
        "media_missing": media.missing,
        "media_md5_verified": media.md5_verified,
        "voice_decoded": media.voice_decoded,
        "empty_texts": empty_texts,
        "bracket_msg": bracket_msg,
        "unresolved_senders": unresolved_senders,
        "unnamed_sessions": unnamed,
        "failed_convs": failed_convs,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--plain", default=str(Path.home() / ".cache" / "wxwork-plain"))
    ap.add_argument("--account")
    ap.add_argument("--out", default=str(Path.home() / "企业微信聊天导出"))
    ap.add_argument("--data-root", help="WXWork 数据根，用于定位 Cache 媒体")
    a = ap.parse_args()

    root = Path(a.plain)
    if a.account:
        accounts = [a.account]
    else:
        accounts = sorted({p.parent.parent.name for p in root.glob("*/Data/message.db")})
    if not accounts:
        print(f"在 {root} 未找到已解密账号（*/Data/message.db）")
        return 1

    out = Path(a.out)
    mkdir_private(out)

    results = []
    for acc in accounts:
        try:
            r = export_account(root / acc / "Data", acc, out, a.data_root)
            if r:
                results.append(r)
        except Exception as e:  # noqa: BLE001
            print(f"[{acc}] 导出失败: {type(e).__name__}: {e}")

    if not results:
        return 1
    print(
        "合计: "
        + ", ".join(
            f"{r['account']} {r['conversations']}会话/{r['messages']}消息/媒体{r['media_linked']}"
            for r in results
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main() or 0)
