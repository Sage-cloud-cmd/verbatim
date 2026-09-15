"""/next/admin（React 重构版站长后台）的契约测试。

这一页有两条别的页面没有的边界，所以钉得比视觉更靠前：

  1. **并发**。老 `static/admin.js`（已删除）的 `runUserAction` / `resetPassword` 完全没有
     在飞行中的闸：连点「批准」发 N 个 PATCH，连点「重置密码」生成两个临时
     密码（先发的当场作废，而站长抄走的往往正是先发的那个），而「删除账号」
     的行内二次确认可以被**一次快速双击**凑齐。于是这里要求：
       · 每一个会写库的调用都必须落在 useAsyncAction 或 ConfirmAction 里；
       · 删除 / 强制下线 / 重置密码 / 撤销邀请 / 清除共享 AI 一律 ConfirmAction；
       · 那几个确认都必须带 armDwellMs —— 布防之后的一小段时间不接受确认，
         双击的第二下会被吃掉。
  2. **隐私**。`/api/admin/*` 按约定只回账号元数据（见 tests/test_admin_privacy.py），
     所以前端也不许出现任何任务内容字段名，更不许绕去任务接口捞。
     临时密码与邀请码这两处明文只活在 React state 里：不写任何浏览器存储、
     不进 URL、不打日志，任何一次重新拉取都会被清掉。

其余是与登录页 / 工作台同一套的视觉与资产契约：字号只从 6 级字阶取、
命中区 ≥24px 且有 pointer:coarse 的放大分支、没有靠 hover 才显形的东西、
带色填充用 --text-on-accent 描边。
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ADMIN_SRC = ROOT / "frontend" / "src" / "admin"
ADMIN_STATE = ADMIN_SRC / "adminState.ts"
ADMIN_CSS = ADMIN_SRC / "admin.module.css"
ADMIN_DATA = ADMIN_SRC / "useAdminData.ts"
USER_ROW = ADMIN_SRC / "UserRow.tsx"
USERS_SECTION = ADMIN_SRC / "UsersSection.tsx"
ACCESS_SECTION = ADMIN_SRC / "AccessSection.tsx"
AUDIT_SECTION = ADMIN_SRC / "AuditSection.tsx"
SHARED_AI_SECTION = ADMIN_SRC / "SharedAiSection.tsx"
API_ADMIN = ROOT / "frontend" / "src" / "api" / "admin.ts"
CONFIRM = ROOT / "frontend" / "src" / "components" / "ConfirmAction.tsx"
ENTRY = ROOT / "frontend" / "src" / "pages" / "admin.tsx"
SERVER = ROOT / "videotranscriber" / "api" / "routes" / "admin.py"
APP = ROOT / "videotranscriber" / "web" / "application.py"
BUILD_DIR = ROOT / "static" / "app"

# 会写库的契约层函数。页面上每一处调用都必须落在互斥闸里。
MUTATING = (
    "setUserStatus",
    "resetUserPassword",
    "deleteUser",
    "revokeUserSessions",
    "setUserRetention",
    "cleanupUserTasks",
    "saveRegistration",
    "createInvite",
    "revokeInvite",
    "saveSharedAI",
    "clearSharedAI",
)

# 破坏性 / 不可撤销的那几个，必须是行内二次确认，不能一次点击就发。
NEEDS_CONFIRM = ("resetUserPassword", "deleteUser", "revokeUserSessions",
                 "revokeInvite", "clearSharedAI")


def _code(path: Path) -> str:
    """去掉注释，只留真正生效的代码。

    注释里为了说明「老代码干了什么」会原样写出 localStorage、window.confirm
    这类字样，那不是回归。
    """
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def _sources() -> list[Path]:
    files = sorted(p for p in ADMIN_SRC.rglob("*") if p.suffix in {".ts", ".tsx"})
    assert files, "frontend/src/admin 下一个源文件都没有，先确认目录是不是搬走了"
    return files


def _css() -> str:
    return re.sub(r"/\*.*?\*/", "", ADMIN_CSS.read_text(encoding="utf-8"), flags=re.S)


DROPDOWN_CSS = ROOT / "frontend" / "src" / "components" / "DropdownMenu.module.css"
TOAST_CSS = ROOT / "frontend" / "src" / "components" / "Toast.module.css"

# 「饱和填充」= 两个主题同值的那几支实心色。只有铺了它们的地方，才允许把
# --text-on-accent / --brand-on-accent（墨，两个主题同值）当前景用。
# -bg / -ink / -tint / -track / -soft 那些**分主题**的支线不算，它们跟着主题翻面，
# 上面压一层固定墨字反而会在其中一个主题里翻车。
SATURATED_FILL = re.compile(
    r"var\(--(?:brand-accent(?:-hover|-active)?"
    r"|state-(?:pending|processing|success|failed)(?:-solid)?)\)"
)
ON_ACCENT = re.compile(r"var\(--(?:text|brand)-on-accent\)")
# 会跟着主题翻面的前景。它们压在饱和填充上，在其中一个主题里必然低到 1.2:1。
THEME_FLIPPING_INK = re.compile(
    r"var\(--(?:line-(?:default|strong|focus|subtle)"
    r"|text-(?:primary|secondary|tertiary|inverse))\)"
)
FOREGROUND_PROP = re.compile(
    r"(?:^|\n)\s*(color|border|border-color|border-(?:top|right|bottom|left)-color"
    r"|outline|outline-color|fill|stroke)\s*:\s*([^;]+);"
)
BACKGROUND_PROP = re.compile(r"(?:^|\n)\s*(background|background-color)\s*:\s*([^;]+);")

# 唯一允许把饱和填充写在**父规则**里的一处：开着的开关，滑块是墨点、
# 黄底在轨道上。名单里的每一条都要能指出那条父规则，测试会顺着核对。
PARENT_FILL_EXCEPTIONS = {
    '.switch[aria-pressed="true"] .switchKnob': '.switch[aria-pressed="true"] .switchTrack',
}


def _rule_blocks(css: str) -> list[tuple[str, str]]:
    """(选择器, 声明块)。@media / @supports 这类外壳会被拆开，只回真正的规则块。"""
    blocks: list[tuple[str, str]] = []

    def walk(text: str) -> None:
        index = 0
        while True:
            opener = text.find("{", index)
            if opener < 0:
                return
            selector = text[index:opener].strip()
            depth, cursor = 0, opener
            while cursor < len(text):
                if text[cursor] == "{":
                    depth += 1
                elif text[cursor] == "}":
                    depth -= 1
                    if depth == 0:
                        break
                cursor += 1
            assert depth == 0, f"CSS 括号没配对：{selector[:60]}"
            body = text[opener + 1 : cursor]
            if selector.startswith("@"):
                walk(body)
            else:
                blocks.append((selector, body))
            index = cursor + 1

    walk(css)
    return blocks


def _block_named(blocks: list[tuple[str, str]], selector: str) -> str:
    wanted = re.sub(r"\s+", " ", selector)
    for name, body in blocks:
        if wanted in [re.sub(r"\s+", " ", part.strip()) for part in name.split(",")]:
            return body
    raise AssertionError(f"找不到规则块 {selector}")


def _balanced(code: str, start: int, opener: str, closer: str) -> tuple[int, int]:
    """从 `start`（必须正好是一个 opener）起找到配对的 closer，返回 [start, end)。"""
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


def _action_body(code: str, name: str) -> str:
    """`const <name> = useAsyncAction(...)` 的实参原文（含选项对象）。"""
    marker = f"const {name} = useAsyncAction("
    assert marker in code, f"找不到 {name} 这个动作"
    start = code.index(marker) + len(marker) - 1
    begin, end = _balanced(code, start, "(", ")")
    return code[begin : end + 1]


# ── 1. 并发：连点与双击 ─────────────────────────────────────────────────


def test_every_mutating_call_sits_inside_a_mutex() -> None:
    """每一处写操作都必须在 useAsyncAction / ConfirmAction 里面。

    老后台连点「批准」5 次会真的发 5 个 PATCH —— 它压根没有闸。
    useAsyncAction 用 ref 做同步判定，是唯一挡得住同一帧内连点的东西。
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


