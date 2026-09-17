# 当前任务：B 站视频优先由扩展在用户浏览器里读取字幕

分支：`feat/bili-subtitles`（已建好）。不 commit、不 push、不部署。

## 用户能看到的效果

用户在 B 站视频页打开扩展、点击转录时：
- 视频有字幕，且用户在浏览器里登录了 B 站 → **几秒内直接导入字幕**，不再等服务器做语音识别；
- 读不到（没登录、没有字幕、网络失败、字幕为空）→ **自动走原来的「提交链接 → 语音识别」流程**，用户不需要做任何额外操作。

## 已确定、不要改的决定

- **服务器上不放任何人的 B 站 Cookie，也不收集用户的 Cookie。** 字幕在用户自己的浏览器里读取，Cookie 始终不离开浏览器。
- **不新增扩展权限。** `manifest.json` 里的 `permissions` / `host_permissions` 一个字都不改（现有 `activeTab` + `scripting` 已经够用）。项目规定：新增高权限必须先取得用户同意。
- 只在「用户从 B 站视频页打开扩展弹窗、点当前页转录」时尝试读字幕。在弹窗里粘贴链接、从工作台发起的 B 站任务，照旧走 `/api/tasks/url`。

## 已实测的事实（2026-09-17，用户已登录的 Chrome、页面环境脚本）

- 不登录：`/x/player/wbi/v2` 返回 `need_login_subtitle: true`，字幕列表为空。
- 登录后：`/x/player/wbi/v2?aid=…&cid=…`（带 `credentials: 'include'`）能返回字幕列表，逐条 `fetch(subtitle_url)` 可以下载字幕 JSON，没有跨域问题。例：BV1kX546QEjG 的 ai-zh 共 299 句；BV1Gf4y1y7wc 的人工 zh-CN 91 句、en 95 句。
- 字幕 JSON 结构：`body: [{ from, to, content }]`，`content` 里可能有 `\n`。
- 字幕列表项有 `lan`、`lan_doc`、`type`、`ai_type`、`subtitle_url`：`lan` 以 `ai-` 开头的是 AI 字幕；**`ai_type: 0` 是原语言的 AI 识别，`ai_type: 1` 是 AI 翻译**（例：ai-zh 为 0，ai-en、ai-ja 为 1）。
- **多 P 视频的坑**：`window.__INITIAL_STATE__.videoData.cid` 始终是 **P1 的 cid**。第 2P 必须用 `pages[p-1].cid`（例：BV1ys411472E?p=2，videoData.cid = 10959711，正确值是 10959712）。
- 有的视频挂着**空字幕轨**（例：zh-Hans 只有 1 行空白）。
- B 站 AI 字幕同样会写错英文术语（例：Claude Code → `cloud code`、`cla code`）。

## 实现要求

### 一、扩展（`extension/`）

1. **纯逻辑放进新文件 `extension/bilibili-subtitles.js`**，以 `globalThis.vtBilibiliSubtitles` 导出，写法照 `popup-platforms.js`。`background.js` 用 `importScripts` 加载，测试用 `require` 引入。至少包含：
   - `resolveCid(pages, p)`：按分 P 取 cid，越界返回空。**不得使用 `videoData.cid`**。
   - `chooseTrack(subtitles)`：只考虑有 `subtitle_url` 的项，**跳过 `ai_type === 1`（AI 翻译）**。优先级与服务器现有的 `fetch_subtitle_segments` 一致：人工中文（`lan` 以 `zh` 开头）> 原语言 AI 字幕（`ai-` 开头且 `ai_type` 为 0）> 其他人工字幕。没有可选项返回空。
   - `toSegments(body)`：`{from,to,content}` → `{start,end,text}`；`\n` 及前后空白合并成一个空格；丢弃空文本和非法时间；`end` 不小于 `start`；最多 20000 句。
   - `subtitleOrigin(track)`：返回 `'ai'` 或 `'manual'`。
   - 空轨（`toSegments` 结果为空）要回退到下一个候选轨；所有候选都为空，视为读不到。
