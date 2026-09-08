"""工作台头像菜单里那五个弹窗（AI 设置 / 数据与空间 / 扩展 / 录音 / 粘贴字幕）的契约。

这一批与别的批次不同的地方在于：**四个弹窗各自握着一样不该外泄或不该丢的东西**，
而这四样都属于「改错了不报错、只会安静地出事」：

  1. **API Key**。老弹窗每次打开都把已存的 key 填回 `<input>`（`$('#vtai-key').value = c.key`），
     一把长期有效的密钥于是常驻 DOM。新弹窗只写不回显，所以 api/ai.ts 不许出现任何
     「读出明文 key」的导出，存储键必须仍是 `vt_ai_config:{id}`（用户浏览器里
     存着的就是这个名字），而老的全局键 `vt_ai_config` 一个字节都不许碰。
  2. **导入令牌**。它等同密码。只允许经 postMessage 交给扩展，或出现在用户显式点开的
     揭示框里；不许进 toast、错误文案、console、URL 或任何浏览器存储。
  3. **麦克风**。老代码只在 `recorder.onstop` 里关轨，切走页面时指示灯一直亮着。
     卸载与关闭两条路径都必须 stop。
  4. **60 分钟上限**。后端只收 60 分钟以内的媒体；前端另写一个 3600 就等于埋了一个
     「哪天后端改了，用户录完才被拒绝」的雷。

另外两条是这一批的功能边界：
  · 顶栏那五个入口必须真的打开弹窗，不许再有「提示一句然后跳回旧版」的 notYet；
  · 后端只解析带时间戳的纯文本，SRT / VTT 由前端转成 segments —— 走错分支的话
    用户粘一个 .srt 进去只会拿到「没找到时间戳」。

最后一条是全站的：切主题时的过渡抑制标记。
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend" / "src"
DIALOGS = FRONTEND / "dialogs"
DIALOG_CSS = DIALOGS / "dialogs.module.css"
TOPBAR = FRONTEND / "workbench" / "TopBar.tsx"
WORKBENCH_PAGE = FRONTEND / "workbench" / "WorkbenchPage.tsx"
BRIDGE = FRONTEND / "workbench" / "useExtensionBridge.ts"
USE_UPLOAD = FRONTEND / "workbench" / "useUpload.ts"
COMPOSER = FRONTEND / "workbench" / "Composer.tsx"
API_AI = FRONTEND / "api" / "ai.ts"
API_STORAGE = FRONTEND / "api" / "storage.ts"
API_TOKEN = FRONTEND / "api" / "importToken.ts"
API_TASKS = FRONTEND / "api" / "tasks.ts"
THEME = FRONTEND / "design" / "theme.ts"
GLOBAL_CSS = FRONTEND / "design" / "global.css"
TOKENS_CSS = FRONTEND / "design" / "tokens.css"
BUILD_DIR = ROOT / "static" / "app"
# 共享外壳：不属于 dialogs/ 目录，五个低频弹窗、SearchDialog 与详情页里的
# 弹窗全部经它渲染，所以这里单独开一份路径，不与 DIALOG_CSS（dialogs.module.css，
# 五个弹窗各自的内容样式）混在一起。
DIALOG_COMPONENT_CSS = FRONTEND / "components" / "Dialog.module.css"

# ── 老弹窗留下的基准值 ──────────────────────────────────────────────────
# static/ai-settings.js 已随「旧页面下线」一批删除（见 git 历史）。下面这两项
# 原先是从那个文件里现读现比的，它们必须继续与用户浏览器里已经存着的数据、
# 以及用户已经读过的报错文案对齐，所以固化在这里并注明来源。
LEGACY_AI_KEY_PREFIX = "vt_ai_config:"  # ai-settings.js 的 PERSONAL_KEY_PREFIX
LEGACY_AI_VALIDATION_MESSAGES = (
    "Key 为空。如需删除已保存的配置请点「清除」",
    "接口地址要以 http:// 或 https:// 开头",
)

SERVER_CORE = ROOT / "videotranscriber" / "api" / "routes" / "core.py"
SERVER_INTAKE = ROOT / "videotranscriber" / "api" / "routes" / "intake.py"
SERVER_CONTENT = ROOT / "videotranscriber" / "api" / "routes" / "content.py"
SERVER_SCHEMAS = ROOT / "videotranscriber" / "api" / "schemas.py"
SERVER_IMPORT = ROOT / "videotranscriber" / "services" / "transcript_import.py"

# 会写服务端或写浏览器存储的调用。页面上每一处都必须落在互斥闸里。
MUTATING = (
    "savePersonalAIConfig",
    "clearPersonalAIConfig",
    "testAIConnection",
    "setRetentionDays",
    "cleanupStorage",
    "issueImportToken",
    "revokeImportToken",
    "importTranscript",
)

# 破坏性 / 不可撤销的，必须是行内二次确认。
NEEDS_CONFIRM = ("clearPersonalAIConfig", "revokeImportToken")


def _code(path: Path) -> str:
    """去掉注释，只留真正生效的代码。

    注释里为了说明「老代码干了什么」会原样写出 localStorage、window.confirm、
    vt_ai_config 这些字样，那不是回归。
    """
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def _app_code(path: Path) -> str:
    """本站自己要跑的代码。

    `extensionState.ts` 里那段书签源码是**跑在用户的 YouTube 页面上的**，
    它当然会有 alert 与 fetch —— 那不是本站的界面，也不走本站的契约层。
    检查「有没有原生对话框 / 有没有裸 fetch」时必须把它摘掉，
    否则这条规则会被迫为它开一个永久的例外。
    """
    code = _code(path)
    marker = "export function bookmarkletSource"
    if marker in code:
        code = code[: code.index(marker)]
    return code


def _has(code: str, name: str) -> bool:
    """这个标识符**整个**出现过（前后都不是标识符字符）。

    直接写 `"useUpload" in code` 会被「加一个后缀」骗过去：`useUpload` 是
    `useUploadRecording` 的子串，于是「录音弹窗有没有走共用的上传 hook」这条
    断言，在它真的另写了一份的时候照样通过。凡是「某个东西必须还在」的断言
    都该走这里，否则改名式的回归全都溜得过去。
    """
    return re.search(rf"(?<![\w$]){re.escape(name)}(?![\w$])", code) is not None


def _sources() -> list[Path]:
    files = sorted(p for p in DIALOGS.rglob("*") if p.suffix in {".ts", ".tsx"})
    assert files, "frontend/src/dialogs 下一个源文件都没有，先确认目录是不是搬走了"
    return files


def _balanced(code: str, start: int, opener: str, closer: str) -> tuple[int, int]:
    assert code[start] == opener, code[start - 20 : start + 20]
    depth = 0
    for index in range(start, len(code)):
        if code[index] == opener:
            depth += 1
        elif code[index] == closer:
            depth -= 1
            if depth == 0:
                return start, index
    raise AssertionError("括号没有配对，源文件可能被截断了")


def _spans(code: str, marker: str, opener: str, closer: str) -> list[tuple[int, int]]:
    return [
        _balanced(code, match.end() - 1, opener, closer)
        for match in re.finditer(re.escape(marker), code)
    ]


def _guard_spans(code: str) -> list[tuple[int, int]]:
    """互斥闸覆盖到的区间：useAsyncAction(...) 的实参，以及 onConfirm={...}。"""
    return _spans(code, "useAsyncAction(", "(", ")") + _spans(code, "onConfirm={", "{", "}")


def _confirm_spans(code: str) -> list[tuple[int, int]]:
    return _spans(code, "onConfirm={", "{", "}")


def _inside(index: int, spans: list[tuple[int, int]]) -> bool:
    return any(start < index < end for start, end in spans)


def _css() -> str:
    return re.sub(r"/\*.*?\*/", "", DIALOG_CSS.read_text(encoding="utf-8"), flags=re.S)


# ── 1. 顶栏：五个入口都得真的做出来 ─────────────────────────────────────


def test_the_menu_no_longer_bounces_people_back_to_the_legacy_workbench() -> None:
    """`notYet` / `LEGACY_TARGET` 是这一批要删掉的东西。

    它们在的时候，点「AI 设置」得到的是一条 toast 加一次跳转 —— 用户被送回一套
    完全不同的视觉语言里，而且回不来（旧页面没有通往新工作台的入口）。
    """
    code = _code(TOPBAR)
    assert "notYet" not in code, "顶栏还留着「提示一句然后跳回旧版」的占位实现"
    assert "LEGACY_TARGET" not in code
    assert 'window.location.assign("/")' not in code, "还有一条通往旧版工作台的跳转"


def test_all_five_menu_items_open_a_dialog() -> None:
    code = _code(TOPBAR)
    for key in ("record", "paste", "ai", "storage", "extension"):
        assert f'onOpenDialog("{key}")' in code, f"菜单里的 {key} 没有接到弹窗上"
    assert 'export type WorkbenchDialog = "record" | "paste" | "ai" | "storage" | "extension"' in code


def test_the_admin_console_entry_points_at_the_console_route() -> None:
    """`/admin` 现在就是新后台本身，入口地址因此一个字都不用改。"""
    code = _code(TOPBAR)
    assert 'window.location.assign("/admin")' in code
    assert 'user?.role === "admin"' in code


def test_the_page_owns_the_dialog_state_and_mounts_all_five() -> None:
    page = _code(WORKBENCH_PAGE)
    assert "useState<WorkbenchDialog | null>(null)" in page, "弹窗开关不在页面层"
    for name, key in (
        ("AiSettingsDialog", "ai"),
        ("StorageDialog", "storage"),
        ("ExtensionDialog", "extension"),
        ("RecordDialog", "record"),
        ("PasteSubtitlesDialog", "paste"),
    ):
        assert _has(page, f"<{name}"), f"{name} 没有被挂上"
        # 每个弹窗接自己那把钥匙。接错了的话菜单点 A 开出 B，而五条断言全绿。
        assert f'open={{dialog === "{key}"}}' in page, f"{name} 没有接到 {key} 这一档上"


# ── 2. 并发与原生对话框 ─────────────────────────────────────────────────


def test_every_mutating_call_sits_inside_a_mutex() -> None:
    """每一处写操作都必须在 useAsyncAction / ConfirmAction 里面。

    useAsyncAction 用 ref 做同步判定，是唯一挡得住**同一帧内**连点的东西
    （state 要到下一次渲染才更新）。
    """
    found = 0
    for path in _sources():
        code = _code(path)
        guards = _guard_spans(code)
        for name in MUTATING:
            for match in re.finditer(rf"\b{name}\(", code):
                found += 1
                assert _inside(match.start(), guards), (
                    f"{path.name} 里的 {name}( 不在互斥闸内：连点会发出多个请求"
                )
    assert found >= len(MUTATING), f"只找到 {found} 处写操作调用，契约层是不是没被用上"


def test_every_contract_function_is_actually_used() -> None:
    """契约层里定义了却没人用的函数 = 少了一个功能。"""
    code = "\n".join(_code(path) for path in [*_sources(), BRIDGE])
    for name in MUTATING:
        assert re.search(rf"\b{name}\(", code), f"{name} 定义了却没有任何调用点"


def test_destructive_actions_require_an_inline_second_click() -> None:
    """清除个人 AI 配置、吊销令牌都不可撤销，必须两步。"""
    for name in NEEDS_CONFIRM:
        placed = False
        for path in _sources():
            code = _code(path)
            confirms = _confirm_spans(code)
            for match in re.finditer(rf"\b{name}\(", code):
                assert _inside(match.start(), confirms), (
                    f"{path.name} 的 {name} 不在 ConfirmAction 的 onConfirm 里"
                )
                placed = True
        assert placed, f"{name} 一处调用都没有"


def test_deleting_all_finished_data_is_also_a_two_step() -> None:
    """「删除全部已完成数据」删的是别处再也拿不回来的转录与笔记。"""
    code = _code(DIALOGS / "StorageDialog.tsx")
    confirms = _confirm_spans(code)
    match = re.search(r'runCleanup\.run\("finished"\)', code)
    assert match, "找不到「删除全部已完成」的调用"
    assert _inside(match.start(), confirms), "删除全部已完成数据只需要点一次"
    # 「清理已过期」是可预期、可重来的（它只删已经过期的），保持一步。
    assert re.search(r'runCleanup\.run\("expired"\)', code)
    # 删之前必须说清楚**留下什么**。这句话来自旧「数据与空间」弹窗
    # （已删除的 static/data-space.js 与 tests/test_storage_ui_contract.py），
    # 少了它，用户会以为连正在转的任务也一起没了。
    assert "进行中的任务会保留" in code


def test_every_destructive_confirm_carries_a_dwell_time() -> None:
    """行内二次确认的两次点击不能来自**同一个手势**。

    没有停留时间，一次 60–150ms 的双击就能把布防和确认一起做完。
    """
    for path in _sources():
        code = _code(path)
        confirms = _confirm_spans(code)
        if not confirms:
            continue
        blocks = re.findall(r"<ConfirmAction\b(.*?)/>", code, flags=re.S)
        assert blocks, f"{path.name} 里有 onConfirm 却找不到 <ConfirmAction>"
        for block in blocks:
            found = re.search(r"armDwellMs=\{(\d+)\}", block)
            assert found, f"{path.name} 的某个 ConfirmAction 没有停留时间"
            assert int(found.group(1)) >= 250, (
                f"{path.name} 的停留时间 {found.group(1)}ms 短于常见的双击间隔"
            )


def test_no_native_dialogs() -> None:
    """老页面的「吊销令牌」用的是 window.confirm。它阻塞主线程、样式不可控、
    移动端表现不一致，而且和页面的视觉体系完全脱节。"""
    for path in [*_sources(), BRIDGE, USE_UPLOAD]:
        code = _app_code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"
        assert not re.search(r"(?<![\w.])(confirm|alert|prompt)\(", code), (
            f"{path.name} 出现了裸的原生对话框调用"
        )


def test_no_bare_fetch_in_the_dialogs() -> None:
    """所有请求走 api/*.ts → api/client.ts 这一条路。"""
    for path in [*_sources(), BRIDGE]:
        code = _app_code(path)
        assert not re.search(r"(?<![\w.])fetch\(", code), f"{path.name} 绕过了契约层"
        assert "XMLHttpRequest" not in code, path.name


# ── 3. API Key：只写不回显 ──────────────────────────────────────────────


def test_the_personal_ai_storage_contract_is_byte_identical_to_the_old_page() -> None:
    """键名与 JSON 形状必须与老弹窗完全一致。

    不一致的后果是静默的：用户在旧页面填过的 key 在新页面「不存在」，
    于是所有 AI 功能悄悄退回站长共享额度，而界面上什么都不会说。基准值见
    文件抬头的 LEGACY_AI_KEY_PREFIX（来源 static/ai-settings.js，已删除）。
    """
    ai = _code(API_AI)
    assert f'const PERSONAL_KEY_PREFIX = "{LEGACY_AI_KEY_PREFIX}";' in ai
    # 三个字段名一个不能少、一个不能多。
    payload = ai[ai.index("const payload = {") :]
    payload = payload[: payload.index("};")]
    assert re.search(r"\bkey,", payload) and "base_url:" in payload and "model:" in payload


def test_the_new_pages_never_touch_the_legacy_global_key() -> None:
    """旧的全局键 `vt_ai_config`（没有冒号）由老页面负责迁移与清理。

    新页面去删它，会让还在用旧页面的用户当场丢配置。
    """
    for path in [API_AI, *_sources()]:
        code = _code(path)
        for match in re.finditer(r"vt_ai_config", code):
            tail = code[match.end() : match.end() + 1]
            assert tail == ":", (
                f"{path.name} 里出现了不带冒号的 vt_ai_config —— 那是老页面的全局键"
            )


def test_the_api_layer_exposes_no_plaintext_key_getter() -> None:
    """明文只允许以「可以直接交给 fetch 的请求头」的形态离开这个模块。"""
    ai = _code(API_AI)
    exported = re.findall(r"export (?:function|const) (\w+)", ai)
    assert exported, "api/ai.ts 一个导出都没有？"
    for name in exported:
        assert not re.search(r"key", name, flags=re.I) or name in {
            "savePersonalAIConfig",
            "clearPersonalAIConfig",
        }, f"api/ai.ts 导出了一个名字里带 key 的东西：{name}"
    # 读存储的那个函数必须是模块私有的。
    assert "function readStored(" in ai
    assert "export function readStored" not in ai
    # 对外的元信息里没有 key 这个字段。
    meta = ai[ai.index("export interface PersonalAIMeta") :]
    meta = meta[: meta.index("}")]
    assert "has_key" in meta, "PersonalAIMeta 没有说清楚「有没有密钥」"
    assert not re.search(r"(?<![\w])key\s*:", meta), "PersonalAIMeta 把明文带出来了"


def test_the_dialog_never_prefills_the_saved_key() -> None:
    """输入框里的值只可能是用户这一次现敲的。"""
    dialog = _code(DIALOGS / "AiSettingsDialog.tsx")
    assert _has(dialog, "readPersonalAIMeta")
    # 预填只取地址与模型，不取 key。
    prefill = dialog[dialog.index("const current = readPersonalAIMeta(user);") :]
    prefill = prefill[: prefill.index("setDraft(next);")]
    assert 'key: ""' in prefill, "打开弹窗时把已存的密钥填回输入框了"
    assert "current.key" not in prefill
    assert '占位' not in prefill
    assert "已保存密钥，留空表示不改" in dialog, "缺少「只写不回显」的占位说明"


def test_the_ai_dialog_cannot_be_dismissed_by_clicking_the_scrim() -> None:
    """在输入框里选中文字拖到框外松手，浏览器照样会派发 click 到遮罩上。

    老弹窗为此专门放弃了「点遮罩关闭」（static/ai-settings.js 的交互约定，已删除），
    这里必须保留同一个决定：一次正常的选字操作不该把整份还没保存的配置扔掉。
    """
    dialog = _code(DIALOGS / "AiSettingsDialog.tsx")
    assert "dismissible={false}" in dialog
    component = _code(FRONTEND / "components" / "Dialog.tsx")
    for handler in ("onPointerDownOutside", "onInteractOutside"):
        assert _has(component, handler), f"Dialog 不再拦 {handler}"
    # 拦下来还得真的**阻止**掉，不能只是接了个空回调。
    assert component.count("if (!dismissible) event.preventDefault();") == 2


def test_unsaved_changes_take_two_steps_to_discard() -> None:
    dialog = _code(DIALOGS / "AiSettingsDialog.tsx")
    assert "放弃修改" in dialog
    assert _has(dialog, "draftFingerprint"), "没有指纹就判断不出「有没有改过」"
    # 「脏」必须真的由指纹算出来，不能是一个恒假的占位。
    assert "const dirty = draftFingerprint(draft) !== snapshot.current;" in dialog
    # 关闭时：不脏就直接走，脏了且还没布防就只布防。
    close = dialog[dialog.index("const attemptClose = useCallback(") :]
    close = close[: close.index("}, [dirty, discardArmed, onOpenChange]);")]
    assert "if (!dirty || discardArmed) {" in close, "关闭没有按「脏 + 已布防」两个条件判定"
    assert "setDiscardArmed(true);" in close


def test_enter_submits_through_the_shared_ime_guard() -> None:
    """中文输入法组字期间按 Enter 是「确认候选词」，不是提交。"""
    dialog = _code(DIALOGS / "AiSettingsDialog.tsx")
    assert dialog.count("onSubmit={() => void save.run()}") >= 3, "三个字段都要能回车保存"
    field = _code(FRONTEND / "components" / "Field.tsx")
    assert _has(field, "useEnterSubmit")


def test_the_cleaning_helpers_live_in_a_pure_module_and_match_the_old_page() -> None:
    """normalizeBase / cleanKey 必须与老弹窗同解，否则同一份配置两边算出两个地址。"""
    state = _code(DIALOGS / "aiSettings.ts")
    assert _has(state, "export function cleanKey")
    assert _has(state, "export function normalizeBase")
    assert "/^bearer\\s+/i" in state, "没有剥 Bearer 前缀"
    assert "/\\/chat\\/completions$/i" in state, "没有剥误粘的 /chat/completions"
    assert '"/v1"' in state, "裸域名没有补 /v1"
    # 校验文案沿用老弹窗，一字不改（基准见 LEGACY_AI_VALIDATION_MESSAGES）。
    for message in LEGACY_AI_VALIDATION_MESSAGES:
        assert message in state, f"新弹窗改了校验文案：{message}"


def test_the_admin_is_sent_to_the_console_instead_of_a_useless_form() -> None:
    """站长没有个人配置，给他一个填不出效果的表单是骗人。"""
    dialog = _code(DIALOGS / "AiSettingsDialog.tsx")
    assert 'user?.role === "admin"' in dialog
    assert "/admin#shared-ai" in dialog


def test_the_test_button_talks_to_the_endpoint_that_exists() -> None:
    ai = _code(API_AI)
    assert '"/api/ai/test"' in ai
    server = SERVER_CONTENT.read_text(encoding="utf-8")
    assert '@router.post("/api/ai/test")' in server
    # 三个头名与服务端读的完全一致。
    app = (ROOT / "videotranscriber" / "web" / "application.py").read_text(encoding="utf-8")
    for header, lowered in (("X-AI-Key", "x-ai-key"), ("X-AI-Base-URL", "x-ai-base-url"), ("X-AI-Model", "x-ai-model")):
        assert f'"{header}"' in ai, f"契约层没有发 {header}"
        assert f'"{lowered}"' in app, f"服务端不读 {lowered}"


# ── 4. 导入令牌 ─────────────────────────────────────────────────────────


def test_the_token_never_reaches_a_toast_a_log_or_a_url() -> None:
    """令牌等同密码。toast 会被读屏念出来，也会进截图；console 会一路留到生产。"""
    for path in [*_sources(), BRIDGE, API_TOKEN]:
        code = _code(path)
        assert "console." not in code, f"{path.name} 出现了 console.*"
        # toast.xxx(...) 的实参里不许出现 token / revealed 这类变量。
        for match in re.finditer(r"toast\.\w+\(", code):
            start, end = _balanced(code, match.end() - 1, "(", ")")
            args = code[start : end + 1]
            assert not re.search(r"\btoken\b", args), f"{path.name} 把令牌塞进了 toast"
            assert not re.search(r"\brevealed\b", args), f"{path.name} 把令牌塞进了 toast"
        # 抛给用户看的错误同理。
        for match in re.finditer(r"new Error\(", code):
            start, end = _balanced(code, match.end() - 1, "(", ")")
            assert not re.search(r"\btoken\b", code[start : end + 1]), (
                f"{path.name} 把令牌塞进了错误信息"
            )


def test_the_token_is_never_written_to_browser_storage() -> None:
    for path in [*_sources(), BRIDGE, API_TOKEN]:
        code = _code(path)
        for forbidden in ("sessionStorage", "document.cookie", "indexedDB"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"
    # localStorage 只允许出现在 AI 配置那一处（api/ai.ts），弹窗层一处都没有。
    for path in _sources():
        assert "localStorage" not in _code(path), f"{path.name} 直接碰了 localStorage"


def test_the_reveal_box_only_appears_after_an_explicit_click() -> None:
    dialog = _code(DIALOGS / "ExtensionDialog.tsx")
    assert "const [revealed, setRevealed] = useState<string | null>(null);" in dialog
    assert "手动生成令牌" in dialog
    assert "令牌等同密码，请勿外发。" in _code(DIALOGS / "extensionState.ts")
    # 关闭弹窗就把明文丢掉，不让它跨越一次开关活下来。
    close_block = dialog[dialog.index("if (!open) {") :]
    close_block = close_block[: close_block.index("return;")]
    assert "setRevealed(null)" in close_block
    # 重新生成会让旧配对失效，这件事必须写在界面上。
    assert _has(dialog, "TOKEN_REGENERATE_NOTE")


def test_pairing_posts_to_an_explicit_origin_never_a_wildcard() -> None:
    bridge = _code(BRIDGE)
    assert '"VT_PAIR_EXTENSION"' in bridge
    match = re.search(r"window\.postMessage\(", bridge)
    assert match, "没有发出配对消息"
    start, end = _balanced(bridge, match.end() - 1, "(", ")")
    args = bridge[start : end + 1]
    assert "window.location.origin" in args, "targetOrigin 不是显式的本站源"
    assert '"*"' not in args, "把令牌广播给了任意来源"


# ── 5. 扩展消息通道 ─────────────────────────────────────────────────────


def test_the_message_listener_lives_on_the_page_not_in_the_dialog() -> None:
    """扩展在 document_idle 就发 VT_EXTENSION_PRESENT，那时弹窗还没挂载。

    监听写在弹窗里，用户打开时看到的永远是「未安装」，哪怕扩展就装着。
    """
    for path in _sources():
        assert 'addEventListener("message"' not in _code(path), (
            f"{path.name} 在弹窗里监听 message —— 那时消息早就发过了"
        )
    bridge = _code(BRIDGE)
    assert 'window.addEventListener("message", onMessage)' in bridge
    page = _code(WORKBENCH_PAGE)
    assert "const extension = useExtensionBridge();" in page, "页面层没有装这个 hook"
    # 必须是无条件调用（hook 规则之外，这里在意的是它从页面加载就活着）。
    assert not re.search(r"if\s*\([^)]*\)\s*\{[^}]*useExtensionBridge\(\)", page, flags=re.S)


def test_the_listener_checks_the_message_source() -> None:
    """这个 window 上还有别的 postMessage 通道，iframe 与其他窗口也能往这里发。

    不校验来源就等于让任何嵌入方伪造「已连接」。
    """
    bridge = _code(BRIDGE)
    body = bridge[bridge.index("const onMessage = (event: MessageEvent) => {") :]
    body = body[: body.index("window.addEventListener")]
    guard = "if (event.source !== window) return;"
    assert guard in body, "没有校验消息来源"
    # 守卫必须在**读 event.data 之前**。
    assert body.index(guard) < body.index("event.data"), "来源校验放在了读取数据之后"


def test_a_late_success_clears_the_timeout_warning() -> None:
    """2 秒的超时提示只是个猜测：扩展慢一点回来就该把它撤掉。

    否则页面同时显示「已连接」和「扩展没有回应」，用户不知道该信哪一个。
    """
    bridge = _code(BRIDGE)
    assert _has(bridge, "PAIR_TIMEOUT_MS")
    ok_branch = bridge[bridge.index("if (next.ok) {") :]
    ok_branch = ok_branch[: ok_branch.index("} else {")]
    assert "setWarning(null)" in ok_branch, "迟到的成功没有把超时警告清掉"
    # 超时回调必须先看有没有人回应过。
    assert "if (!answered.current) setWarning(NO_ANSWER_MESSAGE);" in bridge


def test_not_installed_does_not_burn_a_token() -> None:
    """扩展不在的时候点连接，不该白白作废用户已有的配对。"""
    bridge = _code(BRIDGE)
    block = bridge[bridge.index("if (!factsRef.current.present) {") :]
    block = block[: block.index("return;")]
    assert "issueImportToken" not in block, "没检测到扩展也去签发了新令牌（旧配对会失效）"
    assert "NOT_INSTALLED_MESSAGE" in block


def test_the_extension_reports_its_own_pairing_state() -> None:
    """「扩展配好了没」只有扩展自己知道，服务端有没有令牌推不出这件事。

    这条规则原先由旧首页的契约测试（`tests/test_home_ui_contract.py`）守着，
    旧页面删除后那份文件整体作废，规则本身没有作废：扩展侧用
    `VT_PAIR_STATUS` 向 background 问自己配没配好，background 只回一个布尔
    （`paired`），令牌**绝不**流回页面主世界；页面这一侧据此渲染状态。
    """
    pair = (ROOT / "extension" / "pair.js").read_text(encoding="utf-8")
    background = (ROOT / "extension" / "background.js").read_text(encoding="utf-8")
    assert "VT_PAIR_STATUS" in pair and "VT_PAIR_STATUS" in background
    assert "paired:" in background, "background 不再回报配对状态"
    assert "importToken" not in pair, "令牌流回了页面主世界"

    # 新工作台消费的正是扩展自报的那个布尔，而不是「服务端有没有令牌」。
    state = _code(DIALOGS / "extensionState.ts")
    present = state[state.index('if (type === "VT_EXTENSION_PRESENT")') :]
    present = present[: present.index("if (type === \"VT_PAIR_RESULT\")")]
    assert "paired?: unknown" in present, "没有读扩展自报的 paired"
    assert "export function extensionState" in state


# ── 6. 录音 ─────────────────────────────────────────────────────────────


def test_the_recording_limit_comes_from_the_shared_constant() -> None:
    """前端另写一个 3600 = 埋一个「后端改了、用户录完才被拒绝」的雷。"""
    state = _code(DIALOGS / "recordState.ts")
    assert "MAX_MEDIA_SECONDS" in state
    assert "export const MAX_RECORDING_SECONDS = MAX_MEDIA_SECONDS;" in state
    assert not re.search(r"\b3600\b", state), "录音模块里又写死了一个 3600"
    tasks = _code(API_TASKS)
    assert "export const MAX_MEDIA_SECONDS = 3600;" in tasks
    dialog = _code(DIALOGS / "RecordDialog.tsx")
    assert _has(dialog, "reachedRecordingLimit"), "到点了不会自动停"


def test_the_microphone_is_released_on_unmount_and_on_close() -> None:
    """老代码只在 recorder.onstop 里关轨：切走页面时指示灯一直亮着。"""
    dialog = _code(DIALOGS / "RecordDialog.tsx")
    teardown = dialog[dialog.index("const teardown = useCallback(") :]
    teardown = teardown[: teardown.index("}, []);")]
    assert "recorder.stop()" in teardown
    assert "getTracks().forEach((track) => track.stop())" in teardown
    # 卸载路径。
    unmount = dialog[dialog.index("useEffect(() => {\n    return () => {") :]
    unmount = unmount[: unmount.index("}, [teardown]);")]
    assert "discarding.current = true" in unmount, "卸载时没有标记丢弃，会上传一段没人要的录音"
    assert "teardown()" in unmount


def test_closing_mid_recording_takes_two_steps() -> None:
    """录音是不可重来的现场输入，一次误触把它扔掉没有任何补救办法。"""
    dialog = _code(DIALOGS / "RecordDialog.tsx")
    assert _has(dialog, "discardArmed")
    assert "dismissible={!recording}" in dialog, "录音进行中还能点遮罩关掉"
    # 布防必须真的由「已经布防过」这个条件放行，不能是一个恒真的占位。
    close = dialog[dialog.index("const attemptClose = useCallback(") :]
    close = close[: close.index("}, [recording, discardArmed, stop, onOpenChange, toast]);")]
    assert "if (discardArmed) {" in close and "setDiscardArmed(true);" in close


def test_the_arm_flag_does_not_survive_a_close() -> None:
    """弹窗由页面常驻挂载（只有 open 在切），所以 state 会跨越一次开关活下来。

    `discardArmed` 留着最危险：布防过一次（点了「关闭」）、接着点「停止并上传」
    正常收尾，下次再录时**第一次**点关闭就直接丢弃这段录音，而界面上没有任何
    东西提示它已经布防。录音不可重来，这一下没有补救。
    """
    dialog = _code(DIALOGS / "RecordDialog.tsx")
    block = dialog[dialog.index("useEffect(() => {\n    if (open) return;") :]
    block = block[: block.index("}, [open]);")]
    for reset in ("setDiscardArmed(false);", "setError(null);", "setSeconds(0);"):
        assert reset in block, f"关闭时没有清掉 {reset}"


def test_a_stale_import_error_does_not_survive_a_close() -> None:
    """同样的常驻挂载问题：上一次那条红色 detail 会在重新打开时还挂在那里，
    让人以为这一次也失败了。草稿要留（重开还能接着改），报错不留。"""
    dialog = _code(DIALOGS / "PasteSubtitlesDialog.tsx")
    block = dialog[dialog.index("useEffect(() => {") :]
    block = block[: block.index("}, [open]);")]
    assert "if (open) setError(null);" in block


def test_recording_reuses_the_composer_upload_path() -> None:
    """录完的音频就是一个 File，与用户从磁盘选的没有区别：
    同样要过 4 GiB 上限、容量三闸、进度与取消。"""
    hook = _code(USE_UPLOAD)
    assert _has(hook, "MAX_UPLOAD_BYTES") and "intakeBlockReason" not in hook
    assert _has(hook, "UploadCancelled")
    # 容量预检必须真的**挡下来**，不能只是接口上留了个参数。
    start = _code(USE_UPLOAD)
    body = start[start.index("const startUpload = useCallback(") :]
    # 切到这个 useCallback 的依赖数组为止。别按 `[toast],` 这一个字面量切——
    # hook 多用一个依赖（乐观插入要 client）那一行就变了，测试会以
    # ValueError 而不是断言失败的形式炸掉，读的人第一眼看不出是哪条约束破了。
    body = body[: re.search(r"\n\s*\[[\w\s,]*\],\n", body).start()]
    assert "const reason = latest.current.capacityReason;" in body
    # 早退现在走 give()：它顺手把互斥闸放开再返回 false。闸在任何 await 之前
    # 就合上了（时长预检要 await），所以每一条早退路径都必须放开它，否则这个
    # hook 会在第一次被容量挡下之后永久卡死——屏幕上没有任何报错，只是从此
    # 点「选择文件」再也不上传。
    assert re.search(r"if \(reason\) \{[^}]*return (?:give\(\)|false);", body, flags=re.S), (
        "容量满了却仍然发出上传"
    )
    assert re.search(
        r"const give = \(\): false => \{[^}]*inFlight\.current = false;[^}]*return false;",
        body,
        flags=re.S,
    ), "早退没有放开互斥闸"
    assert "if (file.size > MAX_UPLOAD_BYTES)" in body, "没有大小预检"
    for path in (COMPOSER, DIALOGS / "RecordDialog.tsx"):
        code = _code(path)
        assert _has(code, "useUpload"), f"{path.name} 没有走共用的上传 hook"
        assert "uploadFile(" not in code, f"{path.name} 自己又写了一份上传"


def test_recordings_are_plain_uploads_not_a_new_source_type() -> None:
    """服务端的 /api/tasks/upload 一律记成 source_type=upload。

    前端为录音单独造一个 REC 角标，就会出现「界面说 REC、数据库说 upload」
    的两套事实。
    """
    dialog = _code(DIALOGS / "RecordDialog.tsx")
    assert '"recording"' not in dialog, "录音弹窗自己造了一个来源类型"
    assert "REC" not in dialog


# ── 7. 字幕导入 ─────────────────────────────────────────────────────────


def test_srt_and_vtt_go_through_segments_not_text() -> None:
    """后端的 parse_transcript_text **不支持** SRT / VTT。

    走 text 那条分支的话，用户粘一个 .srt 进去只会拿到「没找到时间戳」——
    而屏幕上明明全是时间戳。
    """
    server = SERVER_IMPORT.read_text(encoding="utf-8")
    assert "-->" not in server, "服务端已经会解析 cue 了？那这一层就该重新评估"
    dialog = _code(DIALOGS / "PasteSubtitlesDialog.tsx")
    assert "parse.segments.length > 0 ? { segments: parse.segments } : { text }" in dialog
    parser = _code(DIALOGS / "subtitles.ts")
    assert "-->" in parser and "WEBVTT" in parser


def test_the_import_payload_stays_inside_the_forbidden_extra_schema() -> None:
    """schema 是 extra="forbid"，多送一个字段就是 422。"""
    schemas = SERVER_SCHEMAS.read_text(encoding="utf-8")
    block = schemas[schemas.index("class TranscriptImportInput") :]
    block = block[: block.index("\n\n\nclass ")]
    assert 'extra="forbid"' in block
    allowed = set(re.findall(r"^    (\w+):", block, flags=re.M))
    assert allowed == {"url", "title", "text", "segments", "language"}, allowed

    tasks = _code(API_TASKS)
    body = tasks[tasks.index("export function importTranscript") :]
    body = body[: body.index("\n}")]
    sent = set(re.findall(r'body\["(\w+)"\]', body)) | set(re.findall(r"\{ (language): ", body))
    assert sent <= allowed, f"往一个 forbid 的 schema 上多送了字段：{sent - allowed}"
    # 整个表单直接 spread 出去是最容易踩的写法，必须没有。
    assert "...input" not in body


def test_the_duplicate_branch_is_a_success_not_an_error() -> None:
    """重复导入走的是 200 + duplicate:true。当成错误处理就会弹一条红条，
    而用户其实什么都没做错，原任务也还在。"""
    server = SERVER_INTAKE.read_text(encoding="utf-8")
    assert '"duplicate": True' in server and "response.status_code = 200" in server
    dialog = _code(DIALOGS / "PasteSubtitlesDialog.tsx")
    assert "if (result.duplicate)" in dialog
    branch = dialog[dialog.index("if (result.duplicate)") :][:900]
    # 「不是错误」现在由 variant 表达：这条通知带着一颗「打开原任务」的动作按钮，
    # 走的是 toast.show 而不是 toast.info 那个只有标题+描述的简写。
    assert '"info"' in branch or "toast.info(" in branch, "重复导入不该走 error 通道"
    assert "toast.error(" not in branch
    assert "/tasks/${encodeURIComponent(result.id)}" in dialog, "没有给通往原任务的路"


def test_the_segment_shape_matches_what_the_server_normalises() -> None:
    server = SERVER_IMPORT.read_text(encoding="utf-8")
    block = server[server.index("def normalize_segments") :]
    for field in ("start", "end", "text"):
        assert f'"{field}"' in block or f'get("{field}")' in block
    parser = _code(DIALOGS / "subtitles.ts")
    shape = parser[parser.index("export interface SubtitleSegment") :]
    shape = shape[: shape.index("}")]
    assert set(re.findall(r"(\w+):", shape)) == {"start", "end", "text"}


def test_the_dialog_offers_the_extension_as_the_better_path() -> None:
    dialog = _code(DIALOGS / "PasteSubtitlesDialog.tsx")
    assert _has(dialog, "onOpenExtension")
    page = _code(WORKBENCH_PAGE)
    assert 'onOpenExtension={() => setDialog("extension")}' in page


def test_every_import_field_can_submit_with_the_keyboard() -> None:
    """真实浏览器验证抓到的：三栏都没有接 onSubmit，在链接栏按回车什么也不发生。

    粘完字幕最自然的收尾动作就是按回车。Field 已经把 IME 组字保护和
    「多行要 Cmd/Ctrl+Enter」都封在 useEnterSubmit 里了，不接 onSubmit
    等于把这套现成的行为整个丢掉，而 AI 设置那三栏是接了的——同一套控件
    在两个弹窗里表现不一致，比两个都不支持更糟。
    """
    dialog = _code(DIALOGS / "PasteSubtitlesDialog.tsx")
    assert dialog.count("onSubmit={() => void submit.run()}") >= 3, (
        "链接 / 标题 / 字幕三栏都要能回车提交"
    )
    # 多行栏必须还是 multiline：useEnterSubmit 靠它把裸 Enter 留给换行。
    body = dialog[dialog.index('label="字幕文字记录"') :]
    body = body[: body.index("/>")]
    assert "multiline" in body and "onSubmit={() => void submit.run()}" in body


# ── 8. 数据与空间 ───────────────────────────────────────────────────────


def test_the_storage_contract_matches_the_server() -> None:
    api = _code(API_STORAGE)
    for fragment in ('"/api/storage"', '"/api/storage/cleanup"', 'method: "PATCH"', 'method: "POST"'):
        assert fragment in api, f"契约层缺少 {fragment}"
    server = SERVER_CORE.read_text(encoding="utf-8")
    for route in (
        '@router.get("/api/storage")',
        '@router.patch("/api/storage")',
        '@router.post("/api/storage/cleanup")',
    ):
        assert route in server, f"服务端没有 {route}"
    # 摘要字段一个不少，缺一个就在界面上显示 undefined。
    summary = api[api.index("export interface StorageSummary") :]
    summary = summary[: summary.index("}")]
    for field in (
        "retention_days",
        "task_count",
        "active_count",
        "finished_count",
        "expired_count",
        "file_bytes",
        "data_bytes",
        "total_bytes",
        "next_expiry_at",
    ):
        assert field in summary, f"摘要少了 {field}"


def test_cleanup_buttons_are_disabled_by_the_summary_not_by_busy() -> None:
    """老代码把「正在请求」和「没有可清理的数据」揉进同一个 disabled 赋值：
    摘要还没到时按钮是可点的（点下去清 0 个），异常绕过 finally 就永久卡死。"""
    state = _code(DIALOGS / "storageState.ts")
    assert "cleanupExpiredDisabled: summary.expired_count === 0" in state
    assert "cleanupFinishedDisabled: summary.finished_count === 0" in state
    dialog = _code(DIALOGS / "StorageDialog.tsx")
    assert "disabled={view.cleanupExpiredDisabled}" in dialog
    assert "disabled={view.cleanupFinishedDisabled}" in dialog
    # 飞行中由按钮自己的 loading 表达，两者互不冒充；而且要认得出是**哪一次**清理
    # 在飞：共用一个 pending 的话，点「删除全部已完成数据」时另一颗按钮也会写着
    # 「清理中…」，看起来像是自己被点了。
    assert 'loading={cleaning === "expired"}' in dialog
    assert "loading={runCleanup.pending}" not in dialog, "两颗清理按钮共用了同一个 pending"
    # 闸必须在 finally 里落下，否则一次失败就把按钮永久停在「清理中…」。
    assert re.search(r"\}\s*finally\s*\{\s*setCleaning\(null\);", dialog), (
        "setCleaning(null) 不在 finally 里"
    )


def test_a_failed_retention_change_rolls_back_to_the_last_summary() -> None:
    """单选是「改了立刻生效」，失败必须回滚 —— 否则界面停在用户选的那一档，
    而服务器上还是旧值。"""
    dialog = _code(DIALOGS / "StorageDialog.tsx")
    block = dialog[dialog.index("const retention = useAsyncAction(") :]
    block = block[: block.index("{ silent: true },")]
    assert "const previous = summary;" in block
    assert "if (previous) setSummary(previous);" in block


def test_the_estimate_wording_survives() -> None:
    """data_bytes 是服务端按字段字节数累加出来的**估算**。
    把它说成实际占用是在骗人。"""
    dialog = _code(DIALOGS / "StorageDialog.tsx")
    assert "转录与笔记（估算）" in dialog
    assert "媒体与导出文件" in dialog


def test_only_the_two_retention_values_the_server_accepts_are_offered() -> None:
    state = _code(DIALOGS / "storageState.ts")
    assert "export const RETENTION_CHOICES = [7, 14] as const;" in state
    storage = (ROOT / "videotranscriber" / "infrastructure" / "storage.py").read_text(encoding="utf-8")
    assert "保存期限只能是 7 天或 14 天" in storage


def test_cleanup_invalidates_the_task_list() -> None:
    """清理之后任务列表和容量水位都变了。"""
    dialog = _code(DIALOGS / "StorageDialog.tsx")
    assert "invalidateWorkbench(client)" in dialog


# ── 9. 视觉语言 ─────────────────────────────────────────────────────────


def test_font_sizes_come_only_from_the_token_scale() -> None:
    css = _css()
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "dialogs.module.css 里一个 font-size 都没有，先确认文件是不是空了"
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


def test_no_hit_area_drops_below_the_24px_floor() -> None:
    """WCAG 2.5.8 的下限。"""
    css = _css()
    sizes = re.findall(r"min-(?:height|width):\s*(\d+)px", css)
    assert sizes, "一条命中区尺寸都没写"
    for value in sizes:
        assert int(value) >= 16, f"命中区 {value}px 过小"
    # 真正可点的那几个类必须 ≥24。
    for name in (".eye", ".linkButton", ".summary", ".choice"):
        block = re.search(rf"\{re.escape(name)}\s*\{{([^}}]*)\}}".replace("\\{re", "{re"), css)
        block = re.search(re.escape(name) + r"\s*\{([^}]*)\}", css)
        assert block, f"找不到 {name}"
        found = re.search(r"min-height:\s*(\d+)px", block.group(1))
        assert found and int(found.group(1)) >= 24, f"{name} 的命中区低于 24px"


def test_touch_pointers_get_a_44px_hit_area() -> None:
    css = DIALOG_CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in css
    coarse = css[css.index("@media (pointer: coarse)") :]
    for selector in (".eye", ".linkButton", ".summary", ".bookmarklet"):
        assert selector in coarse, f"触屏下没有把 {selector} 抬到 44px"
    for prop, value in re.findall(r"(min-height|min-width|width|height):\s*(\d+)px", coarse):
        assert int(value) >= 44, f"触屏分支里的 {prop}: {value}px 低于 44px"


def test_narrow_screen_rules_are_viewport_media_queries_not_containers() -> None:
    # 用去掉注释的版本：说明文字里会原样写出 @container（讲清楚为什么不用它）。
    css = _css()
    assert "@container" not in css, "弹窗不许用容器查询"
    assert "container-type" not in css and "container-name" not in css
    widths = re.findall(r"@media\s*\(max-width:\s*(\d+)px\)", css)
    assert widths, "一条窄屏断点都没有"
    assert any(int(value) <= 520 for value in widths), "最窄的那一档断点缺失（手机竖屏）"


def test_nothing_scrolls_sideways() -> None:
    css = _css()
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        assert not re.search(r"overflow-x:\s*(auto|scroll)", body), (
            f"{selector.strip()} 用横向滚动来兜内容，窄屏应当折行"
        )


def test_nothing_depends_on_hover_to_become_visible() -> None:
    css = _css()
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        assert not re.search(r"opacity:\s*0\s*;", body), f"{selector.strip()} 靠 hover 显形"


def test_colored_fills_wear_the_ink_that_survives_dark_mode() -> None:
    """暗色下 --line-default 是奶油，压在黄 / 薄荷 / 灰上只有 1.19–2.38:1。"""
    css = _css()
    for name in (".statePaired", ".statePresent", ".stateAbsent", ".choiceOn", ".orbLive"):
        block = re.search(re.escape(name) + r"\s*\{([^}]*)\}", css)
        assert block, f"找不到 {name}"
        body = block.group(1)
        assert "background:" in body, f"{name} 没有铺填充"
        assert "var(--text-on-accent)" in body, f"{name} 的描边/文字没有用墨"


def test_press_offsets_are_declared_so_reduced_motion_can_cancel_them() -> None:
    """global.css 靠 data-press="lift" 在降低动效下取消位移。"""
    css = _css()
    assert re.search(r"transform: translate\(", css), "本页控件都不做按压位移？"
    code = "\n".join(_code(path) for path in _sources())
    assert code.count('data-press="lift"') >= 2, "会位移的控件必须自报 data-press"


def test_the_recording_indicator_is_marked_essential() -> None:
    """录音时那圈呼吸是「正在录音」唯一的持续反馈，降低动效下要留着。"""
    dialog = _code(DIALOGS / "RecordDialog.tsx")
    assert 'data-motion={recording ? "essential" : undefined}' in dialog
    global_css = GLOBAL_CSS.read_text(encoding="utf-8")
    assert '[data-motion="essential"]' in global_css


# ── 10. 切主题不闪 ──────────────────────────────────────────────────────


def test_theme_switching_suppresses_every_transition() -> None:
    """全站的 transition 列表都只列一部分属性（`background-color, transform` 这类），
    于是手动切主题时 color 瞬间翻面、background-color 还在过渡里往对面爬 ——
    实测切换后 +2ms 前景与背景**同色**（对比度 1.01），字消失了两百毫秒。
    """
    css = GLOBAL_CSS.read_text(encoding="utf-8")
    rule = re.search(
        r"\[data-theme-switching\] \*,\s*"
        r"\[data-theme-switching\] \*::before,\s*"
        r"\[data-theme-switching\] \*::after \{([^}]*)\}",
        css,
    )
    assert rule, "global.css 里没有那条切主题时的过渡抑制规则"
    assert "transition: none !important;" in rule.group(1)

    theme = _code(THEME)
    assert 'export const THEME_SWITCHING_ATTR = "data-theme-switching";' in theme
    # 标记必须在写 data-theme **之前**打上，否则第一帧已经开始过渡了。
    apply_block = theme[theme.index("export function applyThemePreference") :]
    assert apply_block.index("suppressTransitions()") < apply_block.index("removeAttribute"), (
        "抑制标记打晚了：data-theme 已经先变了"
    )
    # 两帧之后摘掉：一帧让新颜色带着「禁止过渡」画出来，再一帧确认已提交。
    suppress = theme[theme.index("function suppressTransitions") :]
    suppress = suppress[: suppress.index("\n}")]
    assert suppress.count("requestAnimationFrame") == 2, "摘掉标记的时机不是两帧"
    assert "removeAttribute(THEME_SWITCHING_ATTR)" in suppress


def test_every_theme_write_goes_through_the_shared_helper() -> None:
    """直接写 data-theme 的地方会绕过抑制标记，闪烁就在那一处复活。"""
    for path in sorted(FRONTEND.rglob("*.ts*")):
        code = _code(path)
        for match in re.finditer(r'setAttribute\(\s*"data-theme"', code):
            assert path == THEME, f"{path.name} 绕过 applyThemePreference 直接写了 data-theme"
            del match


# ── 11. 共享外壳：命中区与焦点还原 ──────────────────────────────────────
#
# 这两条都是「所有弹窗共用一份外壳，改坏一处等于同时改坏五个弹窗 +
# SearchDialog + 详情页弹窗」的那种回归，与前面各弹窗自己的契约分开放。


def test_the_shared_close_button_gets_a_44px_hit_area_on_touch_without_growing_visually() -> None:
    """`.close` 在 Dialog.module.css 里只定义一份，五个低频弹窗、
    workbench/SearchDialog 与详情页里的弹窗全部共用。真实浏览器验证抓到的：
    375 触屏下它是唯一没达到 44×44 命中区的可点元素。

    这里不能像 Toast 的 `.close` 那样直接把 width/height 改成 44——那颗
    关闭键周围没有贴邻内容，这颗的左边紧挨着标题、下边紧挨着正文，
    真把盒子撑大会在桌面同款尺寸的弹窗里往标题挤。必须用 ::before 在
    视觉盒外面单独撑一个命中盒，视觉尺寸不变。
    """
    css = re.sub(r"/\*.*?\*/", "", DIALOG_COMPONENT_CSS.read_text(encoding="utf-8"), flags=re.S)
    close_block = re.search(r"(?<!:)\.close\s*\{([^}]*)\}", css)
    assert close_block, "找不到 .close 的规则体"
    body = close_block.group(1)
    width = re.search(r"width:\s*(\d+)px", body)
    height = re.search(r"height:\s*(\d+)px", body)
    assert width and height, ".close 没有写死的 width/height，视觉尺寸从何而来？"
    visual = int(width.group(1))
    assert visual == int(height.group(1)) == 32, "视觉尺寸变了——这颗关闭键的桌面样式也在这个块里"
    assert "position: relative;" in body, ".close 必须是 ::before 的定位上下文，否则命中盒会撑到别处"

    assert "@media (pointer: coarse)" in css
    coarse = css[css.index("@media (pointer: coarse)") :]
    assert ".close::before" in coarse, "触屏分支里没有用 ::before 扩大 .close 的命中盒"
    assert re.search(r"(?<!:)\.close\s*\{[^}]*width:\s*44px", coarse) is None, (
        "触屏分支不该真的把 .close 本体改成 44px——那是视觉尺寸变化，不是命中区"
    )
    before_block = re.search(r"\.close::before\s*\{([^}]*)\}", coarse)
    assert before_block, "找不到 .close::before 的规则体"
    inset = re.search(r"inset:\s*(-?\d+)px", before_block.group(1))
    assert inset, ".close::before 没有用 inset 撑开命中盒"
    outward = -int(inset.group(1))
    assert outward > 0, "inset 必须是负值才会把命中盒向外撑"

    # 陷阱：inset 不是相对视觉盒（border-box）算的，是相对 .close 的 padding
    # 边算的。.close 有 border: var(--line-width) solid transparent +
    # 全局 box-sizing: border-box，所以 padding-box 只有
    # visual - 2*border 而不是 32px。之前这里按
    # `visual + 2*outward >= 44` 算，inset: -6px 时得到「看着够」的
    # 32+6+6=44，但真实浏览器命中盒是 28+6+6=40——差了整整 4px，
    # 触屏用户点不中。这里从 tokens.css 读回 --line-width 的实际值，
    # 按 padding-box 钉死数值，而不是重复同一个会算错的公式。
    assert "border: var(--line-width) solid transparent;" in body, (
        ".close 的 border 不再是 var(--line-width)——下面按 padding-box 算命中盒的前提变了，"
        "要重新核对这条断言，不能直接删掉"
    )
    line_width = re.search(r"--line-width:\s*(\d+)px", TOKENS_CSS.read_text(encoding="utf-8"))
    assert line_width, "tokens.css 里找不到 --line-width，算不出 .close 的 padding-box"
    border_width = int(line_width.group(1))
    padding_box = visual - 2 * border_width
    hit_box = padding_box + 2 * outward
    assert hit_box >= 44, (
        f"命中盒只有 {hit_box}px，够不到 44×44"
        f"（padding-box {padding_box}px = 视觉 {visual}px - 2*border {border_width}px，"
        f"两侧各外扩 {outward}px）"
    )
    assert outward == 8, (
        f".close::before 的 inset 应该是 -8px（padding-box 28 + 8 + 8 = 44），"
        f"读到的是 -{outward}px——如果又被改回 -6px，会退回踩过的坑（28+6+6=40，够不到 44）"
    )