def test_every_mutating_endpoint_is_actually_called_somewhere() -> None:
    """契约层里定义了却没人用的端点 = 后台少了一个功能。"""
    code = "\n".join(_code(path) for path in _sources())
    for name in MUTATING:
        assert re.search(rf"\b{name}\(", code), f"{name} 定义了却没有任何调用点"


def test_destructive_actions_require_an_inline_second_click() -> None:
    """删除 / 强制下线 / 重置密码 / 撤销邀请 / 清除共享 AI 一律行内二次确认。

    重置密码也在里面：它会让对方的全部会话立刻失效，误点一次就是一个人
    突然被踢下线，并且拿到一个自己不知道的临时密码。
    """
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


def test_confirm_action_cannot_be_satisfied_by_one_double_click() -> None:
    """行内二次确认的两次点击不能来自**同一个手势**。

    没有这道停留时间，一次 60–150ms 的双击就能把布防和确认一起做完，
    「确认」在双击面前等于不存在——而这一页的删除是不可撤销的。
    """
    component = _code(CONFIRM)
    assert "armDwellMs" in component, "ConfirmAction 没有停留时间这个参数"
    guard = "if (armDwellMs > 0 && Date.now() - armedAt.current < armDwellMs) return;"
    assert guard in component, "确认点击没有按停留时间挡一道"
    # 记录布防时刻必须用 ref：同一帧内连发的第二次点击读不到新的 state。
    assert "armedAt = useRef" in component

    # 每一个破坏性确认都必须真的把它传下去（默认 0 = 不设防）。
    for path, count in (
        (USER_ROW, 3),
        (ACCESS_SECTION, 1),
        (SHARED_AI_SECTION, 1),
    ):
        code = _code(path)
        assert code.count("armDwellMs={ARM_DWELL_MS}") == count, (
            f"{path.name} 的破坏性确认没有全部带上停留时间"
        )
        assert re.search(r"ARM_DWELL_MS = (\d+)", code), f"{path.name} 没有定义停留时间"
        value = int(re.search(r"ARM_DWELL_MS = (\d+)", code).group(1))
        assert value >= 250, f"{path.name} 的停留时间 {value}ms 短于常见的双击间隔"


