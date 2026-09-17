# 当前任务：模型配置各用各的——每个用户自己配置语音识别和 AI 的 Key，站长不再替所有人付费

分支：`feat/per-user-models`（已从 `main` 的 `d0cc390` 建好）。不 commit、不 push、不部署。

## 背景与用户已拍板的决定（2026-09-17）

`d0cc390` 已上线：云端识别链（环境变量 `ASR_CLOUD`）、任务记录转录模型、站长通知铃铛、手机顶栏修复。但服务器 `.env` **从未配置** `ASR_CLOUD` 和 Key，所以线上云端识别从没启用过。用户指出这个设计有问题：Key 配在服务器上，所有人的转录都会花站长的钱。改成下面这样：

1. **每个用户自己配置**语音识别：主用一个 + 备用一个（可选）。每个配置包含服务商、API Key、接口地址、模型。
2. **没配置的用户**：转录用本地 SenseVoice（免费，只占服务器 CPU）。
3. **转录后自动运行的 AI**（术语校正、自动笔记）也改成各用各的：优先用任务主人自己的 AI 配置。站长共享配置只在两种情况下使用：任务属于站长本人，或者站长在后台打开了新增的「共享给全站用户」开关（**默认关闭**）。都不满足，就不跑自动 AI，只交付转录稿（现有的软失败降级路径）。
4. 本地引擎是 `sensevoice` 时，**不再退到 whisper**（上线后删除服务器上的 whisper medium）。

## 已确定、不要改的决定

- **Key 必须保存在服务器上**：转录在后台排队执行，拿不到浏览器里的 Key。保存要求：
  - 加密保存，保存后只显示末 4 位；
  - 接口永远不返回 Key 原文，日志里也不出现；
  - 用户可以随时删除自己的 Key。
- **加密**：新增依赖 `cryptography`（写进 `requirements.txt`，带版本上限），用 Fernet。
  - 主密钥文件路径取环境变量 `VT_SECRET_KEY_FILE`，默认 `~/.config/video-transcriber/secret.key`，**不放在 `data/` 下**，这样数据库备份里就不会带着主密钥。
  - 文件不存在时：本机开发由 Web 进程首次需要时创建，权限 600；服务器上由 `deploy/update.sh`、`deploy/setup.sh` 在重启服务前创建。生产服务开了 `ProtectHome=read-only`，服务进程自己写不进去。
  - 主密钥丢失或解密失败：该配置视为「需要重新填写 Key」，**不得让服务崩溃，也不得让任务失败**，直接退回本地/无 AI。
- **下线环境变量方式的云端识别链**：`ASR_CLOUD`、`DASHSCOPE_API_KEY`、`SILICONFLOW_API_KEY` 相关代码、`deploy/env.example` 条目、`conftest.py` 里的清除项都删掉。**不要保留全站共享的语音识别 Key。**
- 已验收的两个适配器（`integrations/dashscope_asr.py` 的切段、上传校验、逐词断句；`integrations/siliconflow_asr.py` 的 VAD 小段和按字数分时间戳）行为保持不变，只做参数化（见下文）。错误分类模块 `domain/asr_errors.py` 继续使用。
- 服务商只支持两类：
  - `dashscope`：阿里百炼，地址固定为北京 `https://dashscope.aliyuncs.com`，**不接受用户填写地址**；模型默认 `qwen-audio-3.0-asr-flash`。
  - `openai_compatible`：OpenAI 兼容的 `POST {base_url}/audio/transcriptions`，适用于硅基流动、OpenAI、Groq 等；地址和模型由用户填写。
- **用户之间严格隔离**：所有配置接口只作用于当前登录用户；worker 只用**任务主人**的配置；站长后台**看不到**任何用户的 Key、接口地址或模型。
- 不改小鹅通、抖音的临时媒体规则，不改现有 SSRF 校验实现（只复用）。只用标准库发 HTTP，禁止自动重定向。

## 实现要求

### 一、数据与加密（`videotranscriber/infrastructure/`、`repositories/`、`services/`）

