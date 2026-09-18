"""Audio-only OpenAI-compatible ASR with caller-thread progress and whole-file results."""
from __future__ import annotations

import http.client
import io
import json
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from videotranscriber.domain.asr_errors import CloudASRError, classify_error
from videotranscriber.infrastructure.http_limits import OUTBOUND_UA, ResponseDeadline, ResponseTooLarge, read_limited
from videotranscriber.domain.transcript_sentences import _sentence_boundary
from videotranscriber.integrations.dashscope_asr import _NoRedirect

_RATE = 16000
# 用户自选接口：单次读取空闲 60 秒、整段响应 240 秒、最大 5MB，超出即放弃这一家。
_SOCKET_TIMEOUT = 60
_READ_DEADLINE_SECONDS = 240
_MAX_RESPONSE_BYTES = 5 * 1024 * 1024
_PROBE_SOCKET_TIMEOUT = 10
_PROBE_TOTAL_SECONDS = 20
_PROBE_MAX_RESPONSE_BYTES = 4 * 1024 * 1024


class OpenAIASRError(CloudASRError):
    def __init__(self, code="InvalidResponse", *, kind="invalid"):
        super().__init__("openai_compatible", kind, code)


def _with_ua(request: urllib.request.Request) -> urllib.request.Request:
    # 用户自填的中转站多套 Cloudflare，python-urllib 默认 UA 会被 403 拦下，误报成 Key 无效。
    if not request.has_header("User-agent"):
        request.add_header("User-Agent", OUTBOUND_UA)
    return request


def _request(request: urllib.request.Request) -> bytes:
    _with_ua(request)
    opener = urllib.request.build_opener(_NoRedirect)
    for attempt in range(3):
        status = None
        provider_code = None
        try:
            with opener.open(request, timeout=_SOCKET_TIMEOUT) as response:
                status = response.status
                if status == 200:
                    return read_limited(response, max_bytes=_MAX_RESPONSE_BYTES,
                                        deadline=time.monotonic() + _READ_DEADLINE_SECONDS)
                provider_code = _error_code(response)
        except ResponseTooLarge:
            raise OpenAIASRError("ResponseTooLarge", kind="invalid") from None
        except ResponseDeadline:
            # 故意慢速吐数据的接口不重试，免得一个用户配置拖住 worker 十几分钟。
            raise OpenAIASRError("ReadDeadline", kind="transient") from None
        except urllib.error.HTTPError as exc:
            status = exc.code
            provider_code = _error_code(exc)
            exc.close()
        except (OSError, urllib.error.URLError, http.client.HTTPException):
            status = None
        error = classify_error("openai_compatible", status, provider_code)
        if error.kind == "billing" or (status is not None and status != 429 and not 500 <= status <= 599) or attempt == 2:
            raise OpenAIASRError(error.code, kind=error.kind) from None
        time.sleep(2 ** (attempt + 1))
    raise OpenAIASRError("NetworkError", kind="transient")


def _probe_request(request: urllib.request.Request, *, deadline: float) -> bytes:
    """One bounded provider request for settings-page probes; never retries."""
    _with_ua(request)
    opener = urllib.request.build_opener(_NoRedirect)
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise OpenAIASRError("ReadDeadline", kind="transient")
    try:
        with opener.open(request, timeout=min(_PROBE_SOCKET_TIMEOUT, remaining)) as response:
            status = response.status
            if status == 200:
                return read_limited(response, max_bytes=_PROBE_MAX_RESPONSE_BYTES, deadline=deadline)
            provider_code = _probe_error_code(response, deadline, request.get_header("Authorization"))
    except ResponseTooLarge:
        raise OpenAIASRError("ResponseTooLarge", kind="invalid") from None
    except ResponseDeadline:
        raise OpenAIASRError("ReadDeadline", kind="transient") from None
    except urllib.error.HTTPError as exc:
        status = exc.code
        provider_code = _probe_error_code(exc, deadline, request.get_header("Authorization"))
        exc.close()
    except (OSError, urllib.error.URLError, http.client.HTTPException):
        raise OpenAIASRError("NetworkError", kind="transient") from None
    error = classify_error("openai_compatible", status, provider_code)
    raise OpenAIASRError(error.code, kind=error.kind) from None