def test_no_bare_fetch_anywhere_in_the_console() -> None:
    """所有请求走 api/admin.ts → api/client.ts 这一条路。"""
    for path in _sources():
        code = _code(path)
        # `users.refetch()` 是 TanStack 的方法名，不是裸 fetch；只挡全局那一个。
        assert not re.search(r"(?<![\w.])fetch\(", code), f"{path.name} 绕过了契约层"
        assert "XMLHttpRequest" not in code, path.name


def test_a_write_hands_focus_to_something_that_still_exists() -> None:
    """按下去的那颗按钮往往就是这次操作要消灭的东西。

    批准之后「批准」没了、删除之后整行没了、重置密码之后确认按钮没了——
    不接管的话焦点掉回 `<body>`，键盘用户要从页首重新 Tab 一遍才能碰到下一行。
    真实浏览器里量到过：键盘批准之后 `document.activeElement === document.body`。
    """
    row = _code(USER_ROW)
    # 锚点是邮箱那一行：可程序聚焦，但不进 Tab 序列。
    assert "ref={anchorRef} tabIndex={-1}" in row, "行内没有可聚焦的锚点"
    assert "focusWhenExposed" in row, (
        "同步 focus() 会打在还没渲染出来的元素上，必须按帧等它出现"
    )
    # 五条会让按钮消失的路径，一条都不许漏。
    for name in ("approve", "reject", "disable", "enable", "undo"):
        assert "focusRow()" in _action_body(row, name), f"{name} 成功之后焦点没有着落"
    # 重置密码之后下一步一定是把明文拿走，焦点直接送到「复制」。
    assert "focusAfterAction(() => copyRef.current)" in row
    assert "ref={copyRef}" in row
    # 删除之后整行都没了，只能还给分区标题。
    assert "focusAfterAction(() => document.getElementById(USERS_TITLE_ID))" in row
    users = _code(USERS_SECTION)
    assert "id={USERS_TITLE_ID}" in users and "tabIndex={-1}" in users, (
        "分区标题不可聚焦，删除之后焦点仍然会掉回 body"
    )
    state = ADMIN_STATE.read_text(encoding="utf-8")
    assert 'USERS_TITLE_ID = "admin-users-title"' in state, (
        "两处各写一遍 id 字符串，对不上时焦点会静悄悄地掉回 body"
    )
    # 焦点锚点必须看得见——否则和掉回 body 一样让键盘用户失去位置。
    css = _css()
    assert ".email:focus-visible" in css
    assert ".sectionTitle:focus-visible" in css


def test_reversible_status_changes_offer_an_undo_and_the_rest_do_not() -> None:
    """停用 / 恢复启用一次 PATCH 就能还原，那就把还原摆在结果通知上。

    批准与拒绝**没有**撤销：服务端只接受 approved / rejected / disabled，
    改不回待审核。给一颗点下去必然 400 的「撤销」比不给更糟。
    """
    row = _code(USER_ROW)
    assert "const undo = useAsyncAction(" in row, "撤销自己也必须走互斥闸"
    assert "const back = undoStatusFor(previous)" in row
    assert 'label: "撤销"' in row
    assert "undo.run(back)" in row
    for name in ("disable", "enable"):
        body = _action_body(row, name)
        assert "announce(" in body, f"{name} 的结果通知没有走带撤销的那一条"
        # 「撤销要回到哪」必须在发请求之前读下来。
        assert "const previous = user.status" in body, f"{name} 的原状态读晚了"
    for name in ("approve", "reject"):
        assert "announce(" not in _action_body(row, name), (
            f"{name} 撤不回去（服务端不接受 pending），不许画撤销"
        )
    # 不可逆的三个：确认体里一颗动作都不许有。
    for span_start, span_end in _confirm_spans(row):
        span = row[span_start:span_end]
        assert "撤销" not in span, "不可逆的操作挂了撤销"
        assert "action:" not in span

    state = ADMIN_STATE.read_text(encoding="utf-8")
    body = state[state.index("export function undoStatusFor") :]
    body = body[: body.index("\n}")]
    for status in ('"approved"', '"rejected"', '"disabled"'):
        assert status in body, f"{status} 应该撤得回去"
    assert "pending" not in body, "待审核不该出现在可撤销名单里"
    # 这条限制的来源在服务端，一起钉住。
    server = SERVER.read_text(encoding="utf-8")
    assert 'if payload.status not in {"approved", "rejected", "disabled"}' in server, (
        "服务端接受的状态集合变了，撤销名单要跟着改"
    )


def test_approve_changes_the_row_before_the_server_answers() -> None:
    """批准是站长连着做一叠的动作，不该每一次都等一趟往返。"""
    row = _code(USER_ROW)
    body = _action_body(row, "approve")
    assert "client.setQueryData" in body, "批准仍然在等服务端回来才动界面"
    assert 'applyUserStatus(current, user.id, "approved")' in body
    # 失败必须回滚，而且要把错误继续抛出去（否则 useAsyncAction 会当成成功）。
    assert "client.getQueryData<AdminUser[]>(USERS_KEY)" in body, "没有留快照就没法回滚"
    assert "client.setQueryData(USERS_KEY, snapshot)" in body, "失败之后没有回滚"
    assert "throw error" in body, "回滚之后把失败吞了"

    state = ADMIN_STATE.read_text(encoding="utf-8")
    assert "export function applyUserStatus" in state
    pure = state[state.index("export function applyUserStatus") :]
    pure = pure[: pure.index("\n}")]
    assert "users.map(" in pure, "乐观更新必须产生新数组，不能就地改缓存"


