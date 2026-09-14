"""`GET /api/capacity`：提交按钮据以判断「现在还能不能收任务」的水位接口。

存在的理由：工作台要在**提交之前**就把「收不下了」说清楚并禁用按钮，
而不是等用户点完再回一个 429/507。普通用户看不到别人的任务，所以这里只回聚合计数。

这个接口必须与 `ensure_intake_capacity` 的**三道闸**一一对应
（全局队列 / 每人配额 / 磁盘水位），否则又会出现「按钮能点但必然失败」。
磁盘那一道只以布尔形式暴露：剩余字节数、分区名和数据目录路径都是服务器内部信息。
"""
from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制。
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from videotranscriber.domain import media_limits
from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module

PASSWORD = "capacity-api-123"


@pytest.fixture(autouse=True)
def _no_bootstrap_admin(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    app_module._rate_attempts.clear()
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")


def _user(email: str) -> dict:
    return storage.create_user(
        email, auth.hash_password(PASSWORD), role="user", status="approved",
        must_change_password=False, bypass_gate=True,
    )


def _client(email: str) -> TestClient:
    client = TestClient(app_module.app)
    assert client.post("/api/login", json={"email": email, "password": PASSWORD}).status_code == 200
    return client


def test_capacity_requires_login() -> None:
    _reset()
    assert TestClient(app_module.app).get("/api/capacity").status_code == 401


def test_capacity_reports_the_same_limits_the_server_enforces() -> None:
    _reset()
    _user("cap-a@example.com")
    payload = _client("cap-a@example.com").get("/api/capacity").json()
    assert payload["per_user_limit"] == app_module.TRANSCRIBE_ACTIVE_LIMIT_PER_USER
    assert payload["queue_limit"] == app_module.QUEUE_LIMIT
    assert payload["active_mine"] == 0
    assert payload["active_total"] == 0
    assert payload["disk_ok"] is True
    assert payload["accepting"] is True


def test_capacity_counts_only_active_tasks_and_separates_mine_from_global() -> None:
    _reset()
    mine = _user("cap-mine@example.com")
    other = _user("cap-other@example.com")
    storage.create_task({"id": "m1", "owner_id": mine["id"], "title": "a",
                         "source_type": "bilibili", "status": "pending"})
    storage.create_task({"id": "m2", "owner_id": mine["id"], "title": "b",
                         "source_type": "bilibili", "status": "processing"})
    storage.create_task({"id": "m3", "owner_id": mine["id"], "title": "c",
                         "source_type": "bilibili", "status": "success"})
    storage.create_task({"id": "o1", "owner_id": other["id"], "title": "d",
                         "source_type": "bilibili", "status": "pending"})

    payload = _client("cap-mine@example.com").get("/api/capacity").json()
    assert payload["active_mine"] == 2  # success 不占配额
    assert payload["active_total"] == 3
    # 别人的任务只贡献一个计数，任何标题 / id 都不出现在响应里。
    assert set(payload) == {
        "active_mine", "per_user_limit", "active_total", "queue_limit", "disk_ok", "accepting",
        # 这两个是**配置策略**，不是服务器状态：和页面上早就印着的「单文件 ≤ 4 GiB ·
        # 时长 ≤ N 分钟」是同一个数。前端必须从这里取，否则改了 .env 页面还在说旧值。
        "max_media_seconds", "max_media_bytes",
    }


def test_capacity_turns_off_accepting_when_the_per_user_quota_is_used_up() -> None:
    _reset()
    mine = _user("cap-full@example.com")
    for index in range(app_module.TRANSCRIBE_ACTIVE_LIMIT_PER_USER):
        storage.create_task({"id": f"full-{index}", "owner_id": mine["id"], "title": "x",
                             "source_type": "bilibili", "status": "pending"})
    payload = _client("cap-full@example.com").get("/api/capacity").json()
    assert payload["accepting"] is False
    # 与真正的收任务闸口一致：满了之后提交确实会被拒。
    response = _client("cap-full@example.com").post(
        "/api/tasks/url", json={"url": "https://www.bilibili.com/video/BV1xx411c7mD", "language": "auto"}
    )
    assert response.status_code == 429


def _fill_disk(monkeypatch) -> None:
    """把磁盘水位压到阈值以下。改的是 `shutil.disk_usage` 的返回，不动真实磁盘。"""
    usage = SimpleNamespace(total=1, used=1, free=0)
    monkeypatch.setattr(media_limits.shutil, "disk_usage", lambda _path: usage)


def test_capacity_reports_the_disk_gate_so_the_button_can_be_disabled_before_submitting(
    monkeypatch,
) -> None:
    """磁盘满和队列满是同一道闸的两个条件，两边都必须能在提交**之前**看出来。

    这条测试就是修正四的理由：`disk_ok` 出现之前，磁盘满只能靠提交后的 507
    才暴露，于是同样是「提交不了」，队列满会提前禁用按钮而磁盘满不会。
    """
    _reset()
    _user("cap-disk@example.com")
    _fill_disk(monkeypatch)

    payload = _client("cap-disk@example.com").get("/api/capacity").json()
    assert payload["disk_ok"] is False
    # 名额本身还空着，唯一挡住的就是磁盘。
    assert payload["active_mine"] == 0
    assert payload["active_total"] == 0
    assert payload["accepting"] is False

    # 与真正的收任务闸口一致：这时候提交确实会被拒。
    response = _client("cap-disk@example.com").post(
        "/api/tasks/url",
        json={"url": "https://www.bilibili.com/video/BV1xx411c7mD", "language": "auto"},
    )
    assert response.status_code == 507


def test_capacity_never_leaks_free_space_partition_or_server_paths(monkeypatch) -> None:
    """磁盘信息只以布尔形式跨出服务端。

    普通用户拿到「还剩多少字节」「装在哪个盘」「数据目录在哪」没有任何用处，
    却足以帮人摸清服务器。站长要看详细水位走 /api/admin 那条线。
    """
    _reset()
    _user("cap-leak@example.com")
    _fill_disk(monkeypatch)

    payload = _client("cap-leak@example.com").get("/api/capacity").json()

    # 键集合是封闭的：任何「顺手多回一点」都会在这里挂掉。
    assert set(payload) == {
        "active_mine", "per_user_limit", "active_total", "queue_limit", "disk_ok", "accepting",
        # 这两个是**配置策略**，不是服务器状态：和页面上早就印着的「单文件 ≤ 4 GiB ·
        # 时长 ≤ N 分钟」是同一个数。前端必须从这里取，否则改了 .env 页面还在说旧值。
        "max_media_seconds", "max_media_bytes",
    }
    assert isinstance(payload["disk_ok"], bool)
    # 没有任何字符串值 —— 路径、分区名、挂载点都只可能以字符串形式漏出去。
    assert not [v for v in payload.values() if isinstance(v, str)]
    # 除了两个声明出去的策略上限，剩下的数字全是「几个任务」量级。
    # 这一条挡的是「顺手把剩余字节数/分区容量回出去」——那种数字没有对应的键名，
    # 会直接落进 counts 里被抓住。
    policy_keys = {"max_media_seconds", "max_media_bytes"}
    counts = [
        v for k, v in payload.items()
        if isinstance(v, int) and not isinstance(v, bool) and k not in policy_keys
    ]
    assert counts and max(counts) <= 1000, f"响应里出现了字节量级的数字: {payload}"
    assert isinstance(payload["max_media_seconds"], (int, float))
    assert isinstance(payload["max_media_bytes"], int)


def test_capacity_reports_the_configured_limits_not_a_frozen_constant(monkeypatch) -> None:
    """前端的「时长 ≤ N 分钟」直接取这两个字段，所以它们必须跟着配置走。

    2026-09-14：服务端把时长上限放宽到 3 小时，页面仍写着「≤ 60 分钟」——那个数
    当时硬编码在前端。现在改由这里发出去；这条钉住「改了配置，响应就跟着变」，
    否则等于把硬编码从前端搬到了后端。
    """
    _reset()
    _user("cap-limits@example.com")
    from videotranscriber.web import application

    monkeypatch.setattr(application, "MAX_MEDIA_DURATION_SECONDS", 10800.0)
    monkeypatch.setattr(application, "MAX_MEDIA_BYTES", 8 * 1024 ** 3)
    payload = _client("cap-limits@example.com").get("/api/capacity").json()
    assert payload["max_media_seconds"] == 10800.0
    assert payload["max_media_bytes"] == 8 * 1024 ** 3


def test_capacity_disk_gate_recovers_once_space_is_freed(monkeypatch) -> None:
    """磁盘腾出来之后水位要立刻恢复，不能把「满了」缓存成永久状态。"""
    _reset()
    _user("cap-recover@example.com")
    client = _client("cap-recover@example.com")

    _fill_disk(monkeypatch)
    assert client.get("/api/capacity").json()["disk_ok"] is False

    monkeypatch.setattr(
        media_limits.shutil,
        "disk_usage",
        lambda _path: SimpleNamespace(total=10 ** 12, used=0, free=10 ** 12),
    )
    payload = client.get("/api/capacity").json()
    assert payload["disk_ok"] is True
    assert payload["accepting"] is True
