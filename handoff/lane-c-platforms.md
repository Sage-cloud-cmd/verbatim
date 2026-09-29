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

（在这里写进度、遇到的问题、契约变更请求）