- 新表 `user_model_configs`，主键 `(user_id, slot)`，`slot` 只能是 `asr_primary`、`asr_backup`、`ai`。
  - 列：`provider`、`base_url`、`model`、`key_ciphertext`、`key_hint`（末 4 位）、`updated_at`。
  - 迁移写法照现有 `init_db`。
  - 删除用户（`delete_user`、`delete_users_bulk`）时一并删除该用户的配置。
- 加密/解密放在一个小模块里（例如 `videotranscriber/infrastructure/secrets.py`），对外只暴露 `encrypt(text) -> str`、`decrypt(token) -> str | None`。
- service 层提供 `get_user_asr_configs(user_id)`（按主用、备用顺序返回已解密、可用的配置）和 `get_user_ai_config(user_id)`。解密失败返回「不可用」，同时写一条不含内容的日志。
- 输入校验：
  - `provider` 只能取允许值；
  - `model` 长度 ≤100，只允许可见 ASCII；
  - `key` 长度 ≤512，去掉首尾空白；
  - `openai_compatible` 和 `ai` 的 `base_url` 复用 `_client_ai_config` 的规则：只允许 http/https，拒绝指向本机或内网的 IP 字面量，不做 DNS 解析（Clash Fake-IP 兼容）。
  - `dashscope` 忽略 `base_url`。

### 二、接口（当前用户，`/api/me/...`，放进合适的路由模块）

- `GET /api/me/model-settings`：返回三个槽位，每个是 `{provider, base_url, model, key_hint, usable}` 或 `null`；另外返回 `shared_ai_available`，表示当前用户会不会用到站长共享 AI。**绝不返回 Key。**
- `PUT /api/me/model-settings/{slot}`：请求体 `{provider, base_url, model, key}`。`key` 为空表示保留原来的 Key；新建槽位时必须提供 Key。
- `DELETE /api/me/model-settings/{slot}`。删除主用时，如果有备用，**不自动把备用提升为主用**；调用链会跳过空的主用、直接用备用。
- `POST /api/me/model-settings/{slot}/test`：用请求体里的草稿（Key 为空就用已保存的）实际调用一次：
  - 语音识别：发 1 秒静音的 16kHz wav；返回 200 就算连通，空文本也算成功。
  - AI：沿用现有的连通性测试。
  - 失败时只返回分类后的原因（余额不足 / Key 无效或无权限 / 临时故障 / 返回异常）和安全的 `code`。
  - 限流沿用 `VT_LIMIT_AI_TEST` 的按账号规则。

### 三、worker 与 AI 调用链

- **语音识别**（`services/transcription.py` 的 `transcribe_media`）：新增参数 `owner_id`，所有调用方同步传入。
  - 按 `asr_primary` → `asr_backup` 的顺序尝试该用户的可用配置，都失败或都没配时走本地：
    - `TRANSCRIBE_ENGINE=sensevoice`：**只用 SenseVoice**，删掉语种和拉丁字母比例的门槛以及 whisper 路由，`SENSEVOICE_LATIN_LIMIT` 一并下线；
    - `faster-whisper`：保持现状。
  - 适配器改成接收参数：
    - `dashscope_asr.transcribe(path, api_key, *, model, vad_model, on_progress)`；
    - 把 `siliconflow_asr` 改名或泛化为 `openai_asr.transcribe(path, api_key, *, base_url, model, vad_model, on_progress)`，请求地址为 `base_url.rstrip('/') + '/audio/transcriptions'`。
  - 错误分类：`openai_compatible` 沿用硅基流动的规则（402 → billing，401/403 → credential），另外 **HTTP 429 且响应里的 `error.code` 或 `code` 是 `insufficient_quota`** 时也算 billing。响应体最多读 16KB，只取合规的 code。
- **任务记录**：
  - `asr_engine` 取值改为 `dashscope`、`openai_compatible`、`sensevoice`、`faster-whisper`、`subtitle`；
  - `asr_fallbacks` 每项为 `{slot, provider, kind}`；
  - 新增列 `asr_model`，记录成功那一家的模型名（本地引擎为空），校验规则同 `model`。
  - 旧数据里的 `siliconflow` 在读取时按 `openai_compatible` 显示。
