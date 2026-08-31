from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import threading

import pytest

from videotranscriber.services import content as se

AI = {"key": "sk-test", "base_url": "https://relay.test/v1", "model": "m"}


def _segments(count: int, chars: int = 60):
    """够长的转录，保证走分块路径而不是单次直出。"""
    text = "这是一句足够长的中文转录内容用来把字符数堆到分块阈值以上。" * max(1, chars // 30)
    return [{"start": float(i * 5), "end": float(i * 5 + 5), "text": f"{i}号：{text}"} for i in range(count)]


@pytest.fixture(autouse=True)
def _serial_by_default(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_AI_PARALLEL", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", raising=False)


class _Recorder:
    """替身 AI：记录每次调用，并可选地统计真实并发峰值。"""

    def __init__(self, *, fail_on: str | None = None, error: str = "boom", delay: float = 0.0):
        self.calls: list[str] = []
        self.lock = threading.Lock()
        self.active = 0
        self.peak = 0
        self.fail_on = fail_on
        self.error = error
        self.delay = delay

    def __call__(self, system: str, user: str, ai_config=None) -> str:
        with self.lock:
            self.calls.append(user)
            self.active += 1
            self.peak = max(self.peak, self.active)
        try:
            if self.delay:
                threading.Event().wait(self.delay)
            if self.fail_on and self.fail_on in user:
                raise se.AIServiceError(self.error)
            if "证据提纲" in system:
                return "\n".join(f"- [00:0{i}:00] 第 {i} 条足够长的证据要点，用来通过长度与时间戳校验。" for i in range(6))
            return "## 概览\n- [00:00:00] 综合结论一条\n- [00:01:00] 综合结论两条\n" + "补充说明。" * 40
        finally:
            with self.lock:
                self.active -= 1


def _notes(monkeypatch, recorder, segments, **kwargs):
    monkeypatch.setattr(se, "_request_notes_ai", recorder)
    monkeypatch.setattr(se, "_notes_quality_problem", lambda *a, **k: "")
    return se.generate_notes("测试标题", segments, ai_config=AI, **kwargs)


# ---- 开关 ----

def test_concurrency_defaults_to_two_and_clamps_to_one_through_three(monkeypatch):
    assert se._chunk_concurrency() == 2
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "3")
    assert se._chunk_concurrency() == 3
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "9")
    assert se._chunk_concurrency() == 3
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "0")
    assert se._chunk_concurrency() == 1
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "abc")
    assert se._chunk_concurrency() == 2


def test_kill_switch_forces_serial_regardless_of_the_number(monkeypatch):
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "3")
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_PARALLEL", "0")
    assert se._chunk_concurrency() == 1


# ---- 串行/并行结果一致 ----

def test_parallel_and_serial_produce_identical_notes(monkeypatch):
    segments = _segments(400)
    assert se.notes_workload(segments)["chunks"] >= 3, "用例必须走分块路径才有意义"

    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_PARALLEL", "0")
    serial = _notes(monkeypatch, _Recorder(), segments)

    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_PARALLEL", "1")
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "3")
    parallel_recorder = _Recorder(delay=0.02)
    parallel = _notes(monkeypatch, parallel_recorder, segments)

    assert parallel["summary_md"] == serial["summary_md"]
    assert parallel["chapters"] == serial["chapters"]
    assert parallel["notice"] == serial["notice"]
    assert parallel_recorder.peak > 1, "并发没有真的发生，这个用例就没在测东西"


def test_evidence_keeps_chunk_order_under_concurrency(monkeypatch):
    """乱序完成不能打乱证据顺序——综合那步依赖“第 N 段”的编号与内容对应。"""
    segments = _segments(400)
    total_chunks = se.notes_workload(segments)["chunks"]
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "3")

    class _Ordered(_Recorder):
        """让靠后的分块先返回，制造真实的乱序完成。"""

        def __call__(self, system, user, ai_config=None):
            if "证据提纲" in system:
                index = int(user.split("这是第 ", 1)[1].split("/", 1)[0])
                threading.Event().wait(0.03 / index)
                with self.lock:
                    self.calls.append(user)
                return (
                    f"- [00:0{index % 10}:00] 第 {index} 段独有证据，长度足够通过校验。\n"
                    f"- [00:0{index % 10}:30] 第 {index} 段收尾证据。" + "补充。" * 30
                )
            with self.lock:
                self.calls.append(user)
            return "## 概览\n- [00:00:00] 一\n- [00:01:00] 二\n" + "说明。" * 40

    recorder = _Ordered()
    _notes(monkeypatch, recorder, segments)

    synthesis = [call for call in recorder.calls if "逐段证据提纲" in call]
    assert len(synthesis) == 1
    positions = [synthesis[0].index(f"### 第 {i} 段证据") for i in range(1, total_chunks + 1)]
    assert positions == sorted(positions), "证据被乱序拼接了"
    for i in range(1, total_chunks + 1):
        assert f"第 {i} 段独有证据" in synthesis[0]


