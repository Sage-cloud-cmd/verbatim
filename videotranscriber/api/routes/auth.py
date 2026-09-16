"""Login, registration, invitation preview, and session controllers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request, Response

from videotranscriber.api.schemas import LoginInput, PasswordChangeInput, RegisterInput
from videotranscriber.services import abuse


@dataclass(frozen=True)
class AuthRouteDependencies:
    """Explicit boundary between HTTP controllers and application services."""

    auth_service: Any
    # 过闸不通过就抛 429(带 Retry-After);阈值与维度都定义在 services/abuse.py。
    guard: Callable[..., None]
    cookie_secure: Callable[[Request], bool]
    public_user: Callable[[dict], dict]
    peek_invite: Callable[[str], dict | None]
    cookie_name: str


def build_auth_router(deps: AuthRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["auth"])

    def account_key(email: str) -> str:
        """限流用的账号标识:和登录查库用同一把钥匙。

        不规范化的话,`Foo@x.com` 与 `foo@x.com` 会各记各的账,攻击者把大小写
        排列一遍就能把「同一个账号」这道闸绕干净。规范化失败(压根不是邮箱)
        就按原样截断计数——那种请求本来也登不进去,只是别让它免费。
        """
        try:
            return deps.auth_service.normalize_email(email)
        except (ValueError, AttributeError):
            return (email or "")[:200].strip().lower()

    @router.post("/api/login")
    def login(payload: LoginInput, request: Request, response: Response) -> dict:
        # 三个维度缺一不可:
        #   ip       —— 一台机器猜一堆密码;
        #   identity —— 一堆机器猜同一个账号(换 IP 就绕过第一道,这是撞库的常态);
        #   global   —— 谁都没超标,但合起来把 CPU 烧光(验一次密码 ≈ 0.1 秒 PBKDF2)。
        deps.guard(
            request, "login",
            identity=account_key(payload.email),
            ip_rule=abuse.LOGIN_PER_IP,
            identity_rule=abuse.LOGIN_PER_ACCOUNT,
            global_rule=abuse.LOGIN_GLOBAL,
        )
        user = deps.auth_service.verify_login(payload.email, payload.password)
        if not user:
            abuse.record("login-failed", account_key(payload.email))
            raise HTTPException(401, "邮箱或密码不正确，或账号尚未获准使用")
        # 密码对了就把这个账号的失败计数清零:正常人输错几次再想起来,
        # 不该还被自己十五分钟前的手误挡在门外。
        abuse.forget_account("login", account_key(payload.email))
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
        # 邀请码是硬门,这几条闸防的是它之外的两件事:拿一个码到处试,
        # 以及「每个 IP 每天只注册一两个、慢慢铺量」——单看任何一个来源都不
        # 显眼,全站这条闸才看得见它。
        deps.guard(
            request, "register",
            ip_rule=abuse.REGISTER_PER_IP,
            global_rule=abuse.REGISTER_GLOBAL,
        )
        deps.guard(request, "register-day", ip_rule=abuse.REGISTER_PER_IP_DAY, kind="register")
        invite = payload.invite.strip()
        try:
            user = deps.auth_service.register(
                payload.email,
                payload.password,
                invite_code=invite or None,
            )
        except ValueError as exc:
            if "无法完成注册" not in str(exc):
                abuse.record("register-rejected", "")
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
        # 这个接口天生是一台「这个码有效吗」的查询机。码本身有 96 位随机量,
        # 猜不出来;这两条闸只是别让它变成一台免费的探测器。
        deps.guard(
            request, "invite",
            ip_rule=abuse.INVITE_PER_IP,
            global_rule=abuse.INVITE_GLOBAL,
        )
        invite = deps.peek_invite(code)
        if not invite:
            abuse.record("invite-miss", "")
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
        # 改密码要先验原密码,同样烧一次 PBKDF2,而且它是「偷到会话之后把账号
        # 彻底夺走」的那一步。会话已经在手时 IP 可以随便换,所以按账号记账。
        deps.guard(
            request, "change-password",
            identity=str(request.state.user["id"]),
            ip_rule=abuse.PASSWORD_PER_IP,
            identity_rule=abuse.PASSWORD_PER_ACCOUNT,
        )
        try:
            deps.auth_service.change_password(
                request.state.user["id"],
                payload.current_password,
                payload.new_password,
            )
        except ValueError as exc:
            abuse.record("password-change-failed", str(request.state.user["id"]))
            raise HTTPException(400, str(exc)) from exc
        abuse.forget_account("change-password", str(request.state.user["id"]))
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

