"""Authentication and session application service."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

# 邮箱规范化的实现在 videotranscriber/domain/email.py。登录、注册和站长引导
# (infrastructure/storage.ensure_admin) 必须共用同一份规则,否则会建出「账号在、
# 密码对、就是登不进去」的废账号。这里原样转出,调用方仍然写 auth.normalize_email。
from videotranscriber.domain.email import (  # noqa: F401  (normalize_email 为转出)
    INVALID_EMAIL_HINT,
    is_reachable_email,
    normalize_email,
)
from videotranscriber.infrastructure import storage

PASSWORD_ITERATIONS = 310_000
SESSION_DAYS = 7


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

    所有公开注册均要求有效邀请码；预检后仍在 create_user 事务内重新校验和核销。
    """
    email = normalize_email(email)
    if not invite_code or not invite_code.strip():
        raise ValueError("当前仅限邀请码注册，请向站长申请邀请码")
    if storage.peek_invite(invite_code) is None:
        raise ValueError("邀请码无效或已失效")
    # Cheap preflight rejects abuse before PBKDF2; transactional consumption below
    # still arbitrates expiry, revocation and concurrent use.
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


def unreachable_accounts() -> list[str]:
    """只读体检:列出**已经存在、但永远登不进去**的账号邮箱。

    登录查库用的是 `normalize_email` 之后的形式,所以凡是存进去时没走规范化的行
    (域名无点号、带大写、带空白)都查不到。这些行是历史遗留:`ensure_admin` 过去
    直接把 `VIDEO_TRANSCRIBER_ADMIN_EMAIL` 原样建号,默认值又恰好是 `admin@localhost`。

    **只报告,不动数据。** 账号连同它名下的任务、导出文件都是用户的东西,删掉还是
    改邮箱只能由用户决定;这里自作主张地「修一下」等于替用户处置数据。
    """
    return [
        email
        for email in (str(user.get("email") or "") for user in storage.list_users())
        if not is_reachable_email(email)
    ]


def reset_password(user_id: str) -> str:
    temporary = secrets.token_urlsafe(12)
    storage.set_user_password(user_id, hash_password(temporary), must_change=True)
    storage.revoke_user_sessions(user_id)
    return temporary
