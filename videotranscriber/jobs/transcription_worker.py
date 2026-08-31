"""Durable transcription worker process."""

from __future__ import annotations

import os
import signal
import socket
import threading
import time
import uuid
from dataclasses import dataclass


def transcribe_worker_count(value: str | None = None) -> int:
    raw = value if value is not None else os.getenv("TRANSCRIBE_WORKERS", "1")
    try:
        count = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError("TRANSCRIBE_WORKERS must be an integer from 1 to 3") from exc
    if not 1 <= count <= 3:
        raise ValueError("TRANSCRIBE_WORKERS must be from 1 to 3")
    return count


def _positive_float(name: str, default: str) -> float:
    try:
        value = float(os.getenv(name, default))
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive number") from exc
    if value <= 0:
        raise ValueError(f"{name} must be a positive number")
    return value


@dataclass(frozen=True)
class WorkerConfig:
    workers: int
    lease_seconds: int
    heartbeat_seconds: float
    poll_seconds: float

    @classmethod
    def from_env(cls) -> "WorkerConfig":
        lease_seconds = int(_positive_float("TRANSCRIBE_LEASE_SECONDS", "120"))
        heartbeat_seconds = _positive_float("TRANSCRIBE_HEARTBEAT_SECONDS", "30")
        if heartbeat_seconds >= lease_seconds:
            raise ValueError("TRANSCRIBE_HEARTBEAT_SECONDS must be shorter than the lease")
        return cls(
            workers=transcribe_worker_count(),
            lease_seconds=lease_seconds,
            heartbeat_seconds=heartbeat_seconds,
            poll_seconds=_positive_float("TRANSCRIBE_POLL_SECONDS", "1"),
        )


def _heartbeat_loop(task_id: str, worker_id: str, config: WorkerConfig, done: threading.Event) -> None:
    from videotranscriber.infrastructure.storage import heartbeat_task, record_worker_heartbeat

    while not done.wait(config.heartbeat_seconds):
        record_worker_heartbeat(worker_id)
        if not heartbeat_task(task_id, worker_id, config.lease_seconds):
            return


def _slot_loop(slot: int, config: WorkerConfig, stop: threading.Event, base_id: str) -> None:
    import traceback

    from videotranscriber.infrastructure.storage import (
        claim_next_task, record_worker_heartbeat, requeue_expired_leases,
    )
    from videotranscriber.services.transcription import process_task

    worker_id = f"{base_id}:{slot}"
    while not stop.is_set():
        try:
            record_worker_heartbeat(worker_id)
            requeue_expired_leases()
            task = claim_next_task(worker_id, config.lease_seconds)
            if task is None:
                stop.wait(config.poll_seconds)
                continue
            done = threading.Event()
            heartbeat = threading.Thread(
                target=_heartbeat_loop,
                args=(task["id"], worker_id, config, done),
                name=f"heartbeat-{slot}",
                daemon=True,
            )
            heartbeat.start()
            try:
                process_task(task["id"], worker_id)
            finally:
                done.set()
                heartbeat.join(timeout=config.heartbeat_seconds + 1)
        except Exception:
            # 单轮异常(DB 锁/磁盘 IO 等)不再杀死整个槽线程:记录后退避续跑,避免整机静默停摆。
            traceback.print_exc()
            stop.wait(config.poll_seconds)


def run(config: WorkerConfig | None = None, stop: threading.Event | None = None) -> None:
    # Keep native math libraries bounded on the target 2-core CPU unless explicitly overridden.
    os.environ.setdefault("OMP_NUM_THREADS", os.getenv("WHISPER_CPU_THREADS", "2"))
    os.environ.setdefault("MKL_NUM_THREADS", os.getenv("WHISPER_CPU_THREADS", "2"))
    os.environ.setdefault("OPENBLAS_NUM_THREADS", os.getenv("WHISPER_CPU_THREADS", "2"))

    from videotranscriber.infrastructure.storage import init_db, requeue_expired_leases

    config = config or WorkerConfig.from_env()
    stop = stop or threading.Event()
    init_db()
    requeue_expired_leases()
    base_id = f"{socket.gethostname()}-{os.getpid()}-{uuid.uuid4().hex[:8]}"
    threads = [
        threading.Thread(target=_slot_loop, args=(slot, config, stop, base_id), name=f"transcribe-{slot}")
        for slot in range(config.workers)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()


def main() -> int:
    try:
        config = WorkerConfig.from_env()
    except ValueError as exc:
        print(f"worker configuration error: {exc}", flush=True)
        return 2
    stop = threading.Event()

    def request_stop(signum: int, frame: object) -> None:
        del signum, frame
        stop.set()

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)
    run(config, stop)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