def _probe_error_code(response, deadline: float, authorization: str | None = None):
    try:
        payload = json.loads(read_limited(response, max_bytes=16 * 1024, deadline=deadline))
        if not isinstance(payload, dict):
            return None
        error = payload.get("error")
        code = error.get("code") if isinstance(error, dict) else payload.get("code")
        secret = authorization.removeprefix("Bearer ") if authorization else ""
        return None if secret and code == secret else code
    except Exception:
        return None



def _error_code(response):
    try:
        payload = json.loads(response.read(16 * 1024))
        if not isinstance(payload, dict):
            return None
        error = payload.get("error")
        if isinstance(error, dict) and isinstance(error.get("code"), str):
            return error["code"]
        return payload.get("code")
    except Exception:
        return None


def _endpoint(base_url: str) -> str:
    # Reuse the existing literal-IP checks; intentionally no DNS resolution.
    from videotranscriber.services.model_urls import validate_base_url
    try:
        return validate_base_url(base_url).rstrip("/") + "/audio/transcriptions"
    except Exception:
        raise OpenAIASRError("InvalidEndpoint") from None


def _base_endpoint(base_url: str, path: str) -> str:
    from videotranscriber.services.model_urls import validate_base_url
    try:
        return validate_base_url(base_url).rstrip("/") + path
    except Exception:
        raise OpenAIASRError("InvalidEndpoint") from None


def _models_request(api_key: str, base_url: str, *, sub_type: str | None = None) -> urllib.request.Request:
    endpoint = _base_endpoint(base_url, "/models")
    if sub_type:
        endpoint += "?" + urllib.parse.urlencode({"sub_type": sub_type})
    return urllib.request.Request(endpoint, headers={"Authorization": f"Bearer {api_key}"})


def _model_ids(payload: bytes) -> list[str]:
    parsed = json.loads(payload)
    data = parsed.get("data") if isinstance(parsed, dict) else None
    if not isinstance(data, list):
        raise OpenAIASRError("InvalidResponse")
    return [item.get("id") for item in data if isinstance(item, dict) and isinstance(item.get("id"), str)]


def list_models(api_key: str, *, base_url: str, sub_type: str | None = None) -> list[str]:
    deadline = time.monotonic() + _PROBE_TOTAL_SECONDS
    try:
        return _model_ids(_probe_request(_models_request(api_key, base_url, sub_type=sub_type), deadline=deadline))
    except OpenAIASRError:
        raise
    except Exception:
        raise OpenAIASRError("InvalidResponse") from None

def _prepare(path: Path, vad_model: Path) -> tuple[bytes, list[tuple[int, int]]]:
    import numpy as np
    import sherpa_onnx

    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        check=True, capture_output=True,
    ).stdout
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    config = sherpa_onnx.VadModelConfig()
    config.silero_vad.model = str(vad_model)
    config.silero_vad.threshold = 0.5
    config.silero_vad.min_silence_duration = 0.25
    config.silero_vad.max_speech_duration = 20.0
    config.sample_rate = _RATE
    vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=180)
    speech = []

    def drain():
        while not vad.empty():
            segment = vad.front
            begin, end = segment.start, segment.start + len(segment.samples)
            if begin < 0 or end <= begin or end > len(samples) or (speech and begin < speech[-1][1]):
                raise OpenAIASRError("InvalidVAD")
            # Enforce the API chunk bound even when VAD includes boundary padding.
            for start in range(begin, end, 20 * _RATE):
                speech.append((start, min(start + 20 * _RATE, end)))
            vad.pop()

    for offset in range(0, len(samples), 512):
        vad.accept_waveform(samples[offset:offset + 512])
        drain()
    vad.flush()
    drain()
    return pcm, speech