def test_closing_a_dialog_opened_from_the_avatar_menu_returns_focus_to_its_trigger() -> None:
    """五个低频弹窗都是从顶栏头像菜单的 menuitem 打开的，但那颗 menuitem
    在菜单收起时已经卸载——Radix 在一个不存在的节点上没法还原焦点，
    Esc 关掉弹窗后 document.activeElement 会掉回 <body>。

    WorkbenchPage 已经为 SearchDialog（⌘K 唤起、同样没有触发元素可还原）
    写过同一个解法：`requestAnimationFrame` 里把焦点交还给触发按钮。
    这里把它推广到 closeDialog，还给的是头像菜单自己的触发器——
    五个弹窗共用同一个菜单入口，所以只需要一个 ref，不需要分别记录
    「哪个 menuitem 开的哪个弹窗」。
    """
    page = _code(WORKBENCH_PAGE)
    assert "const avatarTriggerRef = useRef<HTMLButtonElement | null>(null);" in page, (
        "页面层没有为头像触发按钮建 ref"
    )

    close = page[page.index("const closeDialog = useCallback((open: boolean) => {") :]
    close = close[: close.index("}, []);")]
    assert "if (open) return;" in close, "closeDialog 没有先把「正在打开」的那次回调短路掉"
    assert "setDialog(null);" in close
    assert "requestAnimationFrame(() => avatarTriggerRef.current?.focus());" in close, (
        "关闭弹窗之后没有把焦点交还给头像触发按钮"
    )

    assert "avatarTriggerRef={avatarTriggerRef}" in page, "TopBar 没有接到这个 ref"

    topbar = _code(TOPBAR)
    assert "avatarTriggerRef?: RefObject<HTMLButtonElement | null> | undefined;" in topbar, (
        "TopBar 没有声明这个 prop"
    )
    trigger_block = topbar[topbar.index("trigger={") :]
    trigger_block = trigger_block[: trigger_block.index("</button>")]
    assert "ref={avatarTriggerRef}" in trigger_block, "头像菜单的触发按钮没有挂上这个 ref"


