"""Fernet key storage outside database backups; never cache decrypted credentials."""
from __future__ import annotations
import os
from pathlib import Path
from cryptography.fernet import Fernet


def _key_file():
    return Path(os.environ.get('VT_SECRET_KEY_FILE', '~/.config/video-transcriber/secret.key')).expanduser()


def _fernet(create=False):
    path = _key_file()
    if create:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            pass
        else:
            with os.fdopen(descriptor, 'wb') as stream:
                stream.write(Fernet.generate_key())
    return Fernet(path.read_bytes())


def encrypt(text: str) -> str:
    try:
        return _fernet(create=True).encrypt(text.encode('utf-8')).decode('ascii')
    except Exception:
        raise ValueError('无法保存 Key，请检查服务器密钥文件') from None


def decrypt(token: str) -> str | None:
    try:
        return _fernet().decrypt(token.encode('ascii')).decode('utf-8')
    except Exception:
        return None
