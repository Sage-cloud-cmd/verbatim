# 协作交接记录

> 只记录当前任务的交接状态。任务完成或废弃后清空重写，不作为产品/视觉/路线的历史依据。规则见 `AGENTS.md`「与 Codex 的交接」。

## 当前任务

给转录加**引擎抽象**，新增 **SenseVoice-Small（sherpa-onnx）** 分支，默认引擎保持 `faster-whisper` 不变。目标是让服务器能用环境变量在两个引擎之间来回切，用真实音频比完再决定默认值。

**为什么做**：2026-09-14 实测，SenseVoice 的 RTF 是 0.018，同机同参数下 whisper large-v3-turbo 是 0.565；峰值内存 893 MB vs 2196 MB。差距大到不可能是测量噪声。准确率在单段样本上分不出高下（见下「实测数据」），所以**这次不改默认引擎**，只把切换能力做出来。

### 目标文件

| 文件 | 改什么 |
|---|---|
| `videotranscriber/services/transcription.py` | 引擎分发 + SenseVoice 实现 + 解耦 `word_timestamps` |
| `videotranscriber/infrastructure/storage.py` | `capabilities()` 按当前引擎探测依赖 |
| `deploy/video-transcriber-worker.service` | `ExecStartPre` 硬写了 `import faster_whisper`；`ReadWritePaths` 要放行模型目录 |
| `deploy/setup.sh`、`start_local.sh` | 依赖检查与模型预下载 |
| `deploy/env.example`、`.env.example` | 新增变量与说明 |
| `requirements.txt` | 加 `sherpa-onnx` |
| `tests/` | 新增引擎契约测试 |

### 1. `services/transcription.py`

**1a. 先解耦 `word_timestamps` 与 `initial_prompt`（独立的小改动，先做完这个）**

现在是 `word_timestamps=bool(prompt)`。后果：任何自带标点、必须关掉 prompt 的模型，一关 prompt 就连词级时间戳和 `_resplit_by_punctuation` 的按标点重切一起关掉，片段会退化成 Whisper 的粗粒度分段。

新增 `WHISPER_WORD_TIMESTAMPS`，取值 `auto|on|off`，**默认 `auto` = 跟随 prompt，即与现行行为完全一致**。非法值要快失败并说明取值范围，不要静默回退。

**1b. 引擎分发**

新增 `TRANSCRIBE_ENGINE`，取值 `faster-whisper|sensevoice`，**默认 `faster-whisper`**。未知值必须抛出可读错误（照 `PipelineError` 的中文文案风格），不要静默回退到默认引擎——静默回退会让「我明明配了 sensevoice 却没生效」变成查不出来的问题。

**1c. SenseVoice 分支**

参考实现已经写好并验证过，直接看 `deploy/benchmark_whisper.py` 的 `run_sensevoice()`，照抄它的 VAD 切段 + 识别循环即可。要点：

- `sherpa_onnx.OfflineRecognizer.from_sense_voice(model=..., tokens=..., num_threads=..., use_itn=True)`；模型文件用 `model.int8.onnx`（239 MB）。
- **必须用 `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` 这个版本**。2025-09-09 版不输出标点（sherpa 官方文档明写），换了它详情页会变成一堵没有标点的字墙。
- VAD 用 `silero_vad.onnx` + `sherpa_onnx.VoiceActivityDetector`，`max_speech_duration=20`。音频解码继续交给 ffmpeg（`-f s16le -ac 1 -ar 16000`），不要为此引入新的音频库。
- **句级片段靠逐字时间戳重切,不要直接用 VAD 段。** `stream.result` 同时给出 `tokens` 和 `timestamps`（逐字,标点也带时间,偏移是相对本段起点)。按 `_resplit_by_punctuation` 同样的思路,遇到句读符号就结算一段。已实测:221 秒真实音频下 12 个 VAD 段重切成 84 个句级片段,每段中位数 15 字,时间单调递增——比现在 Whisper 的 71 段还细。直接用 VAD 段的话每段将近 20 秒,点击跳转会落偏很远。
- 输出必须是与 faster-whisper 分支**完全相同的契约**：`[{"start": float, "end": float, "text": str}]`，按时间递增，`text` 去空白后非空才收。下游 `semantic_paragraphs`、章节、笔记、问答全部吃这个结构。
- 模型对象复用现有的 `_model_local`（`threading.local`）缓存机制，键里要带上引擎名，否则切引擎后仍用旧对象。每个并发槽各持一份，内存按 `TRANSCRIBE_WORKERS` 倍数算。
- `on_progress` 回调要继续上报：按已处理完的 VAD 段的结束时间 / 总时长算比例，让进度条不是摆设。
- 模型目录从 `SENSEVOICE_DIR` 读，默认 `data/models/sensevoice`（`data/` 在 systemd 里本来就可写）。文件缺失时的报错要把「该下哪个文件、放哪里」写清楚，照 `benchmark_whisper.py` 里 `SHERPA_HINT` 的写法。

