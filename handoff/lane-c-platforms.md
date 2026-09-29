# C 平台适配（packages/platforms）

先读根 `AGENTS.md` 和 `packages/platforms/AGENTS.md`。只改 `packages/platforms`。

## 目标

导出 `createPlatforms(config): Platforms`，实现 `packages/core/src/ports/platforms.ts` 的每个方法。下面的事实来自旧实现，行为要对齐；写法按新结构重新组织。

## 步骤与事实

1. **`recognize(input)`**：先从分享文本里取出第一个能被识别的 `https?://` 链接（去掉末尾的中英文标点）。拒绝非 http(s)、带用户名密码、非默认端口的链接。

   | 平台 | 接受的主机 | `sourceKey` |
   |---|---|---|
   | B 站 | `bilibili.com`、`www.`、`m.`、`b23.tv`（短链先跟随，终点必须是 bilibili.com） | `bilibili:<bv 或 av 号小写>:p<N>`，规范地址 `https://www.bilibili.com/video/<id>[?p=N]` |
   | YouTube | `youtube.com`、`www.`、`m.`、`youtu.be`；`/shorts`、`/live`、`/embed` 也认 | `youtube:<id>` |
   | 抖音 | `douyin.com`、`www.`、`m.`、`v.douyin.com` | `douyin:<8–32 位数字>`（仅 `/video/<id>`） |
   | 小鹅通 | `*.h5.xet.pomoho.com`，只认单级租户子域 | `xiaoe:<host>:<v_id>`（路径 `/p/course/video/v_…`） |
   | 公开媒体 | 其他主机，且路径扩展名是支持的音视频格式 | `web:<规范化 URL 的 sha256 前 16 位>` |

   `recognize` 是异步的：`b23.tv` 短链在这里跟随解析（同样遵守 URL 安全规则），返回的永远是规范形式。
2. **B 站 `fetchMedia`**：
   - 请求头：`Referer: https://www.bilibili.com/`，UA 自报身份，不要像浏览器。访客 cookie 由 `GET /x/frontend/finger/spi` 获取 `buvid3` / `buvid4` 并缓存。不做 WBI 签名。
   - 元数据：`GET api.bilibili.com/x/web-interface/view?bvid=|aid=`。按 `p` 选分 P；多 P 视频的标题是「标题 · 分 P 名」。超时长上限就报 `media_too_long`。
   - 音频：`GET /x/player/playurl?avid&cid&fnval=16`，选码率最低的 `dash.audio`。依次尝试 `baseUrl` 和各个 `backupUrl`，每个下载结果都用 ffprobe 验证，返回的是垃圾内容就换下一个地址。
   - 服务器不取字幕（没有登录 cookie 基本拿不到），字幕由扩展负责。
3. **公开媒体**：UA 自报身份，`Accept: audio/*,video/*`，20 秒连接超时。手动跟随重定向，每跳重新校验，最多 6 跳。超过大小上限就拒绝。先写 `.part` 文件，完成后改名。
4. **`downloadEphemeral`**：
   - 抖音：音频地址必须是 https，主机是 `douyinvod.com` 或其子域，路径包含 `audio`，长度不超过 12000。请求头 `Referer: https://www.douyin.com/`。
   - 小鹅通：音频地址主机必须恰好是 `encrypt-k-vod.xet.tech`，路径以 `.mp3` 结尾。`Referer` 用课程页地址。401、403、404 视为链接过期，报 `source_unavailable`。
   - 两者都不跟随重定向，上限 512 MiB，校验 Content-Type。
5. **媒体处理**（ffmpeg / ffprobe，用 `Bun.spawn` 调用，带超时）：
   - 时长：`ffprobe -v error -show_entries format=duration -of json`。
   - 规范化：转成 16 kHz 单声道。
   - 切块改用 `silencedetect`（旧版用的 Silero VAD 不再使用），在静音处切。百炼每块不超过 280 秒；OpenAI 兼容接口每块不超过约 20 秒，因为它只返回文字，块越短时间戳越准。
