from __future__ import annotations

import ipaddress
import json
import mimetypes
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from media_limits import (
    MAX_MEDIA_BYTES, MediaLimitError, ensure_disk_capacity,
    validate_media_duration, validate_media_size,
)
from summary_exports import AIServiceError, generate_notes, semantic_paragraphs
from storage import UPLOAD_DIR, finish_claim, get_shared_ai_config, get_task, update_claim
ALLOWED_MEDIA = {
    ".mp3": {"audio/mpeg", "audio/mp3"}, ".wav": {"audio/wav", "audio/x-wav"},
    ".m4a": {"audio/mp4", "audio/x-m4a"}, ".aac": {"audio/aac"},
    ".ogg": {"audio/ogg", "video/ogg", "application/ogg"}, ".flac": {"audio/flac", "audio/x-flac"},
    ".mp4": {"video/mp4"}, ".mov": {"video/quicktime"}, ".webm": {"video/webm", "audio/webm"},
    ".mkv": {"video/x-matroska"}, ".avi": {"video/x-msvideo"},
}
_model_local = threading.local()


class PipelineError(Exception):
    """A safe, user-facing processing error."""


class ClaimLost(Exception):
    """Raised when a worker no longer owns the task lease."""


def sanitize_filename(name: str) -> str:
    clean = Path(name.replace("\\", "/")).name
    clean = "".join(c if c.isalnum() or c in "._- " else "_" for c in clean).strip(" .")
    return clean[:180] or "media"


def validate_media(name: str, content_type: str | None) -> tuple[str, str]:
    clean = sanitize_filename(name)
    ext = Path(clean).suffix.lower()
    mime = (content_type or "").split(";", 1)[0].strip().lower()
    if ext not in ALLOWED_MEDIA:
        raise PipelineError("不支持的媒体扩展名")
    if mime not in ALLOWED_MEDIA[ext]:
        raise PipelineError("文件扩展名与 MIME 类型不匹配")
    return clean, ext


def validate_public_url(value: str) -> str:
    if not value or not value.strip():
        raise PipelineError("URL 不能为空")
    try:
        parsed = urllib.parse.urlsplit(value.strip())
    except ValueError as exc:
        raise PipelineError("URL 格式无效") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise PipelineError("仅支持不含凭据的公开 http/https URL")
    try:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        infos = socket.getaddrinfo(parsed.hostname, port, type=socket.SOCK_STREAM)
    except (OSError, ValueError) as exc:
        raise PipelineError("URL 主机无法解析") from exc
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%", 1)[0])
        if not ip.is_global:
            raise PipelineError("URL 指向本机、私网或保留地址")
    return urllib.parse.urlunsplit(parsed)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


def download_public_media(url: str, task_id: str, worker_id: str) -> Path:
    current = validate_public_url(url)
    opener = urllib.request.build_opener(_NoRedirect)
    for _ in range(6):
        req = urllib.request.Request(current, headers={"User-Agent": "VideoTranscriber/0.2", "Accept": "audio/*,video/*"})
        try:
            response = opener.open(req, timeout=20)
        except urllib.error.HTTPError as exc:
            if exc.code in {301, 302, 303, 307, 308} and exc.headers.get("Location"):
                current = validate_public_url(urllib.parse.urljoin(current, exc.headers["Location"]))
                continue
            raise PipelineError(f"媒体下载失败（HTTP {exc.code}）") from exc
        except (OSError, urllib.error.URLError) as exc:
            raise PipelineError("媒体下载失败，请检查公开 URL") from exc
        with response:
            final_url = validate_public_url(response.geturl())
            filename = Path(urllib.parse.urlsplit(final_url).path).name or "remote-media"
            content_type = response.headers.get_content_type()
            clean, ext = validate_media(filename, content_type)
            declared = response.headers.get("Content-Length")
            if declared and int(declared) > MAX_MEDIA_BYTES:
                raise PipelineError("媒体超过大小限制")
            destination = UPLOAD_DIR / f"{task_id}{ext}"
            partial = destination.with_name(destination.name + ".part")
            total = 0
            published = False
            try:
                ensure_disk_capacity(UPLOAD_DIR)
                with partial.open("xb") as output:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        validate_media_size(total)
                        ensure_disk_capacity(UPLOAD_DIR, len(chunk))
                        output.write(chunk)
                if total == 0:
                    raise PipelineError("媒体内容为空")
                partial.replace(destination)
                _claim_update(task_id, worker_id, title=clean, media_path=str(destination))
                published = True
                return destination
            except MediaLimitError as exc:
                raise PipelineError(str(exc)) from exc
            finally:
                partial.unlink(missing_ok=True)
                if not published:
                    destination.unlink(missing_ok=True)
    raise PipelineError("媒体重定向次数过多")


