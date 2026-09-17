# 当前任务：云端识别加上硅基流动兜底；每个任务标明用哪个模型转录；站长工作台加通知铃铛

分支：`feat/cloud-asr`。不 commit、不 push、不部署。

## 当前状态（上一步 Claude 已验收）

上一步「百炼 `qwen-audio-3.0-asr-flash` 接入 + 失败退回本地」已通过验收，改动**尚未提交**，仍在工作区。本任务在此基础上继续，**不要回滚或重写**：
`videotranscriber/integrations/dashscope_asr.py`、`videotranscriber/domain/transcript_sentences.py`、`videotranscriber/services/transcription.py`、`deploy/env.example`、`conftest.py`、`tests/test_dashscope_asr.py`。

Claude 的验收结果：
- 后端 1217、扩展 57 个测试全部通过。
- 真实调用百炼（3 分 41 秒音频）：24 秒完成，共 91 句，时间戳契约正确，`agents.md` 没有被切断，日志里没有 Key、`oss://`、签名或识别文本。
- 用错误的 Key 调用：1.2 秒内失败，退回本地引擎。
- 发现一处不足，本任务一并修复：回退日志只写 `fallback=DashScopeError`，看不出是欠费、Key 错误还是网络问题。

## 用户能看到的效果

1. **识别顺序**：百炼 → 硅基流动 `Qwen/Qwen3-ASR-1.7B` → 本地 SenseVoice。前一个失败立刻换下一个，**不等站长处理**，任务照常完成。
2. **每个任务标明转录方式**：任务详情页显示「转录：阿里百炼 qwen-audio-3.0-asr-flash」这类文字。所有能看这个任务的人都能看到，但**只显示用了哪个模型，不显示失败原因**。字幕导入的任务显示「B 站 AI 字幕」「B 站人工字幕」或「导入字幕」。旧任务没有记录，就不显示。
3. **站长的通知铃铛**（参照微信的红点角标）：
   - 工作台顶栏右侧放一个 🔔 按钮，**只有站长看得到**。有未处理事项时，铃铛右上角显示红色圆形数字角标，超过 99 显示「99+」；没有就不显示角标。
   - 点开是一个通知面板，分两栏：
     - **需要处理**：百炼或硅基流动因为**余额不足、免费额度用完、Key 无效或没有权限**而失败。每家一条，写明问题、首次和最近发生时间、受影响任务数、去哪里处理。这类条目**不能标为已读或删除**，同一家下一次调用成功后自动消失。
     - **转录记录**：最近 20 个**没有用首选模型**的任务。每条写明时间、最终用的模型，以及前面哪家、因为什么没用上（余额不足 / Key 无效 / 临时故障 / 返回异常）。任务属于站长本人时显示标题并可以点进详情；属于其他用户时只写「其他用户的任务」，**不显示标题**。
   - 角标数字 = 需要处理的条数 + 站长上次打开面板之后新增的转录记录数。打开面板就把转录记录标为已读；「需要处理」的条目不受影响，照样计入角标。
4. 配置了云端识别后，本地兜底**只用 SenseVoice，不再退到 whisper**，上线后就可以删掉服务器上的 whisper medium（1.5G）。

## 已确定、不要改的决定

- 配置改为有序列表：`ASR_CLOUD=dashscope,siliconflow`，用逗号分隔，按顺序尝试。只允许这两个值且不能重复，留空表示关闭，其他写法抛 `PipelineError`（写法照现有校验）。某一家**没有配 Key 就跳过**（`DASHSCOPE_API_KEY`、`SILICONFLOW_API_KEY`），跳过不算失败，不记入转录记录，也不触发提醒。
- 仍然是**整条任务按服务商二选一**：某一家任何一段失败，就放弃它的全部结果，整个文件交给下一家处理。
- 「需要处理」只收两类失败：**billing**（余额、额度）和 **credential**（Key、权限）。限流、5xx、网络、超时（**transient**）和返回格式不对（**invalid**）只写进转录记录，不进「需要处理」。
- 只用 Python 标准库，不新增依赖。铃铛、角标和面板沿用现有的视觉风格和组件（`frontend/src/components/` 里的 Dropdown/Dialog/Tooltip 等），不引入新的 UI 库，不用 emoji 当图标，按现有图标写法画一个铃铛。
- 百炼适配器已经验收过的行为（切段、上传校验、重试、断句、日志安全）保持不变，只增加错误分类。