6. **百炼语音识别**（`qwen-audio-3.0-asr-flash`，`Authorization: Bearer`）：
   - 先 `GET /api/v1/uploads?action=getPolicy&model=…`，再按返回的策略用 multipart POST 上传到 OSS。上传主机必须是 https 的 `*.aliyuncs.com`。得到 `oss://…`。
   - 识别：`POST /api/v1/services/aigc/multimodal-generation/generation`。请求头带 `X-DashScope-SSE: disable` 和 `X-DashScope-OssResourceResolve: enable`；输入是 `input_audio`，参数 `format: mp3`、`sample_rate: "16000"`。
   - 时间戳：`output.sentence.words[].begin_time/end_time`（毫秒），必须单调递增。超过块长加 0.5 秒的部分截断，然后加上块的起始偏移。
   - 在 `，。！？；,.!?;` 处把词合成句子；`.` 后面紧跟小写字母或数字时不算句子边界。
   - 每个任务并发 4 块。块长超过 5 秒或有文字，却没有返回词，视为错误。
7. **OpenAI 兼容语音识别**（硅基流动等）：`POST {base}/audio/transcriptions`，multipart，只带 `model` 和 `file`（wav）。每块的文字切成句子后，按非空白字符数比例分配这一块的时长。并发 4。
8. **重试与期限**：
   - 转录：最多 3 次，间隔 2 秒、4 秒；只对 429、5xx 和网络错误重试。单次超时 60 秒，总期限 240 秒，响应上限 5 MB。
   - 测试和列模型：不重试，单次超时 10 秒，总期限 20 秒，响应上限 4 MB。
   - 所有请求都不跟随重定向。
9. **错误归类** → `JobErrorCode`：
   - 额度（百炼 `Arrearage`、`AllocationQuota.FreeTierOnly`；402；429 且带 `insufficient_quota`）→ `*_quota_exceeded`。
   - 凭证（401、403、`InvalidApiKey`）→ `*_auth_failed`。
   - 其他 → `*_failed`。
   - 设置页测试用 `ProviderTestFailure` 表达同样的分类。
10. **`testProvider` / `listModels`**：
    - 百炼测试：上传 1 秒静音并调用识别，返回 `400 CLIENT_ERROR` 也算连通。百炼的模型列表固定为 `["qwen-audio-3.0-asr-flash"]`。
    - OpenAI 兼容：`GET {base}/models`（硅基流动加 `?sub_type=speech-to-text` 或 `chat`）。返回 404 或 405 时，语音栏退回发 1 秒静音测试。
    - 过滤：语音栏只保留名字匹配 `asr|whisper|transcri|sensevoice|paraformer|stt` 的模型，LLM 栏排除匹配 `embed|rerank|tts|whisper|asr|image|video|moderation` 的。过滤后为空就返回全部，并标 `filtered: false`。模型 id 去重、排序，最多 1000 个。
    - LLM 测试：`POST /chat/completions`，`max_tokens: 1`。
11. **`writeNotes`**（OpenAI 兼容 chat，`temperature 0`）：
    - 规则沿用旧 `content.py` 的 `_NOTES_RULES`：
      - 多级 `##` / `###` 标题；开头 3 到 5 句总结；对比用表格；覆盖整个视频。
      - 每个要点恰好一个 `[mm:ss]` 时间戳，放在句末，标记这一点开始的位置。
      - 转录里没有的内容不编造；用中文写，术语保留原文。
    - 转录按 `[HH:MM:SS] 文本` 渲染。不超过 18000 字就一次生成；更长的切成每块至多 160 段或 10000 字，先逐块提炼 6 到 12 个带时间戳的要点，再合成笔记。
    - 质量关：
      - 至少 180 字，至少两个 `## ` 标题，其中一个是总结、概览或概要。
      - 不能是转录的复制。
      - 时间戳数量随长度增加；3 分钟以上的视频，最后一个时间戳至少到全长的 65%。
      - 不合格就带着问题描述重试一次，仍不合格报 `llm_failed`。
    - 分块并发 2，遇到 429 或 5xx 改为串行。

