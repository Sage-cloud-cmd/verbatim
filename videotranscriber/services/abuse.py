"""站内滥用防护:多维限流、账号级预算与攻击可见性。

【这一层解决什么】
边缘(nginx limit_req / fail2ban)按 IP 挡洪水,挡不住两类攻击:

  1. **分散式慢速攻击**——每个 IP 都乖乖低于阈值,合起来仍然把注册、登录、
     共享 AI 额度耗光。按 IP 计数的闸门对它完全不响。
  2. **已经登录进来的账号**——它拿到的是一张合法会话票,边缘看它和正常用户
     没有区别。站内唯一能识别它的维度是「哪个账号」。

所以这里的闸门有三个维度,顺序固定:**来源 → 身份 → 全站**。

【为什么要有 max_keys】
旧实现是 `defaultdict(deque)`,键进得去出不来。攻击者换 IP 就能让这个字典
无限长大——限流器本身成了内存耗尽的入口。这里给键数设硬上限,满了按最久
未命中淘汰。淘汰一个键最坏的后果是那个来源多拿到一个配额,而把内存吃光会
让整个站点下线;两害相权取轻。

【为什么不写数据库】
一次一万两千请求的洪水如果每条都落一行,SQLite 的写入风暴会比攻击本身更
致命。计数只留在内存里,并按分钟聚合;需要长期取证的记录在 nginx 日志里,
那是 append-only 的文本,代价低得多。

边界:这个模块不认识 HTTP。它只回答「这次动作现在放不放行、还要等多久」,
由 web 层把拒绝翻译成 429 + Retry-After。
"""

from __future__ import annotations

import logging
import os
import threading
import time
from collections import OrderedDict, deque
from dataclasses import dataclass

LOGGER = logging.getLogger("videotranscriber.abuse")

# 同时跟踪的键数上限。20000 个键 × 每键最多 limit 个浮点数,量级是几 MB。
MAX_TRACKED_KEYS = max(1000, int(os.getenv("VIDEO_TRANSCRIBER_ABUSE_MAX_KEYS", "20000")))
# 同一类事件最多多久吼一次。攻击时每条请求都打一行日志,等于帮攻击者写满磁盘。
_LOG_QUIET_SECONDS = 60.0


@dataclass(frozen=True)
class Rule:
    """``window`` 秒内最多 ``limit`` 次。``limit<=0`` 表示这条规则不生效。"""

    limit: int
    window: float

    def __post_init__(self) -> None:
        if self.window <= 0:
            raise ValueError("window 必须为正数")


@dataclass(frozen=True)
class Decision:
    """放行与否,以及(被拒时)还要等多少秒。"""

    allowed: bool
    retry_after: float = 0.0
    # 被哪一个维度挡下来的:"ip" / "identity" / "global"。放行时为空。
    dimension: str = ""

    def __bool__(self) -> bool:  # 让 `if decision:` 读起来就是「放行吗」
        return self.allowed


class SlidingWindow:
    """按键的滑动窗口计数器,键数有上限。

    只在**放行**时记一次。被拒的请求不再累加,否则攻击者持续敲门会让窗口
    永远不空,正常用户等到天荒地老也恢复不了——那是自己把自己锁死。
    """

    def __init__(self, max_keys: int = MAX_TRACKED_KEYS) -> None:
        self._max_keys = max(1, max_keys)
        self._lock = threading.Lock()
        # OrderedDict 当 LRU 用:命中就挪到末尾,淘汰从头部取。
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()
        self.evictions = 0

    def check(self, key: str, rule: Rule, *, now: float | None = None) -> float:
        """返回 0 表示放行;返回正数表示还要等这么多秒。"""
        if rule.limit <= 0:
            return 0.0
        moment = time.monotonic() if now is None else now
        with self._lock:
            bucket = self._hits.get(key)
            if bucket is None:
                bucket = deque()
                self._evict_if_needed()
            else:
                self._hits.move_to_end(key)
            cutoff = moment - rule.window
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= rule.limit:
                # 最老的一次落出窗口的时刻,就是下一次能放行的时刻。
                self._hits[key] = bucket
                return max(0.0, bucket[0] + rule.window - moment)
            bucket.append(moment)
            self._hits[key] = bucket
            return 0.0

    def forget(self, key: str) -> None:
        """登录成功后清掉这个账号的失败计数:成功即证明不是在猜密码。"""
        with self._lock:
            self._hits.pop(key, None)

    def _evict_if_needed(self) -> None:
        """调用方必须已持锁。"""
        while len(self._hits) >= self._max_keys:
            self._hits.popitem(last=False)
            self.evictions += 1

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
            self.evictions = 0

    def tracked_keys(self) -> int:
        with self._lock:
            return len(self._hits)