def test_the_audit_log_can_be_narrowed_without_another_round_trip() -> None:
    """一页只有最近 100 条，本来就在内存里；为一个筛选框再问一次服务端只会卡手。"""
    section = _code(AUDIT_SECTION)
    assert "filterAudit(all, query)" in section
    assert 'aria-label="按邮箱或动作筛选操作记录"' in section, "筛选框没有无障碍名"
    assert 'type="search"' in section
    assert "fetchAudit" not in section, "筛选不该再去问一次服务端"
    # 空态要能区分「一条记录都没有」与「筛没了」。
    assert "没有匹配的记录" in section

    state = ADMIN_STATE.read_text(encoding="utf-8")
    body = state[state.index("export function filterAudit") :]
    body = body[: body.index("\n}")]
    for field in ("actor_email", "target_email", "entry.action", "auditLabel"):
        assert field in body, f"筛选漏了 {field}"
    assert "detail" not in body, (
        "摘要参与匹配会把不相干的记录也捞出来，筛选就不再是筛选"
    )
    assert "toLowerCase()" in body, "筛选必须大小写不敏感"


def test_the_high_frequency_pills_and_menus_switch_at_150ms() -> None:
    """分区药丸、筛选药丸、菜单触发器都是连着点的东西，220ms 的换色会叠在一起。"""
    blocks = _rule_blocks(_css())
    for selector in (".tab", ".filter", ".avatar", ".chevron"):
        body = _block_named(blocks, selector)
        transition = re.search(r"transition:([^;]*);", body)
        assert transition, f"{selector} 没有过渡声明"
        declared = transition.group(1)
        assert "--dur-fast" not in declared, f"{selector} 还在用 220ms 的 --dur-fast"
        assert "--dur-instant" in declared, f"{selector} 没有换到 150ms"
    tokens = (ROOT / "frontend" / "src" / "design" / "tokens.css").read_text(encoding="utf-8")
    assert "--dur-instant: 150ms" in tokens, "token 本身的值变了"


# ── 2. 隐私与明文 ───────────────────────────────────────────────────────


def test_the_console_never_touches_member_task_content() -> None:
    """后台看得到的只有账号元数据。任务标题、转录、笔记、问答都不经过它。"""
    for path in [*_sources(), API_ADMIN]:
        code = _code(path)
        for forbidden in ("summary_md", "segments", "source_url", "chat_message"):
            assert forbidden not in code, f"{path.name} 引用了任务内容字段 {forbidden}"
        # 内容字段一律按「属性访问」判：`transcript` 作为**来源平台**的键
        # （字幕导入）是合法的，它来自 platform_failure_counts 的分组名，
        # 只有计数；而 `task.transcript` 这种读法说明有人去捞正文了。
        for forbidden in (r"\.transcript\b", r"\.title\b", r"^\s*title:"):
            assert not re.search(forbidden, code, flags=re.M), (
                f"{path.name} 读了任务内容（{forbidden}）"
            )
        assert "/api/tasks" not in code, f"{path.name} 绕去任务接口捞内容"


def test_no_browser_storage_anywhere_in_the_console() -> None:
    """临时密码与邀请码是明文，一处存储都不许写。"""
    for path in [*_sources(), API_ADMIN]:
        code = _code(path)
        for forbidden in ("localStorage", "sessionStorage", "document.cookie", "indexedDB"):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"


def test_secrets_never_reach_a_log_or_a_url() -> None:
    """console.* 最容易被顺手加在拿到明文的那一行上，然后一路留到生产。"""
    for path in [*_sources(), API_ADMIN]:
        code = _code(path)
        assert "console." not in code, f"{path.name} 出现了 console.*"
    api = _code(API_ADMIN)
    # 拼进 URL 的只有 id 一类的路径段，而且必须转义。
    assert "${temporary_password}" not in api
    assert "${key}" not in api
    for template in re.findall(r"`(/api/admin/[^`]*)`", api):
        for slot in re.findall(r"\$\{([^}]*)\}", template):
            # limit 是页面自己写死的条数，不是用户数据；其余一律要转义。
            assert slot == "limit" or slot.startswith("encodeURIComponent("), (
                f"{slot} 没有转义就进了 URL"
            )


def test_the_temporary_password_lives_only_in_react_state() -> None:
    """明文只有这一次机会。它不许跨过一次重新拉取活下来。"""
    section = _code(USERS_SECTION)
    assert "useState<{ userId: string; value: string } | null>(null)" in section
    # 手动刷新与任何一次写操作都要把它清掉。
    assert section.count("setTemporary(null)") >= 3, "临时密码的清除路径少了"
    refresh = section[section.index("const refresh = useAsyncAction(") :]
    refresh = refresh[: refresh.index("\n  );")]
    assert "setTemporary(null)" in refresh, "刷新之后临时密码还在"
    mutated = section[section.index("const onMutated = useCallback(") :]
    mutated = mutated[: mutated.index("\n  }, [client]);")]
    assert "setTemporary(null)" in mutated, "别的写操作没有把临时密码清掉"

    row = _code(USER_ROW)
    assert "temporaryPassword" in row
    # 行里只把它渲染出来 + 复制，不做第二份副本。
    assert "writeText(temporaryPassword)" in row


