"""System health HTTP controller."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from fastapi import APIRouter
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
    shared_ai_config: Callable[[], dict[str, str] | None]
    version: str


def build_system_router(deps: SystemRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["system"])

    @router.get("/api/health")
    def health() -> JSONResponse:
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
        dependencies_ok = all(caps.values())
        if not activity["ok"]:
            gates.append(f"启动独立转录 worker（活跃 {activity['active_workers']}/{expected_workers}）")
        shared = deps.shared_ai_config()
        return JSONResponse({
            "ok": dependencies_ok and all(storage_health.values()) and activity["ok"],
            "version": deps.version,
            "shared_ai": {"enabled": bool(shared), "model": (shared["model"] if shared else "")},
            "capabilities": caps, "transcription_dependencies_ready": dependencies_ok,
            "worker": activity, "gates": gates, "storage": storage_health,
        })

    return router