- **自动 AI**（`_finalize_task` 里用到共享 AI 的地方）：`get_user_ai_config(owner_id)`；没有配置时，只有「任务主人是站长」或「共享开关打开」才用站长共享配置；否则传 `None`，走现有的软失败降级路径。
- **交互式 AI 接口**（`api/routes/content.py` 等用 `client_ai_config` / `shared_ai_config` 的地方）解析顺序：请求头里的 BYOK → 当前用户服务器上保存的 `ai` 配置 → 站长共享配置（仅限站长本人或共享开关打开时）→ 无。`/api/health` 等处表示「AI 是否可用」的判断同步调整，避免对普通用户显示「已配置 AI」。

### 四、通知铃铛改为每人各看各的

- 存储：settings 键按用户分：`asr_alerts:{user_id}`（结构不变，但外层键改为 `slot`：`asr_primary` / `asr_backup`，每项多一个 `provider`）和 `asr_notice_read_at:{user_id}`。
- 接口改为 `GET /api/notifications`、`POST /api/notifications/read`，只返回**当前用户自己**的提醒和自己的转录记录（`asr_fallbacks` 非空的本人任务，最多 20 条）。删掉「其他用户的任务」相关逻辑和 `/api/admin/notifications`。
- 前端铃铛对**所有登录用户**显示（沿用现有组件和角标规则）。「需要处理」的文案改为针对用户自己的配置，例如：「你的主用语音识别（阿里百炼）余额不足或额度已用完，已自动改用备用/本地识别。」附一个按钮「打开模型设置」。

### 五、前端「模型设置」（`frontend/src/dialogs/`）

- 把现有「AI 设置」弹窗扩展为「模型设置」（菜单文案同步修改），分两块：
  - **语音识别**：主用、备用两组。每组有服务商下拉框，预设三项：
    - 阿里百炼（模型默认 `qwen-audio-3.0-asr-flash`，不显示地址栏）；
    - 硅基流动（地址 `https://api.siliconflow.cn/v1`，模型 `Qwen/Qwen3-ASR-1.7B`）；
    - 其他 OpenAI 兼容（地址、模型自己填）。
    每组还有 Key（只写不回显，已保存时显示「已保存 ····1234，留空不修改」）、测试、保存、删除（行内二次确认）。顶部写一句：「不配置时使用免费的本地识别，英文术语准确率较低。」
  - **AI 笔记**：沿用现有字段和交互，保存位置改为服务器。如果本浏览器 `localStorage` 里有旧的个人 AI 配置、而服务器上的 `ai` 槽位为空，显示提示：「本浏览器里保存了 AI 配置，同步到服务器后，转录完成时的自动笔记也会使用它」，并提供「同步」按钮。同步成功后删除本地副本，之后不再发送 `X-AI-Key` 请求头。**不自动同步。**
- 沿用 `AiSettingsDialog` 已有的交互约定：点遮罩不关闭、有未保存修改时关闭需要两步、清除走行内确认、Key 不回填到输入框。
- 站长后台 `SharedAiSection`：新增开关「共享给全站用户」，默认关，说明文字写明：「关闭时只用于你自己的任务；打开后，没有配置自己 AI 的用户也会使用这份配置，费用由你承担」。后端对应一个 setting，读写走站长鉴权路由，并记审计日志。
- 详情页「转录：」名称映射：
  - `dashscope` → `阿里百炼 <asr_model>`；
  - `openai_compatible` → `<asr_model>（OpenAI 兼容接口）`；
  - 其余保持不变。
- 改完重新构建 `static/app/`。

### 六、部署脚本与配置

- `deploy/update.sh`、`deploy/setup.sh`：主密钥文件不存在时，用 `.venv/bin/python` 生成 Fernet 密钥，写入 `~/.config/video-transcriber/secret.key`，目录权限 700、文件权限 600。**已存在就绝不覆盖。**
- `deploy/env.example`：删除 `ASR_CLOUD` 等条目，增加 `VT_SECRET_KEY_FILE` 的说明（默认路径、不要放进 `data/`、丢失后所有用户需要重新填写 Key）。
- `conftest.py`：测试用的主密钥文件指向临时目录，保持现有的临时数据目录强制覆盖与 fail-closed 校验不变。