def probe_media(path: Path) -> float:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        raise PipelineError("缺少 ffprobe；请安装 ffmpeg 后重试")
    try:
        result = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)],
            check=True, capture_output=True, text=True, timeout=60,
        )
        duration = float(json.loads(result.stdout)["format"]["duration"])
    except (subprocess.SubprocessError, ValueError, KeyError, json.JSONDecodeError) as exc:
        raise PipelineError("媒体探测失败：文件可能损坏或格式不受支持") from exc
    try:
        validate_media_size(path.stat().st_size)
        return validate_media_duration(duration)
    except (OSError, MediaLimitError) as exc:
        raise PipelineError(str(exc)) from exc


_SENTENCE_PUNCT = "，。！？；,.!?;"


def _word_span(words: list[Any]) -> dict[str, Any]:
    return {
        "start": round(float(words[0].start), 3),
        "end": round(float(words[-1].end), 3),
        "text": "".join(w.word for w in words).strip(),
    }


def _resplit_by_punctuation(raw_segments: list[Any]) -> list[dict[str, Any]]:
    words = [w for seg in raw_segments for w in (getattr(seg, "words", None) or [])]
    if not words:
        return []
    spans: list[dict[str, Any]] = []
    buffer: list[Any] = []
    for word in words:
        buffer.append(word)
        if any(p in word.word for p in _SENTENCE_PUNCT):
            spans.append(_word_span(buffer))
            buffer = []
    if buffer:
        spans.append(_word_span(buffer))
    return [s for s in spans if s["text"]]


def _claim_update(task_id: str, worker_id: str, **changes: Any) -> None:
    if not update_claim(task_id, worker_id, **changes):
        raise ClaimLost("task lease is no longer owned")


def _load_whisper_model() -> tuple[str, Any]:
    model_name = os.getenv("WHISPER_MODEL", "large-v3-turbo")
    device = os.getenv("WHISPER_DEVICE", "cpu")
    compute_type = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
    key = (model_name, device, compute_type)
    if getattr(_model_local, "key", None) == key:
        return _model_local.engine, _model_local.model
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError:
        WhisperModel = None  # type: ignore
    if WhisperModel is not None:
        cpu_threads = max(1, int(os.getenv("WHISPER_CPU_THREADS", "2")))
        model = WhisperModel(model_name, device=device, compute_type=compute_type, cpu_threads=cpu_threads)
        engine = "faster-whisper"
    else:
        try:
            import whisper  # type: ignore
        except ImportError as exc:
            raise PipelineError("缺少 Whisper 引擎；请安装 faster-whisper 或 openai-whisper 后重试") from exc
        model = whisper.load_model(model_name)
        engine = "openai-whisper"
    _model_local.key, _model_local.engine, _model_local.model = key, engine, model
    return engine, model