# ── 12. 产物与外部边界 ──────────────────────────────────────────────────


def test_the_workbench_build_output_is_committed() -> None:
    html = (BUILD_DIR / "workbench.html").read_text(encoding="utf-8")
    assert '<div id="root"></div>' in html
    entry = re.search(r'src="/static/app/(assets/workbench-[^"]+\.js)"', html)
    assert entry, "workbench.html 没有引用自己的入口 chunk"
    assert (BUILD_DIR / entry.group(1)).is_file(), "入口 chunk 没有入库，服务器上会 404"



def test_the_extension_is_untouched() -> None:
    """这一批只动网页侧。扩展要不要改是另一件事，需要单独评审。"""
    changed = subprocess.run(
        ["git", "diff", "--stat", "HEAD", "--", "extension"],
        cwd=ROOT, capture_output=True, text=True, check=True,
    ).stdout.strip()
    assert changed == "", f"扩展被改了：\n{changed}"


def test_the_dialogs_added_no_server_endpoint_of_their_own() -> None:
    """五个弹窗全部建立在**已有**接口上，没有为自己加一条路由或一个 schema。

    范围只圈 `videotranscriber/api`（路由与请求模型就长在这里），不再圈整个
    `videotranscriber/`：页面路由归属于 `web/`，而那一层会随着新壳接管正式地址
    正常变动——用整棵树当判据，等于让弹窗的契约去否决别的批次的正当改动。
    """
    changed = subprocess.run(
        ["git", "diff", "--stat", "HEAD", "--", "videotranscriber/api"],
        cwd=ROOT, capture_output=True, text=True, check=True,
    ).stdout.strip()
    assert changed == "", f"弹窗给自己加了服务端接口：\n{changed}"


