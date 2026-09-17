"""Transcription pipeline orchestration executed by background workers."""

from __future__ import annotations

import ipaddress
import json
import logging
import math
import mimetypes
import os
import shutil
import socket
import subprocess
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, NamedTuple

from videotranscriber.domain.transcript_sentences import _sentence_boundary
from videotranscriber.integrations import dashscope_asr, siliconflow_asr
from videotranscriber.domain.asr_errors import CloudASRError
from videotranscriber.services import asr_notices
from videotranscriber.domain.media_limits import (
    MAX_MEDIA_BYTES, MediaLimitError, ensure_disk_capacity,
    validate_media_duration, validate_media_size,
)
from videotranscriber.services.content import (
    AIServiceError, correct_transcript_terms, generate_notes, local_notes, notes_workload, semantic_paragraphs,
)
from videotranscriber.infrastructure.storage import (
    UPLOAD_DIR, finish_claim, get_shared_ai_config, get_summary_evidence, get_task,
    record_failed_summary_job, save_summary_evidence, update_claim,
)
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


def _host_points_internal(host: str) -> bool:
    """host 是否指向本机/内网/保留段。纯解析、【不做 DNS】(坑①:Clash Fake-IP 下把域名解析成
    198.18.x 保留段会误杀 youtube/抖音)。除 IP 字面量外用 inet_aton 规范化整数/短式 IPv4;域名一律放行。
    (与 app._host_points_internal 同逻辑;此处独立一份,避免 app↔media_pipeline 循环导入。)"""
    host = (host or "").strip().strip("[]").lower()
    if not host:
        return False
    try:
        return not ipaddress.ip_address(host).is_global
    except ValueError:
        pass
    try:
        return not ipaddress.ip_address(socket.inet_aton(host)).is_global
    except (OSError, ValueError):
        pass
    return host == "localhost" or host.endswith(".local")


def validate_public_url(value: str) -> str:
    if not value or not value.strip():
        raise PipelineError("URL 不能为空")
    try:
        parsed = urllib.parse.urlsplit(value.strip())
    except ValueError as exc:
        raise PipelineError("URL 格式无效") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise PipelineError("仅支持不含凭据的公开 http/https URL")
    # 【不做 DNS 解析】(坑①:Fake-IP 下 getaddrinfo 会把 youtube/抖音 解析成 198.18.x 保留段而误杀)。
    # 只拦 IP 字面量与数字/短式 IPv4 写法指向本机/内网/保留段；平台专用入口另有域名白名单。
    if _host_points_internal(parsed.hostname):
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


def _word_span(words: list[Any]) -> dict[str, Any]:
    return {
        "start": round(float(words[0].start), 3),
        "end": round(float(words[-1].end), 3),
        "text": "".join(w.word for w in words).strip(),
    }


def _resplit_by_punctuation(raw_segments: list[Any]) -> list[dict[str, Any]]:
    spans: list[dict[str, Any]] = []
    buffer: list[Any] = []
    for index, segment in enumerate(raw_segments):
        words = getattr(segment, "words", None) or []
        if not words:
            # Alignment may be missing for just one decoded segment. Keep its
            # text and timing instead of silently dropping it from the transcript.
            if buffer:
                spans.append(_word_span(buffer))
                buffer = []
            if segment.text.strip():
                spans.append({
                    "start": round(float(segment.start), 3),
                    "end": round(float(segment.end), 3),
                    "text": segment.text.strip(),
                })
            continue
        for word_index, word in enumerate(words):
            buffer.append(word)
            next_words = words[word_index + 1 : word_index + 2]
            if not next_words and index + 1 < len(raw_segments):
                # An unaligned segment interrupts lookahead; never skip its text.
                next_words = getattr(raw_segments[index + 1], "words", None) or []
            next_text = next_words[0].word if next_words else ""
            if _sentence_boundary(word.word, next_text):
                spans.append(_word_span(buffer))
                buffer = []
    if buffer:
        spans.append(_word_span(buffer))
    return [s for s in spans if s["text"]]


def _claim_update(task_id: str, worker_id: str, *, expected_content_revision: int | None = None,
                  **changes: Any) -> None:
    if not update_claim(task_id, worker_id, expected_content_revision=expected_content_revision, **changes):
        raise ClaimLost("task lease is no longer owned")