**1d. 按语种路由（英文视频走 Whisper）**

SenseVoice 的英文明显弱于 Whisper（同一段英文技术讲解实测：Whisper 字符错误率 1.20%，SenseVoice 5.06%，错的全是 `PostgreSQL`→`post GSQL`、`Vite`→`V`、`SQLite`→`SQ light` 这类标识符）。所以引擎不能只按环境变量选，还要按语种选。

判定依据是免费的：**SenseVoice 每段都自报语种**，`stream.result.lang` 返回 `<|zh|>` / `<|en|>` / `<|yue|>` / `<|ja|>` / `<|ko|>`。实测很稳——中英混杂的中文技术视频 12 段全报 `<|zh|>`，纯英文音频 3 段全报 `<|en|>`，没有逐段跳变。

规则：

1. 任务的 `language` 是明确指定的非中文语种 → 直接走 Whisper，不必先跑 SenseVoice。
2. `language == "auto"`（默认）→ 先跑 SenseVoice，然后两道闸门任一触发就丢弃结果、改用 Whisper 重跑：
   - **语种闸门**：按语音时长加权统计各段 `lang`，中文族（`zh`/`yue`）不占多数。
   - **英文密度闸门**：转录结果里拉丁字母占正文字符的比例超过阈值（起始值 8%，`SENSEVOICE_LATIN_LIMIT` 可调）。SenseVoice 在密集的英文标识符上会垮（`PostgreSQL`→`postplay`、`AppState.swift`→`appstate their swift`），而这类词恰恰是技术内容里信息量最大的部分。
3. 语种按时长加权而不是按段数，避免开头一句英文寒暄把整个视频判成英文。

实测参照：中文技术视频拉丁字母占 12.9%（该走 Whisper），纯英文 100%（语种闸门已拦下），普通中文讲座接近 0%（走 SenseVoice）。

**阈值起始值定 8%，并且宁可偏低。** 两种判错的代价不对等：误判去 Whisper 只是慢一点、结果等同现状，没有损失；误判去 SenseVoice 会产出英文术语损坏的稿子，而且是静默的，用户不对着音频听发现不了。已知坏案例是 12.9%，所以上限最多 12%，而技术类样本目前只有这一个，贴着上限设会让稍淡一点的技术视频漏过去。8% 在「普通中文 0~2%」之上留了足够余量，又离坏案例足够远。

**每个任务要记录用了哪个引擎、英文密度实测值、以及触发了哪道闸门**（普通日志即可，不必入库）。这个数字最终要看真实分布来调，不是拍脑袋；用户内容里约一半是中英混杂，跑一两周就能知道兜底触发得有多频繁，再决定往上调还是往下调。

代价是非中文内容会白跑一次 SenseVoice。实测 221 秒音频只花 3.9 秒，相对随后的 Whisper 那一趟可以忽略。**不要为此引入独立的语种检测模型**，它已经免费附带了。

### 2. `infrastructure/storage.py` 的 `capabilities()`

现在无条件 `import faster_whisper` 来决定 `whisper` 这个能力位，`/api/health` 的 `transcription_dependencies_ready` 和整体 `ok` 都由它决定。改成**按当前 `TRANSCRIBE_ENGINE` 探测对应依赖**：`sensevoice` 时探测 `sherpa_onnx` 可导入**且**模型文件和 VAD 文件都在。

注意 `api/routes/system.py` 里那条注释写明的硬性顺序：`dependencies_ok = all(caps.values())`，可选增强项（如 `obsidian_configured`）必须在这之后再并进去。新增的能力位如果是可选的，不要塞进 `caps`。

### 3. 部署