## 隐私与安全边界（必须遵守）

- Key 只以密文形式落库。原文只在调用服务商的那一次请求里存在于内存中。日志、异常、审计记录、接口响应、前端存储都不得出现 Key。
- 音频只发给**任务主人自己选择的**服务商，不发送标题、链接、用户信息。
- 接口地址校验复用现有规则，所有请求禁止重定向；百炼只发往固定域名和通过校验的上传地址。
- 站长后台和任何接口都不能读取别的用户的模型配置。
- 测试接口有限流。

## 测试（全部模拟网络）

只测改错了会静默出问题的行为，每条断言都要做突变检查：
1. **加密**：保存后数据库里没有原文；错误的主密钥会得到「不可用」，而不是崩溃；主密钥文件已存在时，生成脚本不会覆盖。
2. **隔离**：A 用户的接口读不到、也改不了 B 用户的配置；站长也读不到；删除用户会连带删除配置。
3. **接口**：`GET` 永远不返回 Key；`PUT` 的 Key 为空时保留原 Key；新建槽位没有 Key 会被拒绝；内网地址被拒绝；`dashscope` 的 `base_url` 被忽略。
4. **转录调用链**：用任务主人的主用 → 备用 → 本地 SenseVoice；别人的配置不会被用到；sensevoice 引擎不再调用 whisper；`asr_engine`、`asr_model`、`asr_fallbacks` 记录正确；`ClaimLost` 正常抛出；OpenAI 兼容接口的 `insufficient_quota` 归为 billing。
5. **自动 AI**：普通用户没有配置、共享开关关闭时不调用共享配置；站长本人的任务会用；开关打开后普通用户也会用；用户有自己的配置时优先用自己的。
6. **通知**：只返回本人的提醒和本人的任务；已读只影响本人。
7. **前端**：服务商预设、Key 显示规则（只显示末 4 位、不回填）、铃铛对普通用户显示、名称映射。

## 验收标准

```bash
.venv/bin/python -m pytest -q
( cd frontend && node --test tests/*.test.ts )
node --test extension/tests/*.test.js
```
- 全部通过；`static/app/` 与源码同步；`bash -n deploy/update.sh deploy/setup.sh` 通过。
- Codex 完成后在本文件末尾追加：改了哪些文件、测试结果、做过哪些突变检查、是否偏离本说明及原因。
- 以下由 Claude 负责验证：
  - 在临时实例中用两个账号分别配置，真实调用百炼和硅基流动；
  - 在浏览器里检查设置弹窗、铃铛、详情页，覆盖手机、平板、电脑三种宽度；
  - 用户确认界面后再发布。
- Codex 不要读取 `.env` / `.env.local`。

## 之后（不在本任务范围内）

- 发布后，站长在「模型设置」里填写自己的百炼（主用）和硅基流动（备用）Key，Claude 验证后给出删除 whisper medium 的命令。
- 修复术语校正把正确的新产品名改错的问题（`HyperFrames → Remotion`、`Hermes → Harness`），另开任务。

## Codex 实施回写（2026-09-17，待 Claude 验收）

### 必须先知悉：本地数据隔离事故（未恢复）

根代理运行一段自制的 AI 权限突变检查时，错误地在 `pytest.main()` 加载 `conftest.py` **之前**导入了 `model_access`，间接加载 `storage`。虽然 conftest 随后改写了环境变量，storage 已缓存的路径仍指向仓库真实 `data/app.db`。该脚本运行的共享 AI 测试 fixture 包含对 `sessions`、`tasks`、`users`、`settings` 的 DELETE，因此确实错误地在本地数据库执行了测试清理/写入，可能清空原有记录及级联记录。数据库文件修改时间与该运行吻合；没有读取数据库内容来估计损失，没有备份可据以证明恢复，也没有擅自覆盖恢复。已在用户可见进度中承认并说明，这是本次执行违反数据边界的失误，不能视为“完全按说明执行”。没有连接生产服务器。

