from pathlib import Path

from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage


ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "static" / "index.html").read_text()
JS = (ROOT / "static" / "app.js").read_text()
CSS = (ROOT / "static" / "styles.css").read_text()
FOUNDATION_CSS = (ROOT / "static" / "foundation.css").read_text()
GRID_JS = (ROOT / "static" / "ds-grid.js").read_text()
FLUID_JS = (ROOT / "static" / "ds-fluid-bg.js").read_text()


def test_home_reference_layout_keeps_real_product_entry_points():
    assert 'class="site-header"' in HTML
    assert 'class="home-hero-stage"' in HTML
    assert 'class="home-detail-shot"' in HTML
    assert 'class="home-capabilities"' in HTML
    assert 'class="home-closing"' in HTML
    assert 'id="tab-upload"' in HTML
    assert 'id="tab-url"' in HTML
    assert '/static/styles.css' in HTML
    assert '/static/app.js' in HTML
    assert '/static/ds-fluid-bg.js' in HTML
    assert 'data-ambient-page="home"' in HTML
    for view in ("home", "files", "new"):
        assert f'data-view="{view}"' in HTML
    assert '/static/assets/detail-showcase-light.png' in HTML
    assert '/static/assets/detail-showcase-dark.png' in HTML
    assert 'class="home-library"' not in HTML
    assert 'id="continue-card"' not in HTML
    assert 'home-preview-timeline' not in HTML
    assert 'home-preview-waveform' not in HTML
    assert 'id="view-new"' in HTML and 'id="import-card"' in HTML


def test_home_and_library_share_sticky_navigation_and_atmosphere():
    assert '.site-header{\n  position:sticky' in CSS
    assert 'body:has(#view-files:not([hidden])) .site-header{display:grid!important}' in CSS
    assert 'class="ambient-canvas workspace-ambient-canvas"' in HTML
    # 文件库改成表格:表头与行共用同一套列定义,任何一处改动都会让两者错位。
    # 具体像素允许调整(状态列要放下「第 2 位 · 12 分」),但两者必须继续引用同一个变量。
    assert '--task-cols:30px minmax(0,1fr) 92px 128px 132px 62px' in CSS
    assert '.library-view .task-thead,.library-view .task-row{' in CSS
    assert 'grid-template-columns:var(--task-cols)' in CSS
    assert 'height:46px' in CSS


def test_mobile_keeps_all_four_real_import_tabs_visible():
    assert "grid-template-columns:repeat(4,minmax(0,1fr))" in CSS
    assert ".home-import-workspace .import-tab{min-width:0" in CSS


def test_home_import_uses_one_compact_terminal_surface_without_nested_controls():
    """首页导入区保持真实四通路，但上传态只呈现一层 Harness 式终端玻璃。"""
    drop_zone = HTML.split('id="drop-zone"', 1)[1].split('id="upload-progress"', 1)[0]
    assert 'class="terminal-prompt"' in drop_zone
    assert 'class="drop-copy"' in drop_zone
    assert 'id="choose-file"' not in drop_zone
    assert 'id="choose-file" class="chrome-action"' in HTML
    assert 'data-import-mode="upload"' in HTML
    assert "height:37px;min-height:37px" in CSS
    assert "min-height:112px" in CSS
    assert "$('#choose-file').hidden = mode !== 'upload'" in JS


def test_home_import_switching_keeps_the_hero_geometry_and_tab_slots_stable():
    """四种内容高度可以不同，但不得重新排版左侧流程条或四个标签。"""
    assert "grid-template-rows:307px auto" in CSS
    assert "min-height:max(calc(100dvh - 64px),704px)" in CSS
    assert "grid-column:2;grid-row:1/3;align-self:start" in CSS
    assert "margin:75px 0 0" in CSS
    assert "grid-template-columns:repeat(4,112px)" in CSS
    assert "font-size:11.5px;font-weight:620" in CSS
    assert "background:var(--home-veil-solid);color:var(--home-text)" in CSS


def test_file_library_renames_tasks_inline_without_polling_away_the_draft():
    assert 'id="icon-edit"' in HTML
    assert 'data-action="rename"' in JS
    assert 'data-rename-form' in JS
    assert "expected_title_revision" in JS
    assert "if (!state.rename) renderTasks()" in JS
    assert "event.key === 'Escape'" in JS
    assert ".library-view .task-title-input" in CSS


def test_fluid_background_stops_drawing_instead_of_burning_frames():
    """流体层该停就得停:WebGL 丢失、静谧简洁、页面隐藏、减少动态都不许空转。

    这些断言指向真正在页面上跑的 ds-fluid-bg.js。此前同名测试指向的是已经没有
    任何页面引用的 ambient.js,长年显示通过却什么都没保护,该文件与断言已一并删除。
    """
    assert "getContext('webgl2'" in FLUID_JS
    assert 'gl.createFramebuffer()' in FLUID_JS
    assert 'webglcontextlost' in FLUID_JS and 'preventDefault()' in FLUID_JS
    assert 'webglcontextrestored' in FLUID_JS
    assert "root.dataset.appearance !== 'calm'" in FLUID_JS
    assert 'prefers-reduced-motion' in FLUID_JS
    assert 'visibilitychange' in FLUID_JS
    assert "powerPreference: 'low-power'" in FLUID_JS
    assert 'u_decay' in FLUID_JS and 'u_velocity' in FLUID_JS
    assert 'MAX_DPR' in FLUID_JS
    assert "@media(prefers-reduced-transparency:reduce)" in CSS