2. **注入页面的函数只负责网络请求**（`executeScript` 的 `func` 会被序列化，不能引用外部函数）：`world: 'MAIN'`，按 `location` 里的 BV 号和 `p` 调 `https://api.bilibili.com/x/web-interface/view?bvid=…` 拿 aid 和 pages，再调 `/x/player/wbi/v2`（失败再试 `/x/player/v2`），都带 `credentials: 'include'`。字幕 JSON 按选中的轨道分步下载。选轨、转换都在扩展里用上面的纯函数做。
3. **只注入发起请求的那个 B 站视频标签页**：标签页地址规范化后，BV 号和 `p` 必须与要提交的链接一致，否则不注入，直接走原流程。
4. `startBilibiliImport`：只在弹窗「当前页」入口下，先尝试读取字幕。成功就调 `/api/tasks/transcript-import`，请求体里的 `url` 是规范化后的视频链接（多 P 要保留 `p`），加上 `title`、`segments`、`language: 'auto'`，以及新字段 **`subtitle_origin`**。任何一步失败，包括导入接口返回 4xx，都**静默回退**到现有的 `/api/tasks/url`。
   成功时提示「已读取 B 站字幕（N 句），工作台正在整理」，回退时沿用现有文案。
5. **页面返回的数据一律当作不可信**：注入函数运行在 B 站页面里，页面脚本理论上能篡改结果。所有字段都要校验类型和上限，再交给纯函数处理。
6. **字幕地址带签名**，不得写进 `console`、`chrome.storage`、错误消息，也不得提交给服务器。
7. `manifest.json` 的 `version` 从 `0.18.4` 改为 `0.18.5`，别的都不动。

### 二、服务器

1. `videotranscriber/api/schemas.py` 的 `TranscriptImportInput` 新增 `subtitle_origin: Literal["", "ai", "manual"] = ""`（这个模型是 `extra="forbid"`）。
2. `videotranscriber/api/routes/intake.py` 的 `transcript_import`：**只有识别出 `source_type == "bilibili"` 时**才保存 `subtitle_origin`，其他来源一律存空字符串。
3. `videotranscriber/infrastructure/storage.py`：tasks 表新增 `subtitle_origin TEXT NOT NULL DEFAULT ''`，照已有列的写法补全建表、老库迁移、`create_task`、`row_to_task`。这个字段**不需要**在重新排队或内容更新时清空。
4. `videotranscriber/services/transcription.py` 的 `_process_imported`：调用 `_finalize_task` 时传 `correct_terms=(task.get("subtitle_origin") == "ai")`，不传参考片段。人工字幕、粘贴导入、YouTube 导入的行为完全不变。

**上线顺序约束**：扩展会发送新字段，旧服务器会以 422 拒绝，此时扩展回退到语音识别，功能不会坏，只是没效果。所以要先上线服务器，再分发扩展。代码里不需要为此额外处理，只要保证「4xx 会回退」有测试覆盖。

## 测试（只测「改错了会静默出问题」的；新断言都要做突变检查）

扩展（新增 `extension/tests/bilibili-subtitles.test.js`，`node --test`）：
- `resolveCid`：第 2P 取 `pages[1].cid`；越界返回空。突变检查：改成返回 `pages[0].cid`，测试必须变红。
- `chooseTrack`：人工中文 > 原语言 AI > 其他人工；`ai_type: 1` 永远不选；没有 `subtitle_url` 的不选。突变检查：去掉跳过 `ai_type: 1` 的判断，测试必须变红。
- `toSegments`：合并 `\n`、丢空行、时间非法的行、超过上限截断。
- 空轨回退到下一个候选轨。
- 如果「4xx 回退到 `/api/tasks/url`」「标签页不匹配就不注入」能用现有测试方式（参考 `xiaoe-flow.test.js`）覆盖，就补上；覆盖不了，写明原因。

服务器（`tests/`）：
- 带 `subtitle_origin: "ai"` 的 B 站导入会存下标记；非 B 站来源即使传了也存空。
- `_process_imported`：`ai` 时会调用术语校正，`manual` 或空时不调用。
- 老库（没有 `subtitle_origin` 列）打开后能正常读写。