def transcribe_media(path: Path, language: str, on_progress: Any = None, total_seconds: float | None = None) -> tuple[list[dict[str, Any]], str]:
    try:
        engine, model = _load_whisper_model()
        if engine == "faster-whisper":
            prompt = os.getenv("WHISPER_INITIAL_PROMPT", "").strip() or None
            raw, info = model.transcribe(str(path), language=None if language == "auto" else language, vad_filter=True, initial_prompt=prompt, word_timestamps=bool(prompt))
            raw_segments = []
            for seg in raw:  # 生成器边转边出:借机上报真实进度,进度条才不是摆设
                raw_segments.append(seg)
                if on_progress and total_seconds:
                    on_progress(min(1.0, float(seg.end) / max(total_seconds, 0.1)))
            segments = _resplit_by_punctuation(raw_segments) if prompt else []
            if not segments:
                segments = [{"start": round(float(s.start), 3), "end": round(float(s.end), 3), "text": s.text.strip()} for s in raw_segments if s.text.strip()]
            return segments, str(info.language)
        result = model.transcribe(str(path), language=None if language == "auto" else language)
        segments = [{"start": round(float(s["start"]), 3), "end": round(float(s["end"]), 3), "text": str(s["text"]).strip()} for s in result.get("segments", []) if str(s.get("text", "")).strip()]
        return segments, str(result.get("language") or language)
    except (PipelineError, ClaimLost):
        raise
    except Exception as exc:
        raise PipelineError("Whisper 转录失败；请检查模型、内存或媒体格式") from exc


def _shared_ai_config() -> dict[str, str] | None:
    """全站共享 AI:站长在网页设的(DB)优先,回落环境变量 .env.local(bootstrap)。
    与 app._shared_ai_config 同序;worker 每个任务重新读,站长改配置即时生效不用重启。"""
    stored = get_shared_ai_config()
    if stored:
        return stored
    key = os.getenv("AI_API_KEY", "").strip()
    if not key:
        return None
    return {"key": key, "base_url": os.getenv("AI_BASE_URL", "").strip(), "model": os.getenv("AI_MODEL", "").strip()}


def _transcribe_reporter(task_id: str, worker_id: str, lo: int = 55, hi: int = 69):
    """转录阶段的节流进度上报:只在百分比前进且距上次 ≥2 秒时写库。"""
    state = {"pct": -1, "at": 0.0}

    def report(fraction: float) -> None:
        pct = int(lo + max(0.0, min(1.0, fraction)) * (hi - lo))
        now = time.monotonic()
        if pct > state["pct"] and now - state["at"] >= 2.0:
            state["pct"], state["at"] = pct, now
            _claim_update(task_id, worker_id, progress=pct)

    return report


def _finalize_task(task_id: str, worker_id: str, title: str, segments: list[dict[str, Any]], *, duration: float, language: str) -> None:
    """一次性出片(0.8.0):转录完先落库(70%,页面立即可读),再用站长共享 key
    做语义分段(72~84%)与 AI 笔记+章节(86~95%)。AI 是增值层,软失败绝不砸任务:
    降级成启发式分段+机械笔记照样交付,详情页可手动补跑。"""
    _claim_update(task_id, worker_id, progress=70, error=None, duration=duration, language=language, segments=segments)
    shared_ai = _shared_ai_config()
    if shared_ai:
        try:
            boundaries = semantic_paragraphs(
                segments, ai_config=shared_ai,
                on_window=lambda done, total: _claim_update(
                    task_id, worker_id, progress=min(84, 72 + int(12 * done / max(total, 1)))
                ),
            )
            _claim_update(task_id, worker_id, paragraphs=boundaries)
        except AIServiceError:
            pass  # 共享站抽风:保留启发式分段
    _claim_update(task_id, worker_id, progress=86)
    notes = generate_notes(title, segments, ai_config=shared_ai)  # 有共享配置即真 AI 笔记,内部自带机械版降级
    _claim_update(task_id, worker_id, progress=95, chapters=notes["chapters"], summary_md=notes["summary_md"])