# ── 13. 外壳与基础设施 ──────────────────────────────────────────────────
# 下面这一组守的都是「看不见、也不会报错」的东西:少一条 CSS 规则、
# 少一个 meta 属性,页面照样渲染、测试照样绿,只有触屏用户点不中、
# 软键盘一弹就把按钮吃掉。它们不属于任何一个弹窗,但每个弹窗都吃它们的亏,
# 所以钉在这一份契约里。

TOAST_TSX = FRONTEND / "components" / "Toast.tsx"
TOAST_CSS = FRONTEND / "components" / "Toast.module.css"
WORKBENCH_CSS = FRONTEND / "workbench" / "workbench.module.css"
ADMIN_CSS = FRONTEND / "admin" / "admin.module.css"
SEARCH_DIALOG = FRONTEND / "workbench" / "SearchDialog.tsx"
HTML_ENTRIES = ("workbench.html", "detail.html", "login.html", "admin.html")

# 触控目标下限。来源不是"设计偏好"而是 WCAG 2.5.5 与两家平台的人机指南
# (iOS 44pt / Android 48dp),站内 Button、DropdownMenu、Toast 关闭键的
# pointer:coarse 分支已经全部按这个数抬过。
TOUCH_MIN_PX = 44


def _bare_css(path: Path) -> str:
    return re.sub(r"/\*.*?\*/", "", path.read_text(encoding="utf-8"), flags=re.S)


