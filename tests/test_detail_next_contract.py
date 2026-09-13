"""/next 详情页（T1 骨架）的契约测试。

只钉「改错了不会报错、只会悄悄跑偏」的那一类：

  1. 与旧详情页共享的 4 个分区键 + 3 个全局键**逐字一致**，分区后缀规则一并
     保留；新页面自己新增的键（vt-player-height）同样按账号分区；
     `discardLegacyPreferences` 的跨账号防继承行为不能被顺手改掉
  2. 下载只走 `download()`：不准再出现裸 `<a download>`（老代码的「假成功」源头）
  3. 反馈只有 Toast + 内联两套：不准出现 window.confirm / prompt / alert
  4. 字号只从 tokens 的 6 级字阶取：CSS 里不准出现字面量 px 字号
  5. 命中区不低于 24px，且有 pointer:coarse 的放大分支
  6. 时间跳转只有一个契约（seek）和一个外观（Timestamp）
  7. 契约层覆盖详情页真正会调用的每一个后端端点
  8. 构建产物入库
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DETAIL_SRC = ROOT / "frontend" / "src" / "detail"
API_DETAIL = ROOT / "frontend" / "src" / "api" / "detail.ts"
PREFERENCES = DETAIL_SRC / "preferences.ts"
DETAIL_CSS = DETAIL_SRC / "detail.module.css"
BUILD_DIR = ROOT / "static" / "app"

# 旧详情页 static/detail.js / detail.html 的偏好键。那两个文件已随「旧页面下线」
# 一批删除（见 git 历史），所以基准值固化在这里：它们仍然是**同一个域名下的
# localStorage 键**，用户浏览器里存着的就是这些名字，改名等于让所有人的翻译
# 语言、专注模式、分栏宽度和播放器折叠状态一次性丢失。
LEGACY_PARTITIONED_KEYS = {
    "LANG_KEY": "vt-translate-lang",
    "FOCUS_KEY": "vt-detail-focus",
    "PLAYER_COLLAPSED_KEY": "vt-player-collapsed",
    "PANE_SIZE_KEY": "vt-detail-left-pane",
}
# 设备级偏好：老详情页 HTML 内联脚本读 vt-appearance / vt-theme，
# detail.js 的 XIAOE_SILENT_KEY 读 vt-xiaoe-silent-refresh。
LEGACY_GLOBAL_KEYS = ("vt-xiaoe-silent-refresh", "vt-appearance", "vt-theme")


def _sources() -> list[Path]:
    return sorted(p for p in DETAIL_SRC.rglob("*") if p.suffix in {".ts", ".tsx"})


def _code(path: Path) -> str:
    """去掉注释，只留真正生效的代码。

    注释里为了说明「老代码干了什么」会原样写出 window.confirm 这类字样，
    那不是回归。
    """
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


# ── 1. localStorage：与旧页面共享的键逐字沿用，新增键同样分区 ────────────


def test_partitioned_preference_keys_match_the_legacy_detail_page() -> None:
    """键不一样，老用户浏览器里存着的偏好就等于全部作废。"""
    source = PREFERENCES.read_text(encoding="utf-8")
    for name, key in LEGACY_PARTITIONED_KEYS.items():
        assert f'"{key}"' in source, f"新详情页必须沿用旧键 {key}（{name}）"


def test_global_preference_keys_match_the_legacy_pages() -> None:
    """这三个键在老实现里就是全局的（设备级偏好），不要「顺手统一」成分区键。"""
    source = PREFERENCES.read_text(encoding="utf-8")
    for key in LEGACY_GLOBAL_KEYS:
        assert f'"{key}"' in source, f"新详情页必须沿用全局键 {key}"

    theme = (ROOT / "frontend" / "src" / "design" / "theme.ts").read_text(encoding="utf-8")
    assert 'THEME_STORAGE_KEY = "vt-theme"' in theme


def test_the_player_height_key_is_new_and_still_partitioned() -> None:
    """`vt-player-height` 是本次版面改造新增的键。

    旧详情页把画面高度写死在 CSS 里，没有对应偏好，所以这个键**没有**可对齐的
    旧键，也不需要对齐。要守的是另一件事：它照样按账号分区。不分区就会出现
    「同一台电脑上换个账号登录，画面高度还是上一个人拖出来的样子」——
    这正是 discardLegacyPreferences 那段注释里讲的偏好泄露。
    """
    source = PREFERENCES.read_text(encoding="utf-8")
    block = source[source.index("export const PARTITIONED_KEYS") : source.index("export const GLOBAL_KEYS")]
    assert '"vt-player-height"' in block, "新键必须落在分区键那一组里"
    assert "vt-player-height" not in {*LEGACY_PARTITIONED_KEYS.values(), *LEGACY_GLOBAL_KEYS}, (
        "旧详情页有同名键的话，得先确认两边语义是否一致，不能各写各的"
    )
    # 默认值三处必须一致：偏好表、纯算术模块、CSS 的兜底。
    assert '[PARTITIONED_KEYS.playerHeight]: "42"' in source
    seam = (ROOT / "frontend" / "src" / "player" / "seam.ts").read_text(encoding="utf-8")
    assert "SEAM_DEFAULT = 42" in seam
    assert "42vh" in (ROOT / "frontend" / "src" / "player" / "player.module.css").read_text(
        encoding="utf-8"
    )


def test_preference_scope_falls_back_to_the_task_id() -> None:
    """拿不到 /api/me 时退化为按任务分区。任务 id 是账主私有的，不会跨账号继承。"""
    source = PREFERENCES.read_text(encoding="utf-8")
    assert "`user:${userId}`" in source
    assert "`task:${taskId" in source


def test_legacy_cleanup_only_removes_the_partitioned_keys() -> None:
    """这是安全行为，不是清理垃圾。

    0.15.4 及更早把其中 4 个偏好写成浏览器全局键。同一台电脑上换账号登录后，
    那几个键仍带着上一个用户的翻译语言、专注模式和分栏宽度。删掉它们是为了
    防止跨账号继承；但 vt-theme / vt-appearance / vt-xiaoe-silent-refresh
    设计上就是全局的设备级偏好，误删会把用户手选的主题打回「跟随系统」。
    """
    source = PREFERENCES.read_text(encoding="utf-8")
    body = source[source.index("export function discardLegacyPreferences") :]
    body = body[: body.index("\n}")]
    assert "PARTITIONED_KEYS" in body, "清理范围必须绑定在那 4 个分区键上"
    assert "removeItem" in body
    for forbidden in ("vt-theme", "vt-appearance", "vt-xiaoe-silent-refresh", "GLOBAL_KEYS"):
        assert forbidden not in body, f"legacy 清理不得触碰全局键 {forbidden}"


def test_writes_wait_until_the_account_is_known() -> None:
    """在知道用户 id 之前落盘，会写出一份 `:task:` 的孤儿键。"""
    source = (DETAIL_SRC / "usePreferences.ts").read_text(encoding="utf-8")
    assert "identityResolved" in source
    assert "buffered" in source, "未就绪期间的写入必须先缓存，不能直接丢掉"


# ── 2. 下载：只走 download() ─────────────────────────────────────────────


def test_no_bare_anchor_downloads_anywhere_in_the_new_detail_page() -> None:
    """老代码建 `<a download>` 点一下就弹绿色成功，401/409/500 也照弹（审计 I1/I2）。"""
    for path in [*_sources(), API_DETAIL]:
        code = _code(path)
        assert ".download =" not in code, path.name
        assert 'createElement("a")' not in code, path.name


def test_contract_layer_exposes_downloads_as_awaitable_functions() -> None:
    """导出必须是「会 reject 的 Promise」，而不是一个可以随手拼的 URL。"""
    code = _code(API_DETAIL)
    assert "export function downloadExport" in code
    assert "export function downloadConversation" in code
    assert 'from "./client"' in code and "download" in code
    # 只有媒体流可以是裸 URL——它是 <video src>，不是下载。
    urls = re.findall(r"export function (\w+Url)\(", code)
    assert urls == ["mediaUrl"], urls


# ── 3. 反馈：只有 Toast + 内联 ───────────────────────────────────────────


def test_no_native_dialogs() -> None:
    """老代码有 4 处 window.confirm + 1 处 window.prompt。"""
    for path in _sources():
        code = _code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"


# ── 4. 字号：只从 tokens 的 6 级字阶取 ───────────────────────────────────


def test_font_sizes_come_only_from_the_token_scale() -> None:
    """老 detail.css 在 8–12.5px 之间挤了 9 个字号，9/9.5/10.5 三档肉眼无差别。"""
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "detail.module.css 里一个 font-size 都没有，先确认文件是不是空了"
    allowed = {
        "var(--fs-display)",
        "var(--fs-title)",
        "var(--fs-subject)",
        "var(--fs-body)",
        "var(--fs-support)",
        "var(--fs-meta)",
    }
    for value in declared:
        assert value.strip() in allowed, f"字号必须取自 token 字阶，出现了 {value.strip()}"


# ── 5. 命中区 ───────────────────────────────────────────────────────────


def test_no_hit_area_drops_below_the_24px_floor() -> None:
    """WCAG 2.5.8 的下限。老实现有 5 类控件低于它（.mm-fold 21、.segment-tools 约 19）。"""
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    for value in re.findall(r"min-(?:height|width):\s*(\d+)px", css):
        assert int(value) >= 24, f"命中区 {value}px 低于 24px 下限"


def test_touch_pointers_get_a_bigger_hit_area() -> None:
    """老 detail.css 里的 pointer 查询全是 pointer:fine，用途是加装饰而不是扩大热区。"""
    css = DETAIL_CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in css
    coarse = css[css.index("@media (pointer: coarse)") :]
    assert "44px" in coarse[:1200]


def test_nothing_depends_on_hover_to_become_visible() -> None:
    """老实现的「复制本段」是 opacity:0 + :hover 显形，触屏上永久点不到（审计 D1）。

    豁免只有两条，且都必须是「触屏上根本没有这个东西」而不是「触屏上看不见」：
    1. 由状态属性驱动（data-focus 收起左栏），与 hover 无关；
    2. 宿主元素在 @media (pointer: coarse) 里 display:none —— 例如分栏手柄，
       触屏是单栏布局，那里压根不存在可拖的分栏。
    漏掉第 2 条的判定会让「藏起来但仍然点得到」蒙混过关，所以这里要求的是
    宿主整体消失，不是它自己再补一条 opacity。
    """
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    coarse = "".join(
        re.findall(r"@media \(pointer: coarse\)\s*\{(.*?)\n\}", css, flags=re.S)
    )
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        if not re.search(r"opacity:\s*0\s*;", body):
            continue
        name = selector.strip()
        if "data-focus" in name:
            continue
        host = re.split(r"::|:", name)[0].strip()
        gone = re.search(
            re.escape(host) + r"\s*\{[^}]*display:\s*none", coarse
        )
        assert gone, f"{name} 靠 hover 显形，但它在触屏上仍然存在"


# ── 6. 时间跳转：一个契约、一个外观 ─────────────────────────────────────


def test_seek_is_the_only_time_jump_contract() -> None:
    """7 个跳转入口全部调 seek()，谁都不许直接碰播放器元素。"""
    playback = (DETAIL_SRC / "playback.tsx").read_text(encoding="utf-8")
    assert "seek: (seconds: number, index?: number) => void" in playback

    for path in _sources():
        if path.name == "playback.tsx":
            continue
        code = _code(path)
        assert "currentTime" not in code, f"{path.name} 绕过了 seek 契约"


def test_timestamp_is_the_only_time_jump_appearance() -> None:
    """老实现同一个动作有四套长相（胶囊 / 裸文字 / 带边框链接 / 等宽无边框）。"""
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    # 视觉语言（边框 + 底色 + 字号）只在一处定义；pointer:coarse 里那一份
    # 只放大命中区，不重新定义长相。
    faces = [
        body
        for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css)
        if selector.strip() == ".timestamp" and "border:" in body
    ]
    assert len(faces) == 1, faces
    compact = re.search(r"\.timestampCompact\s*\{([^}]*)\}", css)
    assert compact, "缺少行内密度变体"
    for forbidden in ("color:", "border:", "background", "font-size"):
        assert forbidden not in compact.group(1), (
            f"密度变体只准改内边距，却改了 {forbidden}"
        )


# ── 7. 契约层覆盖 ───────────────────────────────────────────────────────

# 详情页真正会调用的端点。改这张表等于改契约，必须是有意的。
EXPECTED_ENDPOINTS = (
    "/api/tasks/${id(taskId)}`",
    "/segments/",
    "/media`",
    "/summary?template=",
    "/summary-job`",
    "/summary`",
    "/questions`",
    "/conversations`",
    "/conversations/${id(threadId)}`",
    "/conversations/${id(threadId)}/export`",
    "/translate`",
    "/translation-visibility`",
    "/paragraphs`",
    "/export/${id(format)}`",
    "/obsidian`",
    "/mindmap`",
    "/api/health",
)


def test_contract_layer_covers_every_endpoint_the_detail_page_uses() -> None:
    code = _code(API_DETAIL)
    for fragment in EXPECTED_ENDPOINTS:
        assert fragment in code, f"契约层缺少 {fragment}"


def test_every_contract_endpoint_exists_on_the_server() -> None:
    """契约层写错路径不会有编译错误，只会在运行时 404。"""
    routes = "\n".join(
        (ROOT / "videotranscriber" / "api" / "routes" / name).read_text(encoding="utf-8")
        for name in ("core.py", "content.py", "conversations.py", "system.py")
    )
    for path in (
        "/api/tasks/{task_id}",
        "/api/tasks/{task_id}/segments/{segment_index}",
        "/api/tasks/{task_id}/media",
        "/api/tasks/{task_id}/summary",
        "/api/tasks/{task_id}/summary-job",
        "/api/tasks/{task_id}/questions",
        "/api/tasks/{task_id}/conversations",
        "/api/tasks/{task_id}/conversations/{thread_id}",
        "/api/tasks/{task_id}/conversations/{thread_id}/export",
        "/api/tasks/{task_id}/translate",
        "/api/tasks/{task_id}/translation-visibility",
        "/api/tasks/{task_id}/paragraphs",
        "/api/tasks/{task_id}/export/{export_format}",
        "/api/tasks/{task_id}/obsidian",
        "/api/tasks/{task_id}/mindmap",
        "/api/health",
    ):
        assert f'"{path}"' in routes, f"服务端没有 {path}，契约层写的是一个不存在的地址"


def test_optimistic_lock_fields_are_all_represented() -> None:
    """4 把锁少写一把，并发编辑就会静默覆盖别人的修改。"""
    code = _code(API_DETAIL)
    for field in (
        "expected_title_revision",
        "expected_content_revision",
        "expected_mindmap_revision",
        "expected_summary_signature",
    ):
        assert field in code, field
    # 派生元数据必须收成一个类型，漏接就编译不过。
    assert "interface DerivativeMeta" in code
    for field in ("content_revision", "mindmap_revision", "mindmap_source_signature"):
        assert field in code, field


def test_ai_key_never_leaves_the_header_channel() -> None:
    """BYOK 的 key 只能作为请求头发出，绝不能进 URL、日志或提示文案。"""
    ai = _code(ROOT / "frontend" / "src" / "api" / "ai.ts")
    assert '"X-AI-Key"' in ai
    assert "console." not in ai
    # 不提供「读出明文 key」的导出面。
    assert "export function aiHeaders" in ai
    assert re.search(r"export\s+(function|const)\s+\w*[Kk]ey\b", ai) is None


# ── 8. 产物与旧页面 ─────────────────────────────────────────────────────


def test_detail_build_output_is_committed() -> None:
    html = (BUILD_DIR / "detail.html").read_text(encoding="utf-8")
    assert '<div id="root"></div>' in html
    entry = re.search(r'src="/static/app/(assets/detail-[^"]+\.js)"', html)
    assert entry, "detail.html 没有引用自己的入口 chunk"
    assert (BUILD_DIR / entry.group(1)).is_file(), "入口 chunk 没有入库，服务器上会 404"
    assert list(BUILD_DIR.glob("assets/detail-*.css")), "详情页样式没有产出"


def test_the_top_bar_does_not_say_the_status_twice() -> None:
    """成功任务的副标题曾经是「已完成 · 抖音 · 3 分钟 · 转录完成」。

    左边那枚状态徽标写着「已完成」，右边的说明又写一遍「转录完成」，
    同一件事说了两次，副标题却因此被撑长、真正有信息的来源和时长被挤到中间。
    成功态去掉这句话；其余三种状态（排队 / 处理中 / 失败）里它带着徽标没有的
    信息（还要等多久、失败原因），必须留着。
    """
    code = _code(DETAIL_SRC / "DetailTopBar.tsx")
    assert 'task.status !== "success" ? (' in code, "成功态必须被显式排除"
    guard = code[code.index('task.status !== "success" ? (') :]
    guard = guard[: guard.index(") : null}")]
    assert "statusExplanation(task)" in guard, "说明文字只能出现在这个分支里"
    # 副标题里只有这一处；导出菜单里那一处讲的是「为什么不能导出」，不是同一句话。
    assert code.count("styles.metaNote}>{statusExplanation(task)}") == 1
    # 那句话本身没有被删掉：失败任务仍要看到原因。
    fmt = (DETAIL_SRC / "format.ts").read_text(encoding="utf-8")
    assert '"转录完成"' in fmt and "转录失败：" in fmt



# ── 9. 边听边读改造新增的三把键与三条版面不变量 ─────────────────────────

WORKSPACE = DETAIL_SRC / "Workspace.tsx"
TOPBAR = DETAIL_SRC / "DetailTopBar.tsx"
SWIPE = DETAIL_SRC / "swipe.ts"


def test_the_three_new_preference_keys_are_scoped_on_purpose() -> None:
    """本次改造新增三把键，分区规则**不是同一条**，所以必须逐把钉住：

      vt-playback-rate      按账号——倍速是一个人的听力习惯
      vt-transcript-follow  按账号——「我要不要页面自己滚」也是习惯
      vt-player-time        按**任务**——「上次听到哪儿」是这一条内容的属性，
                            不是这个人的属性；按账号分区会让同一个人的两条
                            任务互相覆盖进度。

    分区写错不会报错：它只会让同一台电脑上的另一个账号继承别人的习惯，
    或者让 A 的播放进度跳到 B 的页面上。
    """
    # 说明性注释里会原样写出「vt-player-time:{taskId}」，那不是分区归属的证据。
    source = _code(PREFERENCES)
    partitioned = source[
        source.index("export const PARTITIONED_KEYS") : source.index("export const TASK_KEYS")
    ]
    for key in ("vt-playback-rate", "vt-transcript-follow"):
        assert f'"{key}"' in partitioned, f"{key} 必须落在按账号分区的那一组里"
    task_block = source[
        source.index("export const TASK_KEYS") : source.index("export const GLOBAL_KEYS")
    ]
    assert '"vt-player-time"' in task_block, "进度记忆按任务分区，不按账号"
    assert "vt-player-time" not in partitioned
    # 默认值与各自的纯算术模块必须说同一个数。
    assert '[PARTITIONED_KEYS.playbackRate]: "1"' in source
    assert "DEFAULT_RATE = 1" in _code(ROOT / "frontend" / "src" / "player" / "rate.ts")
    assert '[PARTITIONED_KEYS.followPlayback]: "1"' in source, (
        "跟随默认开着：不开的话「边听边读」这条主线第一次进来就是断的"
    )
    # 无后缀的裸键同样要清掉：有人手写一个 `vt-player-time`，所有任务就会共用它。
    body = source[source.index("export function discardLegacyPreferences") :]
    body = body[: body.index("\n}\n")]
    assert "TASK_KEYS" in body


def test_the_left_pane_default_is_one_number_in_two_places() -> None:
    """43 → 50。左栏装着画面和正文两样东西，右栏只装 AI 工作区；

    43% 下 1280px 窗口的左栏只有 537px，画面和正文要分这一点宽度。
    两处各写一个数不会报错——只会让「从没调过分栏的用户」拿到的默认值
    取决于偏好有没有写过，这是最难复现的一类不一致。
    """
    assert "PANE_DEFAULT = 50" in _code(WORKSPACE)
    assert '[PARTITIONED_KEYS.leftPaneSize]: "50"' in _code(PREFERENCES)


def test_dragging_the_divider_turns_the_grid_transition_off() -> None:
    """审计 U2：`.workspace` 上那条 300ms 的 grid-template-columns 过渡是给
    专注模式那次一步到位的收起用的，而拖拽是**每一帧**都在改列宽：过渡让每
    一帧都追一个 300ms 的动画，于是列宽永远落在指针后面。

    实测拖 120px 时左栏与指针差 **52px**，松手后还要再自己走 200ms 才停——
    用户的原话是「不跟手、还回弹」。
    """
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    rule = re.search(r":global\(body\.vt-resizing\)\s*\.workspace\s*\{([^}]*)\}", css)
    assert rule, "拖拽期间必须有一条把 .workspace 过渡关掉的规则"
    assert "transition: none" in rule.group(1)
    workspace = _code(WORKSPACE)
    assert 'classList.add("vt-resizing")' in workspace
    assert 'classList.remove("vt-resizing")' in workspace


def test_single_column_scroll_memory_targets_the_real_scroller() -> None:
    """审计 R：≤820px 下 `.pane` 是 overflow: visible，真正在滚的是外面那层
    `.workspace`。上一版存取的是 `.pane`，于是「保存」永远存到 0、「恢复」
    永远是无操作，而 workspace 的滚动位置原封不动地被带进新的一栏——

    实测在正文里滚到 1200 之后切到「AI 工作区」，直接落在笔记中段，
    那一排 tab 已经在视口上方 **887px**，用户以为自己点错了。
    """
    workspace = _code(WORKSPACE)
    block = workspace[workspace.index("savedScroll") :]
    block = block[: block.index("return () => window.clearTimeout(timer)")]
    assert "box.scrollTop" in block, "存取目标必须是滚动容器本身"
    assert "leftRef.current" not in block and "rightRef.current" not in block, (
        "`.pane` 在单栏下不滚动，存它等于永远存 0（审计 R）"
    )
    assert "{ transcript: 0, aside: 0 }" in workspace, "新入场的一栏从头开始"
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    mobile = css[css.index("@media (max-width: 820px)") :]
    scroller = re.search(r"\.workspace\s*\{([^}]*)\}", mobile)
    assert scroller and "overflow" in scroller.group(1), (
        "单栏下 .workspace 必须是那个滚动容器，否则这条记忆存错了对象"
    )


def test_swiping_left_and_right_switches_panes_on_a_phone() -> None:
    """单栏下两栏内容只能靠顶栏那一排按钮切换，而那排按钮在屏幕最上方：
    读到一半想看笔记，得先把大拇指举到顶栏。左右滑是这种「两页并排」版面
    的通用手势，成本是零个像素。

    三条判据缺一不可，每一条都对着一种误触（见 detail/swipe.ts）。
    """
    swipe = _code(SWIPE)
    assert "SWIPE_THRESHOLD = 60" in swipe, "位移阈值太小会把「读正文时手指一挪」算成切页"
    assert "SWIPE_RATIO = 1.5" in swipe, "竖着滚正文时手指从来不是完全垂直的"
    workspace = _code(WORKSPACE)
    assert "onTouchStart" in workspace and "onTouchEnd" in workspace
    assert "ok: !ownsHorizontalGesture(" in workspace, (
        "起点落在思维导图画布或横向滚动条上时不能接管这一次滑动"
    )
    assert "touchAction" in workspace and "overflowX" in workspace, (
        "两类「自己要横向手势」的元素都要认得：声明了 touch-action 的画布，"
        "以及真的能横向滚的容器"
    )
    touch = workspace[workspace.index("onTouchStart") : workspace.index("onTouchCancel")]
    assert "preventDefault" not in touch, "手势必须是被动的：竖向滚动一个像素都不能受影响"
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    mobile = css[css.index("@media (max-width: 820px)") :]
    assert "touch-action: pan-y" in mobile


def test_the_top_bar_shrinks_while_you_read_on_a_phone() -> None:
    """375×812 实测：顶栏 188px（23% 视口）而且是粘性的——读一整篇长转录的
    全过程里，屏幕最上面近四分之一始终写着任务名、状态、来源和两颗切栏按钮，
    正文真正可读的只剩 28%。

    ⚠ 收起的只是元信息与切栏；**不做成一滚就整条隐藏**：切栏那两颗按钮是
    单栏下去 AI 工作区的主入口，藏掉会让人找不到（左右滑是补充，不是替代）。
    """
    topbar = _code(TOPBAR)
    assert "data-compact" in topbar
    assert "SINGLE_COLUMN_MAX_WIDTH = 820" in topbar, "断点三处必须一致"
    assert '"scroll", onScroll, true' in topbar, (
        "单栏下真正在滚的是 .workspace，scroll 不冒泡，只有捕获阶段拿得到"
    )
    css = re.sub(r"/\*.*?\*/", "", DETAIL_CSS.read_text(encoding="utf-8"), flags=re.S)
    compact = re.search(r'\.topbar\[data-compact="true"\][^{]*\{([^}]*)\}', css)
    assert compact and "display: none" in compact.group(1)
    assert ".back" not in re.search(
        r'(\.topbar\[data-compact="true"\][^{]*)\{', css
    ).group(1), "返回与标题任何时候都不该被收起"


def test_chat_loading_dots_are_each_essential_motion() -> None:
    source = _code(ROOT / "frontend/src/chat/MessageList.tsx")
    dots = re.search(r'<span\b[^>]*className=\{styles\.dots\}[^>]*>(.*?)</span>', source, re.S)
    tags = re.findall(r'<i\b[^>]*>', dots.group(1) if dots else "")
    assert len(tags) == 3 and all(
        re.search(r'\bdata-motion="essential"', tag) for tag in tags
    ), "三个实际执行动画的加载点必须各自标记 essential"


def test_chat_reduced_motion_does_not_stop_loading_dots() -> None:
    css = _code(ROOT / "frontend/src/chat/chat.module.css")
    reduced_blocks = re.findall(
        r"@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}",
        css,
    )
    assert not any(
        re.search(
            r"[^{}]*\.dots\b[^{}]*\{[^{}]*\banimation(?:-name)?:\s*none\b",
            block,
        )
        for block in reduced_blocks
    ), "reduced-motion 不得用 animation: none 覆盖加载点的必要动效"