def _load_whisper_model() -> tuple[str, Any]:
    model_name = os.getenv("WHISPER_MODEL", "large-v3-turbo")
    device = os.getenv("WHISPER_DEVICE", "cpu")
    compute_type = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
    key = ("faster-whisper", model_name, device, compute_type, os.getenv("WHISPER_CPU_THREADS", "2"))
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


def _transcribe_whisper(path: Path, language: str, on_progress: Any = None, total_seconds: float | None = None) -> tuple[list[dict[str, Any]], str]:
    try:
        word_mode = os.getenv("WHISPER_WORD_TIMESTAMPS", "auto")
        if word_mode not in {"auto", "on", "off"}:
            raise PipelineError("WHISPER_WORD_TIMESTAMPS 只支持 auto、on、off")
        engine, model = _load_whisper_model()
        if engine == "faster-whisper":
            prompt = os.getenv("WHISPER_INITIAL_PROMPT", "").strip() or None
            want_words = bool(prompt) if word_mode == "auto" else word_mode == "on"
            # faster-whisper 默认 beam_size=5:每个片段同时跑 5 条候选路径再挑最好的。
            # 在没有 GPU 的机器上这几乎是纯浪费——耗时约为贪心解码(=1)的 1.5~2 倍,
            # 而 turbo 模型 + VAD 的中文准确率差异很小。想换回质量优先就把这个值调回 5。
            beam_size = max(1, int(os.getenv("WHISPER_BEAM_SIZE", "1")))
            raw, info = model.transcribe(
                str(path), language=None if language == "auto" else language,
                vad_filter=True, hotwords=prompt, condition_on_previous_text=False,
                word_timestamps=want_words, beam_size=beam_size,
            )
            raw_segments = []
            for seg in raw:  # 生成器边转边出:借机上报真实进度,进度条才不是摆设
                raw_segments.append(seg)
                if on_progress and total_seconds:
                    on_progress(min(1.0, float(seg.end) / max(total_seconds, 0.1)))
            segments = _resplit_by_punctuation(raw_segments) if want_words else []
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



_SENSEVOICE_RELEASE = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
_logger = logging.getLogger(__name__)
# The standalone worker has no logging configuration; persist routing decisions to stderr.
if not _logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(asctime)s %(threadName)s %(message)s"))
    _logger.addHandler(_handler)
_logger.setLevel(logging.INFO)
_logger.propagate = False


def _load_sensevoice_model():
    directory = Path(os.getenv("SENSEVOICE_DIR", "data/models/sensevoice")).expanduser()
    for name in ("model.int8.onnx", "tokens.txt", "silero_vad.onnx"):
        if not (directory / name).is_file():
            raise PipelineError(
                f"缺少 {directory / name}；请下载 {_SENSEVOICE_RELEASE}.tar.bz2 中的 "
                f"model.int8.onnx、tokens.txt，以及 silero_vad.onnx，放到 {directory}。"
                "下载地址：https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models；"
                "必须使用 2024-07-17 版（2025-09-09 版没有标点）。"
            )
    import sherpa_onnx
    threads = max(1, int(os.getenv("WHISPER_CPU_THREADS", "2")))
    key = ("sensevoice", str(directory.resolve()), threads)
    # Keep each engine cached per worker slot, including after a routing fallback.
    cache = getattr(_model_local, "sensevoice", None)
    if cache and cache[0] == key:
        return cache[1], directory
    model = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(directory / "model.int8.onnx"), tokens=str(directory / "tokens.txt"),
        num_threads=threads, use_itn=True,
    )
    _model_local.sensevoice = (key, model)
    return model, directory


