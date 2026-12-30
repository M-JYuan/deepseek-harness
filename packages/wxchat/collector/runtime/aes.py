"""AES-CBC 解密。优先使用 cryptography；缺失时通过 ctypes 调用系统 libcrypto（OpenSSL 3.x / 1.1.x），无需安装任何包。"""
import ctypes, ctypes.util

try:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes  # noqa: F401
    _HAVE_CRYPTOGRAPHY = True
except ImportError:
    _HAVE_CRYPTOGRAPHY = False

_lib = None

def _load_libcrypto():
    global _lib
    if _lib is not None:
        return _lib
    for name in ("libcrypto.so.3", "libcrypto.so.1.1", "libcrypto.so", ctypes.util.find_library("crypto") or "libcrypto.so.3"):
        try:
            lib = ctypes.CDLL(name)
        except OSError:
            continue
        lib.EVP_CIPHER_CTX_new.restype = ctypes.c_void_p
        lib.EVP_DecryptInit_ex.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
        lib.EVP_DecryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int), ctypes.c_char_p, ctypes.c_int]
        lib.EVP_CIPHER_CTX_free.argtypes = [ctypes.c_void_p]
        lib.EVP_CIPHER_CTX_set_padding.argtypes = [ctypes.c_void_p, ctypes.c_int]
        lib.EVP_EncryptInit_ex.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
        lib.EVP_EncryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int), ctypes.c_char_p, ctypes.c_int]
        lib.EVP_aes_128_ecb.restype = ctypes.c_void_p
        lib.EVP_aes_256_ecb.restype = ctypes.c_void_p
        lib.EVP_aes_128_cbc.restype = ctypes.c_void_p
        lib.EVP_aes_256_cbc.restype = ctypes.c_void_p
        lib.EVP_aes_256_cbc.restype = ctypes.c_void_p
        _lib = lib
        return lib
    raise RuntimeError("找不到 libcrypto，且未安装 cryptography（pip install cryptography）")

def decrypt_cbc(key: bytes, iv: bytes, data: bytes) -> bytes:
    """AES-256-CBC 解密（NoPadding：调用方保证长度为 16 的倍数）。"""
    if len(data) % 16:
        raise ValueError("AES-CBC 数据长度必须是 16 的倍数")
    if _HAVE_CRYPTOGRAPHY:
        d = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
        return d.update(data) + d.finalize()
    lib = _load_libcrypto()
    ctx = lib.EVP_CIPHER_CTX_new()
    if not ctx:
        raise RuntimeError("EVP_CIPHER_CTX_new 失败")
    try:
        cipher = lib.EVP_aes_256_cbc() if len(key) == 32 else lib.EVP_aes_128_cbc()
        if lib.EVP_DecryptInit_ex(ctx, cipher, None, key, iv) != 1:
            raise RuntimeError("EVP_DecryptInit_ex 失败")
        lib.EVP_CIPHER_CTX_set_padding(ctx, 0)   # 数据库页是定长的，无填充；否则 Update 会扣留最后一个块
        out = ctypes.create_string_buffer(len(data) + 16)
        n1 = ctypes.c_int(0)
        if lib.EVP_DecryptUpdate(ctx, out, ctypes.byref(n1), data, len(data)) != 1:
            raise RuntimeError("EVP_DecryptUpdate 失败")
        return out.raw[:n1.value]
    finally:
        lib.EVP_CIPHER_CTX_free(ctx)


def _crypt_ecb(key: bytes, blk: bytes, encrypt: bool) -> bytes:
    if len(blk) % 16:
        raise ValueError("AES-ECB 数据长度必须是 16 的倍数")
    if _HAVE_CRYPTOGRAPHY:
        c = Cipher(algorithms.AES(key), modes.ECB())
        op = c.encryptor() if encrypt else c.decryptor()
        return op.update(blk) + op.finalize()
    lib = _load_libcrypto()
    ctx = lib.EVP_CIPHER_CTX_new()
    if not ctx:
        raise RuntimeError("EVP_CIPHER_CTX_new 失败")
    try:
        init = lib.EVP_EncryptInit_ex if encrypt else lib.EVP_DecryptInit_ex
        update = lib.EVP_EncryptUpdate if encrypt else lib.EVP_DecryptUpdate
        cipher = lib.EVP_aes_256_ecb() if len(key) == 32 else lib.EVP_aes_128_ecb()
        if init(ctx, cipher, None, key, None) != 1:
            raise RuntimeError("EVP_*Init_ex(ecb) 失败")
        lib.EVP_CIPHER_CTX_set_padding(ctx, 0)
        out = ctypes.create_string_buffer(len(blk) + 16)
        n = ctypes.c_int(0)
        if update(ctx, out, ctypes.byref(n), blk, len(blk)) != 1:
            raise RuntimeError("EVP_*Update(ecb) 失败")
        return out.raw[:n.value]
    finally:
        lib.EVP_CIPHER_CTX_free(ctx)


def encrypt_ecb(key: bytes, blk: bytes) -> bytes:
    """AES-128-ECB 单块加密（NoPadding）。"""
    return _crypt_ecb(key, blk, True)


def decrypt_ecb(key: bytes, blk: bytes) -> bytes:
    """AES-128-ECB 单块解密（NoPadding）。"""
    return _crypt_ecb(key, blk, False)


def encrypt_cbc(key: bytes, iv: bytes, data: bytes) -> bytes:
    """AES-CBC 加密（NoPadding）；仅供自检合成数据用。"""
    if _HAVE_CRYPTOGRAPHY:
        e = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
        return e.update(data) + e.finalize()
    lib = _load_libcrypto()
    ctx = lib.EVP_CIPHER_CTX_new()
    if not ctx:
        raise RuntimeError("EVP_CIPHER_CTX_new 失败")
    try:
        cipher = lib.EVP_aes_256_cbc() if len(key) == 32 else lib.EVP_aes_128_cbc()
        if lib.EVP_EncryptInit_ex(ctx, cipher, None, key, iv) != 1:
            raise RuntimeError("EVP_EncryptInit_ex 失败")
        lib.EVP_CIPHER_CTX_set_padding(ctx, 0)
        out = ctypes.create_string_buffer(len(data) + 16)
        n = ctypes.c_int(0)
        if lib.EVP_EncryptUpdate(ctx, out, ctypes.byref(n), data, len(data)) != 1:
            raise RuntimeError("EVP_EncryptUpdate 失败")
        return out.raw[:n.value]
    finally:
        lib.EVP_CIPHER_CTX_free(ctx)
