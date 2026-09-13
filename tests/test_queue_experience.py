"""队列的三件事:每人配额、排队位次与预计时间、完成通知。

这三条都是「上线给朋友用」才会疼的问题:
- 没有每人配额,一个人连传 10 个就能让其他人全排在他后面(2 核机器同时只转 1 个)。
- 没有预计时间,排队的人只能盯着一个不动的进度条猜。
- 没有完成通知,长视频转录期间用户只能守着页面。

位次本身在此之前就有(``queue_position``),这里补的是 ETA;
两者必须与 ``claim_next_task`` 的领取顺序一致,否则界面说的「第 2 位」和实际顺序对不上。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

# 数据目录隔离由项目根 conftest.py 统一强制(见该文件说明)。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage

ROOT = Path(__file__).resolve().parents[1]
PASSWORD = "queue-suite-123"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")


def _user(email: str) -> dict:
    return storage.create_user(email, auth.hash_password(PASSWORD), status="approved", bypass_gate=True)


def _task(owner: dict, task_id: str, *, duration: float = 600, status: str = "pending",
          progress: int = 0, started_ago: float | None = None, imported: int = 0,
          finished_after: float | None = None) -> str:
    storage.create_task({
        "id": task_id, "owner_id": owner["id"], "title": task_id,
        "source_type": "upload", "status": "pending",
    })
    now = datetime.now(timezone.utc)
    started = (now - timedelta(seconds=started_ago)).isoformat() if started_ago is not None else None
    finished = None
    if started and finished_after is not None:
        finished = (now - timedelta(seconds=started_ago) + timedelta(seconds=finished_after)).isoformat()
    with storage.connect() as conn:
        conn.execute(
            """UPDATE tasks SET duration=?, status=?, progress=?, started_at=?, finished_at=?,
               imported_transcript=? WHERE id=?""",
            (duration, status, progress, started, finished, imported, task_id),
        )
    return task_id


# ---- 每人并发配额 ----

def test_one_person_cannot_fill_the_whole_queue(monkeypatch):
    """全局上限管服务器吃不吃得下,每人上限管一个人不能占满全场。"""
    _reset()
    monkeypatch.setattr(app_module, "TRANSCRIBE_ACTIVE_LIMIT_PER_USER", 2)
    hog = _user("hog@example.com")
    for index in range(2):
        _task(hog, f"hog{index}")

    with pytest.raises(Exception) as excinfo:
        app_module.ensure_intake_capacity(hog["id"])
    assert "每人最多 2 个" in str(excinfo.value.detail)

    # 别人完全不受影响——这正是配额要保护的东西。
    other = _user("other@example.com")
    app_module.ensure_intake_capacity(other["id"])


def test_finished_tasks_release_the_quota():
    _reset()
    user = _user("a@example.com")
    _task(user, "done", status="success")
    _task(user, "failed", status="failed")
    assert storage.count_active_tasks(user["id"]) == 0
    app_module.ensure_intake_capacity(user["id"])


def test_global_limit_still_applies_before_the_personal_one(monkeypatch):
    """服务器整体满了要先报「队列已满」,而不是让人以为只是自己传多了。"""
    _reset()
    monkeypatch.setattr(app_module, "QUEUE_LIMIT", 2)
    monkeypatch.setattr(app_module, "TRANSCRIBE_ACTIVE_LIMIT_PER_USER", 5)
    a, b = _user("a@example.com"), _user("b@example.com")
    _task(a, "one")
    _task(b, "two")
    with pytest.raises(Exception) as excinfo:
        app_module.ensure_intake_capacity(a["id"])
    assert "队列已满" in str(excinfo.value.detail)


def test_quota_counts_only_active_owner_tasks():
    _reset()
    a, b = _user("a@example.com"), _user("b@example.com")
    _task(a, "a1"); _task(a, "a2"); _task(b, "b1")
    assert storage.count_active_tasks(a["id"]) == 2
    assert storage.count_active_tasks(b["id"]) == 1
    assert storage.count_active_tasks() == 3


# ---- 转录速度 ----

def test_realtime_factor_comes_from_this_machine_history():
    """速度必须来自本机历史,不能写死常数——换模型换机器都会变。"""
    _reset()
    user = _user("a@example.com")
    for index in range(3):
        _task(user, f"h{index}", duration=600, status="success", started_ago=3600, finished_after=300)
    assert storage.transcription_realtime_factor() == pytest.approx(0.5)


def test_imported_transcripts_never_pollute_the_speed_estimate():
    """字幕导入几乎瞬间完成,混进样本会把速度估得快得离谱。"""
    _reset()
    user = _user("a@example.com")
    for index in range(3):
        _task(user, f"h{index}", duration=600, status="success", started_ago=3600, finished_after=300)
    _task(user, "imported", duration=3600, status="success", started_ago=60, finished_after=1, imported=1)
    assert storage.transcription_realtime_factor() == pytest.approx(0.5)


def test_speed_falls_back_to_a_conservative_default_without_samples():
    _reset()
    assert storage.transcription_realtime_factor() > 0


# ---- 位次与预计时间 ----

def test_queue_eta_accounts_for_everyone_elses_tasks():
    """只算自己的任务会严重偏乐观:别人的任务同样占着转录槽。"""
    _reset()
    mine, theirs = _user("mine@example.com"), _user("theirs@example.com")
    for index in range(3):     # 速度 0.5
        _task(mine, f"h{index}", duration=600, status="success", started_ago=3600, finished_after=300)

    _task(mine, "running", duration=600, status="processing", progress=50, started_ago=150)
    _task(theirs, "first", duration=600)
    _task(mine, "second", duration=600)

    running = storage.get_task("running")
    first = storage.get_task("first")
    second = storage.get_task("second")

    # 跑着的:进度 50% 用了 150 秒 → 还剩 150 秒。
    assert running["queue_eta_seconds"] == pytest.approx(150, abs=5)
    assert running["queue_position"] is None
    # 别人的任务排在前面,我的第二个必须等在它后面。
    assert first["queue_position"] == 1 and second["queue_position"] == 2
    assert first["queue_eta_seconds"] == pytest.approx(450, abs=5)
    assert second["queue_eta_seconds"] == pytest.approx(750, abs=5)


def test_eta_marks_unknown_duration_instead_of_inventing_a_number():
    """刚贴的链接还没解析出时长,这时候编一个分钟数比不说更糟。"""
    _reset()
    user = _user("a@example.com")
    _task(user, "unparsed", duration=0)
    item = storage.get_task("unparsed")
    assert item["queue_duration_known"] is False
    assert item["queue_eta_seconds"] > 0    # 仍要给个占位,免得整条队列的预计时间塌成 0


def test_more_workers_shorten_the_wait(monkeypatch):
    _reset()
    user = _user("a@example.com")
    for index in range(3):
        _task(user, f"h{index}", duration=600, status="success", started_ago=3600, finished_after=300)
    for index in range(4):
        _task(user, f"w{index}", duration=600)

    monkeypatch.setenv("TRANSCRIBE_WORKERS", "1")
    single = storage.get_task("w3")["queue_eta_seconds"]
    monkeypatch.setenv("TRANSCRIBE_WORKERS", "2")
    double = storage.get_task("w3")["queue_eta_seconds"]
    assert double < single


def test_finished_tasks_carry_no_queue_estimate():
    _reset()
    user = _user("a@example.com")
    _task(user, "done", status="success", started_ago=600, finished_after=300)
    item = storage.get_task("done")
    assert item["queue_eta_seconds"] is None and item["queue_position"] is None


def test_queue_order_matches_what_the_worker_will_actually_claim():
    """界面说的「第 1 位」必须真的是 worker 下一个领走的那个。"""
    _reset()
    a, b = _user("a@example.com"), _user("b@example.com")
    _task(a, "older"); _task(b, "newer")
    with storage.connect() as conn:
        conn.execute("UPDATE tasks SET queued_at=? WHERE id=?", ("2020-01-01T00:00:00+00:00", "older"))
        conn.execute("UPDATE tasks SET queued_at=? WHERE id=?", ("2020-06-01T00:00:00+00:00", "newer"))
    assert storage.get_task("older")["queue_position"] == 1
    claimed = storage.claim_next_task("w-1", 120)
    assert claimed["id"] == "older"


def test_api_exposes_position_and_eta_to_the_browser():
    _reset()
    admin = storage.create_user("owner@example.com", auth.hash_password(PASSWORD),
                                role="admin", status="approved", bypass_gate=True)
    _task(admin, "queued", duration=600)
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": "owner@example.com", "password": PASSWORD}).status_code == 200
        listed = next(item for item in client.get("/api/tasks").json() if item["id"] == "queued")
        assert listed["queue_position"] == 1 and listed["queue_eta_seconds"] > 0
        detail = client.get("/api/tasks/queued").json()
        assert detail["queue_position"] == 1 and detail["queue_eta_seconds"] > 0
        overview = client.get("/api/admin/overview").json()
        assert overview["queue"]["per_user_limit"] == app_module.TRANSCRIBE_ACTIVE_LIMIT_PER_USER


# ---- 前端契约 ----

# 这三条原先钉的是旧工作台(static/app.js + styles.css,已删除)。
# 规则是产品规则,不是那个文件的实现细节,所以改钉新工作台的源码。
FRONT_WORKBENCH = ROOT / "frontend" / "src" / "workbench"


def test_frontend_shows_wait_time_without_overflowing_the_status_column():
    """排队行要同时给出「第几位」和「还要等多久」,而且不能挤爆那一列。"""
    row = (FRONT_WORKBENCH / "TaskRow.tsx").read_text(encoding="utf-8")
    fmt = (FRONT_WORKBENCH / "format.ts").read_text(encoding="utf-8")
    assert "export function formatEta" in fmt
    assert "`排在第 ${task.queue_position} 位 · `" in row
    # 时长未知时不报数字:服务端说不准的时候前端不能自己编一个。
    assert "task.queue_duration_known && task.queue_eta_seconds" in row
    assert '? formatEta(task.queue_eta_seconds) : "预计时间待估算"' in " ".join(row.split())
    # 不足一分钟不显示「0 分钟」。
    assert '"快好了"' in fmt


def test_completion_notification_only_fires_in_the_background():
    notice = (FRONT_WORKBENCH / "useCompletionNotice.ts").read_text(encoding="utf-8")
    # 页面就在眼前时不推送。窗口没最小化但被别的应用挡住时 visibilityState
    # 仍是 "visible",所以还要看 hasFocus。
    assert 'document.visibilityState !== "visible" || !document.hasFocus()' in notice
    # 只认「上一轮还在跑、这一轮落定了」的跃迁,不补发历史任务。
    assert "export function useNotifyOnFinish" in notice
    assert 'was === "pending" || was === "processing"' in notice
    assert "if (!before || !live.current) return;" in notice
    # 不主动弹权限框:全文件只有一处申请,且落在 toggle() 里(用户点了才走到)。
    assert notice.count("Notification.requestPermission()") == 1
    assert notice.index("const toggle = useCallback") < notice.index(
        "Notification.requestPermission()"
    ), "权限申请跑到了 toggle 之外,等于进页面就弹框"
    # 同一个任务只占一条通知。
    assert "tag: `vt-task-${task.id}`" in notice


def test_notification_is_user_revocable():
    """开关状态存在用户自己的浏览器里,而且必须有一个看得见的开关。"""
    notice = (FRONT_WORKBENCH / "useCompletionNotice.ts").read_text(encoding="utf-8")
    assert 'NOTIFY_KEY = "vt-notify-done"' in notice
    assert "localStorage.setItem(NOTIFY_KEY" in notice
    # 界面上真的有那个开关(顶栏菜单里那一条),否则「可撤销」只是句空话。
    topbar = (FRONT_WORKBENCH / "TopBar.tsx").read_text(encoding="utf-8")
    assert "完成时通知我" in topbar
    page = (FRONT_WORKBENCH / "WorkbenchPage.tsx").read_text(encoding="utf-8")
    assert "useCompletionNotice()" in page
