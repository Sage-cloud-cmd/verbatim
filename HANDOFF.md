# 当前任务：模型设置——测试不再卡住 + 一键获取模型列表

## 背景（已验证）

- 线上站长在「模型设置」的备用栏点「测试连接」，约 3 分钟后才返回 502（`POST /api/me/model-settings/asr_backup/test`，09:12 点击，09:15:29 返回）。
- 原因：
  - `openai_asr._request` 与 `dashscope_asr._request` 在测试时沿用正式转录的策略：单次等待 60 秒、失败重试 3 次，最长约 186 秒；
  - nginx `proxy_read_timeout` 为 600 秒，不会提前断开；
  - 前端 `AiSettingsDialog.tsx` 在测试期间把三栏和「关闭」全部禁用，按钮上没有进行中提示，结果显示在弹窗最底部。
- 服务器到 `api.siliconflow.cn`、`dashscope.aliyuncs.com` 的网络正常：无效 Key 的测试 0.6 秒内返回 `credential 401`。有效 Key 为什么超时，没法验证（不能用真实 Key），所以要改测试方式，不去猜原因。
- 保存本身不调用服务商。站长现在可以跳过测试直接保存。

## 目标

1. 「测试连接」20 秒内一定有结果；只锁住当前这一栏；结果显示在这一栏里。
2. 新增「获取模型列表」：用户填好 Key 后，一键拉取该平台可用的模型，从下拉框里选。已知服务商不填 Key 也能直接看到推荐模型。
3. 顺手减少操作步骤（见第三部分）。

## 一、后端（`videotranscriber/services/user_models.py`、`integrations/openai_asr.py`、`integrations/dashscope_asr.py`、`api/routes/model_settings.py`）

1. **测试模式**：`test_connection` 与新接口共用一套「探测」请求策略。
   - 每次请求 `timeout=10`，**不重试**，整次测试的总时限 20 秒。
   - 读取响应仍然走 `read_limited`。
   - 正式转录的 60 秒、3 次重试保持不变。
2. **OpenAI 兼容语音识别的测试**改为 `GET {base_url}/models` 并带上 Key：
   - 返回 200 即视为 Key 有效。如果列表不为空、但里面没有当前填写的模型名，返回 `{ok: true, model_missing: true}`，前端显示「连接正常，但平台上没有找到这个模型名」。
   - `/models` 返回 404 或 405 时，退回原来的「上传 2 秒静音」测试（同样按探测策略：10 秒、不重试）。
3. **百炼测试**的流程不变（上传策略 → 上传 → 识别，400 `CLIENT_ERROR` 视为连通），只把请求策略换成探测模式。
4. **新接口** `POST /api/me/model-settings/{slot}/models`：
   - 请求体与测试接口相同（`provider`、`base_url`、`model`、`key`）。
   - `key` 留空时使用已保存的 Key，规则与 `_draft` 相同：服务商或接口地址一变，就不能复用已保存的 Key。
   - 限流共用 `ai-test` 规则。
   - 返回 `{models: [id...], filtered: bool}`。
   - 按服务商取列表：
     - **百炼 语音识别**：不联网，直接返回内置列表 `["qwen-audio-3.0-asr-flash"]`。只列当前适配器实测可用的模型，filetrans 类模型不能用。
     - **硅基流动**（`https://api.siliconflow.cn/v1`）：语音识别栏请求 `GET /models?sub_type=speech-to-text`，AI 栏请求 `?sub_type=chat`。参数已按官方文档核对。
     - **其他 OpenAI 兼容**：`GET /models` 后在本地过滤。
       - 语音识别栏保留名称匹配 `asr|whisper|transcri|sensevoice|paraformer|stt` 的模型（不区分大小写）。
       - AI 栏排除名称匹配 `embed|rerank|tts|whisper|asr|image|video|moderation` 的模型。
       - 过滤后为空时返回全部，并设 `filtered: false`。
   - 安全要求：
     - 调用前用 `validate_base_url` 重新校验接口地址；
     - 不跟随重定向；
     - 响应最大 4MB，用 `read_limited`；
     - 模型 id 必须匹配 `^[\x20-\x7e]{1,100}$`，去重、排序，最多返回 1000 个；
     - 服务商返回的错误内容不回传给前端，只返回 `kind` 和 `code`（与测试接口一致）。

## 二、前端（`frontend/src/dialogs/AiSettingsDialog.tsx`、`modelSettings.ts`、`api/modelSettings.ts`）

1. **按栏锁定**：
   - 测试、获取列表、保存都只禁用当前这一栏，其他栏照常可用；
   - 按钮上显示「测试中…」「获取中…」「保存中…」；
   - 结果显示在这一栏的按钮下方：成功和失败用不同样式，并加 `role="status"`；
   - 请求 35 秒没有返回就主动中止，显示「服务商没有响应，请稍后再试」；
   - 关闭弹窗时中止正在进行的请求。
