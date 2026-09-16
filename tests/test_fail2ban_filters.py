"""fail2ban 过滤器的回归测试。

这两条正则决定「谁会被防火墙封掉」。改错了不会有任何报错——服务照常运行、
测试照常通过,只是某些人从此打不开网站,而且看到的是 ERR_TIMED_OUT 这种
毫无线索的表现。2026-09-16 真实发生过一次:vt-auth 把 429 当成认证失败,
于是**被限流的人只要继续重试就会把自己送进防火墙**。

这里直接拿真实的 vt_guard 日志行去跑仓库里的正则,断言「哪些该匹配、哪些
绝对不许匹配」。
"""
from __future__ import annotations

import math
import re
from pathlib import Path

import pytest

from videotranscriber.services import abuse

ROOT = Path(__file__).resolve().parents[1]
FILTER_DIR = ROOT / "deploy" / "fail2ban"

# fail2ban 会把 <HOST> 换成一个能匹配 IP 的分组;这里做同样的替换。
_HOST = r"(?P<host>[0-9a-fA-F:.]+)"


def failregex(name: str) -> re.Pattern[str]:
    for line in (FILTER_DIR / f"{name}.conf").read_text(encoding="utf-8").splitlines():
        if line.startswith("failregex"):
            return re.compile(line.split("=", 1)[1].strip().replace("<HOST>", _HOST))
    raise AssertionError(f"{name}.conf 里没有 failregex")


def guard_line(status: int, *, method: str = "POST", route: str = "auth",
               limit_req: str = "PASSED") -> str:
    """一行 vt_guard 日志,**去掉开头的时间戳**。

    字段顺序见 deploy/nginx-abuse-zones.conf 的 log_format:
        $time_iso8601 $remote_addr $request_method $status
        $body_bytes_sent $request_time $limit_req_status $limit_conn_status $vt_route_class

    fail2ban 自己会先识别并剥掉时间戳,再把剩下的部分交给 failregex —— 正则以
    `^\s*<HOST>` 开头正是因为如此。这里照做,否则测的就不是线上真正跑的那条路径。
    """
    return f"203.0.113.9 {method} {status} 512 0.031 {limit_req} - {route}"


# ── vt-auth:只认真正的凭据失败 ───────────────────────────────────────

def test_a_real_credential_failure_is_counted() -> None:
    assert failregex("vt-auth").search(guard_line(401)), "猜错密码不再被记账,这道闸就废了"


def test_rate_limited_requests_are_never_counted_as_credential_failures() -> None:
    """429 进这条正则 = 自激回路:被限流的人一重试就把自己封掉。

    nginx 对某个 IP 触发限流后,它后续**每一个**请求都是 429;用户看到「请稍后
    重试」就会再点,每点一次记一次失败,30 次就被防火墙丢包(表现为 ERR_TIMED_OUT)。
    而 429 本身已经说明 nginx 用近乎零成本挡住了请求,再升级成封禁毫无增量收益。
    """
    pattern = failregex("vt-auth")
    for marker in ("PASSED", "REJECTED", "DELAYED"):
        assert not pattern.search(guard_line(429, limit_req=marker)), (
            "429 又被当成认证失败了——被限流的正常用户会被自己的重试送进防火墙"
        )


def test_success_and_ordinary_rejections_are_not_counted() -> None:
    pattern = failregex("vt-auth")
    for status in (200, 201, 302, 400, 422, 500):
        assert not pattern.search(guard_line(status)), f"{status} 不该算认证失败"


def test_only_the_auth_routes_feed_this_jail() -> None:
    """别的路由上的 401 是会话过期,不是有人在猜密码。"""
    pattern = failregex("vt-auth")
    for route in ("api", "tasks", "static", "health", "login_page", "other"):
        assert not pattern.search(guard_line(401, route=route)), (
            f"{route} 上的 401 被记进认证失败——会话一过期就给自己记一笔"
        )


# ── vt-abuse:体量型信号,阈值高得多,429 在这里是合理的 ──────────────

def test_the_volumetric_jail_still_sees_throttled_traffic() -> None:
    """429 不该喂 vt-auth,但它仍然是 vt-abuse 的正当信号——那边要 120 次/60 秒。"""
    assert failregex("vt-abuse").search(guard_line(429, route="api"))


@pytest.mark.parametrize("name", ["vt-auth", "vt-abuse"])
def test_the_filters_are_valid_regular_expressions(name: str) -> None:
    assert failregex(name).groupindex.get("host") is not None, "正则里没有 <HOST>，fail2ban 封不了任何人"


# ── 封禁动作 ──────────────────────────────────────────────────────────

def test_the_credential_jail_rejects_instead_of_dropping() -> None:
    """误伤真人时要让他立刻看到「连接被拒绝」，而不是转 15 秒的空白页。

    drop 的表现是 ERR_TIMED_OUT——用户无从判断是自己网络坏了还是被封了，
    站长也收不到一句能复现的报障。体量型那一侧(vt-abuse)保持 drop。
    """
    jail = (FILTER_DIR / "vt-protection.local").read_text(encoding="utf-8")
    auth_section = jail[jail.index("[vt-auth]"):]
    assert "blocktype=reject" in auth_section, "vt-auth 又改回 drop 了"
    abuse_section = jail[jail.index("[vt-abuse]"):jail.index("[vt-auth]")]
    assert "blocktype=drop" in abuse_section, "洪水那一侧不该回包"


# ── 应用限流与封禁阈值之间的安全边际 ──────────────────────────────────

def jail_setting(jail: str, key: str) -> int:
    """从 vt-protection.local 里读某个 jail 的一个整数设置。"""
    text = (FILTER_DIR / "vt-protection.local").read_text(encoding="utf-8")
    section = text[text.index(f"[{jail}]"):]
    end = section.find("\n[", 1)
    if end != -1:
        section = section[:end]
    found = re.search(rf"^{key}\s*=\s*(\d+)", section, re.MULTILINE)
    assert found, f"{jail} 没有设置 {key}"
    return int(found.group(1))


def test_one_address_cannot_reach_the_ban_threshold_by_retrying() -> None:
    """正常用户不该有任何办法把自己送进防火墙。

    这是上一条(429 不记账)之后剩下的那半边:401 仍然记账,那么一个人反复输错
    密码会不会攒够 30 次?不会——应用层对**同一个 IP** 的登录本身就有闸
    (abuse.LOGIN_PER_IP),超过之后返回的是 429,而 429 已经不进 fail2ban 了。
    于是一个 IP 在 findtime 窗口里最多只能产出这么多次 401:

        每窗口次数 × (findtime / window 向上取整 + 1)   ← +1 是窗口错位的余量

    这个数必须**明显小于** maxretry。任何一边被调松(放宽应用限流、或收紧
    maxretry),边际就会在没人注意的情况下消失,用户又开始莫名其妙地打不开网站。
    """
    findtime = jail_setting("vt-auth", "findtime")
    maxretry = jail_setting("vt-auth", "maxretry")
    windows = math.ceil(findtime / abuse.LOGIN_PER_IP.window) + 1
    worst_case = abuse.LOGIN_PER_IP.limit * windows
    assert worst_case < maxretry, (
        f"单个 IP 在 {findtime}s 内最多能产出 {worst_case} 次 401，"
        f"而封禁阈值是 {maxretry} 次——正常用户反复重试就能把自己封掉"
    )
