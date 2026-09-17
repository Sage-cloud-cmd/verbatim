# 当前任务：中英混说转录——修解码丢内容、修文件名切句、加 AI 术语校正

分支：`feat/term-correction`。三部分都改 `videotranscriber/services/transcription.py`，按顺序做，一次交付。

## 已验证的根因（2026-09-16，用户提供的真实音频 `41887990386-1-192.mp3`，221s）

线上配置（已读服务器 `.env`）：`TRANSCRIBE_ENGINE=sensevoice`、`WHISPER_MODEL=medium`、
`WHISPER_INITIAL_PROMPT=以下是普通话内容，请使用标点符号。`、`WHISPER_CPU_THREADS=2`、`TRANSCRIBE_WORKERS=2`。
该任务 worker 日志：`engine=faster-whisper latin_density=0.1304 gates=latin_density`——整文件闸触发，走的是 whisper 兜底。
本地用同样配置跑 medium，逐字复现线上截图：`业务后台用的是家, / 管理后台用的是real, / 还有post-free, / so-co, / ready, / so-co等。`

1. **medium 太弱。** 换 large-v3-turbo 后中文明显更准，2 线程解码 93.7s → 97.0s（+3.5%）。**换模型是配置项，由 Claude 在服务器上做，不在本任务内。**
2. **换了模型术语照样错。** turbo 仍把 Java 转成 `Ciała`、Vue 转成 `View`。这是开源 ASR 的上限，只能靠转录后校正。
3. **线上 whisper 的解码写法会整段吞内容。** `initial_prompt` + 默认 `condition_on_previous_text=True`：
   turbo 把 109s→116s 整段跳过，全片覆盖只有 192s。改成 `hotwords=<同一句提示词>` + `condition_on_previous_text=False`：
   覆盖 206s、不再跳段、标点 100% 保留、PostgreSQL/Redis 照样转对，耗时不变（60s）。仓库拆句逻辑没有丢内容，丢的是模型原始输出。
   同一文件上 medium 用现有写法没有丢（覆盖 208s，无 >3s 空洞），所以线上现存转录大概率是完整的；**但这个修复是换 turbo 的前置条件：必须先上线本修复，服务器才能换模型。**
4. **文件名被当成两句话。** `_resplit_by_punctuation()` 遇到含 `.` 的词就切，`agents.md` 变成 `agents.` / `md,` 两句，`AppState.swift` 同理。
5. **兜底时 SenseVoice 的结果算完就被扔掉。** 而两个引擎错得不一样：SenseVoice 的「源码 / 初始化 / 模块 / 提示词」对、whisper 错。这份结果可以免费当校正的参考。

## 第一部分：whisper 解码不再吞内容

`_transcribe_whisper()` 的 faster-whisper 分支：
- 配置的提示词改为通过 `hotwords=prompt` 传入，**不再传 `initial_prompt`**；同时传 `condition_on_previous_text=False`。
- `want_words = bool(prompt)` 的现有语义不变；openai-whisper 分支不动。
- `requirements.txt` 现在是 `faster-whisper>=1.1,<2`。确认 `hotwords` 参数在下限版本里就存在；不存在就把下限提到第一个支持的版本，写明理由。

测试：用假的 WhisperModel 记录 `transcribe()` 收到的参数，断言提示词走 `hotwords`、`condition_on_previous_text is False`、没有 `initial_prompt`。
突变检查：改回 `initial_prompt=prompt` 必须变红。

## 第二部分：文件名、版本号里的点不切句

- `_resplit_by_punctuation()`：某个词里的切句符**只有英文句点 `.`**，并且**下一个词**去掉前导空白后以 ASCII 小写字母或数字开头时，不在这里切句。
  下一个词可能在下一个原始片段里，要看得到（跳过没有 words 的片段则照常切）。
- `_sensevoice_spans()` 按同样规则处理下一个 token（先去掉 `▁`）。
- 中文句号、逗号，以及 `.` 后面接大写字母、中文、空内容的情况，行为一律不变。