2. **模型选择**：
   - 模型名改为下拉框，分两组：
     - 「推荐」：内置，不需要 Key。百炼是 `qwen-audio-3.0-asr-flash`（说明「英文术语最准」）；硅基流动是 `Qwen/Qwen3-ASR-1.7B`（说明「速度快」）；
     - 「平台上的模型（N）」：获取后填入，与推荐组去重。
   - 下拉框最后一项是「手动输入…」，选中后显示文本框。已保存的模型不在列表里时，直接显示文本框并填好原值。
   - 模型名标签旁放「获取模型列表」按钮。没填 Key 且没有已保存的 Key 时，提示「先填写 Key」，不发请求。
3. **AI 栏也加服务商预设**：
   - 选项：硅基流动（`https://api.siliconflow.cn/v1`）、阿里百炼兼容模式（`https://dashscope.aliyuncs.com/compatible-mode/v1`）、DeepSeek（`https://api.deepseek.com`）、其他 OpenAI 兼容；
   - 模型名不预填，引导用户「获取模型列表」后选择；
   - 已保存的配置按接口地址反推出对应的预设。

## 三、减少步骤

1. **「保存」先验证再保存**：
   - 点保存后先走测试（显示「验证中…」），通过后再保存；
   - 验证失败时显示原因，并把按钮换成「仍然保存」，点击后直接保存，不再验证；
   - 去掉单独的「测试连接」按钮。
2. **Key 输入框下方加「去获取 Key ↗」链接**（新标签打开，`rel="noopener noreferrer"`）：
   - 百炼：`https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key`
   - 硅基流动：`https://cloud.siliconflow.cn/account/ak`
   - 两个链接都已按官方文档核对；其他服务商不显示。
3. **备用栏在没有保存过配置时，默认选硅基流动**；主用栏仍默认百炼。

## 边界

- 不改正式转录的重试与超时策略，不改 worker 的回退顺序。
- 不改 SSRF 校验规则。`validate_base_url` 只调用，不修改（Clash Fake-IP 兼容要求）。
- 不读 `.env`、`.env.local`，不使用任何真实 Key。浏览器验证用无效 Key（例如 `sk-invalid-test`）打硅基流动：应在几秒内显示「Key 无效或没有权限」。
- 不对真实 `data/` 运行测试。

## 验收

- `.venv/bin/python -m pytest -q` 全部通过。新增断言需要经过突变检查：
  - 探测模式只发 1 次请求，并且单次超时不超过 10 秒；
  - 接口地址改了之后，获取列表不会复用已保存的 Key；
  - 模型 id 的清洗与数量上限；
  - 硅基流动请求带正确的 `sub_type`；
  - 其他 OpenAI 兼容服务商的过滤规则，以及过滤后为空时退回全部；
  - `/models` 返回 404 时退回静音测试。
- `cd frontend && npm test && npm run build`，`static/app/` 重新构建并入库。
- 真实浏览器验证（本地 `bash start_local.sh`，375px 手机宽度和桌面宽度各一遍）：
  - 选硅基流动后不填 Key，下拉框里已有推荐模型；
  - 填无效 Key 点「获取模型列表」和「保存」，几秒内在这一栏显示失败原因，其他栏可以操作，并且出现「仍然保存」；
  - 选「手动输入…」后出现文本框。
- 完成后把已验证和未验证事项写回本文件。

## 仍然有效的决定与已知事项

- Key 由每个用户在界面里自己填写，Claude 不读取、不显示、不代填。
- 上线后还要做：站长填好百炼（主用）和硅基流动（备用）的 Key，提交一个无字幕视频，Claude 到 worker 日志确认 `engine=dashscope`。
- 另开任务：术语校正会把正确的新产品名改错（`HyperFrames → Remotion`、`Hermes → Harness`）。

## Codex 实施回写（2026-09-18，待 Claude 验收）

### 已完成

- 后端探测与模型列表：
  - `videotranscriber/integrations/openai_asr.py`：新增 10 秒单请求、20 秒总预算、无重试、4MB 上限的探测请求；OpenAI 兼容 ASR 改用 `GET /models` 验证 Key，并在 404/405 时退回静音上传；增加模型列表与最小 AI chat 探测。
  - `videotranscriber/integrations/dashscope_asr.py`：百炼测试改走同等探测预算，正式转录原有 60 秒、3 次重试保持不变。
  - `videotranscriber/services/user_models.py`、`videotranscriber/api/routes/model_settings.py`、`videotranscriber/services/content.py`：新增 `POST /api/me/model-settings/{slot}/models`、已保存 Key 的同服务商/同地址复用规则、模型 id 清洗/去重/排序/1000 上限、硅基流动 `sub_type`、其他兼容平台的 ASR/AI 本地过滤与空结果回退；测试接口返回 `model_missing`。