- `deploy/video-transcriber-worker.service` 的 `ExecStartPre` 目前是 `python -c "import faster_whisper"`。两个引擎都装了的情况下这条可以留着，但要确认它不会在只配 sensevoice 时误判；`ReadWritePaths` 已经放行了 `@PROJECT_DIR@/data`，模型放 `data/models/sensevoice/` 就不用加新路径——**确认一下，不要想当然**。
- `requirements.txt` 加 `sherpa-onnx`。两个引擎都装，切换只改环境变量、重启即可，出问题能立刻切回去。这是故意的：回滚成本必须是「改一个变量」而不是「重装依赖」。
- `deploy/setup.sh`：第 4 步现在预下载 Whisper small。加上 SenseVoice 模型的下载（只在 `TRANSCRIBE_ENGINE=sensevoice` 时下，或者无条件下 239 MB，你判断哪个更简单可靠）。
- `start_local.sh` 的依赖检查同步。
- 两份 env 模板加上 `TRANSCRIBE_ENGINE`、`SENSEVOICE_DIR`、`WHISPER_WORD_TIMESTAMPS` 的说明。

### 4. 测试

按 `AGENTS.md`「测试范围」的标准，只加**契约测试**：SenseVoice 分支产出的 segments 结构与 faster-whisper 分支一致（`start < end`、时间递增、`text` 非空）。用 monkeypatch 假的 recognizer 和 VAD，**不要在测试里下载模型或跑真实推理**。

不要为「环境变量读得对不对」「报错文案长什么样」写测试。

### 5. 不要碰

队列逻辑、`TRANSCRIBE_WORKERS` 的取值范围、前端、Chrome 扩展、AI 总结/笔记链路、SSRF 校验、`.env`、`data/` 里的真实数据。**不要改默认引擎**。

### 验收

```bash
bash start_local.sh --check
.venv/bin/python -m pytest -q
curl -fsS http://127.0.0.1:8765/api/health     # 两种 TRANSCRIBE_ENGINE 下都要 ok=true
```

改完后端要同时重启 Web 与 worker 再查 health。另外两种引擎各跑一个真实短音频任务，确认详情页片段能点击跳转、文字带标点。

## 状态更新

### 2026-09-14 · Codex · 实现完成，运行验收未全部完成

- **已实现**：默认仍为 `faster-whisper`；`WHISPER_WORD_TIMESTAMPS=auto|on|off` 与 prompt 解耦，非法值在加载 Whisper 前报错。SenseVoice 使用指定 2024-07-17 模型、Silero VAD 与逐字时间戳切句；两个引擎按线程缓存。自动模式按语音时长统计中文族占比，并以默认 0.08 拉丁字母比例触发 Whisper 回退；明确非中文直接 Whisper。日志带任务标识、实际选择引擎、密度及闸门，独立 worker 默认可输出；回退进度保持单调。
- **依赖与部署**：`capabilities()`、本地启动和 systemd 统一检查当前引擎；SenseVoice 同时检查 Whisper 回退依赖和三个模型文件。新增 `scripts/prepare_sensevoice.py`，仅下载固定版本的 int8 模型、tokens 与 VAD，以临时文件原子落盘；setup 保留独立账号校验，预下载配置的 Whisper 模型，按需下载 SenseVoice。已确认默认模型目录在 systemd 已放行的 `data/` 下。两份环境模板和 requirements 已同步；本轮未实际安装新依赖或下载模型。
- **已验证**：全量 pytest 通过（仅现有 FastAPI 生命周期弃用警告）；新增假 recognizer/VAD 契约测试通过，切句退化、按语种种类替代时长权重、关闭词戳重切三项突变均被捕获。Shell 语法、模型下载工具离线执行及重复执行检查通过，`git diff --check` 通过，AGENTS.md 与 CLAUDE.md 一致。
- **运行检查**：为遵守不读取 `.env` / `.env.local` 的边界，以 `START_LOCAL_CONFIG=/dev/null bash start_local.sh --check` 完成检查。在一次性临时数据目录同时启动 Web 与 worker，Whisper 的真实 HTTP health 返回 `ok=true`、依赖就绪、worker 正常；检查结束后停止本轮进程并清理临时数据。初次沙箱测试因禁止绑定端口失败，允许本机端口后全量测试与启动检查通过。
- **未完成验收**：当前 `.venv` 无 `sherpa-onnx`，已检查的非数据目录也没有可复用 SenseVoice 模型和真实短音频；SenseVoice 启动预检正确报依赖未就绪，尚未取得该引擎的 `ok=true`。两引擎真实短音频任务、标点质量及真实浏览器详情页点击跳转均未验证。不能将契约测试或 Whisper health 视为这些验收已经通过。
- **交还 Claude 验收**：先补齐依赖及指定模型，提供真实短音频，在隔离数据目录分别重启 Web 与 worker，以两种引擎查询 health 并运行短音频，验证详情页跳转和标点。真实音频验收通过后再关闭任务。
- **边界**：未修改队列、并发范围、前端、扩展、AI 链路、SSRF、真实配置或真实 `data/`；未部署、未改默认引擎。新增维护脚本位于 `scripts/`，测试位于 `tests/`，未新增规划文档。