测试：`agents.` + `md,` 留在同一句；`。` 照常切；`Java.` + `Then` 照常切。突变检查：去掉向后看必须变红。

## 第三部分：AI 术语后校正

### 3.1 校正函数（放 `videotranscriber/services/content.py`，照 `semantic_paragraphs()` 的写法）

分窗 80 句，用 `_api_request` / `_extract_json_array`，解析失败重试一次，再失败抛 `AIServiceError`。

**系统提示词原样使用下面这段，已盲测验证：**

```
你是语音转录的术语校对器。输入是一段中文视频的自动转录，按句编号；部分句子下方附有另一个识别引擎对同一时间段的结果（记作「参考」）。两个引擎会在不同的地方出错。

你的唯一任务：找出被识别错的英文单词、技术术语、产品名、文件名、代码标识符，给出更正。

规则：
1. 只修正英文、术语、产品名、文件名、代码标识符。普通中文词语即使有错别字也不要改。
2. 如果某个汉字或中文片段明显是英文术语的误识别（技术名词被听成了同音汉字），可以把它改成英文术语。
3. 没有把握就不改。宁可漏改，不可错改。不要添加原文没有说过的内容，不要删除内容。
4. 结合上下文和「参考」判断：两个引擎的结果放在一起，通常能看出说话人原本说的词。
5. 更正后使用该术语的通行写法（例如 JavaScript、MySQL、package.json 这种大小写与拼写）。
6. from 必须是该句原文中逐字出现、且只出现一次的片段；如果目标片段太短会重复出现，就连带前后几个字一起写进 from 和 to。

只输出一个 JSON 数组，每项形如 {"i": 句号, "from": "原文片段", "to": "更正后"}。没有需要修改的就输出 []。不要输出任何解释。
```

**用户消息格式（已验证）：**

```
视频标题：{title}
共 {n} 句（编号 0~{n-1}）：
{i}|{mm:ss}|{句子原文}
   参考：{参考文本}        ← 有参考时才有这一行；与上一句参考完全相同时写「参考：同上」
```

某句的参考文本 = 所有与该句时间区间有重叠（`r.start < s.end and r.end > s.start`）的参考片段，按时间顺序直接拼接。

### 3.2 本地校验（防幻觉只靠这一层，必须写在代码里）

逐条处理；任一条不满足就丢弃这一条并计数，不连累同批其他条。同一句内按顺序应用，后一条基于前一条改完的文本判断。

定义「改动核」：去掉 `from` 与 `to` 的最长公共前缀和公共后缀（两者不重叠）后，剩下的 `old_core` / `new_core`。

1. `i` 在本窗范围内；
2. `from` 在该句当前文本里**恰好出现一次**；
3. `len(from) ≤ 24`、`len(old_core) ≤ 12`、`len(new_core) ≤ 40`；
4. `to` 去空白后为空 → 拒；`new_core` 为空时，只允许删掉的 `old_core` 不含 CJK（`AEI→AI` 放行）；
5. 同一句最多生效 6 条；
6. `from` 以 `.` 结尾，且下一句开头的 ASCII 字母数字串恰好是 `new_core` 的结尾 → 拒（防止 `agents.` → `agents.md` 与下一句的 `md` 重复）；
7. `new_core` 非空白字符里 CJK 占比 > 0.2 时，**必须有参考支撑**：以下候选里任一个长度 ≥ 2、且在该句参考文本里逐字出现，才放行，否则拒——
   `to` 本身；`new_core`；`new_core` 向左或向右各扩一个 `to` 内的字符。**没有参考的句子，这类改动一律拒绝。**
8. 其余放行。

CJK 判定范围：`㐀-鿿`、`豈-﫿`、`　-〿`、`＀-￯`。

返回 `(corrected_segments, applied, rejected_count)`，`applied` 为 `[{"start": 秒, "from": ..., "to": ...}]`。
**`start` / `end` 原样保留，时间戳不经过 LLM。**

### 3.3 接进流水线

