"""启动时的站长引导:什么时候必须拒绝启动,什么时候只该警告。

被测的是一个取舍,不是一条规则:

* **全新部署**里,`VIDEO_TRANSCRIBER_ADMIN_EMAIL` 不合法(或没配、回退到默认的
  `admin@localhost`)会建出一个「建得成、永远登不进」的废账号——登录路径的
  `normalize_email` 要求域名带点号,这个地址查库永远匹配不上。必须 **fail-closed**。
* **已经在正常服务的老实例**里,这个环境变量从来没被用到过:站长账号早就在库里,
  也登得进去。为了一个用不上的变量让重启失败,等于自己制造一次停服。降级成警告。

判据只有一个——**库里有没有一个真的能登进去的站长账号**。这里把两侧都钉住,
免得以后有人为了「别再启动失败了」把全新部署的保护一起拆掉。

数据目录隔离由项目根 conftest.py 统一强制(见该文件说明),本文件不碰仓库 data/。
"""
from __future__ import annotations

import logging

import pytest
from fastapi.testclient import TestClient

from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module

PASSWORD = "bootstrap-degradation-pass-123"
GOOD_EMAIL = "owner@example.com"
BAD_EMAIL = "admin@localhost"

#: 降级警告的固定抬头。用例只认这一个标记,文案措辞可以改,存在与否不能含糊。
WARNING_MARKER = "【站长账号配置需要修复"


@pytest.fixture(autouse=True)
def _clean_admin_env(monkeypatch):
    """test_backend_legacy.py 在导入时就把 VIDEO_TRANSCRIBER_ADMIN_PASSWORD 写进了 os.environ。
    本文件每个用例都要自己决定这三个变量的取值,先一律摘干净。"""
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)


def _reset() -> None:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")


def _insert_admin_row(email: str, *, status: str = "approved", role: str = "admin") -> str:
    """直接写一行账号。

    ``ensure_admin`` 建不出邮箱不合法的账号(那正是被修掉的缺陷),而「库里已经躺着一个
    废站长」恰恰是必须覆盖的历史状态,所以这里绕过校验按老数据的样子写。
    """
    user_id = f"user-{email}"
    with storage.connect() as conn:
        conn.execute(
            "INSERT INTO users(id,email,password_hash,role,status,must_change_password,created_at,approved_at)"
            " VALUES(?,?,?,?,?,0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            (user_id, email, auth.hash_password(PASSWORD), role, status),
        )
    return user_id


# --------------------------------------------------------------------------------------
# 组合 1/2:全新库 —— 保护一点不能减
# --------------------------------------------------------------------------------------

@pytest.mark.parametrize("configured", [BAD_EMAIL, "admin@server", None])
def test_fresh_database_still_refuses_to_boot_without_a_valid_admin_email(monkeypatch, configured):
    """全新库 + 非法/缺失邮箱 → 拒绝启动,且一行账号都不许留下。

    ``configured=None`` 是「没配」:回退值 `admin@localhost` 本身就不合法,和写错等价。
    """
    _reset()
    if configured is not None:
        monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", configured)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", PASSWORD)

    with pytest.raises(RuntimeError) as raised:
        with TestClient(app_module.app):
            pass

    message = str(raised.value)
    assert "拒绝启动" in message
    assert "VIDEO_TRANSCRIBER_ADMIN_EMAIL" in message
    assert "点号" in message  # 报错要说清是域名缺点号,而不是笼统的“格式错误”
    assert storage.list_users() == []


def test_fresh_database_with_a_valid_email_creates_an_admin_that_can_really_log_in(monkeypatch):
    """全新库 + 合法邮箱 → 建号,而且必须**真的登得进去**(建号与登录共用同一套规范化)。"""
    _reset()
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", GOOD_EMAIL)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", PASSWORD)

    with TestClient(app_module.app) as client:
        app_module._rate_attempts.clear()
        assert client.post(
            "/api/login", json={"email": GOOD_EMAIL, "password": PASSWORD}
        ).status_code == 200

    created = storage.get_user_by_email(GOOD_EMAIL)
    assert created is not None and created["role"] == "admin" and created["status"] == "approved"
    assert len(storage.list_users()) == 1


