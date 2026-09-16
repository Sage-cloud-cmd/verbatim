"""站内滥用防护的回归测试。

只钉「改坏了不会有人发现」的那几条:限流器的内存上限、三个维度各自管什么、
洪水打进来时不会连正常用户一起锁死、以及被鉴权短路掉的响应上也有防护头。
纯样式、纯文案不在这里。
"""
from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-abuse-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from videotranscriber.infrastructure import storage
from videotranscriber.services import abuse
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module

EMAIL = "abuse-target@example.com"
PASSWORD = "correct-horse-battery"


@pytest.fixture()
def account():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    user = storage.create_user(
        EMAIL, auth.hash_password(PASSWORD),
        role="user", status="approved", must_change_password=False,
    )
    abuse.reset()
    yield user
    abuse.reset()


def client() -> TestClient:
    return TestClient(app_module.app, raise_server_exceptions=False)


# ── 限流器本身 ────────────────────────────────────────────────────────

def test_flooding_distinct_sources_cannot_grow_the_limiter_without_bound() -> None:
    """键进得去出不来的限流器,自己就是内存耗尽的入口。

    旧实现是 defaultdict(deque):攻击者换一次 IP 就永久多占一个桶。
    """
    window = abuse.SlidingWindow(max_keys=50)
    for index in range(5000):
        window.check(f"ip-{index}", abuse.Rule(5, 60))
    assert window.tracked_keys() <= 50, "键数没有上限,限流器成了内存炸弹"
    assert window.evictions > 0, "淘汰从没发生过,上限是摆设"


def test_a_rejected_attempt_does_not_push_the_window_further_out() -> None:
    """被拒之后继续敲,不该让解封时间一直往后退——那是把自己锁死。"""
    window = abuse.SlidingWindow()
    rule = abuse.Rule(2, 60)
    assert window.check("k", rule, now=0.0) == 0.0
    assert window.check("k", rule, now=0.0) == 0.0
    first = window.check("k", rule, now=1.0)
    for moment in (2.0, 3.0, 4.0):
        window.check("k", rule, now=moment)
    later = window.check("k", rule, now=5.0)
    assert first > 0 and later > 0
    # 两次计算的都是「最早那一次落出窗口」的同一时刻,所以等待只会随时间变短。
    assert later < first, "敲得越多等得越久,正常用户永远等不到解封"


def test_one_dimension_being_flooded_does_not_blind_the_others(account) -> None:
    """三个维度必须各记各的账。

    共用一个 LRU 的话,攻击者拿海量伪造邮箱敲登录就能把按 IP 记的桶挤掉——
    他刷的是 identity,失效的却是 ip,**而被挤掉等于计数归零**,那个 IP 于是
    重新拿到满额度。防护就这样在无声中被卸掉一半。
    """
    victim_ip = "203.0.113.77"
    for _ in range(abuse.LOGIN_PER_IP.limit):
        assert abuse.check("login", ip=victim_ip, ip_rule=abuse.LOGIN_PER_IP).allowed
    # 这个 IP 的额度已经用满,下一次必须被挡。现在拿海量伪造邮箱去刷 identity。
    for index in range(abuse.MAX_TRACKED_KEYS + 1_000):
        abuse.check("login", identity=f"{index}@example.com", identity_rule=abuse.Rule(10, 900))
    after = abuse.check("login", ip=victim_ip, ip_rule=abuse.LOGIN_PER_IP)
    assert not after.allowed, "identity 维度被刷爆之后,ip 维度的记账跟着被清掉了"


# ── 登录 ──────────────────────────────────────────────────────────────

def test_distributed_guessing_at_one_account_is_stopped_by_the_account_dimension(
    account, monkeypatch,
) -> None:
    """撞库的常态就是换 IP。只按 IP 记账时,每换一个来源就等于重新开局。

    必须声明信任反代,否则 TestClient 送来的 X-Forwarded-For 会被(正确地)
    忽略掉,所有请求落进同一个 IP 桶——那样这条用例挡下来的其实是 ip 维度,
    它就再也证明不了 identity 维度还在不在。
    """
    monkeypatch.setenv("VIDEO_TRANSCRIBER_TRUSTED_PROXY", "1")
    blocked = False
    for index in range(abuse.LOGIN_PER_ACCOUNT.limit + 3):
        with client() as http:
            response = http.post(
                "/api/login",
                json={"email": EMAIL, "password": f"guess-{index}"},
                headers={"X-Forwarded-For": f"198.51.100.{index}"},
            )
        if response.status_code == 429:
            blocked = True
            assert int(response.headers["Retry-After"]) >= 1
            break
    assert blocked, "换一个 IP 就能继续猜同一个账号的密码"


def test_a_real_login_clears_the_account_s_own_failure_count(account, monkeypatch) -> None:
    """自己输错几次再想起来密码,不该还被十五分钟前的手误挡在门外。"""
    monkeypatch.setenv("VIDEO_TRANSCRIBER_TRUSTED_PROXY", "1")
    with client() as http:
        for _ in range(3):
            http.post("/api/login", json={"email": EMAIL, "password": "wrong"},
                      headers={"X-Forwarded-For": "203.0.113.5"})
        assert http.post("/api/login", json={"email": EMAIL, "password": PASSWORD},
                         headers={"X-Forwarded-For": "203.0.113.5"}).status_code == 200
    # 成功之后账号维度归零:再来满额度次失败仍然是 401(被挡的话会是 429)。
    for index in range(abuse.LOGIN_PER_ACCOUNT.limit - 1):
        with client() as http:
            response = http.post(
                "/api/login",
                json={"email": EMAIL, "password": "wrong"},
                headers={"X-Forwarded-For": f"203.0.113.{100 + index}"},
            )
        assert response.status_code == 401, "登录成功没有清掉这个账号的失败计数"


