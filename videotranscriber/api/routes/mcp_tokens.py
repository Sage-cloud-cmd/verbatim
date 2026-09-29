"""登录用户管理自己的 MCP 令牌:列出、签发、吊销。"""

from __future__ import annotations

from typing import Callable

from fastapi import APIRouter, HTTPException, Request, Response

from videotranscriber.api.schemas import McpTokenCreateInput
from videotranscriber.services import abuse, mcp_tokens


def build_mcp_tokens_router(*, guard: Callable[..., None]) -> APIRouter:
    router = APIRouter(prefix="/api/me/mcp-tokens", tags=["mcp"])

    @router.get("")
    def list_tokens(request: Request) -> dict:
        return {
            "tokens": mcp_tokens.list_tokens(request.state.user["id"]),
            "limit": mcp_tokens.TOKEN_LIMIT,
        }

    @router.post("", status_code=201)
    def create_token(payload: McpTokenCreateInput, request: Request) -> dict:
        user = request.state.user
        guard(request, "mcp-token-create", identity=user["id"],
              identity_rule=abuse.MCP_TOKEN_CREATE, kind="mcp-token")
        try:
            return mcp_tokens.create_token(user, payload.name)
        except mcp_tokens.McpTokenError as exc:
            raise HTTPException(400, str(exc)) from None

    @router.delete("/{token_id}", status_code=204)
    def revoke_token(token_id: str, request: Request) -> Response:
        if not mcp_tokens.revoke_token(request.state.user, token_id):
            raise HTTPException(404, "令牌不存在")
        return Response(status_code=204)

    return router