def test_the_shared_ai_key_is_write_only() -> None:
    """服务端永远不回显密钥，页面也不许自己留一份。"""
    server = SERVER.read_text(encoding="utf-8")
    get_block = server[server.index('@router.get("/shared-ai")') : server.index('@router.put("/shared-ai")')]
    assert '"has_key"' in get_block
    assert '"key"' not in get_block, "服务端把密钥回显出来了"

    section = _code(SHARED_AI_SECTION)
    assert 'type="password"' in section
    assert 'autoComplete="off"' in section
    # 输入框的值只来自本地 state，绝不是「从服务端读回来再填上」。
    assert "value={key}" in section
    assert "data.key" not in section and "shared.data?.key" not in section
    # 保存成功之后立刻清空，页面上不留副本。
    assert 'setKey("")' in section


def test_no_native_dialogs() -> None:
    """反馈只有 toast 与内联那一行，确认只有行内二次点击。"""
    for path in _sources():
        code = _code(path)
        for forbidden in ("window.confirm", "window.prompt", "window.alert", "confirm("):
            assert forbidden not in code, f"{path.name} 出现了 {forbidden}"


# ── 3. 契约层覆盖 ───────────────────────────────────────────────────────


ENDPOINTS = (
    "/api/admin/users",
    "/status",
    "/reset-password",
    "/revoke-sessions",
    "/retention",
    "/cleanup",
    "/api/admin/overview",
    "/api/admin/registration",
    "/api/admin/invites",
    "/api/admin/shared-ai",
    "/api/admin/audit",
)


def test_contract_layer_covers_every_endpoint_the_console_uses() -> None:
    api = _code(API_ADMIN)
    for fragment in ENDPOINTS:
        assert fragment in api, f"契约层缺少 {fragment}"
    for method in ('method: "PATCH"', 'method: "POST"', 'method: "DELETE"', 'method: "PUT"'):
        assert method in api, f"契约层里没有 {method}"


def test_every_contract_endpoint_exists_on_the_server() -> None:
    server = SERVER.read_text(encoding="utf-8")
    for route in (
        '@router.get("/users")',
        '@router.get("/overview")',
        '@router.patch("/users/{user_id}/status")',
        '@router.post("/users/{user_id}/reset-password")',
        '@router.delete("/users/{user_id}")',
        '@router.post("/users/{user_id}/revoke-sessions")',
        '@router.patch("/users/{user_id}/retention")',
        '@router.post("/users/{user_id}/cleanup")',
        '@router.get("/registration")',
        '@router.patch("/registration")',
        '@router.get("/audit")',
        '@router.get("/invites")',
        '@router.post("/invites", status_code=201)',
        '@router.delete("/invites/{invite_id}")',
        '@router.get("/shared-ai")',
        '@router.put("/shared-ai")',
        '@router.delete("/shared-ai")',
    ):
        assert route in server, f"服务端没有 {route}"
    assert 'APIRouter(prefix="/api/admin"' in server


def test_the_audit_labels_cover_every_action_the_server_writes() -> None:
    """漏一条就会在「操作记录」里露出一个英文键。"""
    server = SERVER.read_text(encoding="utf-8")
    actions = set(re.findall(r'audit\(\s*request,\s*[f]?"([^"{]+)"', server))
    # 状态变更那一条是 f"user.{payload.status}"，三种取值都要覆盖。
    assert 'f"user.{payload.status}"' in server
    actions |= {"user.approved", "user.rejected", "user.disabled"}
    assert len(actions) >= 13, f"只从服务端解析出 {len(actions)} 个 action，正则可能失效了"
    state = ADMIN_STATE.read_text(encoding="utf-8")
    table = state[state.index("export const AUDIT_LABEL") :]
    table = table[: table.index("\n};")]
    for action in sorted(actions):
        assert f'"{action}"' in table, f"操作记录缺少 {action} 的中文"


def test_audit_details_are_written_in_chinese_not_raw_status_codes() -> None:
    """操作记录的 detail 由**服务端**写死，客户端只负责显示。

    这条规则原先由旧后台的契约测试（`tests/test_admin_ui_contract.py`）守着，
    旧页面删除后那份文件整体作废，规则本身没有作废：detail 一旦退回
    `账号状态改为 approved` 这种原样拼接，站长在「操作记录」里读到的就是
    英文状态码。
    """
    server = SERVER.read_text(encoding="utf-8")
    assert '账号状态改为 {payload.status}' not in server
    assert '"approved": "批准账号，可以正常使用"' in server


def test_the_admin_shell_is_gated_for_non_admins() -> None:
    """/next/admin 本身必须挡住非管理员，否则会看到一个每条请求都 403 的空架子。"""
    app = APP.read_text(encoding="utf-8")
    assert 'if path in {"/admin", "/next/admin"} and user["role"] != "admin"' in app
    assert 'path.startswith("/api/admin/") and user["role"] != "admin"' in app
    # 这一页不在匿名豁免名单里。
    exempt = app[app.index("_AUTH_EXEMPT = {") : app.index("_rate_lock")]
    assert "/next/admin" not in exempt


# ── 4. 数据节拍 ─────────────────────────────────────────────────────────