def _block(css: str, opener: str) -> str:
    """取出 `opener` 后面那一对花括号里的内容(允许嵌套)。"""
    index = css.index(opener)
    start = css.index("{", index + len(opener) - 1)
    depth = 0
    for cursor in range(start, len(css)):
        if css[cursor] == "{":
            depth += 1
        elif css[cursor] == "}":
            depth -= 1
            if depth == 0:
                return css[start + 1 : cursor]
    raise AssertionError(f"{opener} 的花括号没有配对")


def _duration_ms(value: str) -> float:
    match = re.fullmatch(r"\s*([\d.]+)(ms|s)\s*", value)
    assert match, f"读不出时长:{value!r}"
    return float(match.group(1)) * (1 if match.group(2) == "ms" else 1000)


def test_toast_can_carry_one_action() -> None:
    """结果通知必须能挂一颗动作按钮,并且点完自己关掉。

    这是别的批次要用的位子:提交成功→「打开任务」、删除→「撤销」、
    重复提交→「打开原任务」、站长批准→「撤销」。没有这颗按钮,
    「撤销」就只能退化成"再操作一次把它改回来",而删除根本没有回头路。
    """
    code = _code(TOAST_TSX)
    assert "export interface ToastAction" in code, "没有把动作的形状导出去,别的批次没法标注类型"
    assert re.search(r"\blabel:\s*string", code), "ToastAction 少了 label"
    assert re.search(r"\bonClick:\s*\(\)\s*=>\s*void", code), "ToastAction 少了 onClick"
    assert re.search(r"action\?:\s*ToastAction", code), "ToastOptions 上没有可选的 action"

    # 渲染分支:有 action 才画按钮。
    assert "record.action ?" in code, "Toast 没有按 action 分支渲染"
    assert "className={styles.action}" in code, "动作按钮没有挂自己的样式类"
    # 点完必须关掉这条,否则用户会怀疑「刚才那下点上没有」。
    assert re.search(r"record\.action\?\.onClick\(\);\s*onDismiss\(record\.id\);", code), (
        "动作点完之后没有关闭这条通知"
    )
    # 计时器在 hover / 聚焦时要暂停,不然「撤销」会在读的过程中消失。
    assert "onPointerMove={() => setPaused(true)}" in code
    assert "onFocusCapture={() => setPaused(true)}" in code


