#!/usr/bin/env python3
"""Prepare the service account's Fernet key without replacing an existing key."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import stat


def configured_path(env_file: Path | None = None) -> Path:
    value = os.environ.get("VT_SECRET_KEY_FILE", "")
    if env_file and env_file.exists():
        # EnvironmentFile is data, never shell code. Only inspect this setting.
        for raw in env_file.read_text(encoding="utf-8").splitlines():
            name, sep, setting = raw.strip().partition("=")
            if sep and name.strip() == "VT_SECRET_KEY_FILE":
                setting = setting.strip()
                if len(setting) >= 2 and setting[0] == setting[-1] and setting[0] in "\"'":
                    setting = setting[1:-1]
                value = setting
    return Path(value or "~/.config/video-transcriber/secret.key").expanduser()


def prepare(path: Path) -> bool:
    from cryptography.fernet import Fernet

    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.parent.is_symlink():
        raise ValueError("Secret key directory must not be a symlink")
    path.parent.chmod(0o700)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        existing = path.lstat()
        if not stat.S_ISREG(existing.st_mode):
            raise ValueError("Secret key must be a regular file")
        path.chmod(0o600)
        return False
    with os.fdopen(fd, "wb") as output:
        output.write(Fernet.generate_key())
    return True


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--env-file", type=Path)
    args = parser.parse_args()
    try:
        prepare(configured_path(args.env_file))
    except Exception:
        raise SystemExit("Unable to prepare the application secret key") from None
    print("Application secret key is ready")


if __name__ == "__main__":
    main()
