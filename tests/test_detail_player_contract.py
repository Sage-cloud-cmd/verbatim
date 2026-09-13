"""/next 详情页播放器（T2）的契约测试。

和 T1 那一份一样，只钉「改错了不会报错、只会悄悄跑偏」的那类东西：

  1. `seek()` 仍是唯一的时间跳转契约：`currentTime` 只允许出现在播放器模块里
  2. 深链 `#t=` 的判据是「有没有能跳的适配器」，不是「有没有本地 src」（审计 K1）
  3. 快捷键的输入焦点保护覆盖 contenteditable（审计 E5）
  4. 折叠不卸载 iframe，且沿用 `vt-player-collapsed`
  5. 抖音 / 小鹅通的临时媒体信息不进日志、不进存储、不进错误回显
  6. 外部脚本只有 YouTube 官方 API 与老页面已经在用的那一份 hls.js
  7. 播放器样式与详情页同一套纪律：字号取 token、命中区 ≥24px、不靠 hover
     （唯一的淡入是接缝抓手，且 @media (hover: none) 里必须把它写回来）
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONT = ROOT / "frontend" / "src"
PLAYER_SRC = FRONT / "player"
DETAIL_SRC = FRONT / "detail"
PLAYER_CSS = PLAYER_SRC / "player.module.css"
BUILD_DIR = ROOT / "static" / "app"

# ── 老详情页留下的基准值 ────────────────────────────────────────────────
# static/detail.js 与 detail.html 已随「旧页面下线」一批删除（见 git 历史），
# 下面这几个值原先是从那两个文件里现读现比的。它们不是随手写的常量，是**产品
# 行为的基准**：改动任何一个都会让新播放器与用户已经习惯的手感不同，而且
# 不会有任何报错。所以固化在这里，并注明来源。
LEGACY_NUDGE_SECONDS = 5  # detail.js 的 `player.currentTime-5` / `+5`
LEGACY_HLS_VERSION = "hls.js@1.6.13"  # detail.html 里那一条 <script>
LEGACY_HLS_SRI = "sha384-z+tuLqMWl1/cPv7O+39RO0EURSNvorimpcCaMgeNwU+qFBx+AlUIl7jaAwg0cYil"
# detail.js 里小鹅通签名地址的四条校验：域名、DRM 路径、切片清单、有效期上限。
LEGACY_XIAOE_URL_RULES = ("encrypt-k-vod.xet.tech", "/drm/", ".m3u8", "12000")


def _files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.suffix in {".ts", ".tsx"})


def _code(path: Path) -> str:
    """去掉注释。注释里为了说明老代码干了什么会原样引用它，那不是回归。"""
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def test_the_player_module_exists_and_is_wired_into_the_detail_page() -> None:
    assert PLAYER_SRC.is_dir(), "播放器模块不见了"
    page = _code(DETAIL_SRC / "DetailPage.tsx")
    assert "TaskPlayer" in page and '"../player/TaskPlayer"' in page


# ── 1. seek 仍是唯一契约 ────────────────────────────────────────────────


def test_only_the_player_module_touches_the_media_element_clock() -> None:
    """页面代码要跳时间一律走 `seek()`。

    直接写 `currentTime` 的地方只允许两处：契约本体 playback.tsx，
    以及播放器模块里真正持有 `<video>` 的那个组件。老实现有 7 个跳转入口
    各自去拿 `#player` 改时间，改一处改不动全部。
    """
    for path in _files(DETAIL_SRC):
        if path.name == "playback.tsx":
            continue
        assert "currentTime" not in _code(path), f"{path.name} 绕过了 seek 契约"

    touching = {p.name for p in _files(PLAYER_SRC) if "currentTime" in _code(p)}
    assert touching == {"MediaSurface.tsx"}, (
        f"只有持有 <video> 的那个组件可以碰播放头，现在是 {sorted(touching)}"
    )


def test_every_platform_declares_its_own_control_surface() -> None:
    """适配器用「有没有这个方法」表达能力，而不是让调用方判断平台名。"""
    playback = _code(DETAIL_SRC / "playback.tsx")
    assert "seek: (seconds: number, index?: number) => void" in playback
    assert "toggle?:" in playback and "nudge?:" in playback

    # B 站拿不到当前时间，所以它没有 nudge —— 用估算值做相对跳转会累积误差。
    bili = _code(PLAYER_SRC / "BiliSurface.tsx")
    assert "nudge" not in bili
    assert "publishPosition" not in bili, "B 站的位置是估算值，不得当成真实播放位置上报"
    # 抖音的桥只转发 seek。
    douyin = _code(PLAYER_SRC / "DouyinSurface.tsx")
    assert "toggle" not in douyin and "nudge" not in douyin


def test_playback_position_is_a_subscription_not_react_state() -> None:
    """4Hz 的位置更新若走 state，长转录每秒重渲染 4 次（审计 H5）。"""
    playback = _code(DETAIL_SRC / "playback.tsx")
    assert "subscribePosition" in playback and "publishPosition" in playback
    body = playback[playback.index("export function PlaybackProvider") :]
    assert "useState" not in body.split("publishPosition = useCallback")[1].split("}, [])")[0]


# ── 2. 深链 #t=（审计 K1）───────────────────────────────────────────────


def test_the_deep_link_fires_when_a_player_becomes_seekable() -> None:
    """判据必须是「有没有能跳的适配器」，而不是「有没有本地 media_path」。

    零存储任务（B站 / YouTube / 抖音）没有 `player.src`，老实现因此把它们的
    `#t=` 深链整条吞掉——而从工作台搜索结果点一条命中跳过来走的正是这条路。
    """
    code = _code(PLAYER_SRC / "TaskPlayer.tsx")
    register = code[code.index("const register = useCallback") :]
    register = register[: register.index("const fallback =")]
    assert "pendingDeepLink" in register, "深链必须在适配器注册的那一刻补跳"
    assert "wrapped.seek(" in register
    for forbidden in ("media_path", "source_type", "getAttribute"):
        assert forbidden not in register, f"深链补跳不得再依赖 {forbidden}"

    # 适配器只在真正能跳时注册（元数据到手 / 桥说 ready），否则补跳会落空。
    host = _code(PLAYER_SRC / "host.ts")
    assert "register" in host
    media = _code(PLAYER_SRC / "MediaSurface.tsx")
    assert "loadedmetadata" in media and "readyState" in media


# ── 3. 快捷键与输入焦点保护（审计 E5）──────────────────────────────────


def test_shortcuts_never_steal_keys_from_an_editor() -> None:
    """老实现的黑名单只有 INPUT/TEXTAREA/SELECT/BUTTON，漏了 contenteditable：
    编辑导图节点时空格会触发播放。输入类标签一个都不能少，再补上 contenteditable。
    """
    code = _code(PLAYER_SRC / "shortcuts.ts")
    assert "isContentEditable" in code
    assert "contenteditable" in code
    for tag in ("INPUT", "TEXTAREA", "SELECT"):
        assert tag in code, tag
    # 弹层里的方向键属于那个弹层。
    assert 'role="dialog"' in code and 'role="menu"' in code
    # ⌘← 是浏览器后退，不能被吞。
    assert "event.metaKey || event.ctrlKey || event.altKey" in code
    # 做不到就把按键还给页面，否则用户会以为页面卡住了。
    assert "if (handled) event.preventDefault()" in code


def _typing_tags() -> str:
    code = _code(PLAYER_SRC / "shortcuts.ts")
    start = code.index("const TYPING_TAGS")
    return code[start : code.index("\n", code.index("]", start))]


def test_button_is_not_on_the_blacklist_so_one_click_cannot_kill_the_shortcuts() -> None:
    """审计 G2：点过页面上任何一颗按钮之后，空格与 ←/→ 就全失效了。

    实测「点一下逐句 tab → 按空格 → 视频纹丝不动」。而读转录时用户几乎一定会
    先点点什么（切 tab、开搜索、翻译），所以这条命中率极高，用户的结论是
    「这一页的快捷键是坏的」。

    去掉 BUTTON 之后必须补上另一半：`<button>` 的原生语义就是空格激活，
    键盘用户 Tab 到「导出」上按空格必须导出。判据不是「是不是按钮」，
    而是「这个焦点是怎么来的」——`:focus-visible` 正是为这件事发明的伪类。
    """
    tags = _typing_tags()
    assert "BUTTON" not in tags, "BUTTON 不能再进 TYPING_TAGS（审计 G2）"
    assert "VIDEO" not in tags and "AUDIO" not in tags, (
        "<video> 的原生方向键步长是浏览器定的（实测 7.2 秒），"
        "与这一页承诺的 5 秒不一致；快捷键必须由我们统一接管"
    )
    code = _code(PLAYER_SRC / "shortcuts.ts")
    assert "keyboardFocusedButton" in code
    assert ":focus-visible" in code
    assert 'key === " " &&' in code, "只有空格要还给键盘聚焦的按钮，方向键不必"
    # <video> 同时要退出 Tab 序列，否则用户仍会 Tab 到一个语义不同的落点上。
    assert "tabIndex={-1}" in _code(PLAYER_SRC / "MediaSurface.tsx")


def test_playback_rate_is_a_real_control_not_a_hidden_native_gear() -> None:
    """倍速：原生 <video> 把它藏在控件条右端那颗齿轮里，而 iframe 播放器
    （B 站 / YouTube / 抖音）那颗齿轮我们连碰都碰不到。所以它必须是页面自己的
    控件，并且和播放器说的是同一个数（值住在偏好里，由契约层转发给适配器）。
    """
    rate = _code(PLAYER_SRC / "rate.ts")
    assert "PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2]" in rate
    playback = _code(DETAIL_SRC / "playback.tsx")
    assert "setRate" in playback and "canRate" in playback
    # 平台不支持就不渲染控件，而不是给一颗按了没反应的按钮。
    tools = _code(FRONT / "transcript" / "TranscriptTools.tsx")
    assert "canRate ?" in tools
    shortcuts = _code(PLAYER_SRC / "shortcuts.ts")
    assert '"["' in shortcuts and '"]"' in shortcuts, "[ / ] 是倍速的键盘入口"


def test_the_seam_range_is_clamped_by_the_natural_picture_height() -> None:
    """审计 AC：左栏 796px 高、画面自然高度只有 282px（35%），而接缝量程是
    20%–65%。用户从 35% 拖到 53%，画面纹丝不动，偏好却从 42 变成了 53——
    一次用户从来没看到过效果的设置改动。
    """
    seam = _code(PLAYER_SRC / "seam.ts")
    assert "maxUsefulHeight" in seam
    player = _code(PLAYER_SRC / "TaskPlayer.tsx")
    assert "maxUsefulHeight(" in player, "上界必须由画面自然高度算出来"
    assert "max={heightCap}" in player, "接缝要拿到这个上界，否则拖拽仍然越界"


def test_the_player_remembers_where_you_stopped() -> None:
    """审计 AF：离开时 500s，绕一圈回来 ct=0，直接刷新也是 0。"""
    resume = _code(PLAYER_SRC / "resume.ts")
    assert "RESUME_MIN_SECONDS = 10" in resume
    assert "RESUME_WRITE_INTERVAL_MS = 5000" in resume
    player = _code(PLAYER_SRC / "TaskPlayer.tsx")
    assert "TASK_KEYS.playerTime" in player
    assert "decideResume" in player
    # 续播不能顺带起播：restore 与 seek 是两件事。
    assert "wrapped.restore(decision.seconds)" in player
    assert "restore:" in _code(PLAYER_SRC / "MediaSurface.tsx")
    # 一次性提示必须给「从头开始」这条退路，否则用户会以为深链失效了。
    assert "从头开始" in (PLAYER_SRC / "TaskPlayer.tsx").read_text(encoding="utf-8")


def test_shortcut_step_matches_the_legacy_five_seconds() -> None:
    """← / → 的步长沿用老详情页的 5 秒（基准见 LEGACY_NUDGE_SECONDS）。"""
    assert f"NUDGE_SECONDS = {LEGACY_NUDGE_SECONDS}" in _code(PLAYER_SRC / "shortcuts.ts")


# ── 4. 折叠 ─────────────────────────────────────────────────────────────


def test_collapsing_the_player_never_unmounts_the_iframe() -> None:
    """display:none 会卸载 iframe：YouTube 要重新起播，展开后回到 0 秒。"""
    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    collapsed = re.search(r"\.stageWrap\[data-collapsed=\"true\"\]\s*\{([^}]*)\}", css)
    assert collapsed, "找不到折叠状态的样式"
    assert "display" not in collapsed.group(1)
    assert "grid-template-rows" in collapsed.group(1)
    # ⚠ 只禁**画面这条链路**上的 display:none。接缝的两副抓手（细指针的药丸 /
    # 粗指针的 v 形）本来就是二选一，那里的 display:none 是正确的写法。
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        if not re.search(r"\.(stageWrap|stage|surface|video|frame|douyinStage)\b", selector):
            continue
        assert "display: none" not in body and "display:none" not in body, (
            f"画面链路上出现了 display:none（{selector.strip()}）——iframe 会被卸载"
        )

    page = _code(DETAIL_SRC / "DetailPage.tsx")
    assert "PARTITIONED_KEYS.playerCollapsed" in page, "折叠状态必须按分区键持久化"


def test_collapsed_controls_leave_the_tab_order() -> None:
    """收起后里面的控件是看不见的，不该还能被 Tab 走到。

    判据用的是**屏幕上此刻收没收起**（shownCollapsed），而不是持久化偏好：
    拖接缝拖进吸附区时画面已经看不见了，那一刻里面的控件就该退出 Tab 序列。
    """
    code = _code(PLAYER_SRC / "TaskPlayer.tsx")
    assert "inert={shownCollapsed}" in code
    assert "const shownCollapsed =" in code


# ── 4b. 画面宽度：本次版面改造修掉的那条 ────────────────────────────────


def test_the_stage_has_a_definite_width_so_the_height_cap_cannot_shrink_it() -> None:
    """带 aspect-ratio 的网格项若没有确定宽度，高度上限一生效就反过来压缩宽度。

    症状是「画面变成一个靠左的黑盒子，右边空一条卡片底色，拖宽左栏也不跟着长」。
    修法是给舞台一个确定宽度，让**高度**成为被推导的那一边。
    """
    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    stage = re.search(r"\.stage\s*\{([^}]*)\}", css)
    assert stage, "找不到 .stage"
    body = stage.group(1)
    assert "width: 100%" in body, "舞台必须有确定宽度，否则高度上限会反过来压缩它"
    assert "justify-self: stretch" in body, "网格项默认 justify-self 会把它靠左放"
    assert "aspect-ratio" in body
    # 上限来自用户偏好（px 自定义属性），没量到时退回旧默认值。
    assert "max-height: var(--player-cap, 42vh)" in body


def test_the_seam_is_a_keyboard_operable_separator() -> None:
    """高度手柄不能只有鼠标能用：它是唯一的折叠入口，键盘用户也要够得着。"""
    code = _code(PLAYER_SRC / "PlayerSeam.tsx")
    assert 'role="separator"' in code and 'aria-orientation="horizontal"' in code
    assert "tabIndex={0}" in code
    for key in ('"ArrowUp"', '"ArrowDown"', '"Home"', '"End"', '"Enter"'):
        assert key in code, f"接缝少了键盘入口 {key}"
    # 量程三件套一件不少：收起是这条量程真实可达的一端（valuenow 报 0）。
    for attr in ("aria-valuenow=", "aria-valuemin={0}", "aria-valuemax="):
        assert attr in code, f"接缝少了 {attr}"
    # 上界不再是写死的 SEAM_MAX：它由画面自然高度算出来（见
    # test_the_seam_range_is_clamped_by_the_natural_picture_height）。
    assert "aria-valuemax={Math.round(max)}" in code
    # ↑/↓ 不许冒到正文的段落导航去（那里 ↑/↓ 是换句）。
    assert "event.stopPropagation()" in code
    # 纯算术留在可单测的模块里，组件只做接线。
    assert "from \"./seam\"" in code


def test_the_seam_is_the_only_collapse_control() -> None:
    """折叠开关不再有第二颗按钮。

    上一版在这条窄带右端另钉了一颗 24px 的图标按钮，做的正是整条接缝本来就在
    做的事（按下→抬起位移小于 SEAM_CLICK_SLOP = 折叠开关）。同一件事两个控件，
    代价是这条本该只有一条边那么厚的缝被撑成一行控件条。

    按钮删掉之后，「回车能收起 / 展开」这件事只剩一个地方说得清：接缝自己的
    可及名字。所以这里钉的是**名字里必须写着它**——否则读屏用户只知道能调高度。
    """
    code = _code(PLAYER_SRC / "PlayerSeam.tsx")
    assert "seamButton" not in code, "折叠按钮又回来了"
    assert "Tooltip" not in code, "接缝上不该再有只有鼠标碰得到的气泡"
    label = re.search(r'aria-label="([^"]*)"', code)
    assert label, "接缝没有可及名字"
    assert "回车" in label.group(1), f"名字里没写回车能折叠：{label.group(1)}"

    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    assert ".seamButton" not in css, "折叠按钮的样式还留着"


def test_the_collapsed_seam_says_what_it_is() -> None:
    """收起之后整张卡片就只剩这条缝，它必须自报家门。

    一条没有名字的细边没有人会去点：用户看到的会是「视频卡片不见了」，
    而不是「视频被收起来了」。所以收起态换一副长相——⌄ 加「视频」二字，
    恒显、不依赖 hover、不依赖读屏。
    """
    code = _code(PLAYER_SRC / "PlayerSeam.tsx")
    assert 'data-collapsed={collapsed ? "true" : undefined}' in code
    assert "ChevronDownIcon" in code and "视频" in code
    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    collapsed = re.search(r'\.seam\[data-collapsed="true"\]\s*\{([^}]*)\}', css)
    assert collapsed, "收起态没有自己的样式"
    height = re.search(r"height:\s*(\d+)px", collapsed.group(1))
    assert height and 28 <= int(height.group(1)) <= 32, (
        f"收起态高度要在 28–32px 之间，实际 {collapsed.group(1).strip()}"
    )
    # 这行字不许有任何淡入淡出：它是这张卡片此刻**唯一**的说明。
    reveal = re.search(r"\.seamReveal\s*\{([^}]*)\}", css)
    assert reveal and "opacity" not in reveal.group(1)


def test_the_douyin_canvas_fits_both_axes() -> None:
    """只按宽度缩放的话，用户把画面拖矮之后竖屏画布会被裁掉半截。"""
    code = _code(PLAYER_SRC / "DouyinSurface.tsx")
    assert "Math.min(width / DOUYIN_EMBED_WIDTH, height / DOUYIN_EMBED_HEIGHT)" in code
    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    frame = re.search(r"\.douyinFrame\s*\{([^}]*)\}", css)
    assert frame and "translate(-50%, -50%)" in frame.group(1), "缩小后的画布必须居中"


# ── 5. 临时媒体信息不外泄 ───────────────────────────────────────────────

TEMPORARY_MEDIA = ("videoUrl", "hlsUrl", "playbackUrl")


def test_no_logging_anywhere_in_the_player_module() -> None:
    """抖音与小鹅通的临时媒体信息不得进日志。最省事的保证是整个模块不 console。"""
    for path in _files(PLAYER_SRC):
        assert "console." not in _code(path), f"{path.name} 有 console 调用"


def test_the_temporary_stream_url_is_never_persisted() -> None:
    """localStorage 里只允许放「静默恢复」这个布尔偏好，且要走偏好模块。"""
    for path in _files(PLAYER_SRC):
        code = _code(path)
        assert "localStorage" not in code, f"{path.name} 直接碰了 localStorage"
        assert "sessionStorage" not in code and "indexedDB" not in code, path.name
    xiaoe = _code(PLAYER_SRC / "useXiaoePlayback.ts")
    assert "readGlobalPreference" in xiaoe and "xiaoeSilentRefresh" in xiaoe


def test_the_temporary_stream_url_never_reaches_a_user_visible_string() -> None:
    """错误回显同样是泄露：不许把地址拼进任何模板字符串。"""
    pattern = re.compile(r"\$\{[^}]*(?:%s)[^}]*\}" % "|".join(TEMPORARY_MEDIA))
    for path in _files(PLAYER_SRC):
        hit = pattern.search(_code(path))
        assert hit is None, f"{path.name} 把临时地址拼进了字符串：{hit.group(0) if hit else ''}"
    # 老实现的 HLS 致命错误提示带上了 data.details，新版只说「失效了」。
    media = _code(PLAYER_SRC / "MediaSurface.tsx")
    assert "data.details" not in media and "details" not in media


def test_the_stream_url_is_validated_before_anything_else_sees_it() -> None:
    """校验逐条照搬老实现，不得放宽。"""
    code = _code(PLAYER_SRC / "sources.ts")
    body = code[code.index("export function trustedXiaoePlaybackUrl") :]
    body = body[: body.index("\n}\n")]
    assert '"https:"' in body, "缺少 https 校验"
    for rule in LEGACY_XIAOE_URL_RULES:
        assert rule in body, f"缺少校验：{rule}"

    xiaoe = _code(PLAYER_SRC / "useXiaoePlayback.ts")
    assert "trustedXiaoePlaybackUrl(data.videoUrl)" in xiaoe


def test_the_douyin_bridge_keeps_its_triple_check() -> None:
    """nonce + 官方来源 + 视频 id，少一重就能被同页别的 iframe 冒充。"""
    code = _code(PLAYER_SRC / "DouyinSurface.tsx")
    assert "event.source !== frameNode.contentWindow" in code
    assert "event.origin !== DOUYIN_PLAYER_ORIGIN" in code
    assert "message.nonce !== nonce || message.videoId !== videoId" in code
    bridge = (ROOT / "extension" / "douyin-player-bridge.js").read_text(encoding="utf-8")
    assert "video-transcriber-douyin-player-v1" in bridge, "桥的协议名改了，页面这一侧要同步"


# ── 6. 外部脚本 ─────────────────────────────────────────────────────────

ALLOWED_HOSTS = {
    "https://www.youtube.com/iframe_api",  # 官方 IFrame API（老页面也用它）
    "https://player.bilibili.com/player.html",  # B 站官方外链播放器
    "https://open.douyin.com",  # 抖音官方嵌入页
    "https://cdn.jsdelivr.net/npm/hls.js@1.6.13/dist/hls.min.js",  # 老页面已在用的同一份
    "https://encrypt-k-vod.xet.tech",  # 小鹅通签名域名（只用于校验，不用于加载）
    "https://www.douyin.com",  # 来源 URL 的正则
    "https://player.bilibili.com",
}


def test_the_player_pulls_in_no_new_third_party_hosts() -> None:
    for path in _files(PLAYER_SRC):
        for url in re.findall(r"https://[^\s\"'`)]+", _code(path)):
            assert any(url.startswith(allowed) for allowed in ALLOWED_HOSTS), (
                f"{path.name} 引入了新的外部地址：{url}"
            )


def test_hls_js_is_the_same_file_the_legacy_page_already_loads() -> None:
    """版本与 SRI 都沿用老详情页那一条 <script>（基准见文件抬头的常量）。

    换版本或丢掉 SRI 都不会报错：小鹅通任务照样能播，但 CDN 被投毒时页面
    会毫无察觉地执行第三方代码。
    """
    code = _code(PLAYER_SRC / "hls.ts")
    assert LEGACY_HLS_VERSION in code
    assert LEGACY_HLS_SRI in code, "SRI 指纹必须与老页面一致"
    assert 'crossOrigin = "anonymous"' in code


def test_hls_js_is_loaded_on_demand_and_never_bundled() -> None:
    """只有小鹅通任务才需要它。打进包里等于让每个任务的详情页多背 400 KB。"""
    code = _code(PLAYER_SRC / "hls.ts")
    assert "createElement(\"script\")" in code
    for path in _files(PLAYER_SRC):
        assert 'from "hls.js"' not in _code(path), path.name
    for chunk in BUILD_DIR.glob("assets/*.js"):
        assert "hls" not in chunk.name.lower(), f"产物里出现了 hls chunk：{chunk.name}"


def test_the_youtube_boundary_is_unchanged() -> None:
    """服务端不抓取 YouTube 媒体；页面只把 videoId 交给官方 iframe。"""
    code = _code(PLAYER_SRC / "youtubeApi.ts")
    assert '"https://www.youtube.com/iframe_api"' in code
    surface = _code(PLAYER_SRC / "YouTubeSurface.tsx")
    assert "videoId" in surface
    for forbidden in ("fetch(", "XMLHttpRequest", "download"):
        assert forbidden not in surface, f"YouTube 适配器不得 {forbidden}"


# ── 7. 样式纪律：与 detail.module.css 同一把尺子 ────────────────────────

ALLOWED_FONT_SIZES = {
    "var(--fs-display)",
    "var(--fs-title)",
    "var(--fs-subject)",
    "var(--fs-body)",
    "var(--fs-support)",
    "var(--fs-meta)",
}


def test_player_font_sizes_come_only_from_the_token_scale() -> None:
    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "player.module.css 里一个 font-size 都没有，先确认文件是不是空了"
    for value in declared:
        assert value.strip() in ALLOWED_FONT_SIZES, f"字号必须取自 token 字阶：{value.strip()}"


def test_player_hit_areas_clear_the_24px_floor() -> None:
    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    for value in re.findall(r"min-(?:height|width):\s*(\d+)px", css):
        assert int(value) >= 24, f"命中区 {value}px 低于 24px 下限"
    assert "@media (pointer: coarse)" in css
    coarse = css[css.index("@media (pointer: coarse)") :]
    assert "44px" in coarse


def test_nothing_in_the_player_depends_on_hover_to_become_visible() -> None:
    """豁免有两条，两条都必须证明「够不到 hover 的人照样看得见」。

    1. 由状态属性驱动的淡出（抖音嵌入页就绪后收掉那句占位文案）。它与「悬停
       才显形」是两回事：触屏用户同样会看到它消失。
    2. 在 `@media (hover: none)` 里被写回 opacity:1 的类。这不是放宽，是把判据
       说得更死：淡入只允许发生在**真的能 hover** 的环境里，够不到 hover 的
       设备一律直接显形。接缝的抓手走的就是这条——它与左右分栏手柄同一套静息
       处理（静息不画、指针进来才淡入），而分栏手柄在触屏上压根不存在（单栏
       布局），抓手却仍然在，所以它必须自己补上这一句。

    判据是「@media (hover: none) 里真的有那条 opacity:1」，不是「作者说他补了」。
    """
    css = re.sub(r"/\*.*?\*/", "", PLAYER_CSS.read_text(encoding="utf-8"), flags=re.S)
    no_hover = "".join(re.findall(r"@media \(hover: none\)\s*\{(.*?)\n\}", css, flags=re.S))
    always_on = {
        name
        for selectors, body in re.findall(r"([^{}]+)\{([^{}]*)\}", no_hover)
        if re.search(r"opacity:\s*1\s*;", body)
        for name in re.findall(r"\.([A-Za-z][\w-]*)", selectors)
    }
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        if not re.search(r"opacity:\s*0\s*;", body):
            continue
        name = selector.strip()
        if "[data-" in name:
            continue
        classes = set(re.findall(r"\.([A-Za-z][\w-]*)", name))
        assert classes and classes <= always_on, (
            f"{name} 靠 hover 才显形，而 @media (hover: none) 里没有把它写回来"
        )


def test_no_native_dialogs_or_bare_downloads_in_the_player() -> None:
    for path in _files(PLAYER_SRC):
        code = _code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert", ".download ="):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"


# ── 8. 五种来源都在 ─────────────────────────────────────────────────────


def test_all_five_sources_are_handled() -> None:
    code = _code(PLAYER_SRC / "TaskPlayer.tsx")
    for kind in ("xiaoe-hls", "local", "bilibili", "youtube", "douyin"):
        assert f'"{kind}"' in code, f"少了一种来源：{kind}"
    # 挂不上时一律回落到原站卡片，不留空白。
    assert "OriginCard" in code and "fallback" in code


def test_the_playback_key_prevents_polling_from_reloading_the_picture() -> None:
    """3 秒一次的任务轮询不得打断正在观看的画面（老实现的 playerKey 行为）。"""
    code = _code(PLAYER_SRC / "sources.ts")
    assert "export function choosePlayback" in code and "key:" in code
    player = _code(PLAYER_SRC / "TaskPlayer.tsx")
    assert "key={choice.key}" in player, "形态指纹要当 React key，指纹不变就不重建"


def test_the_rate_menu_offers_exactly_five_steps_and_says_its_keys() -> None:
    """五档，刻意不做无级调速：读者要的是「慢一点」，不是 1.13×。

    菜单必须由 PLAYBACK_RATES 渲染，而不是手写五个 `<DropdownMenuRadioItem>`
    ——手写那一份会和 `[` / `]` 走的档位表分家，于是按键跳过菜单里有的一档。
    快捷键清单也要跟着能力走：调不了速的平台不该在说明里出现 `[` / `]`。
    """
    rate = _code(PLAYER_SRC / "rate.ts")
    assert rate.count(",") >= 4 and "PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2]" in rate
    assert "stepRate" in rate and "clampRate" in rate
    tools = _code(FRONT / "transcript" / "TranscriptTools.tsx")
    assert "PLAYBACK_RATES.map(" in tools, "菜单要由同一张档位表渲染，不能手写"
    assert "setRate(Number(next))" in tools
    assert "canRate ? (" in tools, "平台调不了速就整个撤掉，而不是给一颗没反应的按钮"
    assert "canRate={canRate}" in tools, "快捷键清单要跟着能力走"
    assert "慢一档 / 快一档" in (FRONT / "transcript" / "TranscriptTools.tsx").read_text(
        encoding="utf-8"
    )
    # 值只有一处来源：偏好 → PlaybackProvider → 适配器。
    page = _code(DETAIL_SRC / "DetailPage.tsx")
    assert "PARTITIONED_KEYS.playbackRate" in page
    assert "onRateChange={setPlaybackRate}" in page
