from __future__ import annotations

import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


_FORMAT = b"FAES1"
_NONCE_LENGTH = 12


class FaceCryptoError(ValueError):
    """Encrypted biometric data could not be safely read or written."""


class FaceCrypto:
    def __init__(self, key: bytes):
        if len(key) != 32:
            raise FaceCryptoError("Face encryption key must be 32 bytes")
        self._cipher = AESGCM(key)

    def encrypt(self, plaintext: bytes, *, associated_data: bytes | None = None) -> bytes:
        nonce = os.urandom(_NONCE_LENGTH)
        return _FORMAT + nonce + self._cipher.encrypt(nonce, plaintext, associated_data)

    def decrypt(self, ciphertext: bytes, *, associated_data: bytes | None = None) -> bytes:
        if not ciphertext.startswith(_FORMAT) or len(ciphertext) < len(_FORMAT) + _NONCE_LENGTH + 16:
            raise FaceCryptoError("Encrypted face data has an invalid format")
        nonce_start = len(_FORMAT)
        nonce = ciphertext[nonce_start:nonce_start + _NONCE_LENGTH]
        payload = ciphertext[nonce_start + _NONCE_LENGTH:]
        try:
            return self._cipher.decrypt(nonce, payload, associated_data)
        except InvalidTag as exc:
            raise FaceCryptoError("Encrypted face data authentication failed") from exc
