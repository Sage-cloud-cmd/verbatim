"""Controllers for media intake and browser-extension imports."""

from __future__ import annotations

import threading
import urllib.parse
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request, Response

from videotranscriber.api.schemas import (
    DouyinAudioImportInput,
    TaskStatusInput,
    TranscriptImportInput,
    URLTaskInput,
    XiaoeAudioImportInput,
)
from videotranscriber.domain.media_limits import MediaLimitError
from videotranscriber.integrations.platform_urls import PlatformURLError
from videotranscriber.services.transcription import PipelineError
from videotranscriber.services.transcript_import import TranscriptImportError


@dataclass(frozen=True)
class IntakeRouteDependencies:
    """Application-owned dependencies, kept late-bound for application monkeypatches."""

    upload_dir: Callable[[], Path]
    max_media_bytes: Callable[[], int]
    ensure_intake_capacity: Callable[[str | None], None]
    ensure_disk_capacity: Callable[..., None]
    validate_media_size: Callable[[int], None]
    validate_media: Callable[[str, str | None], tuple[str, str]]
    validate_public_url: Callable[[str], str]
    classify_platform_url: Callable[[str], tuple[str, str]]
    extract_platform_url: Callable[[str], str]
    platform_source_key: Callable[[str], str]
    create_task: Callable[[dict], dict]
    find_task_by_source: Callable[[str, str], dict | None]
    get_task: Callable[..., dict | None]
    create_import_token: Callable[[str], str]
    clear_import_token: Callable[[str], None]
    has_import_token: Callable[[str], bool]
    user_id_for_import_token: Callable[[str], str | None]
    get_user: Callable[[str], dict | None]
    user_for_session: Callable[[str], dict | None]
    auth_cookie: Callable[[], str]
    normalize_segments: Callable[[list], list]
    parse_transcript_text: Callable[[str], list]