不要写「某个字符串出现在源文件里」这类断言。

## 验证

```bash
.venv/bin/python -m pytest -q
node --test extension/tests/*.test.js
node --check extension/background.js extension/bilibili-subtitles.js
bash start_local.sh --check
```

**你的浏览器工具打不开 B 站视频页（上次被网址策略拦过），不用尝试真实浏览器验证。** 真实 B 站上的端到端验证，由 Claude 在部署后用用户的 Chrome 完成。

把以下内容写回本文件末尾：改了哪些文件、测试结果、突变检查结果、**没有**验证的部分。

## 边界

- 只动：`extension/background.js`、新建的 `extension/bilibili-subtitles.js`、`extension/manifest.json`（只改 version）、`extension/tests/`、`videotranscriber/api/schemas.py`、`videotranscriber/api/routes/intake.py`、`videotranscriber/infrastructure/storage.py`、`videotranscriber/services/transcription.py`、`tests/`。确实需要改弹窗文案时，允许动 `extension/popup.js`，并写明原因。
- 不改 `permissions`、`host_permissions`、`content_scripts`。
- 不读取、不打印、不保存任何 Cookie；不记录字幕地址。
- 不动前端 `frontend/`、`static/`、部署文件、`.env*`，不碰 `data/`。
- 本文件没写清楚、需要拍板的地方：停下来写进本文件，不要自己猜。

## Codex 接手检查：暂停，待确认来源标签页传递方式

- 已读取 `CLAUDE.md` 与本文件；当前分支确认为 `feat/bili-subtitles`。接手时已有的未提交改动只有本文件，已保留；未 commit、未 push、未部署。
- 发现要求与允许修改范围之间的冲突：要求三规定只注入发起请求的那个 B 站标签页，但 `extension/popup.js` 的 `startBackgroundImport`（当前第 461–466 行）只发送 `type`、`url`、`jobId`、`entry`，没有传递弹窗已持有的 `activeTab.id`。`extension/background.js` 的 `launchContext` 将弹窗识别为 `launchSource: 'popup'`，也没有来源视频标签页 ID。
- 后台重新查询当前活动标签页只能知道查询时的活动页，无法严格证明它就是发起请求的标签页；即使 BV 号和 `p` 相同，也可能是另一个标签页。因此没有自行采用这个替代方案。
- 建议的最小修改：允许在 `popup.js` 的消息逻辑中，仅为 B 站 `entry === 'current'` 请求增加 `tabId: activeTab.id`；后台验证它是合法整数，用 `chrome.tabs.get(tabId)` 核对规范化后的 BV 号和 `p`，随后仅向该 ID 注入；缺失、不匹配或标签页已关闭时直接沿用 URL 导入。这不涉及扩展权限变更。
- **待拍板：是否允许上述 `popup.js` 消息逻辑修改？** 当前「仅在确实需要改弹窗文案时允许动 `popup.js`」的边界没有授权这项修改，因此按用户要求在实现前暂停。
- 本次实际修改：仅在 `HANDOFF.md` 末尾追加接手检查与待决策事项，尚未修改业务代码、版本或测试。
- 测试结果：未运行交接要求的测试，因实现尚未开始；未进行突变检查。接手时本地 `127.0.0.1:8765/api/health` 无法连接，未启动或重启服务。
- 未验证：全部新增功能、真实 B 站浏览器流程、扩展重载、服务器迁移及端到端导入；未尝试打开 B 站。

## Claude 决定（2026-09-17）：批准上面提出的 `popup.js` 修改，继续实现

批准范围只限于以下内容，其余边界不变：

- `extension/popup.js` 只能在 **B 站、`entry === 'current'`** 的启动消息里增加 `tabId: activeTab.id`，别的平台、别的入口、别的弹窗逻辑一律不动。
- `background.js` 收到后：确认 `tabId` 是正整数，再用 `chrome.tabs.get(tabId)` 取标签页。标签页地址拿不到（包括没有权限读取 `url`）、已关闭、规范化后 BV 号或 `p` 与要提交的链接不一致，**任何一种情况都不注入，直接走原来的 `/api/tasks/url`**。
- 只向这个 `tabId` 注入，绝不改为「查询当前活动标签页」。
- 为「标签页不匹配 → 不注入、回退」补测试。如果现有测试方式覆盖不了，写明原因。