def test_the_toast_action_is_thumb_sized_on_touch() -> None:
    coarse = _block(_bare_css(TOAST_CSS), "@media (pointer: coarse)")
    action = _block(coarse, ".action")
    height = re.search(r"min-height:\s*(\d+)px", action)
    assert height and int(height.group(1)) >= TOUCH_MIN_PX, (
        f"触屏下动作按钮没有抬到 {TOUCH_MIN_PX}px:{action!r}"
    )


def test_the_toast_stays_out_of_the_thumb_zone_on_touch() -> None:
    """375×812 上 toast 原本压在最底下那一排时间戳按钮(y 724–796)上。

    它固定在右下角(见 Toast.module.css 抬头,右上角归顶栏,不许改回去),
    所以只能整体抬高:88px ≈ 一条 44px 触控行加一格间距。
    """
    coarse = _block(_bare_css(TOAST_CSS), "@media (pointer: coarse)")
    bottom = re.search(r"\.viewport\s*\{[^}]*?bottom:\s*(\d+)px", coarse, flags=re.S)
    assert bottom, "触屏分支里没有抬高 toast 的落点"
    assert int(bottom.group(1)) >= 2 * TOUCH_MIN_PX - 8, (
        f"抬得不够,还会压住最底下那一排控件:{bottom.group(1)}px"
    )


