"""Responses from user-chosen endpoints must not stall a worker slot or exhaust memory."""
import pytest

from videotranscriber.infrastructure import http_limits


class Drip:
    def __init__(self, chunks, clock, step):
        self.chunks, self.clock, self.step = list(chunks), clock, step

    def read1(self, size):
        self.clock[0] += self.step
        return self.chunks.pop(0) if self.chunks else b''


@pytest.fixture
def clock(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(http_limits.time, 'monotonic', lambda: now[0])
    return now


def test_slow_drip_hits_total_deadline(clock):
    # 每 59 秒吐 1 字节，单次读取永远不超时，只有总时长能拦住。
    with pytest.raises(http_limits.ResponseDeadline):
        http_limits.read_limited(Drip([b'x'] * 1000, clock, 59), max_bytes=10**6, deadline=240)


def test_size_budget_and_normal_read(clock):
    assert http_limits.read_limited(Drip([b'ab', b'cd'], clock, 1), max_bytes=4, deadline=240) == b'abcd'
    with pytest.raises(http_limits.ResponseTooLarge):
        http_limits.read_limited(Drip([b'ab', b'cde'], clock, 1), max_bytes=4, deadline=240)