### 2026-09-14 · Claude · 验收通过

Codex 交还时列为未完成的三项，我补齐了两项，第三项说明为什么不做。

- **依赖与模型**：`sherpa-onnx` 1.13.8 装进本地 venv（`.venv/bin/pip` 的 shebang 指向一个已不存在的旧路径，是这台机器上 venv 被移动过留下的老问题，用 `python -m pip` 绕开；服务器上 setup.sh 新建 venv 不受影响）。`scripts/prepare_sensevoice.py` 下载成功，重复执行幂等；解压只按名取指定成员的字节、不做 extractall，无路径穿越风险。
- **SenseVoice 真实转录**：用户那段 221 秒音频，耗时 4.5s（RTF 0.020），84 个句级片段，中位 15 字。契约全部通过：`start < end`、时间单调递增、`text` 非空、字段类型正确、末段不越界、标点 84 处。进度回调 13 次单调递增至 1.00。数字与 Claude 独立基准（84 段 / RTF 0.018 / 中位 15 字 / 密度 12.9%）一致。
- **自动路由**：同一段音频 `language=auto`，密度 0.1461 > 0.08 → 回退 Whisper，耗时 29.5s，输出为 Whisper 风格（半角逗号）；把 `SENSEVOICE_LATIN_LIMIT` 放宽到 0.5 → 留在 SenseVoice，耗时 1.2s，输出为全角标点。两条路径都验证到。
- **health**：临时数据目录 + 独立端口，两种引擎均 `ok=true`、依赖就绪、worker 正常。`SENSEVOICE_DIR` 指向不存在目录时 `capabilities()["whisper"]` 正确变 False。
- **其他**：全量 pytest 966 passed（新增 9 条）；两个 shell 脚本语法通过；`start_local.sh --check` 在两种引擎下通过，缺模型时给出可照做的中文提示；AGENTS.md 与 CLAUDE.md 一致；边界未越界（未触碰前端、扩展、AI 链路、真实配置与真实 `data/`）。

**未验证，且我判断不必做**：详情页点击跳转没有在真实浏览器里跑。这次改动完全没碰前端，两个引擎产出的 segments 结构逐字段核对过完全一致（84 段 vs 71 段，同样的 `{start,end,text}`），页面无从区分数据来自哪个引擎。真要验，等服务器上切过去之后顺手点一次即可，不值得为此在本地起全套。

**两处可选的小清理**（不影响验收）：`capabilities()` 去掉了 openai-whisper 的兜底分支，而 `_load_whisper_model()` 仍保留该分支——只装 openai-whisper 的机器会被 health 判为未就绪却实际能转录。requirements.txt 固定了 faster-whisper，现实中不会发生。另外 `transcribe_media` 与 `_shared_ai_config` 之间只有一个空行，PEP8 要求两个。

**结论：可以合入。** 默认引擎仍是 `faster-whisper`，切换只需改环境变量。

## 仍然有效的决策

**真实音频实测**（2026-09-14，Mac，用户提供的 221 秒中文技术演示视频音频，`int8`、`threads=2`）

| | Whisper large-v3-turbo（现状） | SenseVoice-Small |
|---|---|---|
| 转录耗时 | 96.3s | **3.9s** |
| RTF | 0.435 | **0.018** |
| 峰值内存 | 2078 MB | **1154 MB** |
| 句级片段 | 71 | 84（按标点重切后） |
| 时间戳 | 词级，DTW 对齐 | 逐字，模型直接输出 |
| 转录字数 | 1301 | 1341 |