def _sensevoice_spans(result, begin: float, end: float) -> list[dict[str, Any]]:
    tokens, timestamps = list(result.tokens), list(result.timestamps)
    if len(tokens) != len(timestamps) or (result.text.strip() and not tokens):
        raise PipelineError("SenseVoice 未返回逐字时间戳；请检查是否使用指定的 2024-07-17 模型")
    spans = []
    buffer = ""
    start = begin
    previous = begin
    for i, (token, timestamp) in enumerate(zip(tokens, timestamps)):
        at = begin + float(timestamp)
        if not math.isfinite(at) or at < previous or at > end:
            raise PipelineError("SenseVoice 返回了无效的逐字时间戳")
        previous = at
        if token.startswith("<|") and token.endswith("|>"):
            continue
        if not buffer:
            start = at
        buffer += token.replace("▁", " ")
        next_token = tokens[i + 1].replace("▁", "") if i + 1 < len(tokens) else ""
        if _sentence_boundary(token, next_token) or i == len(tokens) - 1:
            stop = min(end, begin + float(timestamps[i + 1])) if i + 1 < len(tokens) else end
            # Equal timestamps (often punctuation) stay in the same sentence.
            if buffer.strip() and stop > start:
                spans.append({"start": float(start), "end": float(stop), "text": buffer.strip()})
                buffer = ""
    if buffer.strip() and end > start:
        spans.append({"start": float(start), "end": float(end), "text": buffer.strip()})
    return spans


def _transcribe_sensevoice(path: Path, on_progress=None, total_seconds=None):
    import numpy as np
    import sherpa_onnx
    recognizer, directory = _load_sensevoice_model()
    config = sherpa_onnx.VadModelConfig()
    config.silero_vad.model = str(directory / "silero_vad.onnx")
    config.silero_vad.threshold = 0.5
    config.silero_vad.min_silence_duration = 0.25
    config.silero_vad.max_speech_duration = 20.0
    config.sample_rate = 16000
    vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=180)
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        check=True, capture_output=True,
    ).stdout
    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    duration = total_seconds or len(samples) / 16000
    segments, languages = [], {}

    def drain():
        while not vad.empty():
            speech = vad.front
            begin, end = speech.start / 16000, (speech.start + len(speech.samples)) / 16000
            stream = recognizer.create_stream()
            stream.accept_waveform(16000, speech.samples)
            recognizer.decode_stream(stream)
            lang = str(stream.result.lang).removeprefix("<|").removesuffix("|>")
            languages[lang] = languages.get(lang, 0.0) + end - begin
            segments.extend(_sensevoice_spans(stream.result, begin, end))
            vad.pop()
            if on_progress and duration:
                on_progress(min(1.0, end / duration))

    for offset in range(0, len(samples), 512):
        vad.accept_waveform(samples[offset:offset + 512])
        drain()
    vad.flush()
    drain()
    return segments, languages


class TranscriptionResult(NamedTuple):
    segments: list[dict[str, Any]]
    language: str
    reference_segments: list[dict[str, Any]]
    engine: str
    fallbacks: list[dict[str, str]]