## 已实测的接口事实

**百炼**（错误码取自官方文档，未实测）：欠费返回 `Arrearage`（HTTP 400）；免费额度用完且开启「用完即停」时返回 `AllocationQuota.FreeTierOnly`（HTTP 403）；Key 无效返回 HTTP 401 或 `InvalidApiKey`。错误响应是 JSON，错误码在 `code` 字段。

**硅基流动**（2026-09-17 真实调用）：
- `POST https://api.siliconflow.cn/v1/audio/transcriptions`，请求头 `Authorization: Bearer <key>`，multipart 表单字段 `model=Qwen/Qwen3-ASR-1.7B` 和 `file`（16kHz 单声道 wav 可用）。
- 成功返回 `{"text": "...", "usage": {"type": "duration", "seconds": N}}`，**没有任何时间戳**。
- 账户余额为 0 时返回 **HTTP 402**（实测）。单文件不超过 1 小时、50MB。
- 按 VAD 切成 ≤20 秒的小段（参数与 `_transcribe_sensevoice` 相同），4 路并发：3 分 41 秒的音频共 12 段，2.5 秒完成。

## 实现要求

### 一、错误分类（两个适配器共用）

- 在 `videotranscriber/domain/` 下新建小模块，定义云端识别失败的分类：`billing`、`credential`、`transient`、`invalid`。异常对象带 `provider`、`kind`、`code` 三个字段。
  - `code` 只能是 HTTP 状态码，或者服务商返回的 `code` 字段，而且必须完整匹配 `^[A-Za-z][A-Za-z0-9._]{0,63}$`。服务商返回的 `message` 等文字**一律不保存、不记录**。
- 百炼：`Arrearage`、`AllocationQuota.FreeTierOnly` → billing；HTTP 401、`InvalidApiKey`，以及其他 403 → credential；429、5xx、网络、超时 → transient；其余 → invalid。读错误响应里的 `code` 时，响应体最多读 16KB，读不到或解析失败就只按状态码分类。
- 硅基流动：402 → billing；401、403 → credential；429、5xx、网络、超时 → transient；其余 → invalid。
- 回退日志改为 `transcription task=%s engine=<provider> fallback=<kind>:<code>`。

### 二、新文件 `videotranscriber/integrations/siliconflow_asr.py`

```python
def transcribe(path: Path, api_key: str, *, vad_model: Path, on_progress=None) -> list[dict]:
```
- 写法对齐 `dashscope_asr.py`：
  - ffmpeg 转 PCM，VAD 切出 ≤20 秒的说话片段；
  - 在内存里编码成 wav 再上传，**不写临时文件**；
  - 4 路并发，超时、重试、退避都与百炼一致；
  - 禁止自动重定向；
  - 进度回调在调用线程里执行，保证 `ClaimLost` 能正常抛出。
- **时间戳**：把每个 VAD 片段 `[begin, end]` 返回的文本，用 `_sentence_boundary` 逐字切成小句，再按「去掉空白后的字符数」比例把片段时长分给各小句。输出契约与现有引擎一致（float，`end > start`，时间递增，没有空句），并且**拼回去一个字都不少**。
- 单个片段返回空文本不算失败，直接跳过；如果所有片段都是空文本、而音频时长超过 5 秒，按 invalid 处理。

### 三、调用链与任务记录（`videotranscriber/services/transcription.py`）

