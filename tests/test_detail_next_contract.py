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
  8. 构建产物入库，且旧详情页 /tasks/<id> 一行不动
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DETAIL_SRC = ROOT / "frontend" / "src" / "detail"
API_DETAIL = ROOT / "frontend" / "src" / "api" / "detail.ts"
PREFERENCES = DETAIL_SRC / "preferences.ts"
DETAIL_CSS = DETAIL_SRC / "detail.module.css"
LEGACY_JS = ROOT / "static" / "detail.js"
LEGACY_HTML = ROOT / "static" / "detail.html"
BUILD_DIR = ROOT / "static" / "app"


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
    """键不一样就会出现「旧页面收起了播放器，新页面照样展开」。"""
    legacy = LEGACY_JS.read_text(encoding="utf-8")
    expected = {}
    for name in ("LANG_KEY", "FOCUS_KEY", "PLAYER_COLLAPSED_KEY", "PANE_SIZE_KEY"):
        match = re.search(rf"{name}\s*=\s*'([^']+)'", legacy)
        assert match, f"旧详情页的 {name} 找不到了，先确认它是不是改名了"
        expected[name] = match.group(1)

    source = PREFERENCES.read_text(encoding="utf-8")
    for name, key in expected.items():
        assert f'"{key}"' in source, f"新详情页必须沿用旧键 {key}（{name}）"


def test_global_preference_keys_match_the_legacy_pages() -> None:
    """这三个键在老实现里就是全局的（设备级偏好），不要「顺手统一」成分区键。"""
    legacy_js = LEGACY_JS.read_text(encoding="utf-8")
    xiaoe = re.search(r"XIAOE_SILENT_KEY\s*=\s*'([^']+)'", legacy_js)
    assert xiaoe, "旧详情页的小鹅通静默恢复键找不到了"

    legacy_html = LEGACY_HTML.read_text(encoding="utf-8")
    for key in ("vt-appearance", "vt-theme"):
        assert key in legacy_html, f"旧详情页不再引用 {key}，先确认它是不是改名了"

    source = PREFERENCES.read_text(encoding="utf-8")
    for key in (xiaoe.group(1), "vt-appearance", "vt-theme"):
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
    assert "vt-player-height" not in LEGACY_JS.read_text(encoding="utf-8"), (
        "旧详情页出现了同名键，那就得先确认两边语义是否一致，不能各写各的"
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

    # 旧实现同样有这一步，语义必须还在。
    assert "discardLegacyPreferences" in LEGACY_JS.read_text(encoding="utf-8")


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


def test_the_legacy_detail_page_is_untouched() -> None:
    """新旧并存：/tasks/<id> 必须还是老 HTML，重建期间它是唯一完整可用的详情页。"""
    html = LEGACY_HTML.read_text(encoding="utf-8")
    assert "/static/detail.js" in html
    assert "/static/app/assets/" not in html
