"""Audio-only SiliconFlow ASR with caller-thread progress and whole-file results."""
from __future__ import annotations

import http.client
import io
import json
import subprocess
import time
import urllib.error
import urllib.request
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from videotranscriber.domain.asr_errors import CloudASRError, classify_error
from videotranscriber.domain.transcript_sentences import _sentence_boundary
from videotranscriber.integrations.dashscope_asr import _NoRedirect

_MODEL = "Qwen/Qwen3-ASR-1.7B"
_URL = "https://api.siliconflow.cn/v1/audio/transcriptions"
_RATE = 16000


class SiliconFlowError(CloudASRError):
    def __init__(self, code="InvalidResponse", *, kind="invalid"):
        super().__init__("siliconflow", kind, code)


def _request(request: urllib.request.Request) -> bytes:
    opener = urllib.request.build_opener(_NoRedirect)
    for attempt in range(3):
        status = None
        try:
            with opener.open(request, timeout=180) as response:
                status = response.status
                if status == 200:
                    return response.read()
        except urllib.error.HTTPError as exc:
            status = exc.code
            exc.close()
        except (OSError, urllib.error.URLError, http.client.HTTPException):
            status = None
        if (status is not None and status != 429 and not 500 <= status <= 599) or attempt == 2:
            error = classify_error("siliconflow", status)
            raise SiliconFlowError(error.code, kind=error.kind) from None
        time.sleep(2 ** (attempt + 1))
    raise SiliconFlowError("NetworkError", kind="transient")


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
                raise SiliconFlowError("InvalidVAD")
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
        raise SiliconFlowError("InvalidResponse")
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
            raise SiliconFlowError("InvalidTimestamp")
        result.append({"start": float(start), "end": float(finish), "text": piece})
    return result


def _transcribe_chunk(pcm: bytes, begin: int, end: int, api_key: str) -> list[dict]:
    audio = io.BytesIO()
    with wave.open(audio, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(_RATE)
        wav.writeframes(pcm[begin * 2:end * 2])
    boundary = uuid.uuid4().hex
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n{_MODEL}\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
            'Content-Type: audio/wav\r\n\r\n').encode()
    body += audio.getvalue() + f"\r\n--{boundary}--\r\n".encode()
    response = _request(urllib.request.Request(_URL, data=body, headers={
        "Authorization": f"Bearer {api_key}", "Content-Type": f"multipart/form-data; boundary={boundary}",
    }))
    payload = json.loads(response)
    return _sentences(payload["text"], begin / _RATE, end / _RATE)


def _safe_call(function, *args):
    try:
        return function(*args)
    except SiliconFlowError:
        raise
    except Exception:
        raise SiliconFlowError("InvalidResponse") from None


def transcribe(path: Path, api_key: str, *, vad_model: Path, on_progress=None) -> list[dict]:
    pcm, chunks = _safe_call(_prepare, path, vad_model)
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
    sentences = [sentence for result in results for sentence in result]
    if not sentences and len(pcm) / (2 * _RATE) > 5:
        raise SiliconFlowError("EmptyText")
    return sentences