def build_intake_router(deps: IntakeRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["intake"])
    xiaoe_locks_guard = threading.Lock()
    xiaoe_locks: dict[str, list] = {}

    def import_cors(request: Request, response: Response) -> None:
        origin = request.headers.get("origin", "")
        allowed = origin in {
            "https://www.youtube.com",
            "https://m.youtube.com",
            "https://youtube.com",
            "https://www.bilibili.com",
            "https://m.bilibili.com",
            "https://bilibili.com",
            "https://www.douyin.com",
            "https://m.douyin.com",
            "https://douyin.com",
        }
        if origin and not allowed:
            try:
                allowed = deps.classify_platform_url(origin)[0] == "xiaoe"
            except PlatformURLError:
                allowed = False
        if allowed:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
            response.headers["Access-Control-Allow-Headers"] = (
                "Content-Type, X-Import-Token"
            )
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            response.headers["Access-Control-Max-Age"] = "600"
            if request.headers.get("access-control-request-private-network") == "true":
                response.headers["Access-Control-Allow-Private-Network"] = "true"

    def import_user(request: Request) -> dict:
        token = (request.headers.get("x-import-token") or "").strip()
        if token:
            owner_id = deps.user_id_for_import_token(token)
            user = deps.get_user(owner_id) if owner_id else None
            if not user:
                raise HTTPException(401, "导入令牌无效或已被吊销，请到网站重新生成")
        else:
            user = deps.user_for_session(request.cookies.get(deps.auth_cookie(), ""))
            if not user:
                raise HTTPException(401, "需要登录")
        if user["status"] != "approved":
            raise HTTPException(403, "账号尚未获准使用")
        if user["must_change_password"]:
            raise HTTPException(403, "必须先修改临时密码")
        return user

    @contextmanager
    def serialise_xiaoe_import(owner_id: str, source_url: str):
        key = f"{owner_id}:{deps.platform_source_key(source_url) or source_url}"
        with xiaoe_locks_guard:
            entry = xiaoe_locks.get(key)
            if entry is None:
                entry = [threading.Lock(), 0]
                xiaoe_locks[key] = entry
            entry[1] += 1
        lock = entry[0]
        lock.acquire()
        try:
            yield
        finally:
            lock.release()
            with xiaoe_locks_guard:
                entry[1] -= 1
                if entry[1] == 0 and xiaoe_locks.get(key) is entry:
                    xiaoe_locks.pop(key, None)

    @router.post("/api/tasks/upload", status_code=202)
    async def upload_task(request: Request) -> dict:
        deps.ensure_intake_capacity(request.state.user["id"])
        filename = urllib.parse.unquote(request.headers.get("x-filename", ""))
        content_type = request.headers.get("content-type")
        try:
            clean, ext = deps.validate_media(filename, content_type)
        except PipelineError as exc:
            raise HTTPException(400, str(exc)) from exc
        declared = request.headers.get("content-length")
        if declared:
            try:
                if int(declared) > deps.max_media_bytes():
                    raise HTTPException(413, "媒体超过大小限制")
            except ValueError as exc:
                raise HTTPException(400, "Content-Length 无效") from exc
        task_id = uuid.uuid4().hex
        destination = deps.upload_dir() / f"{task_id}{ext}"
        partial = destination.with_name(destination.name + ".part")
        total = 0
        published = False
        try:
            deps.ensure_disk_capacity(deps.upload_dir())
            with partial.open("xb") as output:
                async for chunk in request.stream():
                    total += len(chunk)
                    try:
                        deps.validate_media_size(total)
                        deps.ensure_disk_capacity(deps.upload_dir(), len(chunk))
                    except MediaLimitError as exc:
                        raise HTTPException(413 if "大小" in str(exc) else 507, str(exc)) from exc
                    output.write(chunk)
            if total == 0:
                raise HTTPException(400, "媒体内容为空")
            partial.replace(destination)
            item = deps.create_task(
                {
                    "id": task_id,
                    "owner_id": request.state.user["id"],
                    "title": clean,
                    "source_type": "upload",
                    "source": clean,
                    "media_path": str(destination),
                    "status": "pending",
                    "language": request.headers.get("x-language", "auto"),
                }
            )
            published = True
            return item
        except MediaLimitError as exc:
            raise HTTPException(507, str(exc)) from exc
        finally:
            partial.unlink(missing_ok=True)
            if not published:
                destination.unlink(missing_ok=True)

    @router.post("/api/tasks/url", status_code=202)
    def url_task(payload: URLTaskInput, request: Request, response: Response) -> dict:
        import_cors(request, response)
        user = import_user(request)
        from videotranscriber.integrations.bilibili import (
            BiliError,
            canonical_bilibili_url,
        )
        try:
            source_type, url = deps.classify_platform_url(deps.extract_platform_url(payload.url))
        except PlatformURLError as exc:
            raise HTTPException(400, str(exc)) from exc
        blocked = {
            "youtube": "YouTube 请连接 Chrome 扩展后从工作台发起；当前不提供服务器端抓取",
            "douyin": "抖音请连接 Chrome 扩展后从工作台发起；服务端不解析或下载抖音视频",
            "xiaoe": "小鹅通请打开具体视频播放页，再通过 Chrome 扩展读取独立音频轨并转录",
        }
        if source_type in blocked:
            raise HTTPException(400, blocked[source_type])
        if source_type == "bilibili":
            try:
                url = canonical_bilibili_url(url)
            except BiliError as exc:
                raise HTTPException(400, str(exc)) from exc
        else:
            try:
                url = deps.validate_public_url(url)
            except PipelineError as exc:
                raise HTTPException(400, str(exc)) from exc
        existing = deps.find_task_by_source(user["id"], url)
        if existing:
            response.status_code = 200
            return {
                "id": existing["id"],
                "title": existing.get("title") or "B 站视频",
                "status": existing.get("status") or "pending",
                "stage": existing.get("stage") or "",
                "duplicate": True,
                "message": "这个 B 站视频已有任务，已直接复用",
            }
        deps.ensure_intake_capacity(user["id"])
        return deps.create_task(
            {
                "id": uuid.uuid4().hex,
                "owner_id": user["id"],
                "title": "B 站视频（解析中…）",
                "source_type": source_type,
                "source": url,
                "status": "pending",
                "stage": "排队等待处理",
                "language": payload.language,
            }
        )

    @router.post("/api/tasks/lookup")
    def task_lookup(payload: URLTaskInput, request: Request, response: Response) -> dict:
        import_cors(request, response)
        user = import_user(request)
        try:
            source_type, url = deps.classify_platform_url(
                deps.extract_platform_url(payload.url)
            )
        except PlatformURLError as exc:
            raise HTTPException(400, str(exc)) from exc
        existing = deps.find_task_by_source(user["id"], url)
        if not existing:
            return {"found": False, "source_type": source_type}
        return {
            "found": True,
            "task": {
                "id": existing["id"],
                "title": existing.get("title") or "已有视频任务",
                "source_type": existing.get("source_type") or source_type,
                "status": existing.get("status") or "pending",
                "stage": existing.get("stage") or "",
                "progress": int(existing.get("progress") or 0),
                "updated_at": existing.get("updated_at"),
            },
        }

    @router.post("/api/tasks/status")
    def imported_task_status(payload: TaskStatusInput, request: Request, response: Response) -> dict:
        import_cors(request, response)
        user = import_user(request)
        task = deps.get_task(payload.task_id, owner_id=user["id"])
        if not task:
            raise HTTPException(404, "任务不存在")
        task_summary = {
            key: task.get(key)
            for key in (
                "id",
                "title",
                "source_type",
                "status",
                "stage",
                "queue_position",
                "queue_eta_seconds",
                "updated_at",
            )
        }
        task_summary.update(
            {
                "title": task.get("title") or "视频任务",
                "source_type": task.get("source_type") or "",
                "status": task.get("status") or "pending",
                "stage": task.get("stage") or "",
                "progress": int(task.get("progress") or 0),
            }
        )
        return {"task": task_summary}

    @router.post("/api/tasks/url/probe")
    def probe_url_task(payload: URLTaskInput) -> dict:
        try:
            source_type, url = deps.classify_platform_url(
                deps.extract_platform_url(payload.url)
            )
        except PlatformURLError as exc:
            raise HTTPException(400, str(exc)) from exc
        messages = {
            "youtube": "YouTube 请连接 Chrome 扩展后从工作台发起；当前不提供服务器端探测",
            "douyin": "抖音由 Chrome 扩展读取页面自己的独立音频轨；当前不提供服务器端探测",
            "xiaoe": "小鹅通由 Chrome 扩展读取页面自己的独立音频轨；当前不提供服务器端探测",
        }
        if source_type in messages:
            raise HTTPException(400, messages[source_type])
        return {"source_type": source_type, "url": url, "requires_confirmation": False}

    def preflight(request: Request, response: Response) -> Response:
        import_cors(request, response)
        response.status_code = 204
        return response

    preflight_paths = (
        "/api/tasks/transcript-import",
        "/api/tasks/url",
        "/api/tasks/lookup",
        "/api/tasks/status",
        "/api/tasks/douyin-audio-import",
        "/api/tasks/xiaoe-audio-import",
        "/api/panel/{task_id}",
    )
    for path in preflight_paths:
        router.add_api_route(path, preflight, methods=["OPTIONS"])

    @router.post("/api/import-token")
    def issue_import_token(request: Request) -> dict:
        return {"token": deps.create_import_token(request.state.user["id"])}
    @router.delete("/api/import-token", status_code=204)
    def revoke_import_token(request: Request) -> Response:
        deps.clear_import_token(request.state.user["id"])
        return Response(status_code=204)
    @router.get("/api/import-token")
    def import_token_status(request: Request) -> dict:
        return {"configured": deps.has_import_token(request.state.user["id"])}

    @router.post("/api/tasks/transcript-import", status_code=202)
    def transcript_import(
        payload: TranscriptImportInput,
        request: Request,
        response: Response,
    ) -> dict:
        import_cors(request, response)
        user = import_user(request)
        try:
            if payload.segments:
                segments = deps.normalize_segments(payload.segments)
            else:
                segments = deps.parse_transcript_text(payload.text)
        except TranscriptImportError as exc:
            raise HTTPException(400, str(exc)) from exc
        source_url = (payload.url or "").strip()
        source_type = "upload"
        if source_url:
            try:
                source_type, source_url = deps.classify_platform_url(
                    deps.extract_platform_url(source_url)
                )
            except PlatformURLError as exc:
                raise HTTPException(400, str(exc)) from exc
        title = (payload.title or "").strip()
        if not title:
            title = "导入的字幕" if not source_url else "导入的字幕（原站链接已保存）"
        if source_url and (existing := deps.find_task_by_source(user["id"], source_url)):
            response.status_code = 200
            return {
                "id": existing["id"],
                "title": existing["title"],
                "segments": len(existing.get("segments") or []),
                "stage": existing.get("stage") or "",
                "status": existing.get("status") or "pending",
                "duplicate": True,
                "message": "这个视频已经导入过，已为你打开原任务",
            }
        deps.ensure_intake_capacity(user["id"])
        item = deps.create_task(
            {
                "id": uuid.uuid4().hex,
                "owner_id": user["id"],
                "title": title[:180],
                "source_type": source_type,
                "source": source_url or "(导入的字幕)",
                "status": "pending",
                "stage": "字幕已导入，等待整理",
                "language": payload.language,
                "segments": segments,
                "duration": max(
                    (float(segment["end"]) for segment in segments),
                    default=0.0,
                ),
                "imported_transcript": True,
                "subtitle_origin": payload.subtitle_origin if source_type == "bilibili" else "",
            }
        )
        return {
            "id": item["id"],
            "title": item["title"],
            "segments": len(segments),
            "stage": item.get("stage"),
            "status": item.get("status"),
        }

    def audio_import(payload: Any, request: Request, response: Response, *, kind: str) -> dict:
        if kind == "douyin":
            from videotranscriber.integrations.douyin import (
                DouyinBrowserSourceError as SourceError,
                canonical_douyin_source as canonical_source,
                download_audio_track,
            )

            suffix = ".m4a"
            fallback = "抖音视频"
        else:
            from videotranscriber.integrations.xiaoe import (
                XiaoeBrowserSourceError as SourceError,
                canonical_xiaoe_source as canonical_source,
                download_audio_track,
            )

            suffix = ".mp3"
            fallback = "小鹅通课程"
        import_cors(request, response)
        user = import_user(request)
        try:
            source_url = canonical_source(payload.source_url, payload.video_id)
        except SourceError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc

        @contextmanager
        def lock():
            if kind == "xiaoe":
                with serialise_xiaoe_import(user["id"], source_url):
                    yield
            else:
                yield

        with lock():
            existing = deps.find_task_by_source(user["id"], source_url)
            if existing:
                platform_name = "抖音" if kind == "douyin" else "小鹅通"
                response.status_code = 200
                return {
                    "id": existing["id"],
                    "title": existing["title"],
                    "stage": existing.get("stage") or "",
                    "status": existing.get("status") or "pending",
                    "duplicate": True,
                    "message": f"这个{platform_name}视频已经导入过，已为你打开原任务",
                }
            deps.ensure_intake_capacity(user["id"])
            task_id = uuid.uuid4().hex
            destination = deps.upload_dir() / f"{task_id}{suffix}"
            published = False
            try:
                kwargs = {"expected_duration": payload.duration}
                if kind == "xiaoe":
                    kwargs["source_url"] = source_url
                download_audio_track(payload.audio_url, destination, **kwargs)
                title = " ".join((payload.title or fallback).split())[:180] or fallback
                item = deps.create_task(
                    {
                        "id": task_id,
                        "owner_id": user["id"],
                        "title": title,
                        "source_type": kind,
                        "source": source_url,
                        "media_path": str(destination),
                        "status": "pending",
                        "stage": "独立音频轨已接收，等待转录",
                        "language": payload.language,
                        "duration": payload.duration,
                    }
                )
                published = True
                return {
                    "id": item["id"],
                    "title": item["title"],
                    "stage": item.get("stage"),
                    "status": item.get("status"),
                }
            except SourceError as exc:
                raise HTTPException(exc.status_code, str(exc)) from exc
            finally:
                if not published:
                    destination.unlink(missing_ok=True)

    @router.post("/api/tasks/douyin-audio-import", status_code=202)
    def douyin_audio_import(
        payload: DouyinAudioImportInput,
        request: Request,
        response: Response,
    ) -> dict:
        return audio_import(payload, request, response, kind="douyin")
    @router.post("/api/tasks/xiaoe-audio-import", status_code=202)
    def xiaoe_audio_import(
        payload: XiaoeAudioImportInput,
        request: Request,
        response: Response,
    ) -> dict:
        return audio_import(payload, request, response, kind="xiaoe")

    @router.get("/api/panel/{task_id}")
    def panel_task(task_id: str, request: Request, response: Response) -> dict:
        import_cors(request, response)
        token = (request.headers.get("x-import-token") or "").strip()
        owner_id = deps.user_id_for_import_token(token)
        owner = deps.get_user(owner_id) if owner_id else None
        if not owner or owner["status"] != "approved":
            raise HTTPException(401, "导入令牌无效、已被吊销或账号不可用")
        item = deps.get_task(task_id, owner_id=owner_id)
        if not item:
            raise HTTPException(404, "任务不存在")
        return {
            "id": item["id"],
            "status": item["status"],
            "stage": item.get("stage") or "",
            "progress": item.get("progress") or 0,
            "title": item.get("title") or "",
            "error": item.get("error") or "",
            "summary_md": item.get("summary_md") or "",
            "chapters": item.get("chapters") or [],
            "paragraphs": item.get("paragraphs") or [],
            "segments": item.get("segments") or [],
            "detail_url": f"/tasks/{item['id']}",
        }
    return router
