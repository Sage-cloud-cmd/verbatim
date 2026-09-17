"""Optional DashScope ASR; audio-only uploads, safe errors, whole-file results."""
from __future__ import annotations

import http.client
import json
import math
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from videotranscriber.domain.transcript_sentences import _sentence_boundary
from videotranscriber.domain.asr_errors import CloudASRError, classify_error

_MODEL = "qwen-audio-3.0-asr-flash"
_BASE = "https://dashscope.aliyuncs.com"
_RATE = 16000
_MAX_CHUNK_SAMPLES = 280 * _RATE


class DashScopeError(CloudASRError):
    """Contains only safe failure metadata, never provider payloads or paths."""

    def __init__(self, code="InvalidResponse", *, kind="invalid"):
        super().__init__("dashscope", kind, code)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _request(request: urllib.request.Request) -> bytes:
    # Never forward authorization or upload policy fields through a redirect.
    opener = urllib.request.build_opener(_NoRedirect)
    for attempt in range(3):
        status = None
        provider_code = None
        try:
            with opener.open(request, timeout=180) as response:
                status = response.status
                if status == 200:
                    return response.read()
                provider_code = _error_code(response)
        except urllib.error.HTTPError as exc:
            status = exc.code
            provider_code = _error_code(exc)
            exc.close()
        except (OSError, urllib.error.URLError, http.client.HTTPException):
            status = None
        if status is not None and status != 429 and not 500 <= status <= 599:
            error = classify_error("dashscope", status, provider_code)
            raise DashScopeError(error.code, kind=error.kind) from None
        if attempt == 2:
            error = classify_error("dashscope", status, provider_code)
            raise DashScopeError(error.code, kind=error.kind) from None
        time.sleep(2 ** (attempt + 1))
    raise DashScopeError("NetworkError", kind="transient")



def _error_code(response):
    try:
        payload = json.loads(response.read(16 * 1024))
        return payload.get("code") if isinstance(payload, dict) else None
    except Exception:
        return None

def _upload_host(value: str) -> str:
    parsed = urllib.parse.urlsplit(value)
    if (parsed.scheme != "https" or not (parsed.hostname or "").endswith(".aliyuncs.com")
            or parsed.username or parsed.password or parsed.port not in {None, 443}
            or parsed.query or parsed.fragment):
        raise DashScopeError("InvalidUploadHost")
    return value


def _upload(audio: bytes, api_key: str) -> str:
    policy = json.loads(_request(urllib.request.Request(
        f"{_BASE}/api/v1/uploads?action=getPolicy&model={_MODEL}",
        headers={"Authorization": f"Bearer {api_key}"},
    )))["data"]
    required = ("policy", "signature", "upload_dir", "upload_host", "oss_access_key_id",
                "x_oss_object_acl", "x_oss_forbid_overwrite")
    if any(not isinstance(policy[name], str) or not policy[name] for name in required):
        raise DashScopeError("InvalidUploadPolicy")
    host = _upload_host(policy["upload_host"])
    if policy["x_oss_object_acl"] != "private":
        raise DashScopeError("InvalidUploadPolicy")
    # A random name carries no local filename, title, task ID, or user metadata.
    filename = uuid.uuid4().hex + ".mp3"
    key = policy["upload_dir"].rstrip("/") + "/" + filename
    fields = {
        "OSSAccessKeyId": policy["oss_access_key_id"], "Signature": policy["signature"],
        "policy": policy["policy"], "x-oss-object-acl": policy["x_oss_object_acl"],
        "x-oss-forbid-overwrite": policy["x_oss_forbid_overwrite"],
        "key": key, "success_action_status": "200",
    }
    boundary = uuid.uuid4().hex
    body = bytearray()
    for name, value in fields.items():
        body.extend((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n'
                     f'{value}\r\n').encode())
    body.extend((f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
                 f'filename="{filename}"\r\nContent-Type: audio/mpeg\r\n\r\n').encode())
    body.extend(audio)
    body.extend(f"\r\n--{boundary}--\r\n".encode())
    _request(urllib.request.Request(host, data=bytes(body), headers={
        "Content-Type": f"multipart/form-data; boundary={boundary}",
    }))
    return "oss://" + key


def _merge_speech(speech: list[tuple[int, int]]) -> list[tuple[int, int]]:
    chunks = []
    for begin, end in speech:
        if begin < 0 or end <= begin or end - begin > _MAX_CHUNK_SAMPLES:
            raise DashScopeError("InvalidVAD")
        if chunks and begin < chunks[-1][1]:
            raise DashScopeError("InvalidVAD")
        if chunks and end - chunks[-1][0] <= _MAX_CHUNK_SAMPLES:
            chunks[-1] = (chunks[-1][0], end)
        else:
            chunks.append((begin, end))
    return chunks