## Codex 实现结果（2026-09-17）：实现与自动验证完成，交还验收

已按上面的「Claude 决定」完成实现，来源标签页传递问题已解决，没有剩余待拍板事项。仍在 `feat/bili-subtitles`，未 commit、未 push、未部署。

### 改动文件与行为

- `extension/bilibili-subtitles.js`（新增）：分 P 解析、字幕轨优先级、排除 AI 翻译、字幕行转换、来源标记，以及 URL/类型/长度上限校验。人工中文优先，其次原语言 AI，再次其他人工字幕；最多输出 20000 句。
- `extension/background.js`：加载纯逻辑模块，仅对弹窗 `entry === 'current'` 的 B 站请求尝试读字幕。逐步检查指定标签页的 BV 号和 `p`，在 MAIN 中请求 view、player、所选字幕轨；wbi 接口失败后尝试旧 player 接口，空轨继续下一候选。成功提交规范化 URL、标题、字幕和来源标记；读取或导入失败（包括 4xx）静默回退原 URL 导入。页面请求有超时，字幕地址仅用于浏览器内下载，不存储、不打印、不发送到服务器。工作台凭据在途中切换时丢弃旧响应，也不再使用旧凭据回退提交。
- `extension/popup.js`：仅在 B 站「当前页」启动消息中附加 `tabId: activeTab.id`，其余弹窗逻辑和文案未改。
- `extension/manifest.json`：仅将版本改为 `0.18.5`；逐字段对比确认其余配置完全不变。
- `videotranscriber/api/schemas.py`、`videotranscriber/api/routes/intake.py`：接受限定取值的 `subtitle_origin`，只为 B 站来源保存，其他来源强制存空。
- `videotranscriber/infrastructure/storage.py`：补齐建表、旧库迁移、创建和读取；内容更新及重新排队保持来源标记。
- `videotranscriber/services/transcription.py`：仅 `subtitle_origin == 'ai'` 的导入字幕启用术语校正，不提供参考片段。
- `extension/tests/bilibili-subtitles.test.js`（新增）、`extension/tests/popup-completion-gate.test.js`：覆盖纯逻辑、序列化 MAIN 函数的模拟请求流程、空轨回退、4xx/网络失败、来源标签页校验，以及弹窗只为指定入口传递标签页 ID。
- `tests/test_transcript_import.py`、`tests/test_term_correction_pipeline.py`：覆盖来源隔离、字段校验、真实处理链中的术语校正开关及旧库迁移。
- `tests/test_workbench_dialogs_contract.py`：移除旧的“五个字段”硬编码检查，按实际 Pydantic 模型核对允许字段，并通过真实模型校验确认额外字段仍被拒绝。

### 本次验证结果

- `.venv/bin/python -m pytest -q`：**1146 passed**；4 条既有 FastAPI `on_event` 弃用警告。首次执行发现旧字段契约测试未适配，同时 6 个 HTTP 测试受沙箱端口限制；修正契约后，在允许绑定本地端口的环境完整重跑通过。测试隔离仍由原有 `conftest.py` 强制执行，未修改安全夹具。
- `node --test extension/tests/*.test.js`：**57 passed**。
- `node --check extension/background.js extension/bilibili-subtitles.js`：通过；另逐文件检查新模块、`popup.js` 和两个修改的 JS 测试文件，均通过。
- `bash start_local.sh --check`：通过。为遵守不读取 `.env*`、不接触真实 `data/` 的要求，使用 `START_LOCAL_CONFIG=/dev/null` 和临时数据目录；沙箱禁止端口绑定后，通过工具授权在允许绑定端口的环境完成。
- 使用相同隔离方式启动 Web 与独立 worker，`/api/health` 返回 `ok=true`、活跃 worker 为 1；检查后已停止临时进程并删除临时运行目录。
- `git diff --check`：通过；改动范围符合本交接及追加批准，未改扩展权限、前端、部署文件或真实数据。