## 测试（纯函数，不联网）

- 链接识别表：每个平台的各种写法、分享文本、应拒绝的输入。
- URL 安全表：整数、八进制、短写 IP，私网地址，`localhost`，重定向到内网。
- 句子切分、时间戳合并与截断、按比例分配时间、错误归类、模型过滤、笔记质量关。

## 验收

- `bun run check` 全绿。
- `packages/platforms/scripts/smoke.ts`：给一个 B 站链接和环境变量里的 Key，在本机跑完「下载 → 转录 → 笔记」，打印前几段结果。由人运行，不进 check。

## 交还

### 结论

- 11 步全部做完。`packages/platforms/src/index.ts` 导出 `createPlatforms(config?): Platforms`、`PlatformsConfig`，另导出 `checkBaseUrl` 供设置接口在保存前拒绝内网地址。
- `bun run check` 全绿（类型、Biome、边界、201 个测试）。只改了 `packages/platforms` 和本节。
- 提交：`e495e93`（实现）、`da882ae`（编排测试与突变检查）、`ccac5ff`（冒烟脚本与收尾）、本节所在提交。

### 配置字段（`PlatformsConfig`，全部可选）

| 字段 | 默认 | 说明 |
|---|---|---|
| `ffmpegPath` / `ffprobePath` | `"ffmpeg"` / `"ffprobe"` | 走 PATH；服务器上找不到时报 `internal`「服务器缺少 ffmpeg」 |
| `maxDurationMs` | 3 小时 | B 站元数据和 ffprobe 都按它查，超出报 `media_too_long` |
| `maxDownloadBytes` | 4 GiB | 服务器自己下载的上限（B 站音频、公开链接），超出报 `media_too_large` |
| `maxEphemeralBytes` | 512 MiB | 扩展递来的抖音/小鹅通音频上限，不会高于上一项 |
| `platformUserAgent` | `Verbatim/1.0` | B 站、b23.tv、v.douyin.com、公开链接（B 站对像浏览器的 UA 回 412） |
| `providerUserAgent` | `Mozilla/5.0 (compatible; Verbatim/1.0)` | 语音识别、LLM、抖音/小鹅通音频 CDN（Cloudflare 拦默认 UA） |
| `asrConcurrency` | 4（1–8） | 单个转录任务同时在途的识别请求 |
| `notesConcurrency` | 2（1–4） | 长转录分块提炼的并发；遇到 429/5xx 本任务降为 1 |
| `fetch` | 全局 `fetch` | 测试注入用 |

B 线接入：`createPlatforms({ ffmpegPath, ffprobePath, maxDurationMs, maxDownloadBytes })`，数值从环境变量来即可。

### 决策

