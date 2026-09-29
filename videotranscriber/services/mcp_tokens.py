"""MCP 令牌:用户把自己的 VT 接进 AI 工具(DeepTutor、Claude、Cherry Studio 等)用的凭据。

和扩展用的导入令牌分开:导入令牌存在浏览器扩展里,只能提交任务;MCP 令牌能读
取这个用户的全部转录,所以单独签发、单独吊销,互不牵连。

- 明文只在创建时返回一次,库里只存 SHA-256;
- 每人最多 `TOKEN_LIMIT` 个,按客户端分别命名;
- 每次使用都重新核对账号状态,账号停用或待改密时立刻失效。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from videotranscriber.repositories import mcp_tokens as repository

TOKEN_PREFIX = "vtm_"
TOKEN_LIMIT = 5
NAME_MAX = 40
# 明文 `vtm_` + token_urlsafe(32) 是 47 个字符;留出余量,但拒绝明显不是令牌的长串。
_TOKEN_MAX = 128
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


class McpTokenError(Exception):
    """请求本身不合法(名称、数量上限),调用方按 400 处理。"""


class McpAuthError(Exception):
    """令牌鉴权失败。``status`` 是 401(令牌无效)或 403(账号不可用)。"""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class McpIdentity:
    user: dict[str, Any]
    token_id: str


def normalize_name(name: str) -> str:
    cleaned = " ".join(str(name or "").split())
    if not cleaned:
        raise McpTokenError("请给令牌起个名字，例如 DeepTutor")
    if _CONTROL.search(cleaned):
        raise McpTokenError("名称里不能有控制字符")
    if len(cleaned) > NAME_MAX:
        raise McpTokenError(f"名称最多 {NAME_MAX} 个字符")
    return cleaned


def list_tokens(user_id: str) -> list[dict[str, Any]]:
    return repository.list_mcp_tokens(user_id)


def create_token(user: dict[str, Any], name: str) -> dict[str, Any]:
    """签发新令牌,返回 ``{"token": 明文, "item": 公开字段}``。明文不会再出现第二次。"""
    clean_name = normalize_name(name)
    try:
        token, item = repository.create_mcp_token(user["id"], clean_name, limit=TOKEN_LIMIT, prefix=TOKEN_PREFIX)
    except repository.McpTokenLimitError as exc:
        raise McpTokenError(f"最多 {TOKEN_LIMIT} 个令牌，请先吊销不用的") from exc
    repository.append_audit(
        actor_id=user["id"], actor_email=user.get("email") or "", action="mcp_token_create",
        target_id=item["id"], detail=f"{item['name']}（{item['prefix']}…）",
    )
    return {"token": token, "item": item}


def revoke_token(user: dict[str, Any], token_id: str) -> bool:
    removed = repository.delete_mcp_token(user["id"], token_id)
    if not removed:
        return False
    repository.append_audit(
        actor_id=user["id"], actor_email=user.get("email") or "", action="mcp_token_revoke",
        target_id=removed["id"], detail=f"{removed['name']}（{removed['prefix']}…）",
    )
    return True


def authenticate(token: str) -> McpIdentity:
    """把 Bearer 令牌换成账号。任何一环不满足都抛 `McpAuthError`,不返回半成品。"""
    token = (token or "").strip()
    if not token.startswith(TOKEN_PREFIX) or len(token) > _TOKEN_MAX:
        raise McpAuthError(401, "MCP 令牌无效或已被吊销，请到 VT 网页重新生成")
    resolved = repository.resolve_mcp_token(token)
    if not resolved:
        raise McpAuthError(401, "MCP 令牌无效或已被吊销，请到 VT 网页重新生成")
    user_id, token_id = resolved
    user = repository.get_user(user_id)
    if not user:
        raise McpAuthError(401, "MCP 令牌无效或已被吊销，请到 VT 网页重新生成")
    if user["status"] != "approved":
        raise McpAuthError(403, "账号尚未获准使用或已被停用")
    if user["must_change_password"]:
        raise McpAuthError(403, "请先登录 VT 网页修改临时密码")
    return McpIdentity(user=user, token_id=token_id)


def mark_used(token_id: str) -> None:
    repository.touch_mcp_token(token_id)
