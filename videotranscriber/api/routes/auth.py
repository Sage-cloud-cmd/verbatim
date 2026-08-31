"""Login, registration, invitation preview, and session controllers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request, Response

from videotranscriber.api.schemas import LoginInput, PasswordChangeInput, RegisterInput


@dataclass(frozen=True)
class AuthRouteDependencies:
    """Explicit boundary between HTTP controllers and application services."""

    auth_service: Any
    limited: Callable[..., bool]
    cookie_secure: Callable[[Request], bool]
    public_user: Callable[[dict], dict]
    peek_invite: Callable[[str], dict | None]
    cookie_name: str


def build_auth_router(deps: AuthRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["auth"])

    @router.post("/api/login")
    def login(payload: LoginInput, request: Request, response: Response) -> dict:
        if deps.limited(request, "login"):
            raise HTTPException(429, "尝试过于频繁，请稍后重试")
        user = deps.auth_service.verify_login(payload.email, payload.password)
        if not user:
            raise HTTPException(401, "邮箱或密码不正确，或账号尚未获准使用")
        token = deps.auth_service.create_session(user["id"])
        response.set_cookie(
            deps.cookie_name,
            token,
            max_age=deps.auth_service.SESSION_DAYS * 86400,
            httponly=True,
            secure=deps.cookie_secure(request),
            samesite="lax",
            path="/",
        )
        return {"ok": True, "user": deps.public_user(user)}

    @router.post("/api/register", status_code=201)
    def register(payload: RegisterInput, request: Request, response: Response) -> dict:
        if deps.limited(request, "register", limit=5, window=3600):
            raise HTTPException(429, "尝试过于频繁，请稍后重试")
        invite = payload.invite.strip()
        try:
            user = deps.auth_service.register(
                payload.email,
                payload.password,
                invite_code=invite or None,
            )
        except ValueError as exc:
            if "无法完成注册" not in str(exc):
                raise HTTPException(400, str(exc)) from exc
            return {"ok": True, "detail": "注册申请已提交，请等待管理员审核"}

        if user["status"] != "approved":
            return {"ok": True, "detail": "注册申请已提交，请等待管理员审核"}

        token = deps.auth_service.create_session(user["id"])
        response.set_cookie(
            deps.cookie_name,
            token,
            max_age=deps.auth_service.SESSION_DAYS * 86400,
            httponly=True,
            secure=deps.cookie_secure(request),
            samesite="lax",
            path="/",
        )
        return {
            "ok": True,
            "detail": "账号已开通，正在进入工作台",
            "redirect": "/",
            "user": user,
        }

    @router.get("/api/invite/{code}")
    def invite_preview(code: str, request: Request) -> dict:
        if deps.limited(request, "invite", limit=10, window=300):
            raise HTTPException(429, "尝试过于频繁，请稍后重试")
        invite = deps.peek_invite(code)
        if not invite:
            return {"valid": False}
        return {"valid": True, "label": invite["label"]}

    @router.post("/api/logout", status_code=204)
    def logout(request: Request, response: Response) -> Response:
        deps.auth_service.logout(request.cookies.get(deps.cookie_name, ""))
        response.delete_cookie(deps.cookie_name, path="/")
        response.status_code = 204
        return response

    @router.get("/api/me")
    def me(request: Request) -> dict:
        return deps.public_user(request.state.user)

    @router.post("/api/change-password")
    def change_password(
        payload: PasswordChangeInput,
        request: Request,
        response: Response,
    ) -> dict:
        try:
            deps.auth_service.change_password(
                request.state.user["id"],
                payload.current_password,
                payload.new_password,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        token = deps.auth_service.create_session(request.state.user["id"])
        response.set_cookie(
            deps.cookie_name,
            token,
            max_age=deps.auth_service.SESSION_DAYS * 86400,
            httponly=True,
            secure=deps.cookie_secure(request),
            samesite="lax",
            path="/",
        )
        return {"ok": True}

    return router