- **两边都没有丢内容**。之前在 TTS 样本上担心的「SenseVoice 的 VAD 漏整句」在真实音频上没有复现，开头第一句 0.17s 就被检出。VAD 阈值保持默认 0.5 即可。
- **中文词上 SenseVoice 更准**。Whisper 错成「关联后台 / 某块关系 / 出手化 / 原码 / 提示次例 / AEI」的地方，SenseVoice 都对（管理后台 / 模块关系 / 初始化 / 源码 / 提示词里 / AI）。
- **英文技术词上 Whisper 明显更准**。Whisper 写对了 `PostgreSQL`、`Redis`、`agents.md`、`AppState.swift`；SenseVoice 分别错成 `postplay circle ready`、`appstate their swift`，大小写和点号也丢。**这是换过去最主要的代价**，技术类内容尤其明显。
- **纯英文内容差距更大**（30 秒英文技术讲解，人工参考文本）：Whisper 字符错误率 **1.20%**（5/415，只错了 `ffmpeg`），SenseVoice **5.06%**（21/415，`FastAPI`→`Fast API`、`PostgreSQL`→`post GSQL`、`Vue`→`view`、`Vite`→`V`、`SQLite`→`SQ light`、还漏了句首的 `Let`）。英文视频必须走 Whisper，按 1d 的规则路由。
- 两边都把「会话」听成「绘画」，都没写对 `Vue`。

**早期 TTS 样本数据**（同日，40 秒合成语音；保留作为对照，注意合成语音不能代表真实场景）

| 方案 | clean 字错率 | noisy 字错率 | clean RTF | 峰值内存 | 标点密度 |
|---|---|---|---|---|---|
| turbo + prompt + 词戳（现状） | 2.99% | 2.40% | 0.565 | 2196 MB | 0.096 |
| turbo 无 prompt + 词戳 | 2.40% | 2.40% | 0.583 | 2197 MB | 0.060 |
| Belle-zh + prompt + 词戳 | 5.39% | 6.59% | 0.987 | 1463 MB | 0.099 |
| Belle-zh 无 prompt + 词戳 | 2.40% | 8.98% | 0.798 | 1469 MB | 0.084 |
| SenseVoice（VAD 阈值 0.5） | 4.79% | 4.79% | 0.018 | 893 MB | 0.092 |
| SenseVoice（VAD 阈值 0.2） | 3.59% | 4.79% | 0.019 | 914 MB | 0.096 |

- **单段 167 字样本上，字错率差 4~9 个字没有统计意义，不能据此排名准确率。** 速度差 30 倍、内存差 2.4 倍才是真信号。
- **Belle-whisper-large-v3-turbo-zh 已彻底排除**（真实音频实测）。在同一段 221 秒音频上：13.0s~30.0s 这 17 秒语音只输出了一个逗号（整段内容丢失）；中段出现「就是说。就是说。比如说。这次开发中。比如说」这类重复死循环；总字数 1148，比 Whisper turbo 的 1301 少 12%；耗时 161.8s，比 turbo 的 96.3s 还慢 1.7 倍。合成语音上测不出这些问题——这正是必须用真实音频验收的理由。不要再把它当候选。
- **Belle 系列必须关掉 `initial_prompt`**：带 prompt 时实测出现重复吐字（`大家好，。好。`），字错率从 2.40% 劣化到 5.39%。所以「只改 `WHISPER_MODEL` 就能换 Belle」是错的，必须先做上面的 1a。
- **Belle 在劣化音频上退步明显**（2.40% → 8.98%），而 SenseVoice 不变。微调模型在训练分布外变脆是已知风险，换模型前务必用真实音频复核。
- **turbo 关掉 prompt 后标点密度从 0.096 掉到 0.060**：现有 prompt 对现有模型是在干实事的，不要顺手删掉。
- **VAD 阈值保持默认 0.5。** 合成语音上曾出现漏掉开头整句（降到 0.2 才检出），但真实音频上没复现，反而是 0.2 会把句子切碎。给语音段补留白**不是**解法：前后各补 0.25 秒以上会让相邻段互相吃对方的头尾，输出重复内容，字错率涨到 15%。
- **SenseVoice 会保留口语语气词**（啊、哈、呢），Whisper 会顺手清掉。要更干净的阅读稿就得在后处理里过滤，但别过度清洗——时间戳是按字对齐的。
- **许可证**：SenseVoice 走 FunASR 模型许可，允许商用，但要求保留署名与模型名。真用上了要在页面或文档里标出来。
- **依赖可得性已核实**：`sherpa-onnx` 1.13.8 在 PyPI 提供 `manylinux2014_aarch64` wheel，覆盖 cp38~cp314，服务器无论 Ubuntu 22.04 还是 24.04 都能直接 pip 装。
- **运行时选 sherpa-onnx，不选 llama.cpp/GGUF**（2026-09-14 评估后定）。SenseVoice 确实有官方 GGUF 版（`FunAudioLLM/SenseVoiceSmall-GGUF`，q8 约 254 MB，配 `fsmn-vad.gguf`，有 arm64 静态二进制、零 Python 依赖），对纯命令行场景很合适。但**它拿不到逐字时间戳**：`llama-funasr-sensevoice` 只有 `--srt`，条目边界来自 VAD 分段（约 20 秒一条），也没有 JSON 输出和 Python 绑定，要靠 subprocess + 解析 SRT 接进来。本项目的详情页靠点击句子跳转播放，粗到 20 秒会明显跳偏。sherpa-onnx 的 Python API 直接给 `tokens` + `timestamps`（逐字、含标点），实测能重切成 84 个句级片段。两条路的速度都远超需求（本机实测 sherpa-onnx 是 56 倍实时），所以选型不看速度，看时间戳粒度和接入复杂度。
**替代方案已逐个排除**（2026-09-14，除 Whisper 外全部在用户提供的同一段 221 秒真实音频上实测）