- 按 `ASR_CLOUD` 的顺序，依次尝试配了 Key 的服务商。成功就返回结果，语种判断沿用现有规则。
- 所有云端都失败或被跳过后，走本地：
  - `ASR_CLOUD` 非空，并且 `TRANSCRIBE_ENGINE=sensevoice`：**只用 SenseVoice 的结果**，不管语种和拉丁字母比例这两道判断，也不调用 whisper，日志写 `gates=cloud_configured`。任务语言不是 auto/zh/yue 时同样如此。
  - 其他情况：保持现有行为。
- `transcribe_media` 的返回值要带上「转录方式」：用了哪个引擎（`dashscope` / `siliconflow` / `sensevoice` / `faster-whisper`），以及前面失败了哪些服务商、每家的 kind，例如 `[{"provider": "dashscope", "kind": "billing"}]`。具体用元组加一项还是返回小对象，你来定，但所有调用方（`_process_bilibili` 的音频分支、`_process_douyin_audio`、上传/链接分支）都要同步更新。
- 任务表新增两列，迁移写法照 `subtitle_origin`：
  - `asr_engine TEXT NOT NULL DEFAULT ''`：取值只能是 `dashscope`、`siliconflow`、`sensevoice`、`faster-whisper`、`subtitle`。
  - `asr_fallbacks TEXT NOT NULL DEFAULT '[]'`：JSON 数组，每项只有 `provider` 和 `kind` 两个字段。
  - 语音识别成功时写入这两列，**不改变 `content_revision`**。字幕通路（`_process_imported`，以及 B 站服务端字幕分支）写 `asr_engine=subtitle`。
  - 两列都通过 `row_to_task` 返回给前端。
- `ClaimLost` 照常抛出。

### 四、「需要处理」的状态存储

- 用 `storage.py` 现有的 `get_setting` / `set_setting`，键名 `asr_alerts`，值是 JSON：`{"dashscope": {...}, "siliconflow": {...}}`。每家的结构是 `{"kind", "code", "first_at", "last_at", "affected"}`。
  - billing 或 credential 失败：没有记录就新建，`affected` 记 1；已有记录就更新 `kind`、`code`、`last_at`，`affected` 加 1。
  - 同一家调用成功：删除这家的记录。transient 和 invalid 失败不改动记录。
  - 两个 worker 同时写时计数可能少算一次，可以接受，不加锁，也不建新表。写入失败只记日志，**不影响任务本身**。
- 已读时间点用 setting `asr_notice_read_at` 保存（ISO 时间）。
- 读写逻辑集中放到一个 service 里（例如 `videotranscriber/services/asr_notices.py`）。

### 五、站长通知接口（放在 `/api/admin/` 下，沿用现有的站长鉴权）

- `GET /api/admin/notifications` 返回：
  ```json
  {"alerts": [{"provider", "kind", "code", "first_at", "last_at", "affected"}],
   "events": [{"task_id", "own": true/false, "title": "仅 own 时有值，否则为空字符串", "finished_at", "engine", "fallbacks": [{"provider", "kind"}]}],
   "unread": 整数}
  ```
  - `events` 取 `asr_fallbacks` 非空的任务，按 `finished_at` 倒序，最多 20 条。`own` 表示任务属于当前站长。**非本人的任务 `title` 必须是空字符串**，`task_id` 可以返回但前端不渲染成链接。
  - `unread` = `alerts` 的条数 + `finished_at` 晚于 `asr_notice_read_at` 的转录记录数。后端返回真实数字，超过 99 时由前端显示为「99+」。
- `POST /api/admin/notifications/read`：把 `asr_notice_read_at` 设为当前时间，返回新的 `unread`。
- 普通用户访问这两个接口必须被拒绝（现有的 `/api/admin/` 中间件已经负责，写测试确认）。

### 六、前端

- **铃铛**（`frontend/src/workbench/TopBar.tsx` 或新组件）：只有 `role === "admin"` 时渲染。
  - 数据来源 `GET /api/admin/notifications`，页面可见时每 60 秒刷新一次，切回标签页时也刷新。
  - 角标：`unread > 0` 时显示红色圆形数字（超过 99 显示 `99+`），位置在铃铛右上角，参照微信图标上的红点角标。
  - 按钮要有可读的 `aria-label`，例如「通知，3 条未读」。