def _prepare(path: Path, vad_model: Path) -> tuple[bytes, list[tuple[int, int]]]:
    # These are the existing local engine dependencies, imported only when enabled.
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
            if end > len(samples):
                raise DashScopeError("InvalidVAD")
            speech.append((begin, end))
            vad.pop()

    for offset in range(0, len(samples), 512):
        vad.accept_waveform(samples[offset:offset + 512])
        drain()
    vad.flush()
    drain()
    return pcm, _merge_speech(speech)


def _words(payload: dict, begin: float, duration: float) -> list[dict]:
    output = payload["output"]
    words = output["sentence"]["words"]
    if not isinstance(output["text"], str) or not isinstance(words, list):
        raise DashScopeError("InvalidResponse")
    if not words and (duration > 5 or output["text"].strip()):
        raise DashScopeError("EmptyWords")
    result = []
    previous = 0.0
    for word in words:
        start, end = word["begin_time"], word["end_time"]
        if (isinstance(start, bool) or isinstance(end, bool)
                or not isinstance(start, (float, int)) or not isinstance(end, (float, int))):
            raise DashScopeError("InvalidTimestamp")
        start, end = float(start) / 1000, float(end) / 1000
        if not math.isfinite(start) or not math.isfinite(end) or not previous <= start <= end <= duration:
            raise DashScopeError("InvalidTimestamp")
        if not isinstance(word["text"], str) or not isinstance(word["punctuation"], str):
            raise DashScopeError("InvalidResponse")
        result.append({"start": begin + start, "end": begin + end,
                       "text": word["text"], "punctuation": word["punctuation"]})
        previous = end
    return result


def _transcribe_chunk(pcm: bytes, begin: int, end: int, api_key: str) -> list[dict]:
    audio = subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "s16le", "-ac", "1", "-ar", "16000", "-i", "pipe:0",
         "-f", "mp3", "-ac", "1", "-ar", "16000", "-b:a", "48k", "pipe:1"],
        input=pcm[begin * 2:end * 2], check=True, capture_output=True,
    ).stdout
    resource = _upload(audio, api_key)
    payload = {
        "model": _MODEL,
        "input": {"messages": [{"role": "user", "content": [
            {"type": "input_audio", "input_audio": {"data": resource}},
        ]}]},
        "parameters": {"format": "mp3", "sample_rate": "16000"},
    }
    response = _request(urllib.request.Request(
        f"{_BASE}/api/v1/services/aigc/multimodal-generation/generation",
        data=json.dumps(payload).encode(), headers={
            "Authorization": f"Bearer {api_key}", "Content-Type": "application/json",
            "X-DashScope-SSE": "disable", "X-DashScope-OssResourceResolve": "enable",
        },
    ))
    return _words(json.loads(response), begin / _RATE, (end - begin) / _RATE)


def _sentences(words: list[dict]) -> list[dict]:
    segments, buffer = [], []
    for index, word in enumerate(words):
        buffer.append(word)
        text = word["text"] + word["punctuation"]
        next_text = words[index + 1]["text"] if index + 1 < len(words) else ""
        if _sentence_boundary(text, next_text) or index == len(words) - 1:
            body = "".join(w["text"] + w["punctuation"] for w in buffer).strip()
            if not body:
                buffer = []
            elif word["end"] > buffer[0]["start"]:
                segments.append({"start": float(buffer[0]["start"]), "end": float(word["end"]), "text": body})
                buffer = []
    if buffer:
        # Never silently drop nonempty text with unusable zero-length alignment.
        raise DashScopeError("InvalidTimestamp")
    return segments


def _safe_call(function, *args):
    try:
        return function(*args)
    except DashScopeError:
        raise
    except Exception:
        # No provider body, subprocess stderr, credentials, or paths in errors.
        raise DashScopeError("CloudASRError") from None


def transcribe(path: Path, api_key: str, *, vad_model: Path, on_progress=None) -> list[dict]:
    """Return ordered sentence spans in seconds; cloud failures raise DashScopeError.

    Progress callbacks run on the caller's thread, outside error conversion, so
    worker lease cancellation propagates unchanged.
    """
    pcm, chunks = _safe_call(_prepare, path, vad_model)
    if not chunks:
        return []
    results = [None] * len(chunks)
    executor = ThreadPoolExecutor(max_workers=4)
    try:
        futures = {executor.submit(_safe_call, _transcribe_chunk, pcm, begin, end, api_key): index
                   for index, (begin, end) in enumerate(chunks)}
        for completed, future in enumerate(as_completed(futures), 1):
            results[futures[future]] = _safe_call(future.result)
            if on_progress:
                on_progress(completed / len(chunks))
    finally:
        executor.shutdown(wait=True, cancel_futures=True)
    return _safe_call(_sentences, [word for result in results for word in result])