# --------------------------------------------------------------------------------------
# 组合 3/4:库里已经有可用站长 —— 老实例不该被一个用不上的变量拦住
# --------------------------------------------------------------------------------------

@pytest.mark.parametrize("configured", [BAD_EMAIL, "admin@server", "", None])
def test_existing_usable_admin_downgrades_a_broken_email_to_a_warning(monkeypatch, caplog, configured):
    """已有合法 admin + 非法/缺失邮箱 → 照常启动,只打警告,且不改动任何账号。"""
    _reset()
    admin_id = _insert_admin_row(GOOD_EMAIL)
    original = storage.get_user(admin_id)
    assert original is not None

    if configured is not None:
        monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", configured)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", PASSWORD)

    with caplog.at_level(logging.WARNING, logger="videotranscriber.web"):
        with TestClient(app_module.app) as client:
            app_module._rate_attempts.clear()
            # 降级不是「凑合起来了」:原来的站长必须仍然登得进去。
            assert client.post(
                "/api/login", json={"email": GOOD_EMAIL, "password": PASSWORD}
            ).status_code == 200

    assert WARNING_MARKER in caplog.text
    # 警告要可操作:说清改哪个变量、改到哪个文件、合法长什么样、当前沿用的是谁;
    # 但不能再给一个可以照抄的示例邮箱——you@example.com 曾经写在这里,而
    # deploy/setup.sh 新加的样例拦截规则恰好会拒绝这个保留域名,两条提示自相矛盾。
    assert "VIDEO_TRANSCRIBER_ADMIN_EMAIL" in caplog.text
    assert ".env" in caplog.text
    assert "占位邮箱" in caplog.text
    assert "you@example.com" not in caplog.text
    assert GOOD_EMAIL in caplog.text

    # 没有偷偷建号,也没有顺手改密码/改状态。
    assert len(storage.list_users()) == 1
    after = storage.get_user(admin_id)
    assert after is not None
    assert after["password_hash"] == original["password_hash"]
    assert (after["role"], after["status"]) == ("admin", "approved")


def test_existing_admin_with_a_valid_email_boots_without_any_warning(monkeypatch, caplog):
    """已有合法 admin + 合法邮箱 → 正常启动,不该出现降级警告。"""
    _reset()
    _insert_admin_row(GOOD_EMAIL)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", GOOD_EMAIL)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", PASSWORD)

    with caplog.at_level(logging.WARNING, logger="videotranscriber.web"):
        with TestClient(app_module.app):
            pass

    assert WARNING_MARKER not in caplog.text
    assert len(storage.list_users()) == 1


# --------------------------------------------------------------------------------------
# 组合 5:库里那个 admin 自己就是废账号 —— 不能拿它当降级依据
# --------------------------------------------------------------------------------------

def test_a_dead_admin_in_the_database_is_not_a_reason_to_downgrade(monkeypatch):
    """已有 admin 但它自己登不进去 + 非法邮箱 → 仍然拒绝启动。

    这是降级最容易被绕过去的地方:``admin@localhost`` 那一行同样是 role=admin、
    status=approved,只有邮箱规范化这一条能把它认出来。认错了,fail-closed 就白做了。
    """
    _reset()
    _insert_admin_row(BAD_EMAIL)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", BAD_EMAIL)
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", PASSWORD)

    with pytest.raises(RuntimeError, match="拒绝启动"):
        with TestClient(app_module.app):
            pass

    # 拒绝启动不等于清场:那一行历史数据仍然原封不动,处置权在用户手上。
    survivor = storage.get_user_by_email(BAD_EMAIL)
    assert survivor is not None
    assert len(storage.list_users()) == 1


# --------------------------------------------------------------------------------------
# 「可用站长」这四个条件本身
# --------------------------------------------------------------------------------------