- **通知面板**：点击铃铛打开，用现有的 Dropdown 或 Dialog 组件，手机宽度下不能出现横向滚动。
  - 「需要处理」栏的文案：
    - 百炼 billing：「阿里百炼余额不足或免费额度已用完，语音识别已自动改用备用模型。」链接到 `https://bailian.console.aliyun.com/`，并写明「充值：阿里云控制台 → 费用与成本 → 充值汇款」。
    - 硅基流动 billing：「硅基流动余额不足，已无法作为备用模型。」链接到 `https://cloud.siliconflow.cn/`。
    - credential：「<服务商> 的 API Key 无效或没有权限，请检查服务器配置。」不附链接。
    - 每条都显示首次发生时间、最近发生时间和受影响的任务数。
  - 「转录记录」栏：每条写成「<时间> · 用 <模型名> 转录 · <服务商>：<原因>」。本人的任务显示标题，点击进入详情；其他用户的任务写「其他用户的任务」。没有记录时显示「暂无」。
  - 打开面板时调用 read 接口，然后刷新角标。
- **任务详情页**（`frontend/src/detail/`）：在现有的任务信息区域显示一行「转录：<名称>」，`asr_engine` 为空时不显示。名称映射（放在一个纯函数里，方便测试）：
  - `dashscope` → 阿里百炼 qwen-audio-3.0-asr-flash
  - `siliconflow` → 硅基流动 Qwen3-ASR-1.7B
  - `sensevoice` → 本地 SenseVoice
  - `faster-whisper` → 本地 Whisper
  - `subtitle`：`source_type` 是 bilibili 时，按 `subtitle_origin` 显示「B 站 AI 字幕」或「B 站人工字幕」；其他情况显示「导入字幕」
- 改完要重新构建 `static/app/`（`npx vite build`），构建产物入库。

### 七、配置

- `deploy/env.example`：把 `ASR_CLOUD` 的说明改成有序列表写法；加上 `SILICONFLOW_API_KEY=`；写明「配置云端识别后，本地只用 SenseVoice 兜底」。
- `conftest.py`：在无条件清除的环境变量里加上 `SILICONFLOW_API_KEY`。

## 隐私与安全边界（沿用上一步，必须遵守）

- 发给服务商的只有音频内容本身，不发标题、链接、用户信息、Cookie。
- 日志、数据库（包括 `asr_alerts`、`asr_fallbacks`）、接口响应、异常消息中，**都不得出现** API Key、`oss://` 地址、签名 URL、服务商返回的 message、识别出的文本。
- 站长通知接口**不得返回其他用户任务的标题**。
- 小鹅通和抖音的临时媒体规则不变，原有「转完即删」的 `finally` 逻辑不动。
- 请求只发往 `dashscope.aliyuncs.com`、通过校验的百炼上传地址，以及 `api.siliconflow.cn`。

## 测试（全部模拟网络，不得真实请求任何服务商）

只测改错了会静默出问题的行为，每条断言都要做突变检查：
1. **分类**：上面列出的每个状态码、`code` 都映射到正确的类别；不合规的 `code` 被丢弃；服务商返回的 message 不出现在异常、日志和数据库里。
2. **调用链**：按 `ASR_CLOUD` 顺序尝试；没有 Key 的服务商被跳过，且不写入 fallbacks；前一家失败时用下一家的结果；全部失败才走本地；`ClaimLost` 正常抛出；任务记录中的 `asr_engine` 和 `asr_fallbacks` 正确。
3. **本地兜底**：配置了云端识别、且引擎是 sensevoice 时，拉丁字母比例超标也不调用 whisper；没有配置云端识别时，现有路由不变。
4. **硅基流动**：按比例分配出的时间戳递增、没有空句、拼接后不丢字；返回 402 时映射为 billing。
5. **需要处理**：billing/credential 失败会新建或累加记录；同一家成功后清除；transient 失败不改变记录；写入失败不影响任务结果。
6. **接口**：`events` 中其他用户任务的 `title` 为空；`unread` 按已读时间点计算，read 接口会更新它；普通用户访问两个接口被拒绝。
7. **前端**（`frontend/tests/`）：
   - 角标数字，以及超过 99 时显示 `99+`；`unread = 0` 时没有角标；
   - 非站长不渲染铃铛；
   - 引擎名称映射函数覆盖全部取值。