# ---- 缓存与断点续做 ----

def test_cached_chunks_never_reach_the_network(monkeypatch):
    segments = _segments(400)
    total_chunks = se.notes_workload(segments)["chunks"]
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "2")
    recorder = _Recorder()
    result = _notes(
        monkeypatch, recorder, segments,
        evidence_get=lambda index, total, signature: f"- [00:0{index}:00] 缓存证据 {index}",
        evidence_save=lambda *a: pytest.fail("命中缓存时不该再写证据"),
    )
    # 只剩最后那次综合，逐段证据一次都没打。
    assert len(recorder.calls) == 1
    assert f"复用 {total_chunks} 段已完成分析" in result["notice"]


# ---- 限流降级 ----

def test_upstream_congestion_collapses_the_pool_to_serial(monkeypatch):
    pacer = se._ChunkPacer(3)
    assert pacer._limit == 3
    pacer.note_failure(se.AIServiceError("AI API 返回 HTTP 429（限流或额度用完）"))
    assert pacer.throttled is True
    assert pacer._limit == 1


def test_only_congestion_downgrades_the_pool():
    pacer = se._ChunkPacer(3)
    pacer.note_failure(se.AIServiceError("AI API 返回 HTTP 400"))
    pacer.note_failure(se.AIServiceError("AI 未能有效提炼第 2/5 段转录"))
    assert pacer.throttled is False
    assert pacer._limit == 3

    for code in ("500", "502", "503"):
        fresh = se._ChunkPacer(2)
        fresh.note_failure(se.AIServiceError(f"AI API 返回 HTTP {code}"))
        assert fresh.throttled is True, code


# ---- 失败恢复与计费 ----

def test_a_failing_chunk_still_raises_and_does_not_fabricate_notes(monkeypatch):
    segments = _segments(400)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "2")
    recorder = _Recorder(fail_on="这是第 1/", error="AI API 返回 HTTP 500")
    with pytest.raises(se.AIServiceError):
        _notes(monkeypatch, recorder, segments)


def test_serial_mode_stops_at_the_first_failure_without_extra_billing(monkeypatch):
    """并发为 1 时必须与改造前逐字等价：第一块失败就停，绝不多打一次。"""
    segments = _segments(400)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_PARALLEL", "0")
    recorder = _Recorder(fail_on="这是第 1/", error="AI API 返回 HTTP 500")
    with pytest.raises(se.AIServiceError):
        _notes(monkeypatch, recorder, segments)
    # _chunk_evidence 对“内容太弱”会自带一次重提炼，但 HTTP 失败会直接冒泡，
    # 所以这里恰好只有第一块的那一次调用。
    assert len(recorder.calls) == 1


def test_timeout_is_never_retried_by_the_pool(monkeypatch):
    segments = _segments(400)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "2")
    recorder = _Recorder(fail_on="这是第 1/", error="AI API 超时（30 秒无响应）：站点太慢或不可达")
    with pytest.raises(se.AIServiceError):
        _notes(monkeypatch, recorder, segments)
    first_chunk_calls = [call for call in recorder.calls if "这是第 1/" in call]
    assert len(first_chunk_calls) == 1, "超时被自动重打了，会重复计费"


# ---- 进度单调 ----

def test_progress_never_goes_backwards_under_concurrency(monkeypatch):
    segments = _segments(400)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_AI_CHUNK_CONCURRENCY", "3")
    seen: list[int] = []
    lock = threading.Lock()

    def on_progress(stage, completed, total):
        with lock:
            seen.append(completed)

    _notes(monkeypatch, _Recorder(delay=0.01), segments, on_progress=on_progress)
    assert seen == sorted(seen), f"进度回退了：{seen}"
    assert seen[-1] == se.notes_workload(segments)["total_steps"]