def transcribe_media(path: Path, language: str, on_progress: Any = None, total_seconds: float | None = None) -> TranscriptionResult:
    cloud = os.getenv("ASR_CLOUD", "")
    providers = cloud.split(",") if cloud else []
    if any(provider not in {"dashscope", "siliconflow"} for provider in providers) or len(providers) != len(set(providers)):
        raise PipelineError("ASR_CLOUD 只支持 dashscope、siliconflow 的不重复逗号列表或留空")
    fallbacks = []
    vad_model = Path(os.getenv("SENSEVOICE_DIR", "data/models/sensevoice")).expanduser() / "silero_vad.onnx"
    adapters = {"dashscope": dashscope_asr, "siliconflow": siliconflow_asr}
    for provider in providers:
        api_key = os.getenv(f"{provider.upper()}_API_KEY", "").strip()
        if not api_key or not vad_model.is_file():
            continue
        began = time.monotonic()
        chunks = 0

        def cloud_progress(fraction):
            nonlocal chunks
            chunks += 1
            if on_progress:
                on_progress(fraction)

        try:
            segments = adapters[provider].transcribe(path, api_key, vad_model=vad_model, on_progress=cloud_progress)
            detected = language
            if language == "auto":
                body = [c for segment in segments for c in segment["text"] if c.isalnum()]
                cjk = sum("CJK" in unicodedata.name(c, "") for c in body)
                detected = "zh" if cjk > len(body) / 2 else "en"
        except ClaimLost:
            raise
        except Exception as exc:
            error = exc if isinstance(exc, CloudASRError) else CloudASRError(provider)
            _logger.info("transcription task=%s engine=%s fallback=%s:%s",
                         getattr(on_progress, "task_id", "direct"), provider, error.kind, error.code)
            fallbacks.append({"provider": provider, "kind": error.kind})
            asr_notices.record_failure(provider, error.kind, error.code)
            continue
        asr_notices.record_success(provider)
        _logger.info("transcription task=%s engine=%s chunks=%d seconds=%.1f",
                     getattr(on_progress, "task_id", "direct"), provider, chunks, time.monotonic() - began)
        return TranscriptionResult(segments, detected, [], provider, fallbacks)
    engine = os.getenv("TRANSCRIBE_ENGINE", "faster-whisper")
    if engine not in {"faster-whisper", "sensevoice"}:
        raise PipelineError("TRANSCRIBE_ENGINE 只支持 faster-whisper、sensevoice")
    gates = []
    density = None
    reference_segments = []
    try:
        if providers and engine == "sensevoice":
            segments, languages = _transcribe_sensevoice(path, on_progress, total_seconds)
            detected = language if language != "auto" else (max(languages, key=languages.get) if languages else "auto")
            _logger.info("transcription task=%s engine=sensevoice gates=cloud_configured",
                         getattr(on_progress, "task_id", "direct"))
            if on_progress:
                on_progress(1.0)
            return TranscriptionResult(segments, detected, [], "sensevoice", fallbacks)
        if engine == "sensevoice" and language in {"auto", "zh", "yue"}:
            limit = float(os.getenv("SENSEVOICE_LATIN_LIMIT", "0.08"))
            if not math.isfinite(limit) or not 0 <= limit <= 1:
                raise PipelineError("SENSEVOICE_LATIN_LIMIT 必须是 0 到 1 之间的比例")
            # Reserve half the progress range until routing is settled.
            progress = (lambda value: on_progress(value * 0.5)) if on_progress and language == "auto" else on_progress
            segments, languages = _transcribe_sensevoice(path, progress, total_seconds)
            body = [c for s in segments for c in s["text"] if c.isalnum()]
            density = sum("LATIN" in unicodedata.name(c, "") and c.isalpha() for c in body) / max(1, len(body))
            if language == "auto":
                if languages.get("zh", 0) + languages.get("yue", 0) <= sum(languages.values()) / 2:
                    gates.append("language")
                if density > limit:
                    gates.append("latin_density")
            if not gates:
                detected = max(languages, key=languages.get) if languages else language
                _logger.info("transcription task=%s engine=sensevoice latin_density=%.4f gates=none", getattr(on_progress, "task_id", "direct"), density)
                if on_progress:
                    on_progress(1.0)
                return TranscriptionResult(segments, detected, [], "sensevoice", fallbacks)
            reference_segments = segments
        elif engine == "sensevoice":
            gates.append("explicit_language")
        _logger.info("transcription task=%s engine=faster-whisper latin_density=%s gates=%s", getattr(on_progress, "task_id", "direct"), density, ",".join(gates) or "none")
        progress = (lambda value: on_progress(0.5 + value * 0.5)) if on_progress and density is not None else on_progress
        segments, detected = _transcribe_whisper(path, language, progress, total_seconds)
        return TranscriptionResult(segments, detected, reference_segments, "faster-whisper", fallbacks)
    except (PipelineError, ClaimLost):
        raise
    except Exception as exc:
        raise PipelineError("转录失败；请检查引擎依赖、模型、内存或媒体格式") from exc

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
            _claim_update(task_id, worker_id, progress=pct, stage="语音转文字")

    report.task_id = task_id
    return report