def test_only_the_overview_polls_and_only_while_visible() -> None:
    """队列与磁盘是别人在改的，别的几张表不会自己动。"""
    data = _code(ADMIN_DATA)
    assert "OVERVIEW_POLL_MS = 30_000" in data
    assert data.count("refetchInterval:") == 1, "除了运行概览不该有第二处轮询"
    assert "refetchInterval: OVERVIEW_POLL_MS" in data
    # 没人在看的时候不该继续问服务端（TanStack 默认就是 false，别显式打开）。
    assert "refetchIntervalInBackground: true" not in data
    assert "visibilitychange" in data, "切回标签页要立刻刷新一次，不能干等下一个 tick"


def test_account_writes_invalidate_the_four_tables_that_change() -> None:
    """删号 / 建号会改变已用名额；老后台漏了 registration，剩余名额会停在旧数字。"""
    data = _code(ADMIN_DATA)
    block = data[data.index("export function invalidateAfterAccountAction") :]
    block = block[: block.index("\n}")]
    for key in ("USERS_KEY", "OVERVIEW_KEY", "AUDIT_KEY", "REGISTRATION_KEY"):
        assert key in block, f"账号写操作之后没有重取 {key}"


# ── 5. 视觉语言 ─────────────────────────────────────────────────────────


def test_font_sizes_come_only_from_the_token_scale() -> None:
    css = _css()
    declared = re.findall(r"font-size:\s*([^;]+);", css)
    assert declared, "admin.module.css 里一个 font-size 都没有，先确认文件是不是空了"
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
        assert int(value) >= 24, f"命中区 {value}px 低于 24px 下限"
    # `min-width: 0` 是 flex/grid 的收缩惯用法（让子项可以被压窄并省略号），
    # 不是命中区，所以上面的正则只看带 px 的那一支；这里确认它确实只有 0。
    unitless = re.findall(r"min-(?:height|width):\s*([\d.]+)\s*;", css)
    assert set(unitless) <= {"0"}, unitless


def test_touch_pointers_get_a_44px_hit_area() -> None:
    css = ADMIN_CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in css
    coarse = css[css.index("@media (pointer: coarse)") :]
    assert "44px" in coarse
    for selector in (".tab", ".filter", ".iconButton"):
        assert selector in coarse, f"触屏下没有把 {selector} 抬到 44px"


def test_the_section_pills_wrap_instead_of_scrolling_sideways() -> None:
    """窄屏下分区切换必须**折行**，不许变成一条横向滑动的 tab 条。

    横滑的 tab 条把「还有几个分区」藏进了一个没有任何视觉提示的手势里，
    详情页那一版已经被否决过一次，后台不许再来一遍。
    """
    blocks = _rule_blocks(_css())
    tabs = [(name, body) for name, body in blocks if re.search(r"(^|[\s,])\.tabs\b", name)]
    assert tabs, "找不到 .tabs 规则块"
    assert any("flex-wrap: wrap" in body for _, body in tabs), "分区药丸没有 flex-wrap: wrap"
    for name, body in tabs:
        assert not re.search(r"overflow-x:\s*(auto|scroll)", body), f"{name.strip()} 变成了横滑条"
        assert not re.search(r"flex-wrap:\s*nowrap", body), f"{name.strip()} 被钉成了不折行"
    # 整页都不许出现横滑容器：卡片、行、筛选区一样。
    for name, body in blocks:
        assert not re.search(r"overflow-x:\s*(auto|scroll)", body), (
            f"{name.strip()} 用横向滚动来兜内容，窄屏应当折行或换行"
        )


def test_narrow_screen_rules_are_viewport_media_queries_not_containers() -> None:
    """折行由视口媒体查询触发。

    容器查询会让同一段头部在不同容器宽度下变形，那正是 detail 契约里禁掉的东西。
    """
    css = ADMIN_CSS.read_text(encoding="utf-8")
    assert "@container" not in css, "后台不许用容器查询"
    assert "container-type" not in css and "container-name" not in css
    widths = re.findall(r"@media\s*\(max-width:\s*(\d+)px\)", css)
    assert widths, "一条窄屏断点都没有"
    assert any(int(value) <= 520 for value in widths), "最窄的那一档断点缺失（手机竖屏）"


def test_menu_items_reach_44px_on_touch_pointers() -> None:
    """⋯ 菜单里的那几行在指针下是 32px，触屏必须抬到 44px。"""
    menu = DROPDOWN_CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in menu, "弹出菜单没有触屏分支"
    coarse = menu[menu.index("@media (pointer: coarse)") :]
    sizes = [int(value) for value in re.findall(r"min-height:\s*(\d+)px", coarse)]
    assert sizes, "触屏分支里没有抬高命中区"
    for value in sizes:
        assert value >= 44, f"触屏下的菜单项只有 {value}px"
    # 后台自己那一段同样只准往上抬，不许出现比 44 小的值。
    admin_coarse = ADMIN_CSS.read_text(encoding="utf-8")
    admin_coarse = admin_coarse[admin_coarse.index("@media (pointer: coarse)") :]
    for prop, value in re.findall(r"(min-height|width|height):\s*(\d+)px", admin_coarse):
        assert int(value) >= 44, f"触屏分支里的 {prop}: {value}px 低于 44px"