def test_grid_field_reproduces_the_node_spring_lattice_and_degrades_safely():
    """网格场是首页动势的一半:格子会被指针推开再被弹簧拉回。

    这些常量就是 deepseek.com/harness 上量到的原值,任何一个被改动都会让格子
    不再是同一种手感,所以逐条锁住;降级路径同样锁住,避免又一次静默丢能力。
    """
    assert 'data-grid-canvas' in HTML
    assert '/static/ds-grid.js' in HTML

    # 物理与几何:间距、影响半径、斥力、弹簧、阻尼、线端留白
    assert 'const SPACING = 90' in GRID_JS
    assert 'const INFLUENCE = 140' in GRID_JS
    assert 'const PUSH = 30' in GRID_JS
    assert 'const PUSH_SCALE = 0.1' in GRID_JS
    assert 'const SPRING = 0.05' in GRID_JS
    assert 'const DAMPING = 0.85' in GRID_JS
    assert 'const END_GAP = 10' in GRID_JS
    assert 'const MIN_EDGE = 20' in GRID_JS
    assert 'const FRAME = 1000 / 30' in GRID_JS
    assert 'Math.min(window.devicePixelRatio || 1, 2)' in GRID_JS

    # 降级:粗指针整层不启用,减少动态只画静止一帧且不接指针,calm 直接停
    assert 'coarse.matches' in GRID_JS and 'return;' in GRID_JS
    assert 'reduceMotion.matches' in GRID_JS and 'paintStatic' in GRID_JS
    assert "root.dataset.appearance === 'calm'" in GRID_JS
    # 静止休眠与离屏暂停,不做无意义绘制
    assert 'REST_EPSILON' in GRID_JS and 'sleeping = true' in GRID_JS
    assert 'IntersectionObserver' in GRID_JS and 'visibilitychange' in GRID_JS

    # 顶部清晰、向下渐隐的遮罩,以及主题化的线/点颜色
    assert '.grid-field{' in CSS
    assert 'mask-image:linear-gradient(rgba(0,0,0,.99) 0%,rgba(0,0,0,.91) 9%,transparent 100%)' in CSS
    assert '--grid-line:' in CSS and '--grid-dot:' in CSS
    assert ':root[data-appearance="calm"] .grid-field{display:none}' in CSS
    assert '@media(max-width:820px),(hover:none),(pointer:coarse){.grid-field{display:none}}' in CSS


def test_home_hero_no_longer_stacks_the_retired_ribbon_and_static_grid():
    """扇形丝带、椭圆描边和那张死的 CSS 网格都已移除,不能再回来。

    它们是液态氛围时期的产物,与现在的流体 + 节点网格叠在一起只会互相打架。
    """
    assert 'conic-gradient' not in CSS
    assert '.home-hero-stage::before' not in CSS
    assert 'vt-home-liquid-ribbon' not in CSS
    assert 'vt-home-orbit-breathe' not in CSS
    # 那张死的 90px 静态 CSS 网格也不许回来 —— 网格由 ds-grid.js 的节点弹簧负责
    assert 'background-size:90px 90px' not in CSS
    # 渐隐带必须挂在 .home-view 上并一路铺到页面底部。挂在 hero 上只有一段高度,
    # 渐变结束处下方会重新露出流体,滚动时切出一条硬边 —— 这个断档不许再出现。
    assert '.home-hero-stage::after' not in CSS
    assert 'class="page-veil"' in HTML
    assert '.page-veil{' in CSS
    assert 'transparent calc(100dvh - 254px),var(--home-veil) 100dvh' in CSS



def test_home_first_screen_hints_at_content_below():
    """首屏必须留出「下面还有内容」的暗示,不能四边顶满。"""
    assert 'min-height:max(calc(100dvh - 64px),704px)' in CSS
    assert 'align-items:start;align-content:start' in CSS


def test_import_card_uses_glass_not_solid_slab():
    """导入卡走毛玻璃 + 极淡描边,不再是实色 + 大投影。"""
    assert 'backdrop-filter:blur(26px) saturate(1.28)' in CSS
    assert 'background:color-mix(in srgb,var(--home-card) 88%,transparent)' in CSS
    assert '0 34px 90px' not in CSS
    for theme_token in ('--home-card:', '--home-card-line:'):
        assert CSS.count(theme_token) == 4, f'{theme_token} 必须四个主题分支各定义一次'