已停止该运行方式，并在 `conftest.py` 补充检查：如果 storage 提前加载且四个缓存数据路径不等于本次强制临时路径，立即中止，不进入 fixture。新增 `tests/test_test_data_isolation.py` 以假 storage 模块和独立子进程验证；去掉该保护的突变确实使测试失败。AI 权限突变已改为 pytest 完成隔离后的 hook 中加载业务模块，并重新验证。其余子任务已核查：数据库相关突变均正常 `python -m pytest` 启动或在 pytest 收集 hook 中导入 storage，未发现同类提前加载。后续应先由用户/Claude 判断本地原数据是否需要从已有备份恢复；本次未进行恢复。

### 实现范围

- `infrastructure/secrets.py`、`storage.py`、`repositories/user_models.py`、`services/user_models.py`、`api/routes/model_settings.py`、`schemas.py`：三槽位配置、Fernet 密文、只读末四位、空 Key 保留、账号隔离及删除级联、草稿连通测试与限流、安全错误返回。
- `services/model_urls.py` 复用既有不解析 DNS 的内网地址规则；`services/model_access.py`、`transcription.py`、`content.py`、`routes/content.py`、`routes/system.py`、`web/application.py`：任务主人配置、BYOK→个人→获准共享的优先级、无权限不调用共享 AI、按用户返回 AI 可用性。
- `integrations/dashscope_asr.py` 与泛化后的 `openai_asr.py`（替换 `siliconflow_asr.py`）、`domain/asr_errors.py` / `asr_metadata.py`：可配置模型、主备顺序、429 insufficient_quota 分类、6 项转录结果、asr_model/slot fallback 元数据、旧 siliconflow 读取兼容。SenseVoice 不再路由 Whisper，依赖就绪检查也不再要求 Whisper。
- `services/asr_notices.py`、`routes/notifications.py`、`routes/admin.py`、相关 repository：通知/已读仅作用本人；移除 admin notifications；管理员共享开关默认关闭并审计。
- `frontend/src/dialogs/`、`api/`、`notifications/`、`admin/SharedAiSection.tsx`、工作台/详情/笔记入口：三槽位模型设置、草稿保护、行内删除确认、IME 安全回车保存、显式迁移旧浏览器 AI 配置、所有登录用户铃铛、动态模型名；`static/app/` 已重建。
- `requirements.txt` 新增带上限的 cryptography；`deploy/setup.sh`、`deploy/update.sh`、`scripts/prepare_secret_key.py`、`deploy/env.example`：部署前生成且不覆盖主密钥；删除旧云 ASR 环境变量配置。`start_local.sh` 同步移除 Whisper 语种回退提示。
- 测试按新契约调整；删除失效的旧 AI 源码字面量断言，用 Node 行为测试覆盖迁移、请求、Key 展示与弹窗保护。没有提交、推送或部署。

### 相关补充与偏离

- 为满足“Key 只密文落库”，共享 AI 设置也改为密文新写入，历史明文仅在正常读取时尝试 CAS 加密迁移；主密钥不可用时返回不可用。未读取真实配置来迁移。
- AI 上游异常增加凭据脱敏和安全结构化错误，避免异常链/错误文本回显 Key；底层内容调用不再自行捡取共享环境 Key，权限选择统一在上层完成。
- 本地数据库误写及补充防护见本节开头；这是实际发生的执行偏离，并非测试通过可以抵消的事项。

### 验证与剩余验收

