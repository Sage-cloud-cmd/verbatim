from __future__ import annotations

import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from videotranscriber.infrastructure import storage
from videotranscriber.jobs.transcription_worker import WorkerConfig, transcribe_worker_count


@pytest.fixture()
def isolated_store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    data = tmp_path / "data"
    monkeypatch.setattr(storage, "DATA_DIR", data)
    monkeypatch.setattr(storage, "DB_PATH", data / "app.db")
    monkeypatch.setattr(storage, "UPLOAD_DIR", data / "uploads")
    monkeypatch.setattr(storage, "EXPORT_DIR", data / "exports")
    storage.init_db()
    return data


def make_owner(email: str) -> dict:
    return storage.create_user(email, "hash", status="approved")


def make_task(task_id: str, owner_id: str) -> dict:
    return storage.create_task({
        "id": task_id,
        "owner_id": owner_id,
        "title": f"{task_id}.mp4",
        "source_type": "upload",
        "status": "pending",
    })


def test_expired_claim_is_requeued_and_attempt_count_survives(isolated_store: Path) -> None:
    owner = make_owner("recovery@example.com")
    make_task("recover-me", owner["id"])
    first = storage.claim_next_task("crashed-worker", lease_seconds=60)
    assert first and first["attempts"] == 1

    expired = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
    with storage.connect() as conn:
        conn.execute("UPDATE tasks SET lease_until=? WHERE id=?", (expired, "recover-me"))

    assert storage.requeue_expired_leases() == 1
    queued = storage.get_task("recover-me", owner["id"])
    assert queued and queued["status"] == "pending"
    assert queued["queue_stage"] == "requeued" and queued["queue_position"] == 1
    second = storage.claim_next_task("replacement-worker")
    assert second and second["id"] == "recover-me" and second["attempts"] == 2


def test_separate_processes_never_claim_the_same_task(isolated_store: Path) -> None:
    owner = make_owner("multiprocess@example.com")
    for index in range(3):
        make_task(f"multi-{index}", owner["id"])

    project = Path(__file__).resolve().parents[1]
    env = os.environ.copy()
    env["VIDEO_TRANSCRIBER_DATA_DIR"] = str(isolated_store)
    command = [
        sys.executable,
        "-c",
        "from videotranscriber.infrastructure import storage; import json,sys; t=storage.claim_next_task(sys.argv[1]); print(json.dumps(t['id'] if t else None))",
    ]

    def claim(index: int) -> str | None:
        result = subprocess.run(
            [*command, f"process-{index}"], cwd=project, env=env,
            text=True, capture_output=True, check=True, timeout=20,
        )
        return json.loads(result.stdout.strip())

    with ThreadPoolExecutor(max_workers=6) as pool:
        claims = list(pool.map(claim, range(6)))
    claimed = [task_id for task_id in claims if task_id is not None]
    assert len(claimed) == 3
    assert len(set(claimed)) == 3
    assert storage.count_active_tasks() == 3


@pytest.mark.parametrize("value", ["1", "2", "3"])
def test_supported_worker_counts(value: str) -> None:
    assert transcribe_worker_count(value) == int(value)


@pytest.mark.parametrize("value", ["0", "4", "-1", "many", "1.5"])
def test_invalid_worker_counts_are_rejected(value: str) -> None:
    with pytest.raises(ValueError):
        transcribe_worker_count(value)


def test_worker_config_requires_heartbeat_shorter_than_lease(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TRANSCRIBE_WORKERS", "1")
    monkeypatch.setenv("TRANSCRIBE_LEASE_SECONDS", "30")
    monkeypatch.setenv("TRANSCRIBE_HEARTBEAT_SECONDS", "30")
    with pytest.raises(ValueError, match="shorter"):
        WorkerConfig.from_env()


def test_worker_activity_counts_only_fresh_slot_heartbeats(isolated_store: Path) -> None:
    now = datetime.now(timezone.utc)
    storage.record_worker_heartbeat("fresh-slot", (now - timedelta(seconds=10)).isoformat())
    storage.record_worker_heartbeat("stale-slot", (now - timedelta(seconds=91)).isoformat())

    activity = storage.worker_activity(max_age_seconds=90, now=now)
    assert activity["active_workers"] == 1
    assert activity["latest_heartbeat"] == (now - timedelta(seconds=10)).isoformat()
    assert activity["max_age_seconds"] == 90


def test_worker_activity_is_unhealthy_without_any_worker(isolated_store: Path) -> None:
    activity = storage.worker_activity(max_age_seconds=90)
    assert activity["active_workers"] == 0
    assert activity["latest_heartbeat"] is None


def test_queue_metadata_is_global_but_owner_results_remain_isolated(isolated_store: Path) -> None:
    owner_a = make_owner("owner-a@example.com")
    owner_b = make_owner("owner-b@example.com")
    for index in range(6):
        owner = owner_a if index % 2 == 0 else owner_b
        make_task(f"queue-{index}", owner["id"])

    all_tasks = {item["id"]: item for item in storage.list_tasks()}
    assert sorted(item["queue_position"] for item in all_tasks.values()) == list(range(1, 7))
    visible_a = storage.list_tasks(owner_a["id"])
    assert {item["id"] for item in visible_a} == {"queue-0", "queue-2", "queue-4"}
    assert {item["queue_position"] for item in visible_a} == {1, 3, 5}
    assert storage.get_task("queue-1", owner_a["id"]) is None

    claimed = storage.claim_next_task("queue-worker")
    assert claimed and claimed["id"] == "queue-0"
    processing = storage.get_task("queue-0", owner_a["id"])
    assert processing and processing["queue_position"] is None
    assert processing["queue_stage"] == "processing" and processing["attempts"] == 1
    remaining = [item["queue_position"] for item in storage.list_tasks() if item["status"] == "pending"]
    assert sorted(remaining) == list(range(1, 6))