## 验收标准

```bash
.venv/bin/python -m pytest -q
( cd frontend && node --test tests/*.test.ts )
node --test extension/tests/*.test.js
```
- 全部通过；`static/app/` 与源码同步；改动只限本任务涉及的文件。
- Codex 完成后在本文件末尾追加：改了哪些文件、测试结果、做过哪些突变检查、是否偏离本说明及原因。
- 两家服务商的真实调用端到端验证，以及铃铛、面板、详情页在真实浏览器（含手机宽度）里的效果，由 Claude 负责验证。Codex 不要读取 `.env` / `.env.local`。

## 之后（不在本任务范围内）

- 上线：用户在服务器 `.env` 里填写 `ASR_CLOUD=dashscope,siliconflow`、`DASHSCOPE_API_KEY`、`SILICONFLOW_API_KEY`，重启 Web 和 worker。确认云端识别正常后，删除服务器上的 `~/.cache/huggingface/hub/models--Systran--faster-whisper-medium`。
- 修复术语校正把正确的新产品名改错的问题（`HyperFrames → Remotion`、`Hermes → Harness`），另开任务处理。

---

## Codex 完成回报（2026-09-17，本轮追加）

本轮实现与自动验收完成，保留上轮已验收但尚未提交的改动。分支仍为 `feat/cloud-asr`，未 commit、push 或部署。本节追加在原交接说明之后。

### 实现结果与文件

- 云端适配器与安全分类：新增 `videotranscriber/domain/asr_errors.py`、`videotranscriber/integrations/siliconflow_asr.py`，修改 `videotranscriber/integrations/dashscope_asr.py`。统一异常字段为 `provider` / `kind` / `code`；百炼最多读取 16KB 错误体，仅保留合规 code。硅基流动按 VAD 小段在内存生成 WAV，四路并发，按非空白字符权重分配句子时间；保持整文件失败、禁止重定向及调用线程中的进度回调。
- 调用链：修改 `videotranscriber/services/transcription.py`。`ASR_CLOUD` 按严格、不重复的有序列表执行；未配置 Key 不计失败。返回 `TranscriptionResult(segments, language, reference_segments, engine, fallbacks)`；所有调用方同步接入。配置云端且本地引擎为 SenseVoice 时直接使用其结果，不走原有语种/拉丁字母门槛或 Whisper；关闭云端时保留旧路由。分类日志及告警更新不携带原始异常文字。
- 任务来源：修改 `videotranscriber/integrations/bilibili.py`，增加可选 `with_origin=True`，让服务端字幕分支保存真实的 AI/人工来源，原有默认返回值兼容不变。音频与字幕各入口均写入转录方式，临时音频删除的 `finally` 保持不变。
- 持久化与通知：新增 `videotranscriber/domain/asr_metadata.py`、`videotranscriber/repositories/asr_notices.py`、`videotranscriber/services/asr_notices.py`；修改 `videotranscriber/infrastructure/storage.py`、`videotranscriber/api/routes/admin.py`。完成两列迁移、白名单校验、租约保护和不改变正文 revision 的元数据写入；重试/重排队清空上一轮转录方式。两条站长接口复用现有鉴权；他人标题在 SQL 选择时即置空；最近记录限量，未读计数不受此限量影响。告警持久化失败只输出固定安全日志，不中断任务。
- 前端：新增 `frontend/src/api/notifications.ts`、`frontend/src/notifications/` 下的组件、映射函数和样式；修改 `frontend/src/workbench/TopBar.tsx`、`frontend/src/detail/DetailTopBar.tsx`、`frontend/src/detail/detail.module.css` 以及 `frontend/src/api/{tasks,detail}.ts`。提供站长专用铃铛、数字角标、两栏通知面板、可见页定时刷新和回到标签页刷新；打开面板写入已读。详情仅显示模型/字幕名称，不显示回退原因；旧任务没有记录时不显示。使用已有 BellIcon 和 Dialog，没有新增 UI 库。
- 配置：修改 `deploy/env.example`，说明有序服务商列表和 SenseVoice 兜底的配置条件，新增 `SILICONFLOW_API_KEY`；`conftest.py` 在收集前无条件清除该变量，原有临时数据目录保护不变。
- 测试：新增 `tests/test_cloud_asr_errors.py`、`tests/test_siliconflow_asr.py`、`tests/test_asr_routing.py`、`tests/test_asr_notices.py`、`frontend/tests/asr-notifications.test.ts`。同步更新 `tests/test_dashscope_asr.py`、`tests/test_transcription_engines.py`、`tests/test_backend_pipeline.py`、`tests/test_bili_zero_storage.py`、`tests/test_shared_ai.py`、`tests/test_shared_ai_config.py`、`tests/test_term_correction_pipeline.py` 的返回值契约及相关断言。
- 构建：`static/app/` 已用 Vite 重新生成，包括入口 HTML 与对应哈希资源；新产物保留在工作区，按要求没有提交。