def _finalize_task(task_id: str, worker_id: str, title: str, segments: list[dict[str, Any]], *,
                   owner_id: str, duration: float, language: str, expected_content_revision: int,
                   correct_terms: bool = False, reference_segments: list[dict[str, Any]] | None = None) -> bool:
    """一次性出片(0.8.0):转录完先落库(70%,页面立即可读),再用站长共享 key
    做语义分段(72~84%)与 AI 笔记+章节(86~95%)。AI 是增值层,软失败绝不砸任务:
    降级成启发式分段+确定性章节照样交付,但绝不把机械稿伪装成 AI 笔记。"""
    shared_ai = _shared_ai_config()
    applied = []
    if correct_terms:
        _claim_update(
            task_id, worker_id, progress=69, stage="校正术语",
            expected_content_revision=expected_content_revision,
        )
        if shared_ai:
            try:
                segments, applied, rejected = correct_transcript_terms(
                    title, segments, ai_config=shared_ai, reference_segments=reference_segments,
                )
                _logger.info("term correction task=%s proposed=%d applied=%d rejected=%d",
                             task_id, len(applied) + rejected, len(applied), rejected)
            except AIServiceError:
                _logger.warning("term correction failed task=%s; keeping original transcript", task_id)
        else:
            _logger.warning("term correction skipped task=%s; shared AI is not configured", task_id)
    _claim_update(
        task_id, worker_id, progress=70, stage="整理转录文本",
        error=None, duration=duration, language=language, segments=segments,
        expected_content_revision=expected_content_revision,
    )
    # The source write above increments the revision in the same SQL UPDATE.  Every subsequent
    # AI result below was calculated from precisely this version and must be conditionally saved.
    transcript_revision = expected_content_revision + 1
    if applied:
        _claim_update(task_id, worker_id, terms=applied, expected_content_revision=transcript_revision)
    if shared_ai:
        try:
            boundaries = semantic_paragraphs(
                segments, ai_config=shared_ai,
                on_window=lambda done, total: _claim_update(
                    task_id, worker_id, stage="语义分段",
                    progress=min(84, 72 + int(12 * done / max(total, 1)))
                ),
            )
            if not update_claim(
                task_id, worker_id, paragraphs=boundaries,
                expected_content_revision=transcript_revision,
            ):
                # The task is still owned but its text changed while the AI call was running.
                # Do not revive a stale paragraph map or proceed to generate notes from it.
                return False
        except AIServiceError:
            pass  # 共享站抽风:保留启发式分段
    _claim_update(task_id, worker_id, progress=86, stage="生成笔记与章节")
    try:
        def notes_progress(stage: str, completed: int, total: int) -> None:
            progress = min(94, 86 + int(8 * max(0, completed) / max(1, total)))
            _claim_update(
                task_id, worker_id, progress=progress, stage=stage,
                expected_content_revision=transcript_revision,
            )

        def evidence_get(index: int, total: int, signature: str) -> str | None:
            return get_summary_evidence(
                task_id, owner_id, content_revision=transcript_revision,
                template="general", chunk_index=index, chunk_total=total,
                chunk_signature=signature,
            )

        def evidence_save(index: int, total: int, signature: str, evidence: str) -> None:
            if not save_summary_evidence(
                task_id, owner_id, content_revision=transcript_revision,
                template="general", chunk_index=index, chunk_total=total,
                chunk_signature=signature, evidence=evidence,
            ):
                raise ClaimLost("task content changed while saving summary evidence")

        if notes_workload(segments)["background"]:
            notes = generate_notes(
                title, segments, ai_config=shared_ai, on_progress=notes_progress,
                evidence_get=evidence_get, evidence_save=evidence_save,
            )
        else:
            # Keep the short-video path as small and synchronous as before.  The extended
            # callbacks exist specifically for multi-call long summaries.
            notes = generate_notes(title, segments, ai_config=shared_ai)
    except AIServiceError as error:
        # 字幕已经安全落库。共享 AI 暂时不可用时保留任务成功和本地章节，summary_md
        # 必须为空，让详情页明确显示“尚无 AI 笔记”并允许用户稍后重试。
        fallback = local_notes(title, segments)
        notes = {"chapters": fallback["chapters"], "summary_md": ""}
        # 但「空」本身不会说话：只有空笔记时，详情页看起来像是从来没试过生成。
        # 把原因记成一条终态 summary_job，详情页据此显示“这次生成没成功 + 原因 + 重新生成”。
        _logger.warning("auto notes failed task=%s reason=%s", task_id, error)
        try:
            record_failed_summary_job(
                task_id, owner_id, error=str(error),
                content_revision=transcript_revision,
            )
        except Exception:  # noqa: BLE001 —— 记录失败不能反过来砸掉已经成功的转录
            _logger.exception("could not record auto notes failure task=%s", task_id)
    if not update_claim(
        task_id, worker_id, progress=95, stage="保存结果",
        chapters=notes["chapters"], summary_md=notes["summary_md"],
        expected_content_revision=transcript_revision,
    ):
        # See the paragraph branch above.  finish_claim may still mark the current (edited)
        # transcript successful; it must not attach this old result to it.
        return False
    return True