def _sentences(text: str, begin: float, end: float) -> list[dict]:
    if not isinstance(text, str):
        raise OpenAIASRError("InvalidResponse")
    pieces, buffer = [], ""
    for index, char in enumerate(text):
        buffer += char
        if _sentence_boundary(char, text[index + 1:]) or index == len(text) - 1:
            if buffer.strip():
                pieces.append(buffer.strip())
            buffer = ""
    weights = [sum(not char.isspace() for char in piece) for piece in pieces]
    total = sum(weights)
    result, accumulated = [], 0
    for piece, weight in zip(pieces, weights):
        start = begin + (end - begin) * accumulated / total
        accumulated += weight
        finish = end if accumulated == total else begin + (end - begin) * accumulated / total
        if finish <= start:
            raise OpenAIASRError("InvalidTimestamp")
        result.append({"start": float(start), "end": float(finish), "text": piece})
    return result


def _upload(pcm: bytes, api_key: str, base_url: str, model: str, request_func=None) -> bytes:
    audio = io.BytesIO()
    with wave.open(audio, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(_RATE)
        wav.writeframes(pcm)
    boundary = uuid.uuid4().hex
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n{model}\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
            'Content-Type: audio/wav\r\n\r\n').encode()
    body += audio.getvalue() + f"\r\n--{boundary}--\r\n".encode()
    return (request_func or _request)(urllib.request.Request(_endpoint(base_url), data=body, headers={
        "Authorization": f"Bearer {api_key}", "Content-Type": f"multipart/form-data; boundary={boundary}",
    }))


def _transcribe_chunk(pcm: bytes, begin: int, end: int, api_key: str, base_url: str, model: str) -> list[dict]:
    response = _upload(pcm[begin * 2:end * 2], api_key, base_url, model)
    payload = json.loads(response)
    return _sentences(payload["text"], begin / _RATE, end / _RATE)


def _safe_call(function, *args):
    try:
        return function(*args)
    except OpenAIASRError:
        raise
    except Exception:
        raise OpenAIASRError("InvalidResponse") from None


def transcribe(path: Path, api_key: str, *, base_url: str, model: str, vad_model: Path, on_progress=None) -> list[dict]:
    _endpoint(base_url)
    pcm, chunks = _safe_call(_prepare, path, vad_model)
    results = [None] * len(chunks)
    executor = ThreadPoolExecutor(max_workers=4)
    try:
        futures = {executor.submit(_safe_call, _transcribe_chunk, pcm, begin, end, api_key, base_url, model): index
                   for index, (begin, end) in enumerate(chunks)}
        for completed, future in enumerate(as_completed(futures), 1):
            results[futures[future]] = _safe_call(future.result)
            if on_progress:
                on_progress(completed / len(chunks))
    finally:
        executor.shutdown(wait=True, cancel_futures=True)
    sentences = [sentence for result in results for sentence in result]
    if not sentences and len(pcm) / (2 * _RATE) > 5:
        raise OpenAIASRError("EmptyText")
    return sentences


def test_connection(api_key: str, *, base_url: str, model: str, sub_type: str | None = None) -> dict[str, bool]:
    """Validate the key through /models; legacy endpoints fall back to silence."""
    deadline = time.monotonic() + _PROBE_TOTAL_SECONDS
    try:
        payload = _probe_request(_models_request(api_key, base_url, sub_type=sub_type), deadline=deadline)
    except OpenAIASRError as error:
        if error.code not in {"404", "405"}:
            raise
        _safe_call(_upload, b"\0" * _RATE * 2, api_key, base_url, model,
                   lambda request: _probe_request(request, deadline=deadline))
        return {"model_missing": False}
    try:
        models = _model_ids(payload)
    except Exception:
        # A 200 response establishes that the credential reached the provider.
        models = []
    return {"model_missing": bool(models) and model not in models}


def test_chat_connection(api_key: str, *, base_url: str, model: str) -> None:
    """Minimal OpenAI-compatible chat probe used only by model settings."""
    deadline = time.monotonic() + _PROBE_TOTAL_SECONDS
    body = json.dumps({
        "model": model, "temperature": 0, "max_tokens": 1,
        "messages": [{"role": "user", "content": "OK"}],
    }).encode()
    request = urllib.request.Request(
        _base_endpoint(base_url, "/chat/completions"), data=body,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        payload = json.loads(_probe_request(request, deadline=deadline))
        if not isinstance(payload, dict) or not isinstance(payload.get("choices"), list):
            raise ValueError
    except OpenAIASRError:
        raise
    except Exception:
        raise OpenAIASRError("InvalidResponse") from None