### 本次验证

- `.venv/bin/python -m pytest -q`：完整通过。在允许本机端口监听的环境运行，包含旧 HTTP 集成测试；仍由 `conftest.py` 强制使用临时数据并清除云端凭据。
- `( cd frontend && node --test tests/*.test.ts )`：完整通过。
- `node --test extension/tests/*.test.js`：完整通过。
- TypeScript `--noEmit`、新增相关 `.ts` 的 `node --check`、`npx --no-install vite build`：通过。
- `git diff --check`：通过。
- 使用 `START_LOCAL_CONFIG=/dev/null`、云端/AI Key 为空和临时数据目录，运行 `bash start_local.sh --check` 后启动 Web 与 worker；`/api/health` 确认整体及 worker 均正常。检查后停止本次临时进程并清理临时文件。
- 测试仍有既有 FastAPI 生命周期弃用提示与 Node 模块类型提示；没有相关测试失败。

### 实际突变检查

所有突变均临时修改实现、运行行为测试、确认测试失败，再恢复源码；最终完整验收使用恢复后的实现。

- 适配器：改变 billing/credential/transient 分类、放宽 code 校验、改变错误体读取上限或忽略服务商 code、错误退避、错误 WAV 采样率、放宽小段时长、错误字符权重或丢字、丢弃结果、吞进度取消、改变空文本阈值、允许部分成功结果。
- 调用链与来源：反转/截断服务商顺序、使用错误 Key、调用未配 Key 的服务商、接受重复/含空白的配置、记录错误 provider/kind/code、清错告警、返回错误引擎/参考片段/回退记录、吞掉 `ClaimLost`、恢复云端配置下的 Whisper 路由、改变显式语言、漏写或错写各任务入口的元数据，以及误标 B 站 AI/人工字幕。
- 存储与接口：改变告警计数/首次和最近时间/清除对象、让持久化异常向外传播或泄露原文、破坏迁移、租约或正文 revision 约束、允许危险元数据、重试沿用旧信息、暴露他人标题、错误事件排序/数量/未读统计，以及破坏已读更新。
- 前端：改变角标零值/数字/99+、放开角色限制、错误 aria 未读值、错误引擎和字幕名称映射、旧数据强行显示，以及暴露他人标题/链接或错误编码本人任务链接。
- 首轮调用链突变发现「去掉配置项空白」的用例覆盖不足，已补充含前后空格的合法名称场景；复查能检出该错误。

### 独立复核补充与剩余验收