def test_case_variants_of_one_address_share_a_single_account_budget(
    account, monkeypatch,
) -> None:
    """大小写排列一遍就绕过账号维度的话,这道闸等于不存在。"""
    monkeypatch.setenv("VIDEO_TRANSCRIBER_TRUSTED_PROXY", "1")
    blocked = False
    for index in range(abuse.LOGIN_PER_ACCOUNT.limit + 3):
        spelling = EMAIL.upper() if index % 2 else EMAIL
        with client() as http:
            response = http.post(
                "/api/login",
                json={"email": spelling, "password": "wrong"},
                headers={"X-Forwarded-For": f"192.0.2.{index}"},
            )
        if response.status_code == 429:
            blocked = True
            break
    assert blocked, "换个大小写就能给同一个账号开一个新桶"


def test_rate_limited_login_tells_the_client_how_long_to_wait(account) -> None:
    """没有 Retry-After,前端只能编一个秒数;编短了白点,编长了白等。"""
    with client() as http:
        seen = None
        for _ in range(abuse.LOGIN_PER_IP.limit + 2):
            seen = http.post("/api/login", json={"email": EMAIL, "password": "wrong"})
        assert seen is not None and seen.status_code == 429
        assert int(seen.headers["Retry-After"]) >= 1


# ── 登录之后:账号预算 ────────────────────────────────────────────────

def test_a_logged_in_account_hammering_the_api_is_stopped_before_any_query(account, monkeypatch) -> None:
    """会话票是合法的,所以边缘看不出问题;站内只剩 user id 这一个维度认得出它。"""
    monkeypatch.setattr(abuse, "ACCOUNT_REQUESTS", abuse.Rule(5, 60))
    with client() as http:
        assert http.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        codes = [http.get("/api/tasks").status_code for _ in range(9)]
    assert 429 in codes, "登录之后就可以无限量地敲接口"
    assert codes[0] == 200, "第一发就被挡说明预算定得太紧,正常使用会被误伤"


# ── 浏览器侧防护头 ────────────────────────────────────────────────────

def test_security_headers_are_present_on_ordinary_and_rejected_responses(account) -> None:
    """被鉴权短路掉的 401 恰恰是被攻击时最常见的响应,它也必须带头。

    头必须由应用自己发:生产 nginx 站点配置里一条 add_header 都没有。
    """
    with client() as http:
        allowed = http.get("/api/health")
        rejected = http.get("/api/tasks")
    assert rejected.status_code == 401
    for response in (allowed, rejected):
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["x-frame-options"] == "DENY"
        assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
        assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"


def test_hsts_is_only_sent_when_the_request_really_came_over_https(account) -> None:
    """明文部署上发 HSTS 等于把本机锁死:浏览器会记住「这台只许 https」。"""
    with client() as http:
        plain = http.get("/api/health")
        secure = http.get("/api/health", headers={"X-Forwarded-Proto": "https"})
    assert "strict-transport-security" not in plain.headers
    assert "strict-transport-security" in secure.headers


def test_the_content_security_policy_still_allows_every_player_the_code_loads(account) -> None:
    """白名单收紧到把播放器挡住,是这条策略最可能的坏法。"""
    with client() as http:
        policy = http.get("/api/health").headers["content-security-policy"]
    for origin in (
        "https://player.bilibili.com",      # B 站 iframe
        "https://open.douyin.com",          # 抖音 iframe
        "https://www.youtube.com",          # YouTube iframe + iframe_api 脚本
        "https://cdn.jsdelivr.net",         # 小鹅通画面要的 hls.js
        "https://encrypt-k-vod.xet.tech",   # 小鹅通签名画面地址
    ):
        assert origin in policy, f"{origin} 被挡了,对应的播放器会直接黑屏"


# ── 会话表 ────────────────────────────────────────────────────────────

def test_dead_sessions_are_purged_while_live_ones_survive(account) -> None:
    """过期行原来只增不减:每次登录都留一行,一条也不删,鉴权要在这张表里查。"""
    now = datetime.now(timezone.utc)
    storage.create_session("live", account["id"], (now + timedelta(days=3)).isoformat())
    storage.create_session("stale", account["id"], (now - timedelta(days=9)).isoformat())
    storage.create_session("revoked", account["id"], (now + timedelta(days=3)).isoformat())
    storage.revoke_session("revoked")
    with storage.connect() as conn:
        conn.execute("UPDATE sessions SET revoked_at=? WHERE token_hash='revoked'",
                     ((now - timedelta(days=9)).isoformat(),))

    removed = storage.purge_expired_sessions(now=now)

    assert removed == 2
    with storage.connect() as conn:
        left = {row["token_hash"] for row in conn.execute("SELECT token_hash FROM sessions")}
    assert left == {"live"}, "把还能用的会话也删了,等于把在线用户全部踢下线"