def _process_bilibili(task_id: str, worker_id: str, task: dict[str, Any]) -> None:
    """B 站分层通路:字幕秒拉(通路A,需 cookie)→ 音频+Whisper(通路B,兜底)。"""
    from videotranscriber.integrations.bilibili import (
        BiliError, download_audio, fetch_subtitle_segments, resolve,
    )

    try:
        info = resolve(task["source"])
    except BiliError as exc:
        raise PipelineError(str(exc)) from exc
    try:
        source_duration = validate_media_duration(float(info["duration"]))
    except (TypeError, ValueError, MediaLimitError) as exc:
        raise PipelineError(str(exc)) from exc
    _claim_update(
        task_id, worker_id, title=info["title"], duration=source_duration,
        progress=25, stage="检测 B 站字幕",
    )
    subtitle = fetch_subtitle_segments(info["aid"], info["cid"], with_origin=True)
    if subtitle:
        segments, origin = subtitle
        _claim_update(task_id, worker_id, asr_engine="subtitle", asr_fallbacks=[], subtitle_origin=origin)
        _finalize_task(
            task_id, worker_id, info["title"], segments, owner_id=str(task.get("owner_id") or ""),
            duration=float(info["duration"]), language="zh",
            expected_content_revision=int(task.get("content_revision") or 0),
        )
        return
    _claim_update(task_id, worker_id, progress=35, stage="未找到字幕，获取音频")
    try:
        path = download_audio(info["aid"], info["cid"], task_id, MAX_MEDIA_BYTES)
    except BiliError as exc:
        raise PipelineError(str(exc)) from exc
    # 零存储策略(0.6.4 用户拍板):B站不落视频、media_path 永不设置;
    # 只临时拉最低码率音频喂 Whisper,无论成败转完即删。
    # 详情页画面由前端 B站 iframe 嵌入提供,时间戳跳转 = iframe 带 t= 重载 / 原站深链。
    try:
        _claim_update(task_id, worker_id, progress=45, stage="校验临时音频")
        try:
            duration = probe_media(path)
        except PipelineError:
            # 探测偶发失败(高负载下 ffprobe 超时等)不再一票否决:
            # 退回 resolve 已验证的平台时长,文件好坏交给 Whisper 做最终裁决
            duration = source_duration
        _claim_update(task_id, worker_id, duration=duration, progress=55, stage="语音转文字")
        segments, language, reference_segments, asr_engine, asr_fallbacks = transcribe_media(
            path, task.get("language") or "auto",
            on_progress=_transcribe_reporter(task_id, worker_id), total_seconds=duration,
        )
    finally:
        path.unlink(missing_ok=True)
    if not segments:
        raise PipelineError("转录未产生文本；请确认媒体包含清晰语音")
    _claim_update(task_id, worker_id, asr_engine=asr_engine, asr_fallbacks=asr_fallbacks)
    _finalize_task(
        task_id, worker_id, info["title"], segments, owner_id=str(task.get("owner_id") or ""),
        duration=duration, language=language,
        correct_terms=True, reference_segments=reference_segments,
        expected_content_revision=int(task.get("content_revision") or 0),
    )


def _process_imported(task_id: str, worker_id: str, task: dict[str, Any]) -> None:
    """外部导入的字幕(粘贴 / bookmarklet):文字已在建任务时落库,这里只跑 AI 加工。

    不下载、不转录、不出网——正因为出口 IP 被 YouTube 拦(见 transcript_import 模块说明),
    取字幕这一步已经由用户自己的浏览器完成。零存储:media_path 始终为空。
    """
    segments = task.get("segments") or []
    if not segments:
        raise PipelineError("导入的字幕为空")
    duration = max((float(segment.get("end") or 0) for segment in segments), default=0.0)
    _claim_update(task_id, worker_id, progress=60, stage="整理导入的字幕", duration=duration,
                  asr_engine="subtitle", asr_fallbacks=[])
    _finalize_task(
        task_id, worker_id, task.get("title") or "导入的字幕", segments,
        owner_id=str(task.get("owner_id") or ""), duration=duration, language=task.get("language") or "auto",
        expected_content_revision=int(task.get("content_revision") or 0),
        correct_terms=(task.get("subtitle_origin") == "ai"),
    )