- 复核发现 SQLite 日期函数会舍入微秒，造成记录只晚于已读时间 1 微秒时漏计。已改为规范化 UTC ISO 时间后严格比较；先用新增用例复现失败，再验证修复，并通过恢复舍入、把 `>` 改为 `>=`、移除小数规范化的突变检查。
- 没有改变既定模型、默认关闭、任务自动回退、隐私边界或引入依赖。为准确显示服务端 B 站字幕来源，补充了可选来源返回；为避免重试展示旧结果，补充清空转录元数据，均属于本任务的必要衔接。
- 沿用上轮缺少本地 VAD 模型文件时跳过云端的条件；未配 Key 同样跳过且不产生失败记录。要启用云端链及本地 SenseVoice 兜底，仍需准备交接指定的 VAD/SenseVoice 文件。
- 未读取 `.env` / `.env.local`、未真实请求两家服务商、未使用真实 `data/` 做测试。两家服务商真实调用，以及铃铛/面板/详情页的桌面和手机宽度浏览器效果，按本交接说明由 Claude 验证；自动测试与构建通过不代表这些实测已经完成。

---

## Claude 验收（2026-09-17）：通过

- 测试：后端 1321、前端 403、扩展 57 全部通过；`static/app/` 重新构建后与源码一致。
- 两家真实调用（临时数据目录，同一段 3 分 41 秒音频）：
  - 两家 Key 都正常：用百炼，31 秒。
  - 百炼 Key 错误：1 秒内失败，改用硅基流动，共 6 秒；提醒记为 `dashscope credential InvalidApiKey`。
  - 两家 Key 都错误：只用 SenseVoice，日志 `gates=cloud_configured`，没有调用 whisper；两家都有提醒。
  - 百炼 Key 恢复：只清除百炼的提醒，硅基流动的提醒保留。
  - 日志和 `asr_alerts` 中都没有 Key、`oss://`、签名或识别文本。
- 接口：站长能拿到通知，其他用户任务的 `title` 为空；普通用户访问返回 403。
- 真实浏览器（临时实例，桌面、平板、手机三种宽度）：
  - 铃铛角标数字正确；打开面板后转录记录标为已读，「需要处理」仍计入角标。
  - 两栏文案、充值入口正确；页面上没有出现其他用户任务的标题。
  - 手机宽度下面板无横向滚动。
  - 详情页三种名称映射正确。
- Claude 做的两处小修：
  1. 窄屏（≤820px）顶栏原本被压缩成一排半，新增的「转录：…」一行会把标题挤没，所以窄屏下不显示这一行。
  2. 去掉「硅基流动 的 API Key」中多余的空格。
- 已知、不在本任务范围：
  - 手机宽度下详情页顶栏原本就会把标题挤到只剩一个字（不显示模型行时也一样），另开任务处理。
  - 百炼每次调用结果有波动：这轮 4 次里有 1 次把 Vue、PostgreSQL、Codex 听错。
- 下一步：用户说「发布」后提交并用 `deploy/ship.sh` 上线。然后由用户在服务器 `.env` 中填写 `ASR_CLOUD`、两家 Key，重启服务，再删除 whisper medium 缓存。
- 追加（2026-09-17，用户选定方案 D）：修复手机详情页顶栏标题被挤到只剩一个字，只改 `frontend/src/detail/detail.module.css`。
  - ≤620px 展开时分两排：返回 + 操作；标题 + 重命名 + 状态标签。来源、时长、句数不再显示。
  - 往下滚收成一排：返回 + 整行标题。
  - ≤820px 的图标按钮文字改为只对读屏可见，按钮保留可读名称。
  - 删掉了 `.titleZone:has(.asrModel)` 的换行规则：它只在窄屏生效，那里模型行本来就隐藏，这条规则会把元信息挤到下一行。
  - 实测结果：
    - 375px：顶栏 150 → 166px，标题 21 → 217px；收起时 72px，标题 299px。
    - 320px：标题 162px。
    - 其余检查：重命名、处理中状态、768px 和电脑宽度不变，都没有横向滚动。
  - 前端 403 个测试通过，`static/app/` 已重建。
