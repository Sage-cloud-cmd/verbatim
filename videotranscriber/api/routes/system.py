"""System health HTTP controller."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse


@dataclass(frozen=True)
class SystemRouteDependencies:
    capabilities: Callable[[], dict]
    data_dir: Path
    db_path: Path
    upload_dir: Path
    export_dir: Path
    expected_workers: Callable[[], int]
    worker_health: Callable[[], dict]
    shared_ai_config: Callable[[str], dict[str, str] | None]
    current_user: Callable[[Request], dict | None]
    # 只回布尔。适配器负责把「库目录存不存在」折算成 True/False，
    # 路由层拿不到、也就不可能泄漏 Obsidian 库的绝对路径。
    obsidian_configured: Callable[[], bool]
    version: str


def build_system_router(deps: SystemRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["system"])

    @router.get("/api/health")
    def health(request: Request) -> JSONResponse:
        caps = deps.capabilities()
        gates = []
        if not caps["ffmpeg"]:
            gates.append("安装 ffmpeg 以启用媒体转换与音频处理")
        if not caps["ffprobe"]:
            gates.append("安装 ffprobe 以启用媒体探测")
        if not caps["whisper"]:
            gates.append("安装 faster-whisper 或 openai-whisper（Whisper 引擎）以启用真实转录")
        storage_health = {
            "database": deps.db_path.exists(),
            "data_writable": os.access(deps.data_dir, os.W_OK),
            "uploads_writable": os.access(deps.upload_dir, os.W_OK),
            "exports_writable": os.access(deps.export_dir, os.W_OK),
        }
        expected_workers = deps.expected_workers()
        activity = deps.worker_health()
        # ⚠ 顺序是硬性要求：dependencies_ok 只能由**转录依赖**决定。
        # obsidian_configured 是一个可选的本地增强项，未配置是常态，
        # 若把它塞进 caps 再 all(...)，没配 Obsidian 的部署会被判成
        # transcription_dependencies_ready=false、/api/health 整体 ok=false。
        dependencies_ok = all(caps.values())
        if not activity["ok"]:
            gates.append(f"启动独立转录 worker（活跃 {activity['active_workers']}/{expected_workers}）")
        user = deps.current_user(request)
        shared = deps.shared_ai_config(user["id"]) if user else None
        return JSONResponse({
            "ok": dependencies_ok and all(storage_health.values()) and activity["ok"],
            "version": deps.version,
            "shared_ai": {"enabled": bool(shared), "model": (shared["model"] if shared else "")},
            # 前端「存入 Obsidian」菜单项只看这个布尔；它在 dependencies_ok 算完之后才并进来。
            "capabilities": {**caps, "obsidian_configured": deps.obsidian_configured()},
            "transcription_dependencies_ready": dependencies_ok,
            "worker": activity, "gates": gates, "storage": storage_health,
        })

    return router
