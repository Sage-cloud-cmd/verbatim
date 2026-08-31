"""Authentication and session application service."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

from videotranscriber.infrastructure import storage

PASSWORD_ITERATIONS = 310_000
SESSION_DAYS = 7


def normalize_email(email: str) -> str:
    value = email.strip().lower()
    if not value or "@" not in value or len(value) > 254:
        raise ValueError("请输入有效邮箱")
    local, domain = value.rsplit("@", 1)
    if not local or not domain or "." not in domain:
        raise ValueError("请输入有效邮箱")
    return value


def validate_password(password: str) -> None:
    if len(password) < 10 or len(password) > 200:
        raise ValueError("密码长度必须为 10 到 200 个字符")


def hash_password(password: str) -> str:
    validate_password(password)
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PASSWORD_ITERATIONS)
    return f"pbkdf2_sha256${PASSWORD_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, iterations, salt, expected = encoded.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iterations))
        return hmac.compare_digest(actual.hex(), expected)
    except (TypeError, ValueError):
        return False


def public_user(user: dict) -> dict:
    return {key: user.get(key) for key in (
        "id", "email", "role", "status", "must_change_password",
        "created_at", "approved_at", "approved_by",
    )}


def register(email: str, password: str, invite_code: str | None = None) -> dict:
    """注册。带有效邀请码时账号直接可用(``status="approved"``),不必等站长批准。

    邀请码的校验与核销在 ``storage.create_user`` 的事务内完成,这里只负责透传。
    """
    email = normalize_email(email)
    password_hash = hash_password(password)
    return public_user(storage.create_user(email, password_hash, invite_code=invite_code))


def authenticate(email: str, password: str) -> dict | None:
    try:
        user = storage.get_user_by_email(normalize_email(email))
    except ValueError:
        user = None
    if not user or not verify_password(password, user["password_hash"]):
        return None
    return user


def verify_login(email: str, password: str) -> dict | None:
    user = authenticate(email, password)
    if not user or user["status"] != "approved":
        return None
    return user


def create_session(user_id: str) -> str:
    token = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)
    storage.create_session(hashlib.sha256(token.encode()).hexdigest(), user_id, expires.isoformat())
    return token


def user_for_token(token: str | None) -> dict | None:
    if not token:
        return None
    return storage.get_session_user(hashlib.sha256(token.encode()).hexdigest())


def logout(token: str | None) -> None:
    if token:
        storage.revoke_session(hashlib.sha256(token.encode()).hexdigest())


def change_password(user_id: str, current_password: str, new_password: str) -> None:
    user = storage.get_user(user_id)
    if not user or not verify_password(current_password, user["password_hash"]):
        raise ValueError("当前密码错误")
    storage.set_user_password(user_id, hash_password(new_password), must_change=False)
    storage.revoke_user_sessions(user_id)


def reset_password(user_id: str) -> str:
    temporary = secrets.token_urlsafe(12)
    storage.set_user_password(user_id, hash_password(temporary), must_change=True)
    storage.revoke_user_sessions(user_id)
    return temporary