- **切块（silencedetect）**：一次 ffmpeg 同时跑两个具名检测器。`silent`：≤ -35 dBFS 且 ≥ 0.3 秒，是真正的停顿，块边界落在这里时两侧静音被裁掉（各留 150 ms）；`quiet`：≤ -25 dBFS 且 ≥ 0.2 秒，只在某段没有真停顿时（人声叠背景音乐）当切点用，里面的声音不跳过。切点取块后半段里最长的一段静音的中点，没有就取最近的一段，再没有就在上限处硬切。整块都是静音的不发送。百炼上限 280 秒，OpenAI 兼容 20 秒。纯函数 `planChunks` 保证每一毫秒非静音恰好落在一个块里。
- **规范化音频**：`<workDir>/audio.mp3`，第一条音轨，16 kHz 单声道 MP3 64 kbps（3 小时约 86 MB），同时给播放器用（`audio/mpeg`）。下载的中间文件处理完即删。百炼的块直接从这个 MP3 流复制（不二次编码，切点落在 36 ms 帧边界）；OpenAI 兼容的块解成 16 位 PCM 后手工包 WAV 头（ffmpeg 往管道写 WAV 时填不了长度）。转录全程走管道，不落临时文件。
- **期限**：B 站接口 2 次尝试、每次 30 秒、2 MB；短链解析 15 秒；服务器下载等响应头 20 秒、两次数据间隔 60 秒、全程 60 分钟；扩展音频全程 15 分钟；ffprobe 60 秒，规范化 2 分钟 + 时长/8，静音检测 1 分钟 + 时长/20。
- **笔记请求**：流式（SSE），60 秒内不出头或 120 秒无数据就断，单次 10 分钟、8 MB；只对 429/5xx/连接失败重试一次，超时不重试（可能已计费）。流在 `[DONE]` 前断开时保留已收到的正文交给质量关判断（旧版行为）。去掉推理模型开头内联的 `<think>…</think>`。规则第 2 条点名「## 内容总结」，减少被质量关打回。
- **LLM 服务商**：百炼用 `https://dashscope.aliyuncs.com/compatible-mode/v1`，硅基流动用 `https://api.siliconflow.cn/v1`；地址等于硅基流动时（包括手填成 OpenAI 兼容）列模型带 `sub_type`，且信任它已按类型过滤。
- **取消**：`signal.reason` 是 `JobFailure` 就原样抛出；`AbortSignal.timeout` 抛 `timed_out`；其他中止抛 `canceled`。
- **错误落点**：不存在/删除/不可见 → `source_unavailable`；B 站 412、网络、非 2xx 下载 → `download_failed`；非音视频文件、没有音轨 → `source_unsupported`；抖音/小鹅通 401/403/404/410 → `source_unavailable`；磁盘错误和程序错误不包装（worker 记为 `internal`）。`detail` 只含平台名、HTTP 状态和形如代码的服务商错误码，Key 会从错误码里剔除，永远不含 URL。
- **测试连接**：地址缺失或不允许 → `unreachable`；429 → `quota_exceeded`；5xx → `unreachable`；400 且错误码像 `model_not_found` → `not_found`；`/models` 返回 200 但解析不了也算连通。
- **链接识别**：分享文本里的链接遇到中文标点即截止（「…/BV1xx，快来看」）；平台自家的 CDN 域名（bilivideo、douyinvod、xet.tech 等）不当公开链接；`v.douyin.com` 短链也在 `recognize` 里跟随（终点 `iesdouyin.com/share/video/<id>` 或 `douyin.com/video/<id>`）。
- **进度**：只上报 0–100 的整数且只增不减（下载每个网络块都会回调，调用方可能每次写库）。标题截到 200 字符，不切断 emoji。

### 与旧版的偏差

- 切块从 Silero VAD 改为 silencedetect（按本说明）。
- B 站 `?p=` 超过分 P 数：旧版悄悄取最后一 P，现在报 `source_unavailable`，避免用 p5 的去重键存了别的分 P。
- 百炼末尾一句时长为 0 且无法并入前一句：旧版整个任务失败，现在保留为零时长的一段（文字不丢、任务不挂）。
- 一句话超过 1000 字强制断句（契约 `SegmentInput.text` 上限 5000）。
- 公开链接的 Content-Type：旧版要求扩展名与 MIME 严格对应（会拒掉常见的 `application/octet-stream`），现在接受音视频和 octet-stream，交给 ffprobe 判断。
- 抖音 `?modal_id=` 形式的地址不认（本说明写明只认 `/video/<id>`）；扩展递来的 `pageUrl` 需要是 `/video/<id>`。

### 契约变更请求

1. `packages/core/src/ports/platforms.ts` 的 `recognize` 注释补一句：短链解析时网络失败会抛 `JobFailure("source_unavailable")`（不是返回 null）。B 线需要把它映射成请求错误（建议 `unsupported_source`，文案「短链接解析失败，请稍后重试或粘贴完整链接」）。
2. 同文件 `Platforms` 注释补充取消语义：worker 用 `controller.abort(new JobFailure("timed_out"))`（或 `canceled`）中止，适配器原样抛出这个原因；只 `abort()` 不带原因时得到 `canceled`。
3. 可选：`ProviderTestFailure` 没有「地址不允许」一项，目前报 `unreachable`。更好的做法是 B 线保存设置时先用导出的 `checkBaseUrl` 拒绝并返回 `validation_failed`，不需要改契约。