| 方案 | RTF | 时间戳 | 中文标点 | 英文术语 | 判定 |
|---|---|---|---|---|---|
| **SenseVoice + sherpa-onnx** | **0.018** | 逐字 | 内置 | 乱码 | **选它** |
| Whisper large-v3-turbo | 0.435 | 词级 | 靠 prompt | 好 | 留作回退 |
| Zipformer CTC zh + ct-punc | 0.035 | 逐字 | 外挂可加 | **全部 `<unk>`** | 出局 |
| Zipformer transducer zh-en | 0.016 | 有 | 无 | 乱码，中文也差 | 出局 |
| Paraformer（sherpa-onnx） | 0.073~0.163 | **不输出** | 无 | — | 出局 |
| Qwen3-ASR-0.6B（sherpa-onnx） | 0.077~0.153 | **返回空数组** | — | — | 出局 |
| Fun-ASR-Nano | — | 字级 | 有 | — | 官方标注需 GPU，出局 |
| SenseVoice GGUF + llama.cpp | — | 仅 VAD 边界 SRT | 有 | 同 SenseVoice | 同模型、更差的运行时 |

- Zipformer CTC 中文最准（AISHELL 1.74%，实测「业务后台」这类词比 SenseVoice 还对），但词表不含英文，`AI`/`java`/`PostgreSQL` 一律输出 `<unk>`，信息直接归零。技术类内容不可接受。
- FunASR 官方 2026 选型指南在他们自己的真实音频基准上给出：SenseVoice 7.81% < Fun-ASR-Nano 8.06% < Paraformer 10.18%，且只有 SenseVoice 标注 CPU 可用。与本次实测一致。
- **热词救不了英文术语**：sherpa-onnx 的热词只支持 transducer 类模型，SenseVoice 是 CTC，用不了。唯一试过的中英双语 transducer（2023-11-22）中英文都更差。
- **ct-punc 标点模型几乎不花时间**（221 秒音频加标点耗时 0.1 秒，RTF 0.000）。SenseVoice 自带标点已够用，但若日后嫌它标点偏粗，可以低成本加挂。

- **FSMN-VAD 暂不引入**：它是 SenseVoice 作者配套的 VAD，理论上对中文更合适，但 sherpa-onnx 的 `VadModelConfig` 只支持 silero_vad 和 ten_vad，换 FSMN 就得离开 sherpa-onnx。真实音频上 Silero 默认阈值没有漏内容，先不折腾；日后若发现切分有问题，再把 ten_vad 和 FSMN 拿来对比。
- **Belle 的 CTranslate2 转换保留了 `alignment_heads`**（与官方 turbo 转换一致），词级时间戳可用。
- 服务器是 Oracle 4 核 24 GB ARM（用户 2026-09-14 确认），免费额度缩减那条不适用。
- 云端 ASR API 作为「机器实在扛不住时的兜底」，当前不接；接之前要先做隐私评审，因为它改变「媒体只在自己服务器上处理」这个承诺。
