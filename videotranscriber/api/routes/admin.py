"""Owner-console controllers for accounts, capacity, invitations, and shared AI."""

from __future__ import annotations

import shutil
import time
import urllib.parse
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request

from videotranscriber.services import asr_notices

from videotranscriber.api.schemas import (
    BulkDeleteUsersInput,
    ExtensionDownloadInput,
    InviteInput,
    RegistrationInput,
    SharedAIInput,
    StorageSettingsInput,
    UserStatusInput,
)


@dataclass(frozen=True)
class AdminRouteDependencies:
    accounts: Any
    tasks: Any
    settings: Any
    # 共享 AI 自检：读「会员真正会用到的那份配置」(DB 优先、回落环境变量)并实测一次。
    shared_ai_config: Callable[[], dict[str, str] | None]
    ai_connectivity_test: Callable[..., dict]
    auth_service: Any
    public_user: Callable[[dict], dict]
    worker_health: Callable[[], dict]
    host_points_internal: Callable[[str], bool]
    version: str
    queue_limit: int
    per_user_limit: int
    data_dir: Path
    min_free_bytes: int
    # 站内防护的实时计数(内存态,进程重启归零)。见 services/abuse.py。
    abuse_snapshot: Callable[[], dict]
    notices: Any = asr_notices


def build_admin_router(deps: AdminRouteDependencies) -> APIRouter:
    router = APIRouter(prefix="/api/admin", tags=["admin"])

    @router.get("/notifications")
    def admin_notifications(request: Request) -> dict:
        return deps.notices.notifications(request.state.user["id"])

    @router.post("/notifications/read")
    def admin_notifications_read(request: Request) -> dict:
        return deps.notices.mark_read(request.state.user["id"])

    def audit(
        request: Request,
        action: str,
        *,
        target: dict | None = None,
        detail: str = "",
    ) -> None:
        actor = request.state.user
        deps.accounts.append_audit(
            actor_id=actor["id"],
            actor_email=actor.get("email") or "",
            action=action,
            target_id=(target or {}).get("id"),
            target_email=(target or {}).get("email"),
            detail=detail,
        )

    @router.post("/users/bulk-delete")
    def admin_bulk_delete_users(payload: BulkDeleteUsersInput, request: Request) -> dict:
        try:
            result = deps.accounts.delete_users_bulk(
                [target.model_dump() for target in payload.users], actor_id=request.state.user["id"],
            )
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        audit(request, "user.bulk_delete", detail=(
            f"批量删除 {result['deleted_count']} 个账号，清理 {result['deleted_tasks']} 个任务；"
            f"文件清理失败 {result['cleanup_failed']} 个"
        ))
        return result

    @router.get("/users")
    def admin_users() -> list[dict]:
        metrics = deps.accounts.admin_user_metrics()
        result = []
        for user in deps.accounts.list_users():
            item = deps.public_user(user)
            item["usage"] = metrics.get(user["id"], {
                "task_count": 0,
                "active_count": 0,
                "finished_count": 0,
                "expired_count": 0,
                "file_bytes": 0,
                "data_bytes": 0,
                "total_bytes": 0,
                "next_expiry_at": None,
                "last_active_at": None,
            })
            result.append(item)
        return result

    @router.get("/overview")
    def admin_overview() -> dict:
        usage = shutil.disk_usage(deps.data_dir)
        totals = deps.accounts.account_totals()
        registration = deps.accounts.registration_settings()
        return {
            "version": deps.version,
            "queue": {
                "active": totals["tasks_pending"] + totals["tasks_processing"],
                "limit": deps.queue_limit,
                "per_user_limit": deps.per_user_limit,
                "pending": totals["tasks_pending"],
                "processing": totals["tasks_processing"],
            },
            "worker": deps.worker_health(),
            "disk": {
                "free_bytes": usage.free,
                "total_bytes": usage.total,
                "min_free_bytes": deps.min_free_bytes,
                "below_threshold": usage.free < deps.min_free_bytes,
            },
            "accounts": totals,
            "registration": registration,
            "seats_left": max(0, registration["max_users"] - totals["users_total"]),
            "failures": deps.accounts.platform_failure_counts(),
            # 站长得能在自己站里看见「有没有人在敲门」,而不是每次都去翻服务器
            # 上的 nginx 日志。这是内存计数:`since` 说明了统计从什么时候开始,
            # 重启一次就归零。
            "abuse": deps.abuse_snapshot(),
        }

    @router.patch("/users/{user_id}/status")
    def admin_user_status(
        user_id: str,
        payload: UserStatusInput,
        request: Request,
    ) -> dict:
        if payload.status not in {"approved", "rejected", "disabled"}:
            raise HTTPException(400, "状态无效")
        if user_id == request.state.user["id"] and payload.status != "approved":
            raise HTTPException(400, "不能禁用当前管理员账号")
        user = deps.accounts.update_user_status(
            user_id,
            payload.status,
            approved_by=request.state.user["id"],
        )
        if not user:
            raise HTTPException(404, "用户不存在")
        wording = {
            "approved": "批准账号，可以正常使用",
            "rejected": "拒绝账号申请",
            "disabled": "停用账号，已登出全部设备",
        }
        audit(request, f"user.{payload.status}", target=user, detail=wording[payload.status])
        return deps.public_user(user)

    @router.post("/users/{user_id}/reset-password")
    def admin_reset_password(user_id: str, request: Request) -> dict:
        user = next((item for item in deps.accounts.list_users() if item["id"] == user_id), None)
        if not user:
            raise HTTPException(404, "用户不存在")
        if user_id == request.state.user["id"]:
            raise HTTPException(400, "请使用账号菜单中的「修改密码」，当前登录会保留")
        if user["role"] == "admin":
            raise HTTPException(403, "不能重置其他管理员密码")
        temporary = deps.auth_service.reset_password(user_id)
        audit(
            request,
            "user.reset_password",
            target=user,
            detail="已重置密码并要求下次登录修改",
        )
        return {"temporary_password": temporary, "must_change_password": True}

    @router.delete("/users/{user_id}")
    def admin_delete_user(user_id: str, request: Request) -> dict:
        user = next((item for item in deps.accounts.list_users() if item["id"] == user_id), None)
        if not user:
            raise HTTPException(404, "用户不存在")
        if user_id == request.state.user["id"]:
            raise HTTPException(400, "不能删除当前登录的管理员账号")
        if user["role"] == "admin":
            raise HTTPException(403, "不能删除其他管理员账号")
        removed = deps.accounts.delete_user(user_id)
        if not removed:
            raise HTTPException(404, "用户不存在")
        audit(
            request,
            "user.delete",
            target=user,
            detail=f"删除账号并清理 {removed['deleted_tasks']} 个任务",
        )
        return {
            "ok": True,
            "deleted_tasks": removed["deleted_tasks"],
            "freed_bytes": removed["freed_bytes"],
        }

    @router.post("/users/{user_id}/revoke-sessions")
    def admin_revoke_sessions(user_id: str, request: Request) -> dict:
        user = next((item for item in deps.accounts.list_users() if item["id"] == user_id), None)
        if not user:
            raise HTTPException(404, "用户不存在")
        deps.accounts.revoke_user_sessions(user_id)
        audit(request, "user.revoke_sessions", target=user, detail="强制该账号全部设备下线")
        return {"ok": True}

    @router.patch("/users/{user_id}/retention")
    def admin_user_retention(
        user_id: str,
        payload: StorageSettingsInput,
        request: Request,
    ) -> dict:
        try:
            user = deps.accounts.set_user_retention_days(user_id, payload.retention_days)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        if not user:
            raise HTTPException(404, "用户不存在")
        audit(
            request,
            "user.retention",
            target=user,
            detail=f"保存期限改为 {payload.retention_days} 天",
        )
        return deps.public_user(user)

    @router.post("/users/{user_id}/cleanup")
    def admin_user_cleanup(user_id: str, request: Request) -> dict:
        user = next((item for item in deps.accounts.list_users() if item["id"] == user_id), None)
        if not user:
            raise HTTPException(404, "用户不存在")
        result = deps.tasks.cleanup_expired_tasks(datetime.now(timezone.utc), owner_id=user_id)
        deleted = len(result.get("deleted") or [])
        audit(
            request,
            "user.cleanup",
            target=user,
            detail=f"代清理过期任务 {deleted} 个",
        )
        return {
            "deleted_count": deleted,
            "failed_count": len(result.get("failed") or {}),
            "freed_bytes": result.get("freed_bytes", 0),
        }

    @router.get("/registration")
    def admin_get_registration() -> dict:
        result = deps.accounts.registration_settings()
        result["open"] = False
        result["mode"] = "invite_only"
        result["users_total"] = deps.accounts.account_totals()["users_total"]
        result["seats_left"] = max(0, result["max_users"] - result["users_total"])
        return result

    @router.patch("/registration")
    def admin_set_registration(payload: RegistrationInput, request: Request) -> dict:
        if payload.open:
            raise HTTPException(400, "当前仅限邀请码注册，不能开放无邀请码建号")
        try:
            deps.accounts.set_registration_settings(
                open_registration=payload.open,
                max_users=payload.max_users,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        audit(
            request,
            "registration.update",
            detail=f"注册{'开放' if payload.open else '暂停'}，名额 {payload.max_users}",
        )
        return admin_get_registration()

    @router.get("/audit")
    def admin_audit(limit: int = 100) -> list[dict]:
        return deps.accounts.list_audit(limit)

    @router.get("/invites")
    def admin_list_invites() -> list[dict]:
        return deps.accounts.list_invites()

    @router.post("/invites", status_code=201)
    def admin_create_invite(payload: InviteInput, request: Request) -> dict:
        try:
            code, record = deps.accounts.create_invite(
                label=payload.label,
                max_uses=payload.max_uses,
                ttl_days=payload.ttl_days,
                created_by=request.state.user["id"],
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        audit(
            request,
            "invite.create",
            detail=f"创建邀请码「{record['label'] or '无备注'}」，可用 {record['max_uses']} 次",
        )
        return {"code": code, "invite": record}

    @router.delete("/invites/{invite_id}")
    def admin_revoke_invite(invite_id: str, request: Request) -> dict:
        if not deps.accounts.revoke_invite(invite_id):
            raise HTTPException(404, "邀请码不存在")
        audit(request, "invite.revoke", detail="撤销邀请码")
        return {"ok": True}

    @router.get("/shared-ai")
    def admin_get_shared_ai() -> dict:
        cfg = deps.settings.get_shared_ai_config()
        return {
            "enabled": cfg is not None,
            "base_url": cfg["base_url"] if cfg else "",
            "model": cfg["model"] if cfg else "",
            "has_key": cfg is not None,
        }

    @router.put("/shared-ai")
    def admin_set_shared_ai(payload: SharedAIInput, request: Request) -> dict:
        base_url = payload.base_url.strip()
        if base_url:
            if not base_url.lower().startswith(("http://", "https://")):
                raise HTTPException(400, "接口地址要以 http:// 或 https:// 开头")
            host = (urllib.parse.urlsplit(base_url).hostname or "").lower()
            if deps.host_points_internal(host):
                raise HTTPException(400, "接口地址不允许指向本机或内网")
        try:
            deps.settings.set_shared_ai_config(payload.key, base_url, payload.model.strip())
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        cfg = deps.settings.get_shared_ai_config()
        audit(
            request,
            "shared_ai.update",
            detail=f"共享 AI 模型设为 {cfg['model'] or '默认'}",
        )
        return {
            "enabled": True,
            "base_url": cfg["base_url"],
            "model": cfg["model"],
            "has_key": True,
        }

    @router.post("/shared-ai/test")
    def admin_test_shared_ai(payload: SharedAIInput) -> dict:
        """实测共享 AI：填了密钥就测这份草稿，没填就测已保存的那份。

        为什么不只测「连得上」：会员的 AI 笔记走的是长文流式输出，而中转站最常见的
        坏法是短请求正常、长输出中途断——只发一句「回复 OK」的自检会给出绿灯，
        然后每条视频的笔记都悄悄失败。所以这里把长文自检的结果一并返回。
        """
        base_url = payload.base_url.strip()
        if base_url and not base_url.lower().startswith(("http://", "https://")):
            raise HTTPException(400, "接口地址要以 http:// 或 https:// 开头")
        if base_url and deps.host_points_internal(
            (urllib.parse.urlsplit(base_url).hostname or "").lower()
        ):
            raise HTTPException(400, "接口地址不允许指向本机或内网")
        stored = deps.shared_ai_config() or {}
        key = payload.key.strip() or str(stored.get("key") or "")
        if not key:
            raise HTTPException(400, "还没有保存共享 AI 密钥，请先填写再测试")
        config = {
            "key": key,
            "base_url": base_url or str(stored.get("base_url") or ""),
            "model": payload.model.strip() or str(stored.get("model") or ""),
        }
        started = time.monotonic()
        try:
            output = deps.ai_connectivity_test(config)
        except Exception as error:  # AIServiceError 来自 services 层，这里不反向依赖它的类型
            raise HTTPException(502, str(error)) from error
        return {**output, "ok": True, "latency_ms": int((time.monotonic() - started) * 1000)}

    @router.delete("/shared-ai")
    def admin_clear_shared_ai(request: Request) -> dict:
        deps.settings.clear_shared_ai_config()
        audit(request, "shared_ai.clear", detail="已取消全站共享 AI 配置")
        return {"enabled": False, "base_url": "", "model": "", "has_key": False}

    # ── 浏览器扩展的下载地址 ───────────────────────────────────────────
    # 扩展包不由本站托管：站长把它传到网盘，再把分享链接填在这儿，工作台的
    # 「浏览器扩展」弹窗据此给出下载按钮。没配就没有按钮，弹窗会说明还没配。
    #
    # 放数据库而不是环境变量：网盘每传一次新文件就换一条分享链接，站长要能自己
    # 随时改，不该为了换一条链接去登服务器改 .env 再重启。

    def _extension_payload() -> dict:
        settings = deps.settings.extension_download_settings()
        if settings is None:
            return {"configured": False, "url": "", "label": "", "version": "", "note": ""}
        return {"configured": True, **settings}

    @router.get("/extension")
    def admin_get_extension() -> dict:
        return _extension_payload()

    @router.put("/extension")
    def admin_set_extension(payload: ExtensionDownloadInput, request: Request) -> dict:
        try:
            deps.settings.set_extension_download_settings(
                url=payload.url,
                label=payload.label,
                version=payload.version,
                note=payload.note,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        # 审计里只记版本，不记完整链接：分享链接常带提取码，审计日志会被导出。
        audit(
            request,
            "extension.update",
            detail=f"更新扩展下载地址{('，版本 ' + payload.version.strip()) if payload.version.strip() else ''}",
        )
        return _extension_payload()

    @router.delete("/extension")
    def admin_clear_extension(request: Request) -> dict:
        deps.settings.clear_extension_download_settings()
        audit(request, "extension.clear", detail="已移除扩展下载地址")
        return _extension_payload()

    return router