def test_tap_highlight_is_killed_site_wide() -> None:
    """点按高亮归全局,不再由各组件各写一条。

    它是系统色的半透明蓝方块,既不认这套语言的黄焦点环也不认圆角。
    只在 Button 上关掉是不够的:tab、菜单项、<summary>、任务行里的链接、
    表单控件全都会闪,而这些恰恰是触屏上点得最多的东西。
    """
    css = _bare_css(GLOBAL_CSS)
    match = re.search(r"([^{}]*?)\{[^{}]*-webkit-tap-highlight-color:\s*transparent", css, flags=re.S)
    assert match, "global.css 里没有全局的点按高亮规则"
    selectors = {part.strip() for part in match.group(1).split(",")}
    for required in (
        "a", "button", '[role="button"]', '[role="tab"]', '[role="menuitem"]',
        "input", "textarea", "select", "summary", "label",
    ):
        assert required in selectors, f"全局点按高亮漏了 {required}"


def test_full_height_layouts_have_a_dvh_fallback() -> None:
    """100vh 在移动端是个**不变的最大值**:地址栏和软键盘都吃不掉它。

    双写(vh 在前、dvh 在后)而不是 @supports:不认 dvh 的浏览器丢掉第二行,
    认的用第二行,少一层嵌套。
    """
    for path, prop in (
        (GLOBAL_CSS, "min-height"),
        (WORKBENCH_CSS, "min-height"),
        (ADMIN_CSS, "min-height"),
        (DIALOG_COMPONENT_CSS, "max-height"),
    ):
        css = _bare_css(path)
        assert "100dvh" in css, f"{path.name} 还只有 100vh,移动端会被浏览器 UI / 软键盘压掉一截"
        vh = css.index("100vh")
        dvh = css.index("100dvh")
        assert vh < dvh, f"{path.name} 的 dvh 写在 vh 前面,会被后面的 vh 覆盖掉"
        assert f"{prop}:" in css


