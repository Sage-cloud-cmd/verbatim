"""Bounded response reads for provider calls.

Users choose their own endpoints, so a slow-dripping or oversized response must never stall a
worker slot or exhaust memory. `read1` returns as soon as any bytes arrive, which lets the
deadline be checked between socket reads instead of only at the socket idle timeout.
"""
from __future__ import annotations

import time

# Cloudflare 会按 UA 签名封禁 python-urllib 默认 UA(403 error 1010),公益中转站几乎都套 CF——出站必须带正常 UA(2026-07-23 在 ark717 实测)。
OUTBOUND_UA = "Mozilla/5.0 (compatible; VideoTranscriber/1.0)"


class ResponseDeadline(TimeoutError):
    """The provider kept the response open past the total read deadline."""


class ResponseTooLarge(ValueError):
    """The provider response exceeded the size budget."""


def read_limited(response, *, max_bytes: int, deadline: float) -> bytes:
    reader = getattr(response, "read1", None) or response.read
    chunks, total = [], 0
    while True:
        if time.monotonic() > deadline:
            raise ResponseDeadline("response read deadline exceeded")
        chunk = reader(64 * 1024)
        if not chunk:
            return b"".join(chunks)
        total += len(chunk)
        if total > max_bytes:
            raise ResponseTooLarge("response too large")
        chunks.append(chunk)