- `transcribe_media()`：走 whisper 兜底时，把本来要丢掉的 SenseVoice segments 一起返回，作为参考。
  没跑 SenseVoice（纯 whisper 引擎）或 SenseVoice 结果本身就是最终结果时，参考为空。
  返回值签名可以改，**所有调用点一起改干净**。
- `_finalize_task()` 加关键字参数 `correct_terms: bool = False` 和 `reference_segments`。按调用点传：

  | 行号（现状） | 函数 | 来源 | `correct_terms` |
  |---|---|---|---|
  | ~564 | `_process_bilibili` | B 站字幕直取 | `False` |
  | ~595 | `_process_bilibili` | B 站音频 → ASR | `True` |
  | ~613 | `_process_imported` | 字幕导入 | `False` |
  | ~655 | `_process_douyin_audio` | 抖音音频 → ASR | `True` |
  | ~693 | `process_task` | 上传文件 → ASR | `True` |

- 校正放在 `_finalize_task()` 写入 `progress=70` **之前**，让落库的就是校正后的文本。
  进度写 `progress=69, stage="校正术语"`（语音转文字阶段占 55~69）。
- **软失败**：共享 AI 未配置或抛 `AIServiceError` 时，保留原文照常交付，`_logger.warning` 记一条。
- 日志：`_logger.info("term correction task=%s proposed=%d applied=%d rejected=%d", ...)`，上线后靠它判断效果。

### 3.4 改动留痕

- `videotranscriber/infrastructure/storage.py` 新增 `terms_json TEXT NOT NULL DEFAULT '[]'`，**照抄 `paragraphs_json` 的全部写法**
  （建表、`ALTER TABLE` 迁移、读、写、映射、各处清空语句——搜 `paragraphs_json` 能看到所有位置，一处都不能漏）。
- 存 `applied`。这一轮不动前端。

### 3.5 测试（只测「改错了会静默出问题」的；夹具文本随意，但不要断言提示词内容）

- 校验规则：违反 1~7 的每一条各造一个例子被拒，同批合法条目照常生效。突变检查：去掉第 7 条的参考支撑、去掉第 2 条的「恰好一次」，都必须变红。
- 有参考支撑的中文改动放行、无支撑的拒绝；没有参考时中文改动全部拒绝。
- 校正前后每句 `start` / `end` 逐个相等。
- `_api_request` 抛 `AIServiceError` 时返回原 segments、不抛异常。
- `correct_terms=False` 时一次 AI 都不调用。
- 老库（没有 `terms_json` 列）打开后能正常读写。

## 盲测结果（供验收对照）

让三个没见过任何答案的模型按上面的提示词和格式校正，再过 3.2 的规则：

| 场景 | 模型提出 | 放行 | 放行里明显改错的（按多引擎证据判断，未逐句听音频核对） |
|---|---|---|---|
| medium + SenseVoice 参考，快速模型 | 16 | 14 | 0 |
| turbo + SenseVoice 参考，快速模型 | 19 | 11 | 0 |
| turbo + SenseVoice 参考，较强模型 | 18 | 15 | 0 |

放行的例子：`家→Java`、`ready→Redis`、`Ciała→Java`、`View→Vue`、`CodeX→Codex`、`Cloud Code→Claude Code`、`原码→源码`、`出手化→初始化`、`某块→模块`。
被规则拦下的（大多改得对，但没有第二引擎佐证）：`绘画→会话`、`心灵服务→信令服务`、`附用→复用`。以安全为先，本轮接受这个代价。
线上笔记模型是 `gemini-3.7-flash`，盲测用的是同档替身，**上线后的实际表现以日志为准**。

## 验证

```bash
bash start_local.sh --check
.venv/bin/python -m pytest -q
```

在本节末尾写回：跑了哪些测试、结果、**没有**验证的部分。用真实音频端到端验收由 Claude 做。

## 边界

- 只动 `videotranscriber/services/transcription.py`、`videotranscriber/services/content.py`、
  `videotranscriber/infrastructure/storage.py`、`tests/`，以及第一部分可能需要的 `requirements.txt` 版本下限。
