"""仅供 wxprobe.selftest 合成加密页使用。"""
import ctypes
from aes import _HAVE_CRYPTOGRAPHY, _load_libcrypto

def encrypt_cbc(key: bytes, iv: bytes, data: bytes) -> bytes:
    if _HAVE_CRYPTOGRAPHY:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        e = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
        return e.update(data) + e.finalize()
    lib = _load_libcrypto()
    lib.EVP_EncryptInit_ex.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
    lib.EVP_EncryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int), ctypes.c_char_p, ctypes.c_int]
    ctx = lib.EVP_CIPHER_CTX_new()
    try:
        assert lib.EVP_EncryptInit_ex(ctx, lib.EVP_aes_256_cbc(), None, key, iv) == 1
        out = ctypes.create_string_buffer(len(data) + 16); n = ctypes.c_int(0)
        assert lib.EVP_EncryptUpdate(ctx, out, ctypes.byref(n), data, len(data)) == 1
        return out.raw[:n.value]
    finally:
        lib.EVP_CIPHER_CTX_free(ctx)