def test_home_merges_the_real_import_workspace_and_uses_metadata_only_polling():
    assert "api('/api/tasks?view=list'" in JS
    assert "heroStage.append(importWorkspace)" in JS
    assert "importWorkspace.hidden = view !== 'home'" in JS
    assert "function focusImport(" in JS
    assert "location.hash === '#new'" in JS
    assert "function renderProductPreview" not in JS


def test_lightweight_task_list_does_not_expose_full_private_content():
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    password = "home-contract-123"
    user = storage.create_user(
        "home-contract@example.com", auth.hash_password(password), role="user",
        status="approved", must_change_password=False, bypass_gate=True,
    )
    storage.create_task({
        "id": "home-list-task", "owner_id": user["id"], "title": "真实首页任务",
        "source_type": "bilibili", "source": "https://www.bilibili.com/video/BV1DAgS6SEga",
        "status": "success", "summary_md": "不得进入列表的 AI 笔记",
        "segments": [
            {"start": index, "end": index + 1, "text": f"真实片段 {index}"}
            for index in range(8)
        ],
        "translations": [{"text": "不得进入列表的翻译"}],
        "mindmap": {"label": "不得进入列表的导图"},
    })
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": "home-contract@example.com", "password": password}).status_code == 200
        response = client.get("/api/tasks?view=list")
    assert response.status_code == 200
    item = response.json()[0]
    assert item["id"] == "home-list-task"
    assert "segments" not in item
    assert "source" not in item
    assert "summary_md" not in item
    assert "translations" not in item
    assert "mindmap" not in item
    assert "preview_url" not in item


def test_extension_connection_entry_is_actually_reachable():
    """连接扩展的入口必须真的能被点到。

    这条曾经彻底断过:首页改版把 #view-new 搬进 hero 区并加上 .home-import-workspace，
    而该 class 有一条 `.extension-column{display:none}` —— 整个「一键连接扩展」面板
    在产品里 100% 不可达，用户拿不到导入令牌，扩展也就没法用。
    页面上找不到入口的功能等于不存在，所以这里盯死可达性而不是盯样式。
    """
    # 不允许再把整栏藏掉
    assert '.home-import-workspace .extension-column{display:none}' not in CSS
    # 至少三处入口：顶栏设置菜单、移动侧栏、粘贴字幕页签里的引导卡片
    assert HTML.count('data-extension-settings') >= 3
    assert 'class="extension-teaser pointer-only"' in HTML
    # 弹窗与它的关键控件
    assert 'id="extension-overlay"' in HTML
    for hook in ('id="pair-extension"', 'id="make-extension-token"',
                 'id="copy-extension-token"', 'id="revoke-extension-token"',
                 'id="extension-state"'):
        assert hook in HTML, hook
    # 说明文字搬进弹窗后不能退回默认标题字号
    assert '.extension-dialog>.extension-boundary' in CSS


def test_touch_devices_get_a_real_path_instead_of_an_extension_pitch():
    """手机浏览器装不了扩展,所以触屏设备上不能只把扩展入口一藏了事。

    藏掉是对的——对着装不了扩展的人推销扩展只会让人卡住;但藏掉之后必须补一条
    真能走通的路,否则「可达性」只是从「点了没用」变成「压根找不到」。
    所以触屏分支必须同时满足:扩展推销收起、替代步骤露出、链接框不再承诺 YouTube/抖音。
    """
    # 分流按「能不能装扩展」(hover/pointer),不能按屏幕宽度——窄窗口的桌面照样能装
    assert '@media(hover:none) and (pointer:coarse){.touch-only{display:revert}.pointer-only{display:none}}' in FOUNDATION_CSS
    # 收起扩展推销的同时，必须给出手机能走通的三条路
    assert 'class="extension-teaser touch-only"' in HTML
    assert 'touch-import-steps' in HTML
    # 「粘贴字幕」必须在触屏上被提到第二位:它是手机上唯一能拿到 YouTube 内容的通路
    assert '#tab-upload{order:1}#tab-paste{order:2}#tab-url{order:3}#tab-record{order:4}' in CSS
    # 链接框在手机上不能再承诺做不到的事
    assert "'粘贴 Bilibili 链接'" in JS
    assert 'id="url-help-touch"' in HTML


def test_extension_reports_its_own_pairing_state():
    """状态得由扩展说了算：服务端有没有令牌推不出「扩展配好了没」。"""
    root = Path(__file__).resolve().parents[1]
    pair = (root / 'extension/pair.js').read_text(encoding='utf-8')
    background = (root / 'extension/background.js').read_text(encoding='utf-8')
    app_js = (root / 'static/app.js').read_text(encoding='utf-8')

    assert 'VT_PAIR_STATUS' in pair and 'VT_PAIR_STATUS' in background
    # 扩展只回布尔值。令牌绝不能流回页面主世界。
    assert 'paired:' in background
    assert 'importToken' not in pair
    # 工作台据此渲染三处状态（弹窗横幅、顶栏菜单、移动侧栏）
    assert 'renderExtensionState' in app_js
    assert 'header-extension-state' in HTML and 'nav-extension-state' in HTML