- 前端模型设置：
  - `frontend/src/dialogs/AiSettingsDialog.tsx`、`frontend/src/dialogs/modelSettings.ts`、`frontend/src/dialogs/dialogs.module.css`、`frontend/src/api/modelSettings.ts`、`frontend/src/api/ai.ts`：改为每栏独立锁定和栏内状态；35 秒客户端中止并在关闭时取消；保存先验证、失败后显示「仍然保存」；模型推荐/平台列表/手动输入；AI 服务商预设；Key 获取链接；备用默认硅基流动。
  - `package.json` 增加前端 `npm test` 脚本，使交接中的 `cd frontend && npm test` 可直接运行。
  - `static/app/` 已重新构建；旧哈希资源由 Vite 删除并生成当前哈希资源（`AiSettingsDialog-DHnd4BUA.js`、`admin-DYI-Bkru.js`、`aiSettings-BzZqVk9p.js`、`aiSettings-DNTmd0Zq.css`、`detail-D70564h9.js`、`workbench-DNBqbznd.js`），对应 HTML 已更新。
- 测试文件：`tests/test_user_models.py`、`tests/test_openai_asr.py`、`tests/test_dashscope_asr.py`、`tests/test_asr_model_parameters.py`、`tests/test_model_ai_probe_classification.py`、`frontend/tests/model-settings.test.ts` 已按新契约更新/补充。

### 验证结果

- `.venv/bin/python -m pytest -q`：`1387 passed`（4 条既有 FastAPI `on_event` 弃用警告）。完整套件需要绑定 `127.0.0.1` 的既有集成测试已在允许本机端口的环境重跑通过。
- `cd frontend && npm test && npm run build`：前端 `412 passed`；TypeScript 检查与 Vite 构建通过，`static/app/` 已同步。
- `git diff --check`：通过。
- 隔离本地实例 `/api/health`：`ok=true`、worker `ok=true`；实例使用 `/dev/null` 启动配置和 `/tmp` 临时数据目录，结束后已停止并删除。
- 真实 `data/app.db`：实施前后修改时间均为 `2026-09-17 05:49:17 -0700`，未变化。
- 定向突变检查均成功变红并已恢复：探测超时超过 10 秒、探测重试、地址变化仍复用 Key、1000 上限放宽、硅基流动错误 `sub_type`、过滤后不回退全部、遗漏 `whisper` 过滤、404 不执行静音回退。

### 真实浏览器已验证

- 使用 Chrome 和隔离临时账号，分别在 375×812 与 1440×900 验证；375px 下页面宽度和弹窗宽度分别为 375px/351px，桌面下为 1440px/720px，均无横向溢出。
- 主用栏切换硅基流动且不填 Key 时，推荐组直接显示 `Qwen/Qwen3-ASR-1.7B · 速度快`；备用栏无保存配置时默认硅基流动；AI 栏显示四个服务商预设且不预填模型。
- 选择「手动输入…」后文本框可见且可编辑。
- 备用栏输入 `sk-invalid-test`：获取模型列表和保存验证都在约 0.3 秒显示栏内 `Key 无效或没有权限（401）`；保存按钮变为「仍然保存」；请求期间只有备用栏被禁用，主用栏仍可操作。
- Key 获取链接、成功/失败状态样式、按钮进行中文案和关闭按钮均在两种宽度下可见。

### 未验证

- 未使用任何真实 Key，因此没有验证有效百炼/硅基流动账号的成功模型列表、成功保存后真实转录或 `model_missing` 的线上供应商响应；这些仍按上面的上线后步骤由 Claude/站长完成。
- 未部署、未提交、未推送。

## Claude 验收（2026-09-18）：通过，待发布

- 验收时修了三处：
  1. OpenAI 兼容的请求（设置页探测、模型列表和正式转录）都带上 `OUTBOUND_UA`。这个常量从 `content.py` 移到了 `infrastructure/http_limits.py`。原因：套了 Cloudflare 的中转站会拦截 python-urllib 默认 UA，返回 403，被误报成「Key 无效」。
  2. 硅基流动的测试连接改为带 `sub_type=speech-to-text`，避免不带分类的列表里没有语音模型，误报「平台上没有这个模型」。
  3. 百炼的「去获取 Key」链接改为官方文档 `https://help.aliyun.com/zh/model-studio/get-api-key`。控制台域名里含 `console.`，会触发弹窗源码契约测试；按安全边界不改那条测试，也不拆字符串绕开它。
- 新增 2 条测试（UA、硅基 `sub_type`），都做过突变检查：去掉修复后测试变红。
- 结果：
  - `pytest` 全部通过；
  - 前端 412 条测试全部通过，构建成功；
  - 扩展测试 57 条全部通过；
  - 真实 `data/app.db` 的修改时间没有变化。
- 在隔离实例（临时数据目录）里做了浏览器验证：
  - 375px 和桌面宽度下都没有横向溢出；
  - 三栏默认值、推荐模型、四个 AI 预设都正确；
  - 备用栏填无效 Key 后，「获取模型列表」和「保存」约 0.3 秒就在本栏显示「Key 无效或没有权限（401）」，并出现「仍然保存」；
  - 请求期间只锁住备用栏，主用栏可以操作。