def _process_douyin_audio(task_id: str, worker_id: str, task: dict[str, Any]) -> None:
    """Transcribe the browser-imported audio-only track, then delete it unconditionally."""
    media_path = task.get("media_path")
    if not media_path:
        raise PipelineError("抖音任务缺少浏览器导入的独立音频轨，请从原视频重新导入")
    path = Path(media_path).resolve()
    try:
        path.relative_to(UPLOAD_DIR.resolve())
    except ValueError as exc:
        raise PipelineError("抖音临时音频路径不受信任") from exc
    if not path.is_file() or not path.name.startswith(f"{task_id}."):
        raise PipelineError("抖音临时音频已不存在，请从原视频重新导入")

    declared_duration = float(task.get("duration") or 0)
    _claim_update(task_id, worker_id, progress=35, stage="校验抖音独立音频轨")
    try:
        try:
            duration = probe_media(path)
        except PipelineError as probe_error:
            try:
                duration = validate_media_duration(declared_duration)
            except MediaLimitError as exc:
                raise PipelineError(str(exc)) from probe_error
        _claim_update(task_id, worker_id, duration=duration, progress=50, stage="语音转文字")
        segments, language, reference_segments, asr_engine, asr_fallbacks = transcribe_media(
            path, task.get("language") or "auto",
            on_progress=_transcribe_reporter(task_id, worker_id), total_seconds=duration,
        )
    finally:
        path.unlink(missing_ok=True)
        # The signed CDN URL was never stored. Clear the temporary path as soon as the bytes are
        # gone so completed/failed tasks remain zero-media and cannot expose a dead player route.
        update_claim(task_id, worker_id, media_path=None)
    if not segments:
        raise PipelineError("转录未产生文本；请确认视频包含清晰语音")
    _claim_update(task_id, worker_id, asr_engine=asr_engine, asr_fallbacks=asr_fallbacks)
    _finalize_task(
        task_id, worker_id, task.get("title") or "抖音视频", segments,
        owner_id=str(task.get("owner_id") or ""), duration=duration, language=language,
        correct_terms=True, reference_segments=reference_segments,
        expected_content_revision=int(task.get("content_revision") or 0),
    )


def process_task(task_id: str, worker_id: str) -> None:
    try:
        task = get_task(task_id)
        if not task or task.get("status") != "processing" or task.get("worker_id") != worker_id:
            return
        _claim_update(task_id, worker_id, progress=10, stage="开始处理", error=None)
        # 导入任务(粘贴/bookmarklet):建任务时文字已落库 → 跳过一切抓取,直接 AI 加工。
        # 放在最前面:无论来源是 youtube/bilibili/无链接,只要文字已就位就不该再出网。
        if task.get("segments"):
            _process_imported(task_id, worker_id, task)
        elif task["source_type"] == "bilibili":
            _process_bilibili(task_id, worker_id, task)
        elif task["source_type"] == "youtube":
            raise PipelineError("旧版 YouTube 服务端任务已取消；请在原视频播放页使用 Chrome 扩展重新导入字幕")
        elif task["source_type"] == "douyin":
            _process_douyin_audio(task_id, worker_id, task)
        else:
            title = task.get("title") or "转录总结"
            if task["source_type"] == "url":
                path = download_public_media(task["source"], task_id, worker_id)
            else:
                path = Path(task["media_path"])
            _claim_update(task_id, worker_id, progress=35, stage="校验媒体")
            duration = probe_media(path)
            _claim_update(task_id, worker_id, duration=duration, progress=50, stage="语音转文字")
            segments, language, reference_segments, asr_engine, asr_fallbacks = transcribe_media(
                path, task.get("language") or "auto",
                on_progress=_transcribe_reporter(task_id, worker_id), total_seconds=duration,
            )
            if not segments:
                raise PipelineError("转录未产生文本；请确认媒体包含清晰语音")
            _claim_update(task_id, worker_id, asr_engine=asr_engine, asr_fallbacks=asr_fallbacks)
            _finalize_task(
                task_id, worker_id, title, segments, owner_id=str(task.get("owner_id") or ""),
                duration=duration, language=language,
                correct_terms=True, reference_segments=reference_segments,
                expected_content_revision=int(task.get("content_revision") or 0),
            )
        finish_claim(task_id, worker_id, "success")
    except ClaimLost:
        return
    except PipelineError as exc:
        finish_claim(task_id, worker_id, "failed", str(exc))
    except Exception:
        finish_claim(task_id, worker_id, "failed", "处理失败；请检查媒体与运行依赖后重试")