def test_the_row_menu_stays_inside_short_viewports() -> None:
    """⋯ 菜单放不下时必须自己滚，而不是把顶端顶到视口外面。

    后台的重置密码 / 强制下线 / 删除账号 / 保存期限**只有**这一条入口。触屏下
    菜单项 44px，六项共 324px；320×568 的机器上触发器无论落在哪，上下两侧的
    剩余空间都不够 324px，Radix 只能挑一边放，多出来的部分落在视口外且滚不到
    ——实测菜单顶端在 y=-67，最上面两行永远点不到。
    Radix 已经把那一侧的真实可用高度算在 available-height 里，接住它即可。
    """
    menu = DROPDOWN_CSS.read_text(encoding="utf-8")
    content = re.search(r"\.content\s*\{([^}]*)\}", menu)
    assert content, "找不到 .content 规则块"
    body = content.group(1)
    assert "max-height: var(--radix-dropdown-menu-content-available-height)" in body, (
        "菜单没有接住 Radix 算好的可用高度，短屏下会把自己顶到视口外"
    )
    assert re.search(r"overflow-y:\s*(auto|scroll)", body), "限了高却不让滚，等于把内容裁掉"
    # 横向永远靠 min-width 与折行解决，全站不许出现横滑容器。
    assert not re.search(r"overflow-x:\s*(auto|scroll)", menu), "菜单变成了横滑条"


def test_the_toast_close_button_reaches_44px_on_touch_pointers() -> None:
    """Toast 的关闭键在触屏下也必须是 44×44。

    后台里两条一次性明文（临时密码、新邀请码）都伴随一条 toast，所以这颗键
    是这一页在手机上必然会碰到的控件。它浮在右下角、离拇指最近，又盖在内容
    之上——点不中的代价是那条 toast 一直挡着下面的行。实测（375 / 320 / 768
    三个视口 + pointer:coarse）整页只有它停在 32×32，别的控件都被各自的
    coarse 分支抬到了 44。
    """
    toast = TOAST_CSS.read_text(encoding="utf-8")
    assert "@media (pointer: coarse)" in toast, "Toast 没有触屏分支"
    coarse = toast[toast.index("@media (pointer: coarse)") :]
    sizes = [int(value) for value in re.findall(r"(?:width|height):\s*(\d+)px", coarse)]
    assert sizes, "Toast 的触屏分支里没有抬高命中区"
    for value in sizes:
        assert value >= 44, f"触屏下 Toast 关闭键只有 {value}px"


def test_nothing_depends_on_hover_to_become_visible() -> None:
    css = _css()
    for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
        assert not re.search(r"opacity:\s*0\s*;", body), f"{selector.strip()} 靠 hover 显形"


def test_cards_and_rows_wear_the_shared_neo_brutalist_face() -> None:
    """2px 墨线 + 6px 硬投影。改这两条等于换一套视觉语言。"""
    css = _css()
    for name in (".card", ".row", ".metric", ".invite"):
        block = re.search(rf"{re.escape(name)}\s*\{{([^}}]*)\}}", css)
        assert block, f"找不到 {name}"
        body = block.group(1)
        assert "border: var(--line-width) solid var(--line-default)" in body, name
        assert "box-shadow: var(--shadow-card)" in body, name


def test_colored_fills_are_outlined_with_the_ink_that_survives_dark_mode() -> None:
    """暗色下 --line-default 是奶油，压在黄 / 紫 / 薄荷 / 珊瑚上只有 1.19–2.38:1。"""
    css = _css()
    for name in (".badge", ".alertBadge", ".tabBadge"):
        block = re.search(rf"{re.escape(name)}\s*\{{([^}}]*)\}}", css)
        assert block, f"找不到 {name}"
        assert "var(--text-on-accent)" in block.group(1), f"{name} 的描边/文字没有用墨"
    active = re.search(r"\.tabActive,\s*\.tabActive:hover\s*\{([^}]*)\}", css)
    assert active, "找不到选中态的分区药丸"
    assert "background: var(--brand-accent)" in active.group(1)
    assert "border-color: var(--text-on-accent)" in active.group(1)


def test_on_accent_ink_only_ever_sits_on_a_saturated_fill() -> None:
    """--text-on-accent / --brand-on-accent 是**两个主题同值的墨**。

    它写在 --surface-* 上就是一次暗色事故：暗色下卡片是 #1f1f1f，墨字压上去
    只有 1.1:1。所以规矩收成一条可以静态核对的形式——凡是把这两支当**前景**
    （color / border / border-*-color / outline / fill / stroke）用的规则块，
    同一块里必须自己铺着 --brand-accent* 或 --state-* 那几支饱和填充；
    确实要靠父元素铺底的（开关滑块），走 PARENT_FILL_EXCEPTIONS 名单，
    并且这里会顺着名单去核对那条父规则真的铺了饱和填充。
    """
    blocks = _rule_blocks(_css())
    assert blocks, "admin.module.css 解析不出任何规则块"
    seen_foreground = 0
    for selector, body in blocks:
        foreground = [
            value for _, value in FOREGROUND_PROP.findall(body) if ON_ACCENT.search(value)
        ]
        if not foreground:
            continue
        seen_foreground += 1
        fills = [value for _, value in BACKGROUND_PROP.findall(body)]
        if any(SATURATED_FILL.search(value) for value in fills):
            continue
        parent = PARENT_FILL_EXCEPTIONS.get(re.sub(r"\s+", " ", selector.strip()))
        assert parent, (
            f"{selector.strip()} 把 on-accent 墨色用在了前景上，"
            f"但这一块自己没有铺 --brand-accent* / --state-* 饱和填充：{foreground}"
        )
        parent_fills = [value for _, value in BACKGROUND_PROP.findall(_block_named(blocks, parent))]
        assert any(SATURATED_FILL.search(value) for value in parent_fills), (
            f"{selector.strip()} 挂在 {parent} 名下豁免，但那条父规则也没有铺饱和填充"
        )
    assert seen_foreground >= 5, "on-accent 一处都没用上？先确认文件是不是被清空了"