class EventLog:
    """攻击可见性:按分钟聚合的计数,加一张有上限的「谁在敲」名单。

    站长需要看见的是**趋势和来源**,不是每一条请求。按分钟聚合以后,一天的
    历史只有 1440 个整数;而 nginx 那边仍然留着逐条的原始记录可供取证。
    """

    _MINUTES_KEPT = 24 * 60
    _MAX_OFFENDERS = 256

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[tuple[int, int]]] = {}
        self._offenders: dict[str, OrderedDict[str, int]] = {}
        self._totals: dict[str, int] = {}
        self._last_log: dict[str, float] = {}
        self._since = time.time()

    def record(self, kind: str, source: str = "", *, now: float | None = None) -> None:
        moment = time.time() if now is None else now
        minute = int(moment // 60)
        with self._lock:
            bucket = self._buckets.setdefault(kind, deque())
            if bucket and bucket[-1][0] == minute:
                bucket[-1] = (minute, bucket[-1][1] + 1)
            else:
                bucket.append((minute, 1))
            while len(bucket) > self._MINUTES_KEPT:
                bucket.popleft()
            self._totals[kind] = self._totals.get(kind, 0) + 1
            if source:
                names = self._offenders.setdefault(kind, OrderedDict())
                names[source] = names.get(source, 0) + 1
                names.move_to_end(source)
                while len(names) > self._MAX_OFFENDERS:
                    names.popitem(last=False)

    def note(self, kind: str, message: str, *, now: float | None = None) -> None:
        """往 journald 写一条限速过的告警,供事后回溯。"""
        moment = time.monotonic() if now is None else now
        with self._lock:
            last = self._last_log.get(kind, 0.0)
            if last and moment - last < _LOG_QUIET_SECONDS:
                return
            self._last_log[kind] = moment
        LOGGER.warning("abuse[%s] %s", kind, message)

    def snapshot(self, *, now: float | None = None) -> dict:
        moment = time.time() if now is None else now
        minute = int(moment // 60)
        out: dict[str, dict[str, int]] = {}
        with self._lock:
            for kind, bucket in self._buckets.items():
                hour = sum(count for stamp, count in bucket if stamp > minute - 60)
                day = sum(count for stamp, count in bucket if stamp > minute - self._MINUTES_KEPT)
                out[kind] = {"last_hour": hour, "last_day": day, "total": self._totals.get(kind, 0)}
            offenders = {
                kind: sorted(names.items(), key=lambda pair: pair[1], reverse=True)[:5]
                for kind, names in self._offenders.items()
            }
            since = self._since
        return {"kinds": out, "top_sources": offenders, "since": since}

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()
            self._offenders.clear()
            self._totals.clear()
            self._last_log.clear()
            self._since = time.time()


# ── 策略表 ────────────────────────────────────────────────────────────
# 数字的依据写在每一条后面。原则:**正常人够用,脚本不够用**。
# 挡不住的那一档交给 nginx(每 IP 每秒)与 fail2ban(反复触发就封)。

def _rule(env: str, limit: int, window: float) -> Rule:
    """允许运维在不改代码的情况下收紧某一条闸门(只认 `次数/秒数` 格式)。"""
    raw = (os.getenv(env) or "").strip()
    if raw:
        try:
            count, seconds = raw.split("/", 1)
            return Rule(int(count), float(seconds))
        except (TypeError, ValueError):
            LOGGER.warning("忽略无法解析的限流配置 %s=%r,回退到内置默认值", env, raw)
    return Rule(limit, window)


# 登录:一个人忘记密码试八次已经很多了;分散 IP 打同一个账号,靠 identity 这条挡。
LOGIN_PER_IP = _rule("VT_LIMIT_LOGIN_IP", 8, 300)
LOGIN_PER_ACCOUNT = _rule("VT_LIMIT_LOGIN_ACCOUNT", 10, 900)
# 全站这条是给 PBKDF2 留的保险:每次验密要烧掉约 0.1 秒 CPU,2 核机器扛不住
# 分散 IP 同时灌(每个 IP 都低于上面那条,合起来照样把核占满)。
#
# 取 5 次/秒是**故意和边缘对齐**的:生产 nginx 那边 vt_auth_site 也是 5r/s
# (deploy/nginx-abuse-zones.conf)。定得比它更严,平时挡人的就变成应用这条,
# 反代那条形同虚设;定得更松,没有反代的部署就没有保护。对齐之后两边说的是
# 同一句话:有 nginx 时它先挡,没有时这条顶上。
#
# ⚠ 这是全站唯一一条**攻击流量会波及正常用户**的闸:分散式攻击把预算吃掉时,
#   真实用户的登录也会被要求稍后重试。之所以仍然要留,是因为另一头的后果更
#   糟——CPU 被占满是整站下线,而这里最多是「一分钟后再试一次」。真出事时可以
#   用 VT_LIMIT_LOGIN_GLOBAL 现场调,不必等发版。
LOGIN_GLOBAL = _rule("VT_LIMIT_LOGIN_GLOBAL", 300, 60)

# 注册:邀请码已经是一道硬门。这里防的是「拿着一个码到处试」和慢速铺量。
REGISTER_PER_IP = _rule("VT_LIMIT_REGISTER_IP", 5, 3600)
REGISTER_PER_IP_DAY = _rule("VT_LIMIT_REGISTER_IP_DAY", 8, 86400)
REGISTER_GLOBAL = _rule("VT_LIMIT_REGISTER_GLOBAL", 20, 3600)

# 邀请码预览是一个「这个码有效吗」的查询接口,天然适合被拿来扫码。
# 码本身是 96 位随机量,扫不出来;这条闸只是别让它变成免费的探测器。
INVITE_PER_IP = _rule("VT_LIMIT_INVITE_IP", 10, 300)
INVITE_GLOBAL = _rule("VT_LIMIT_INVITE_GLOBAL", 60, 300)

# 改密码要先验原密码,同样烧 PBKDF2,而且是拿到会话之后的提权路径。
PASSWORD_PER_ACCOUNT = _rule("VT_LIMIT_PASSWORD_ACCOUNT", 5, 900)
PASSWORD_PER_IP = _rule("VT_LIMIT_PASSWORD_IP", 10, 900)

# ── 登录之后的账号预算 ───────────────────────────────────────────────
# 正常使用有多大量:工作台每 2 秒轮询任务、6 秒问容量、30 秒问健康,详情页
# 每 3 秒轮询一次。开四个标签页也就 ~200 次/分钟。900 次/分钟(15 次/秒)
# 对人来说不可能,对脚本来说一眼就露馅。
ACCOUNT_REQUESTS = _rule("VT_LIMIT_ACCOUNT_REQUESTS", 900, 60)
# 写操作另算一档:轮询再多也都是 GET,持续每秒 4 次写一定不是人在点。
ACCOUNT_WRITES = _rule("VT_LIMIT_ACCOUNT_WRITES", 240, 60)

# 花钱的接口:这几条走的是站长的共享 AI 额度,一个账号能把它刷空。
AI_TEST_PER_ACCOUNT = _rule("VT_LIMIT_AI_TEST", 10, 600)
AI_TEST_GLOBAL = _rule("VT_LIMIT_AI_TEST_GLOBAL", 60, 600)
QUESTION_PER_ACCOUNT = _rule("VT_LIMIT_QUESTION", 40, 600)
QUESTION_GLOBAL = _rule("VT_LIMIT_QUESTION_GLOBAL", 200, 600)

# MCP:AI 工具一轮对话大概是握手 + 列工具 + 几次工具调用,再加上转录期间每隔
# 几十秒查一次进度。120 次/分钟够好几个客户端同时用,又远低于账号预算;
# 脚本拿令牌狂刷会先撞上这条。它和账号预算叠加生效,不是另开一扇门。
MCP_REQUESTS = _rule("VT_LIMIT_MCP_REQUESTS", 120, 60)
# 签发令牌:正常人一次配好几个客户端就不再动了,每小时 10 次足够。
MCP_TOKEN_CREATE = _rule("VT_LIMIT_MCP_TOKEN_CREATE", 10, 3600)

# 每个维度**各自一份**窗口,而不是共用一个大字典。
# 共用的话,攻击者只要拿海量伪造邮箱去敲登录,就能把 LRU 挤满,顺手把按 IP
# 记的那些桶全部淘汰掉——他刷的是 identity 维度,失效的却是 ip 维度。
# 分开之后,一个维度被刷爆最多只伤它自己,另外两道闸照常拦。
_windows = {
    "ip": SlidingWindow(),
    "identity": SlidingWindow(),
    # 全站维度每个动作只有一个键,给它留几百个位置绰绰有余。
    "global": SlidingWindow(max_keys=512),
}
events = EventLog()

# 全站维度共用一个键名常量,免得各处拼错字符串导致闸门形同虚设。
_GLOBAL = "*"


def check(
    action: str,
    *,
    ip: str = "",
    identity: str = "",
    ip_rule: Rule | None = None,
    identity_rule: Rule | None = None,
    global_rule: Rule | None = None,
    kind: str = "",
    now: float | None = None,
) -> Decision:
    """按「来源 → 身份 → 全站」顺序过闸,任何一道拒绝就立刻返回。

    短路是有意的:某个 IP 已经被自己的闸门挡住,就不该再让它去消耗全站配额,
    否则攻击者可以靠单机刷爆全站预算,把所有正常用户一起锁在门外。
    """
    checks: list[tuple[str, str, Rule | None]] = [
        ("ip", f"{action}:{ip}", ip_rule if ip else None),
        ("identity", f"{action}:{identity}", identity_rule if identity else None),
        ("global", f"{action}:{_GLOBAL}", global_rule),
    ]
    for dimension, key, rule in checks:
        if rule is None:
            continue
        wait = _windows[dimension].check(key, rule, now=now)
        if wait > 0:
            label = kind or action
            events.record(label, ip or identity)
            events.note(label, f"{dimension} 维度限流:来源 {ip or identity or '未知'},需等待 {wait:.0f}s")
            return Decision(False, wait, dimension)
    return Decision(True)


def forget_account(action: str, identity: str) -> None:
    """清掉某个账号在某个动作上的计数(登录成功后调用)。"""
    if identity:
        _windows["identity"].forget(f"{action}:{identity}")


def record(kind: str, source: str = "") -> None:
    """记一次安全事件(不涉及限流),例如一次密码错误。"""
    events.record(kind, source)


def snapshot() -> dict:
    """给站长后台看的汇总。进程重启即归零,`since` 说明了统计起点。"""
    data = events.snapshot()
    data["tracked_keys"] = sum(window.tracked_keys() for window in _windows.values())
    # 淘汰不为零 = 有人在刷键。这不是错误,但值得站长看见:它说明某个维度
    # 的记账已经开始被稀释了。
    data["evictions"] = sum(window.evictions for window in _windows.values())
    return data


def reset() -> None:
    """只给测试与本地调试用。"""
    for window in _windows.values():
        window.reset()
    events.reset()