def test_every_html_entry_lets_the_soft_keyboard_shrink_the_viewport() -> None:
    """interactive-widget=resizes-content:软键盘弹出时视口跟着缩。

    不写这一条,Chrome 的默认行为是 resizes-visual —— 布局视口一动不动,
    键盘直接盖在页面上。弹窗的「保存」和固定定位的 toast 都在最底下,
    正好是被盖住的那一块;上面那条 dvh 也因此变成一句空话。
    """
    for name in HTML_ENTRIES:
        html = (ROOT / "frontend" / name).read_text(encoding="utf-8")
        meta = re.search(r'<meta name="viewport" content="([^"]+)"', html)
        assert meta, f"{name} 没有 viewport meta"
        assert "interactive-widget=resizes-content" in meta.group(1), (
            f"{name} 的 viewport 没有声明 interactive-widget"
        )


def test_the_dialog_enters_fast_enough_to_type_into() -> None:
    """弹窗是全站最高频的一层(⌘K 搜索、五个头像菜单弹窗、每一处确认)。

    它挡在用户和下一步之间,300ms 起手时能感到「等了一下才能打字」。
    """
    css = _bare_css(DIALOG_COMPONENT_CSS)
    used = re.search(r"animation:\s*contentIn\s+(\S+)", css)
    assert used, "找不到 contentIn 的动画声明"
    value = used.group(1)
    var = re.fullmatch(r"var\((--[\w-]+)\)", value)
    if var:
        declared = re.search(rf"{re.escape(var.group(1))}:\s*([^;]+);", css)
        assert declared, f"{var.group(1)} 在本文件里没有定义"
        value = declared.group(1)
    assert _duration_ms(value) <= 200, f"弹窗入场还是 {value}"


def test_the_smallest_type_step_grows_on_touch() -> None:
    """--fs-meta 是全站次要信息的下限,触屏上恰恰是要凑近看的那些字。

    只抬 token,97 处 var(--fs-meta) 一个都不动。
    """
    css = _bare_css(TOKENS_CSS)
    coarse = _block(css, "@media (pointer: coarse)")
    match = re.search(r"--fs-meta:\s*(\d+)px", coarse)
    assert match, "tokens.css 里没有粗指针下的 --fs-meta"
    assert int(match.group(1)) >= 13, f"触屏下还是 {match.group(1)}px"
    # 字阶仍然是 6 级:这里只是同一级换个取值,不许多出一支新 token。
    assert "--fs-" not in coarse.replace("--fs-meta", ""), "粗指针分支里多出了别的字阶 token"


def test_the_search_input_is_the_touch_target_itself() -> None:
    """44px 原来全在 wrapper 上,<input> 只有 26px —— 上下各 9px 点不进去。"""
    assert "<input" in _code(SEARCH_DIALOG), "搜索弹层里没有 input 了,这条契约要重写"
    box = _block(_bare_css(WORKBENCH_CSS), ".searchBox input")
    height = re.search(r"min-height:\s*(\d+)px", box)
    assert height and int(height.group(1)) >= TOUCH_MIN_PX, (
        f"搜索输入框本身没有 {TOUCH_MIN_PX}px:{box!r}"
    )