@pytest.mark.parametrize(
    "email,role,status",
    [
        (GOOD_EMAIL, "user", "approved"),      # 不是站长
        (GOOD_EMAIL, "admin", "pending"),      # 还没批准,verify_login 会挡
        (GOOD_EMAIL, "admin", "rejected"),
        (GOOD_EMAIL, "admin", "disabled"),
        (BAD_EMAIL, "admin", "approved"),      # 邮箱本身就登不进去
        ("Owner@Example.COM", "admin", "approved"),  # 未规范化的存量行,查库同样匹配不上
    ],
)
def test_find_usable_admin_rejects_accounts_that_cannot_actually_be_used(email, role, status):
    _reset()
    _insert_admin_row(email, role=role, status=status)
    assert storage.find_usable_admin() is None


def test_find_usable_admin_returns_the_account_that_can_log_in():
    _reset()
    _insert_admin_row(BAD_EMAIL)                      # 废站长
    _insert_admin_row(GOOD_EMAIL, status="pending")   # 未批准
    usable_id = _insert_admin_row("real-owner@example.com")

    found = storage.find_usable_admin()
    assert found is not None and found["id"] == usable_id
    assert auth.verify_login("real-owner@example.com", PASSWORD) is not None


# --------------------------------------------------------------------------------------
# 降级 ≠ 少做事:ensure_admin 的另一项职责必须照常执行
# --------------------------------------------------------------------------------------

def test_degraded_boot_still_adopts_orphan_tasks(monkeypatch, tmp_path):
    """``ensure_admin`` 除了建号,还会把 ``owner_id IS NULL`` 的历史任务认领给站长。
    走降级分支时这一步不能被顺手跳过。

    现行 schema 的 ``tasks.owner_id`` 是 NOT NULL 且带触发器,造不出无主行;无主行只
    存在于很老的库里(那时 owner_id 是 ALTER TABLE 加出来的可空列)。所以这里在一个
    **独立的临时库**上复现老形状,不动本会话共用的测试库。
    """
    monkeypatch.setattr(storage, "DATA_DIR", tmp_path)
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "legacy.db")
    monkeypatch.setattr(storage, "UPLOAD_DIR", tmp_path / "uploads")
    monkeypatch.setattr(storage, "EXPORT_DIR", tmp_path / "exports")
    storage.init_db()

    with storage.connect() as conn:
        conn.execute("DROP TRIGGER IF EXISTS tasks_owner_required_insert")
        conn.execute("DROP TRIGGER IF EXISTS tasks_owner_required_update")
        conn.execute("DROP TABLE tasks")
        conn.execute(
            "CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, source_type TEXT NOT NULL,"
            " status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,"
            " owner_id TEXT REFERENCES users(id))"
        )
    admin_id = _insert_admin_row(GOOD_EMAIL)
    friend_id = _insert_admin_row("friend@example.com", role="user")
    with storage.connect() as conn:
        conn.executemany(
            "INSERT INTO tasks(id,title,source_type,created_at,updated_at,owner_id)"
            " VALUES(?,?, 'upload','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z',?)",
            [("orphan", "无主的老任务", None), ("owned", "别人的任务", friend_id)],
        )

    app_module._bootstrap_admin(BAD_EMAIL, PASSWORD, from_env=True)

    with storage.connect() as conn:
        owners = dict(conn.execute("SELECT id, owner_id FROM tasks").fetchall())
    assert owners["orphan"] == admin_id      # 无主任务归属到已有站长
    assert owners["owned"] == friend_id      # 别人名下的任务一行都不许改走
    assert len(storage.list_users()) == 2    # 依旧没有建号


def test_bootstrap_still_refuses_when_the_configured_email_belongs_to_a_normal_user(monkeypatch):
    """降级只覆盖「邮箱不合法/没配」。邮箱合法但被普通用户占用是另一回事:
    操作者明确写了一个用不了的地址,继续 fail-closed,免得降级悄悄变成万能豁免。"""
    _reset()
    _insert_admin_row("real-owner@example.com")          # 库里有可用站长
    _insert_admin_row("friend@example.com", role="user")

    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_EMAIL", "friend@example.com")
    monkeypatch.setenv("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", PASSWORD)

    with pytest.raises(RuntimeError) as raised:
        with TestClient(app_module.app):
            pass
    assert "已被普通用户占用" in str(raised.value)