- 前端 `cd frontend && node --test tests/*.test.ts`：410 项通过；扩展 `node --test extension/tests/*.test.js`：57 项通过。
- TypeScript 检查、相关 TypeScript 语法检查、Vite 构建通过；`static/app/` 已同步。`bash -n deploy/update.sh deploy/setup.sh start_local.sh` 通过。
- 在独立临时目录、`START_LOCAL_CONFIG=/dev/null`、回环端口 18765 下运行 `bash start_local.sh --check`，启动并重启 Web + worker，两次 `/api/health` 均 `ok=true`、有效 worker 数 1、匿名 AI 不可用；随后停止进程并清理临时实例。重启探针清理的只是该临时数据库中前次进程的心跳，避免尚未过期记录干扰精确数量断言。
- 实际突变检查：配置/加密/隔离/通知 24 项；适配器、模型参数、部署密钥相关 14 项；ASR 顺序、owner 传递、slot/model 记录、ClaimLost 等 11 项；SenseVoice 独立依赖 4 项；前端预设、Key、不发送头、通知、错误显示等 20 项，加弹窗状态与请求契约 6 项；共享密文与异常脱敏 6 项；AI 结构化错误分类 5 项；AI 权限优先级 4 项（修复测试隔离后重新运行）；提前加载存储的 fail-closed 防护 1 项。上述均观察到实际测试失败，突变已恢复。冗余、未改变行为的试探未计入。
- 没有执行真实百炼/硅基流动请求，没有做浏览器的手机/平板/桌面验证，没有发布；这些仍按原交接由 Claude 接手。测试通过不代表生产已生效或浏览器已验收。
- 最终后端全量 `.venv/bin/python -m pytest -q`：1364 项通过，4 条现有 FastAPI 生命周期弃用警告。首次沙箱执行的本地 HTTP 监听权限错误已通过授权的回环监听复验解决；最终套件包括新增 AI 错误分类与数据隔离保护。
- 最终 `git diff --check` 通过。工作停留在 `feat/per-user-models`，改动留在工作区，供 Claude 审查；没有 commit/push/deploy。

---

## Claude 验收（2026-09-17）：修复后通过，待用户确认界面后发布

- **真实调用**：在临时实例里用两个账号验证。数据目录和主密钥都是临时的。
  - 站长：主用百炼、备用硅基流动；普通用户：不配置。
  - 普通用户读不到站长的配置，也看不到站长的通知，转录走本地 SenseVoice。
  - 数据库和日志里没有 Key 原文，主密钥文件权限 600。
- **验收时发现并已修复**（Claude 修改，均有新测试，逐项做过突变检查）：
  1. 百炼块尾最后几个词的时间会略超本块时长（实测约 0.1 秒），旧校验会让整家失败。改为超出 0.5 秒以内时截到块尾；截断后长度为零的尾句并进上一句。这个问题在 `d0cc390` 里就存在。
  2. 百炼「测试连接」对 1 秒无人声音频一律返回 400 CLIENT_ERROR。现在视为连通：此前上传环节已经通过鉴权，欠费时返回的是 Arrearage。
  3. 独立安全审查发现的问题：
     - **响应读取没有上限**：用户自选的接口可以慢速吐数据或返回超大响应，卡住 worker。新增 `infrastructure/http_limits.read_limited`，ASR 与 AI 调用都限制总读取时长和大小；单次读取空闲超时 60 秒；读取超时不重试。
     - **已保存的 Key 可被带到新地址**：留空 Key 时，如果服务商或接口地址变了，一律要求重新填写 Key，防止地址被改后把已保存的 Key 发给别人。
     - **地址校验**：接口地址禁止带 `?` 或 `#`；AI 调用在发送 Key 前再校验一次地址。
     - **VAD 模型缺失**：不再静默跳过用户的云端配置，会记入转录记录。
     - **旧浏览器 AI 配置同步**：地址或模型为空时，补上旧版的默认值。
     - **提醒清理**：保存或删除某个配置后，清除这个配置的旧提醒。
  4. 界面：还没保存 Key 时，Key 输入框标为必填；手机宽度下改短 Key 输入框的占位文字。
- **测试结果**：后端 1381、前端 411、扩展 57，全部通过。真实 `data/app.db` 修改时间没变（本次测试没有碰它）。
- **仍需知悉**：
  - Codex 那次误写本地数据库的事故见上一节。Claude 已把损坏后的 `data/app.db` 复制到会话临时目录，副本里有约 8 行疑似任务记录，是否恢复等用户决定。
  - 上线后共享 AI 开关默认关闭：原来依赖站长共享 AI 的普通用户会失去自动笔记、问答和翻译，需要自己配置。
  - 残留风险（低）：响应头阶段的慢速发送没有总时长限制，只受 60 秒单次空闲超时约束。