def test_saturated_fills_never_wear_ink_that_flips_with_the_theme() -> None:
    """反过来的一半：铺了饱和填充的块，前景不许用会跟着主题翻面的那几支。

    暗色下 --line-default 是奶油，压在黄 / 紫 / 薄荷 / 珊瑚上只有 1.19–2.38:1。
    """
    for selector, body in _rule_blocks(_css()):
        fills = [value for _, value in BACKGROUND_PROP.findall(body)]
        if not any(SATURATED_FILL.search(value) for value in fills):
            continue
        for prop, value in FOREGROUND_PROP.findall(body):
            assert not THEME_FLIPPING_INK.search(value), (
                f"{selector.strip()} 铺着饱和填充，却把 {prop}: {value.strip()} 压在上面——"
                "这一支会跟着主题翻面"
            )


def test_account_badges_reuse_the_four_shared_state_tokens() -> None:
    """账号状态与任务状态共用同一组语义色，不给后台单开一套。"""
    css = _css()
    expected = {
        ".badgePending": "var(--state-processing)",
        ".badgeApproved": "var(--state-success)",
        ".badgeDisabled": "var(--state-failed)",
        ".badgeRejected": "var(--state-pending)",
    }
    for name, token in expected.items():
        block = re.search(rf"{re.escape(name)}\s*\{{([^}}]*)\}}", css)
        assert block, f"找不到 {name}"
        assert f"background: {token}" in block.group(1), f"{name} 用错了状态色"


def test_press_offsets_are_declared_so_reduced_motion_can_cancel_them() -> None:
    """global.css 靠 data-press="lift" 在降低动效下取消位移。"""
    movers = re.findall(r"transform: translate\(", _css())
    assert movers, "本页控件都不做按压位移？"
    code = "\n".join(_code(path) for path in _sources())
    assert code.count('data-press="lift"') >= 4, "会位移的控件必须自报 data-press"


def test_numbers_are_rendered_with_the_shared_monospace_utility() -> None:
    """后台是一屏要对账的数字，等宽 + tabular-nums 让它们变化时不互相推。"""
    code = "\n".join(_code(path) for path in _sources())
    assert code.count('"mono"') >= 10, "字节数 / 计数 / 时间没有走 .mono"


# ── 6. 分区与键盘 ───────────────────────────────────────────────────────


def test_every_section_is_hash_routed() -> None:
    state = ADMIN_STATE.read_text(encoding="utf-8")
    # 逐项断言，不锁死数组的字面写法：加一个分区、或者换行排版，都不该让这条红。
    # 要守的是「分区都在 SECTIONS 里，因而都走 hash 路由」。
    listed = state[state.index("export const SECTIONS") :]
    listed = listed[: listed.index("] as const")]
    for section in ("overview", "users", "access", "shared-ai", "extension", "audit"):
        assert f'"{section}"' in listed, f"{section} 不在 SECTIONS 里，它的 #hash 地址会落回概览"
    page = _code(ADMIN_SRC / "AdminPage.tsx")
    assert "hashchange" in page, "地址栏里改 hash 必须换分区"
    assert "popstate" in page, "浏览器的前进/后退必须能用"
    assert "pushState" in page


def test_the_section_pills_are_a_single_tab_stop() -> None:
    """老后台的 tablist 里同时有多个可 Tab 的元素，键盘用户要按五次才走完。"""
    page = _code(ADMIN_SRC / "AdminPage.tsx")
    assert 'role="tablist"' in page
    assert 'role="tab"' in page
    assert "tabIndex={section === id ? 0 : -1}" in page, "roving tabindex 没有落实"
    for key in ('"ArrowRight"', '"ArrowLeft"', '"Home"', '"End"'):
        assert key in page, f"分区药丸不响应 {key}"
    # 焦点必须跟着选中的那一枚走，否则按一次方向键之后 Tab 从头开始。
    assert "setFocusTarget(`admin-tab-${target}`)" in page


# ── 7. 入口与产物 ───────────────────────────────────────────────────────


def test_the_entry_mounts_the_real_console_not_a_notice() -> None:
    entry = _code(ENTRY)
    assert "AdminPage" in entry
    assert "ShellNotice" not in entry, "后台已经实现，不该再挂占位外壳"
    assert not (ROOT / "frontend" / "src" / "shell").exists(), "占位外壳目录应该已经删除"


def test_admin_build_output_is_committed() -> None:
    html = (BUILD_DIR / "admin.html").read_text(encoding="utf-8")
    assert '<div id="root"></div>' in html
    entry = re.search(r'src="/static/app/(assets/admin-[^"]+\.js)"', html)
    assert entry, "admin.html 没有引用自己的入口 chunk"
    assert (BUILD_DIR / entry.group(1)).is_file(), "入口 chunk 没有入库，服务器上会 404"