### 突变检查结果

在临时源码副本中运行，不修改工作区实现。**54 项行为突变均被测试检出**，包括：P2 错取 P1、放行 AI 翻译、颠倒选轨优先级、错误来源标记、保留空文本或非法时间、移除长度/数量限制、失去空轨回退、忽略导入接口失败、跳过标签页匹配、错误入口触发读取、传错 CID、缺失旧 player 回退、页面请求不带 credentials、丢失 URL 规范化、将字幕地址提交到服务器、弹窗漏传或错传 tabId、服务器来源隔离失效、遗漏迁移或标记读写、AI/人工校正开关颠倒、误传参考片段、schema 放行未知字段。

最初有两项突变未被检出：超长 URL 样本自身格式无效、非法标签页 ID 被模拟接口提前拦截。已分别改成格式合法但超长的 URL、断言非法 ID 在调用标签页 API 前就被拒绝；这两项再次检查均失败，正常实现通过。临时突变副本和检查脚本已清理。

### 没有验证的部分

- 按要求未尝试真实 B 站浏览器验证，也未在 Chrome 中重新加载扩展。自动测试不能证明真实登录态、CORS、B 站接口和字幕下载当前可用，也不能证明实际导入耗时。
- 未调用真实 AI 服务，未验证术语校正效果；仅验证是否进入校正流程及不传参考片段的契约。
- 未迁移真实本地或生产数据库，未读取真实 `.env*` 配置；迁移与服务启动仅在临时目录验证。
- 真实 B 站端到端验收仍由 Claude 在后续获准部署后使用用户 Chrome 完成；仍须先上线服务器，再分发扩展。

## Claude 验收（2026-09-17）：通过，附一处修正；待用户批准发布

### 已验证

- 改动范围在授权之内（含已批准的 `popup.js` 一行，`tests/test_workbench_dialogs_contract.py` 属于 `tests/`）；`manifest.json` 只改了 version，权限没动。
- 逐行审阅：服务端只接受限定取值，非 B 站来源强制存空；扩展对页面数据逐项校验，每一步都重新核对标签页 URL，失败一律静默回退到 `/api/tasks/url`；字幕地址不进存储、日志或请求体。
- `.venv/bin/python -m pytest -q`：1146 passed；`node --test extension/tests/*.test.js`：57 passed；`node --check` 通过；`bash start_local.sh --check` 通过。

### Claude 做的修正（发现的真实风险）

原实现下载字幕 JSON 时也带了 `credentials: 'include'` 和 `redirect: 'error'`，而实测成功的读取方式是不带 Cookie 的普通请求。字幕地址本身带签名，不需要 Cookie；如果字幕 CDN 返回 `Access-Control-Allow-Origin: *`，带 Cookie 的跨域请求会被浏览器拦截，功能就会**静默地永远回退到语音识别**，自动测试发现不了。
- `extension/background.js`：`api.bilibili.com` 的接口请求仍然用 `include` + `redirect: 'error'`；**字幕文件下载改为 `credentials: 'omit'`**，允许跳转。
- `extension/tests/bilibili-subtitles.test.js`：分别断言接口请求为 `include`、字幕下载为 `omit`。突变检查：把字幕下载改回 `include`，测试变红；恢复后 57 passed。

### 未验证

- 真实 B 站端到端（登录态、字幕 CDN 的真实 CORS 行为、导入耗时）。Claude in Chrome 这次被「无法确认网站安全类别」的检查连续拦截，没有测成。需要在部署服务器、重新加载扩展之后测。
- 已知的小问题：视频以前转过时，导入接口返回 `duplicate`，但弹窗仍显示「已读取 B 站字幕（N 句）」，而打开的是原来那个任务。不影响功能，后续再改文案。

### 发布顺序（每一步先征得用户同意）

1. 在 `feat/bili-subtitles` 提交，合并进 `main`，用 `deploy/ship.sh` 发布服务器（新字段向后兼容）。
2. 用户在 `chrome://extensions` 里重新加载扩展（0.18.5），Claude 在真实 B 站视频上做端到端测试。
3. 测试通过后，其他用户再更新扩展。