### 给 B 线的对接要点

- `fetchMedia({kind:"file"})` 返回 `title: null`（标题以上传时的为准）；`audioPath` 固定是 `<workDir>/audio.mp3`；`subtitles` 恒为 null。
- `downloadEphemeral` 在 `destDir` 里写随机名的 `.m4a`（抖音）或 `.mp3`（小鹅通），之后当 `MediaInput{kind:"file"}` 用；它不检查时长（接口没有这个参数），导入请求里带了 `durationMs` 的话 B 线可以先拦，真正的时长由 `fetchMedia` 再查一次。
- `Recognized.language` 目前恒为 null：两家服务商在所用的响应格式里都不报语种。

### 验收

已验证：
- `bun run check` 全绿。新断言逐条做了突变检查（约 150 次）：变不红的断言已改写或删掉，顺带删掉几处冗余判断；仍保留的两处双重防护是有意的（`classifyUrl` 与 `checkPublicUrl` 各自去掉 `#` 片段；`classifyUrl` 的协议检查在提取正则里已先过滤），单独去掉任一处测试不会变红。
- 离线端到端（生成的音频 + 假服务商）：百炼（取策略 → OSS 上传 → 识别，Key 只发给百炼、不发给 OSS，时间偏移与断句）、硅基流动（WAV 上传、按比例分时）、笔记（SSE 解析、质量关打回一次后通过、两次不合格报 `llm_failed`）、B 站（选对分 P、取最低码率、跳过返回垃圾的镜像换备用地址、非默认端口的 CDN）、ffmpeg 规范化与静音检测。
- 真实网络（无 Key，只请求 B 站公开接口，下载 1.7 MB 到临时目录后删除）：`https://b23.tv/BV1GJ411x7h7` 短链解析；`BV1GJ411x7h7` 的 view → playurl → 音频下载 → ffprobe → 规范化（212 秒）→ 静音检测与切块；不存在的 BV 号得到 `source_unavailable`。

未验证：
- 任何真实语音识别和 LLM 调用（没有 Key，按设计由人跑冒烟脚本）。百炼 `qwen-audio-3.0-asr-flash` 的请求与响应格式照旧版代码移植，未对真服务核对。
- 百炼兼容模式的 `/models`（LLM 栏列模型）是否存在。
- `v.douyin.com` 短链解析、抖音/小鹅通音频 CDN 下载、任意公开媒体链接的真实下载（本次不允许请求这些站点）。
- 两档静音阈值在真实讲座（含背景音乐）上的切块效果；3 小时音频的耗时与内存。

### 冒烟脚本（由人运行）

```bash
cd packages/platforms
SMOKE_ASR_PROVIDER=dashscope SMOKE_ASR_API_KEY=… \
SMOKE_LLM_PROVIDER=siliconflow SMOKE_LLM_API_KEY=… SMOKE_LLM_MODEL=deepseek-ai/DeepSeek-V3 \
FFMPEG_PATH=/opt/homebrew/bin/ffmpeg FFPROBE_PATH=/opt/homebrew/bin/ffprobe \
bun run smoke "https://www.bilibili.com/video/BV…"
```

服务商可选 `dashscope`、`siliconflow`、`openai_compatible`（后者需要 `SMOKE_ASR_BASE_URL` / `SMOKE_LLM_BASE_URL` 和模型名）。语音模型默认百炼 `qwen-audio-3.0-asr-flash`、硅基流动 `FunAudioLLM/SenseVoiceSmall`。不设 `SMOKE_LLM_API_KEY` 就跳过笔记；`SMOKE_KEEP=1` 保留工作目录。脚本依次打印识别结果、下载信息、两次连接测试、前 10 段转录和笔记前 40 行，Key 不会被打印。