def _process_bilibili(task_id: str, worker_id: str, task: dict[str, Any]) -> None:
    """B 站分层通路:字幕秒拉(通路A,需 cookie)→ 音频+Whisper(通路B,兜底)。"""
    from bilibili_source import BiliError, download_audio, fetch_subtitle_segments, resolve

    try:
        info = resolve(task["source"])
    except BiliError as exc:
        raise PipelineError(str(exc)) from exc
    try:
        source_duration = validate_media_duration(float(info["duration"]))
    except (TypeError, ValueError, MediaLimitError) as exc:
        raise PipelineError(str(exc)) from exc
    _claim_update(task_id, worker_id, title=info["title"], duration=source_duration, progress=25)
    segments = fetch_subtitle_segments(info["aid"], info["cid"])
    if segments:
        _finalize_task(task_id, worker_id, info["title"], segments, duration=float(info["duration"]), language="zh")
        return
    _claim_update(task_id, worker_id, progress=35)
    try:
        path = download_audio(info["aid"], info["cid"], task_id, MAX_MEDIA_BYTES)
    except BiliError as exc:
        raise PipelineError(str(exc)) from exc
    # 零存储策略(0.6.4 用户拍板):B站不落视频、media_path 永不设置;
    # 只临时拉最低码率音频喂 Whisper,无论成败转完即删。
    # 详情页画面由前端 B站 iframe 嵌入提供,时间戳跳转 = iframe 带 t= 重载 / 原站深链。
    try:
        _claim_update(task_id, worker_id, progress=45)
        try:
            duration = probe_media(path)
        except PipelineError:
            # 探测偶发失败(高负载下 ffprobe 超时等)不再一票否决:
            # 退回 resolve 已验证的平台时长,文件好坏交给 Whisper 做最终裁决
            duration = source_duration
        _claim_update(task_id, worker_id, duration=duration, progress=55)
        segments, language = transcribe_media(
            path, task.get("language") or "auto",
            on_progress=_transcribe_reporter(task_id, worker_id), total_seconds=duration,
        )
    finally:
        path.unlink(missing_ok=True)
    if not segments:
        raise PipelineError("转录未产生文本；请确认媒体包含清晰语音")
    _finalize_task(task_id, worker_id, info["title"], segments, duration=duration, language=language)


def process_task(task_id: str, worker_id: str) -> None:
    try:
        task = get_task(task_id)
        if not task or task.get("status") != "processing" or task.get("worker_id") != worker_id:
            return
        _claim_update(task_id, worker_id, progress=10, error=None)
        if task["source_type"] == "bilibili":
            _process_bilibili(task_id, worker_id, task)
        else:
            temporary_media = False
            title = task.get("title") or "转录总结"
            if task["source_type"] in {"youtube", "douyin"}:
                from platform_downloader import PlatformDownloadError, download_platform_media

                try:
                    downloaded = download_platform_media(task["source"], task_id)
                except PlatformDownloadError as exc:
                    raise PipelineError(str(exc)) from exc
                # 修 bug:download_platform_media 返回 DownloadedMedia,此前整个对象被当路径
                # 存进 media_path 又喂给 probe_media,通路必炸、标题永远停在“解析中”。
                # 同时落地零存储(全平台深链模式):平台音频只临时喂 Whisper、转完即删,
                # media_path 永不设置;画面回原站看,时间戳走深链定位。
                path = downloaded.path
                title = (downloaded.title or title).strip() or title
                temporary_media = True
                _claim_update(task_id, worker_id, title=title, duration=downloaded.duration, progress=35)
            elif task["source_type"] == "url":
                path = download_public_media(task["source"], task_id, worker_id)
            else:
                path = Path(task["media_path"])
            _claim_update(task_id, worker_id, progress=35)
            try:
                duration = probe_media(path)
                _claim_update(task_id, worker_id, duration=duration, progress=50)
                segments, language = transcribe_media(
                    path, task.get("language") or "auto",
                    on_progress=_transcribe_reporter(task_id, worker_id), total_seconds=duration,
                )
            finally:
                if temporary_media:
                    path.unlink(missing_ok=True)
            if not segments:
                raise PipelineError("转录未产生文本；请确认媒体包含清晰语音")
            _finalize_task(task_id, worker_id, title, segments, duration=duration, language=language)
        finish_claim(task_id, worker_id, "success")
    except ClaimLost:
        return
    except PipelineError as exc:
        finish_claim(task_id, worker_id, "failed", str(exc))
    except Exception:
        finish_claim(task_id, worker_id, "failed", "处理失败；请检查媒体与运行依赖后重试")
