"""极简 protobuf wire 解析（无需 .proto）：返回嵌套 list of (field_no, wire_type, value)。"""

# 企业微信富文本里常见的不可见空白，允许出现在可打印判定中，导出时再剥掉。
_INVISIBLE = {
    "\u200b",  # ZERO WIDTH SPACE
    "\u200c",  # ZERO WIDTH NON-JOINER
    "\u200d",  # ZERO WIDTH JOINER
    "\u00a0",  # NO-BREAK SPACE
    "\u2005",  # FOUR-PER-EM SPACE
    "\u3000",  # IDEOGRAPHIC SPACE
}


def strip_invisible(s: str) -> str:
    return "".join(ch for ch in s if ch not in _INVISIBLE)


def _is_ok_char(ch: str) -> bool:
    return ch.isprintable() or ch in "\n\r\t" or ch in _INVISIBLE


def read_varint(b, i):
    r = s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        s += 7
        if not c & 0x80:
            return r, i


def parse(b, depth=0):
    out, i = [], 0
    while i < len(b):
        try:
            tag, i = read_varint(b, i)
        except IndexError:
            break
        f, wt = tag >> 3, tag & 7
        if wt == 0:
            try:
                v, i = read_varint(b, i)
            except IndexError:
                break
            out.append((f, "v", v))
        elif wt == 2:
            try:
                ln, i = read_varint(b, i)
            except IndexError:
                break
            v = b[i : i + ln]
            i += ln
            if len(v) < ln:
                break
            sub = None
            if depth < 6 and ln > 0:
                try:
                    sub = parse(v, depth + 1)
                except Exception:
                    sub = None
            out.append((f, "b", v, sub))
        elif wt == 1:
            out.append((f, "f64", b[i : i + 8]))
            i += 8
        elif wt == 5:
            out.append((f, "f32", b[i : i + 4]))
            i += 4
        else:
            break
    return out


def strings(node, minlen=1):
    """递归收集可打印 UTF-8 字符串（允许企业微信富文本不可见空白）。"""
    res = []
    for item in node:
        if item[1] == "b":
            v, sub = item[2], item[3]
            if sub and len(sub) > 0 and not (
                len(sub) == 1 and sub[0][1] == "b" and sub[0][3] is None
            ):
                res += strings(sub, minlen)
            try:
                s = v.decode("utf-8")
                if len(s) >= minlen and all(_is_ok_char(ch) for ch in s):
                    res.append(s)
            except UnicodeDecodeError:
                pass
    return res


def field_strings(node, field_no):
    """收集指定 field_no 的 UTF-8 字符串（含嵌套）。"""
    out = []
    for item in node:
        if item[1] == "b":
            if item[0] == field_no:
                try:
                    out.append(item[2].decode("utf-8"))
                except UnicodeDecodeError:
                    pass
            if item[3]:
                out += field_strings(item[3], field_no)
    return out


def field_varints(node, field_no=None):
    """收集 varint 字段；field_no 为 None 时返回全部 (field, value)。"""
    out = []
    for item in node:
        if item[1] == "v":
            if field_no is None or item[0] == field_no:
                out.append((item[0], item[2]))
        elif item[1] == "b" and item[3]:
            out += field_varints(item[3], field_no)
    return out