- 不动前端、队列、限流、部署文件、`.env*`。不改 `SENSEVOICE_LATIN_LIMIT` 的语义和默认值。
- 不 commit、不 push、不部署，不碰 `data/`。
- 本文件没写清楚、需要拍板的地方：停下来写进本文件，不要自己猜。

## Codex 实现与验证回写（2026-09-16）

状态：三部分已实现，留在 `feat/term-correction` 工作区等待 Claude 验收；未 commit、未 push、未部署。保留接手时本文件已有内容，仅在末尾追加本节。

### 实现结果

- faster-whisper 改用 `hotwords=prompt`、`condition_on_previous_text=False`，不传 `initial_prompt`；保留现有 `WHISPER_WORD_TIMESTAMPS` 的 auto/on/off 行为，auto 下仍是 `bool(prompt)`。openai-whisper 分支未改。
- 已核对 [faster-whisper v1.1.0 上游源码](https://github.com/SYSTRAN/faster-whisper/blob/v1.1.0/faster_whisper/transcribe.py#L690)：`WhisperModel.transcribe()` 已支持 `hotwords`，因此 `requirements.txt` 无需改动。
- Whisper 词级切句支持跨相邻原始片段向后看；遇无 words 的片段不跨越。SenseVoice 按同一规则处理下一个 token，先去掉 `▁`。仅英文点号后接 ASCII 小写或数字时保留同句，其余标点行为不变。
- `content.correct_transcript_terms()` 按 80 句分窗；系统提示词逐字复制并核对一致，用户消息按给定格式生成。参考按严格时间重叠、时间排序后直接拼接，相邻相同参考显示「同上」。解析失败仅重试一次；本地按 1~7 条逐条校验，返回校正副本、留痕和拒绝数，原始时间戳不改。
- `transcribe_media()` 统一返回 `(segments, language, reference_segments)`，所有调用与测试替身已同步。仅 SenseVoice 触发 Whisper 兜底时携带参考；引擎闸值、默认值和路由判断未改。
- ASR 三条入口启用校正，字幕直取和导入跳过。校正在 progress=70 落库前运行并上报 69/「校正术语」；共享 AI 缺失或 `AIServiceError` 时记录 warning 并保留原文。成功返回后记录 proposed/applied/rejected。
- `terms_json` 已覆盖建表、老库迁移、读写、字段映射、全部对应清空语句及逻辑存储量统计。校正文本先落库，留痕随后用同一内容版本条件保存，避免新转录写入时清空留痕或把旧留痕写到用户修改后的文本。
- 改动范围仅三个指定 Python 源文件、`tests/` 和本回写。未修改前端、队列行为、限流、部署文件、`.env*`，未操作真实 `data/`。

### 实际运行与结果

- 修改前基线：`.venv/bin/python -m pytest -q tests/test_transcription_engines.py tests/test_backend_pipeline.py tests/test_shared_ai.py tests/test_shared_ai_config.py tests/test_bili_zero_storage.py`，49 passed。
- 修改后针对性验证：`.venv/bin/python -m pytest -q tests/test_transcription_engines.py tests/test_term_correction.py tests/test_term_correction_pipeline.py tests/test_backend_pipeline.py tests/test_shared_ai.py tests/test_shared_ai_config.py tests/test_bili_zero_storage.py`，141 passed。
- 突变检查（每次只临时改一处，执行后恢复）：恢复 `initial_prompt` 得到 4 failed；去掉点号向后看得到 12 failed；去掉第 7 条参考支撑得到 11 failed；将第 2 条改成只检查存在得到 2 failed。四项均成功检出缺陷，突变未保留。
- 首次全量 `.venv/bin/python -m pytest -q`：1125 passed、6 failed、6 errors。6 个失败来自启动器测试仍断言旧 `initial_prompt`，已改为验证 hotwords/禁用前文条件/不传 initial_prompt；6 个错误来自沙箱禁止 HTTP 测试绑定本机端口。
- 修正后在允许本机端口的环境运行同一全量命令 `.venv/bin/python -m pytest -q`：**1137 passed，4 warnings**。警告均为既有 FastAPI `on_event` 弃用提示。测试数据仍由现有 `conftest.py` 强制隔离到临时目录，未修改安全夹具。
- `bash start_local.sh --check`：通过。通过环境变量设置 `START_LOCAL_CONFIG=/dev/null` 和一次性 `VIDEO_TRANSCRIBER_DATA_DIR`，不加载 `.env.local`；首次沙箱端口绑定受限，允许本机端口后通过。
- 同样在隔离临时目录用 `bash start_local.sh` 启动 Web 与 worker；`GET http://127.0.0.1:8765/api/health` 返回 `ok=true`、`worker.ok=true`、`transcription_dependencies_ready=true`。验证后停止本次进程并删除临时运行目录。
- `git diff --check` 通过；系统提示词逐字核对一致。未新增提示词源码字面量测试。

### 尚未验证与交还验收

- 未跑真实音频、真实 Whisper/SenseVoice 推理或真实 AI 校正请求；不能据单元测试声称已验证音频覆盖率、术语准确率或耗时。真实音频端到端验收按原交接由 Claude 完成。
- 未验证线上共享模型效果、未更换服务器模型或配置、未升级真实数据库。老库迁移已在临时 SQLite 数据库验证；运行检查使用隔离配置，不代表用户真实本地或生产配置已经验收。
- 当前没有需要额外拍板的未决事项。

## Claude 验收（2026-09-16）——通过，待用户批准提交与部署

### 已验证

- 改动范围：只有三个指定源文件 + `tests/`（含 2 个新测试文件）+ 本文件；`requirements.txt` 未改（`hotwords` 自 1.1.0 起就有，下限够用）。
- `.venv/bin/python -m pytest -q`：1137 passed；`bash start_local.sh --check` 通过。
- 源码逐行审阅：写 `terms` 不会递增 `content_revision`（只有 `segments` 会），后续语义分段、笔记的条件保存不受影响；`transcribe_media` 没有其他调用方；五个入口的 `correct_terms` 取值与任务书一致。
- 校验实现与盲测原型对账：三份盲测的模型原始回复喂给 `correct_transcript_terms()`，放行/拦下分别为 14/2、11/8、15/3，与原型**完全一致**；系统提示词、首窗输入逐行一致；时间戳前后不变。
- 真实音频走新 `transcribe_media()`（数据目录隔离，未碰真实 `data/`）：
  - turbo：路由 `gates=latin_density`，附带 84 段参考；109–116s 内容恢复，全片无 >3s 空洞；`agents.md`、`appstate.swift` 不再被切断。
  - medium：同样无空洞、文件名完整，覆盖 198s，与改前一致，无退化。
- 突变抽查：解码改回 `initial_prompt` → 10 failed；去掉参考支撑 → 11 failed。已逐字节恢复。

### 未验证

- 真实 AI 调用：本地没有加载 `.env.local`，而且本地配置也不是线上的 gemini-3.7-flash。部署后看线上 worker 日志里的 `term correction ... applied= rejected=` 验证。
- 服务器 CPU 上 turbo 的速度（执行顺序第 4 步测）。

### 需要用户知道的取舍

校正排在「转录落库」之前，所以转录文字出现在页面上的时间会比现在晚：每 80 句一次 AI 调用、按顺序执行。221 秒的视频是 2 次调用；半小时左右的视频估计要 8~9 次。
每次调用的耗时会以「术语校正 窗口N」记进计时日志。上线后先看实际等待时间，如果明显变慢，再做两种优化之一：多个窗口并发调用；或者先落库原文，校正完再覆盖。

### 下一步（每步都等用户点头）

1. 在 `feat/term-correction` 上提交 → 合并进 `main` → `deploy/ship.sh` 发布 → 看健康检查。此时线上仍是 medium。
2. 重跑同一条视频，看日志里的校正结果和实际等待时间。
3. 在服务器上测 medium 和 turbo 的耗时，没有明显变慢再换 turbo。
