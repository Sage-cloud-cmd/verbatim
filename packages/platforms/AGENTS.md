# packages/platforms

实现 `@verbatim/core` 的 `Platforms` 接口：所有对外部系统的调用都在这里。

## 旧实现是平台知识的来源

旧项目 VideoTranscriber 0.26.0 已经踩过各平台的坑，按需只读查阅，不要照搬它的结构。本地副本已删除，代码在本仓库的 `legacy-vt` 分支（`Sage-cloud-cmd/verbatim`，公开）：

```bash
gh api 'repos/Sage-cloud-cmd/verbatim/contents/videotranscriber/integrations/bilibili.py?ref=f6e7bde' -H 'Accept: application/vnd.github.raw'
```

相关文件：`integrations/{bilibili,douyin,xiaoe,platform_urls,dashscope_asr,openai_asr}.py`、`services/transcription.py`（下载与 URL 校验）、`services/model_urls.py`、`services/content.py`（笔记）、`domain/{asr_errors,transcript_sentences}.py`、`infrastructure/http_limits.py`。旧仓库只读，不往里推任何东西。

## 不能改错的规则

- **URL 安全不做 DNS 解析判断。** 开发机跑 Clash Fake-IP，所有域名都解析到 `198.18.0.0/15`，按解析结果拦截会误杀一切。做法：平台域名白名单；IP 字面量（含整数、八进制、十六进制、短写形式）非公网就拦；`localhost`、`*.local` 拦；手动跟随重定向，每一跳重新校验，最多 6 跳。服务商 `baseUrl` 同样校验，且不跟随重定向。
- **User-Agent 有讲究。** B 站对像浏览器的 UA 返回 412，用 `Verbatim/1.0` 这类自报身份的 UA；服务商调用走 `Mozilla/5.0 (compatible; Verbatim/1.0)`，因为 Cloudflare 拦默认 UA。
- **B 站分 P 只读 `view` 那一条公开请求。** `bilibiliParts` 和取音频共用 `videoInfo`（游客 cookie），按 `pages` 的顺序给出第几 P（从 1 起，同 `?p=`）、分 P 名和时长，不另调接口、不登录；番剧（`bilibili:ep`/`ss`）没有分 P，抛 `source_unsupported`，不发请求。多 P 视频的标题一律用 core 的 `partTitle`（`分 P 名 #系列标签`，各节归进同一分类），单 P 用视频标题；每节的地址和来源键由调用方拿 `?p=N` 的地址再走一遍识别得出，这里不另写规则。
- **每个外部调用都有期限和上限**：总时长、单次超时、响应字节上限，并响应 `AbortSignal`。
- **失败统一抛 `JobFailure`**，错误码按含义归类（凭证、额度、临时故障、其他），`detail` 里不放 Key、签名地址或服务商原始响应。
- **真实服务商调用不进 `bun run check`。** 需要真 Key 的冒烟脚本放在 `scripts/`，从环境变量读 Key，由人手动运行。
- **抖音只发官方嵌入播放器那一条详情请求，被拒绝就停。** 实现在 `sources/douyin.ts` 和 `sources/douyin-gate.ts`。不伪造签名（`a_bogus` 等）、不带任何账号 cookie、不冒充手机 App、不过验证码，详情请求不重试、不跟随跳转。请求全部过闸：串行、两次之间至少 4 秒、每个 UTC 日最多 300 次。抖音明确不给（HTTP 4xx、跳转，或 200 但正文为空、不是 JSON、既没有 `aweme_detail` 也没有 `filter_detail`）才算被拒绝：暂停 30 分钟，连续被拒每次翻倍，最长 6 小时；暂停期间和超过日上限时一个请求都不发，任务直接失败。没连上（网络错误、超时、5xx、响应超大）只让这一次任务失败，不暂停，也不改变连续被拒的计数。「不公开」「图文」「超长」是抖音的正常回答，不算被拒绝。媒体地址来自抖音的回答，不可信：只下载 `checkDouyinMediaUrl` 放行的地址，跳转的每一跳重新检查。封面：下载到的文件有画面就截一帧；只有声音时（抖音多数视频给单独的音频流）才取回答里的封面图（`video.cover`、`origin_cover`），只下载 `checkDouyinCoverUrl` 放行的地址（`douyinpic.com`），最多试 2 个，取不到就没有封面，绝不让任务失败。带签名的媒体和封面地址只在 `fetchDouyin` 这一次调用里存在，不进返回值、错误信息、日志和数据库（封面以 `coverPath` 交回，不用 `coverUrl`）；熔断时日志只记原因的种类（如 `HTTP 403`）。真实抖音不进 `bun run check`：由人手动跑 `scripts/smoke-douyin.ts`。
- **学丞（ixuecheng.cn）只下载扩展递来的那种明文 MP4 地址。** 地址形如 `https://img.ixuecheng.cn/upload/videos/<YYYY>/<MM>/<32 位小写十六进制>[_短后缀].mp4`：稳定、不带签名和令牌，CDN 对匿名请求直接放行（平台名 `xuecheng`，识别规则和下载分别在 `recognize.ts`、`sources/xuecheng.ts`）。扩展在课程页用买家自己的登录读出这个地址，之后服务器像下载公开媒体一样去取，所以「重新转录」可用。服务器**绝不**调用 ixuecheng.cn 的任何接口、不用任何人的登录或 cookie、不碰网站播放器用的 AES 加密 HLS 流（`/upload/m3u8/…`、`/upload/videotsts/…`、`.key`）和它的密钥。`ixuecheng.cn` 下除上述 MP4 之外的所有地址都不是「公开媒体」，识别为不支持。下载前用识别规则再核对一遍地址，不跟随任何跳转，不按 Content-Type 拒绝（CDN 会把部分文件标成 `application/x-www-form-urlencoded`，交给 ffprobe 判断），标题不取文件名（那是哈希，标题来自扩展读到的页面）；报错和日志里不放地址。如果 CDN 开始拒绝（401/403/404/410），任务以 `source_unavailable`（「学丞课程视频地址已失效，请在课程页面重新提交这节课」）失败并停下，不要想办法绕过。
- **小鹅通直播回放只下载扩展递来的那份 HLS 播放列表和它列出的分段。** 扩展在已结束的直播页用买家自己的登录读出各条线路的回放列表（`/_alive/api/get_lookback_list`），作为 `mediaUrl` 和最多 2 个 `backupMediaUrls` 递来；直播课节的身份是 core 的 `xiaoeLiveUrl`，服务器从不请求它，也绝不调用小鹅通的任何接口（实现在 `sources/xiaoe-replay.ts`，由 `sources/ephemeral.ts` 调用）。白名单有两份：列表必须过 core 的 `isXiaoeReplayPlaylist`（`XIAOE_REPLAY_PLAYLIST_HOSTS`：三条线路的 CDN 和拼接服务 `live-ex-speed.xiaoeknow.com`），每个分段（相对或绝对地址）必须过 `isXiaoeReplaySegment`（`XIAOE_REPLAY_SEGMENT_HOSTS`：三条线路的 CDN 和各自的点播域名），不要求和列表同一个 host；列表是主列表、加密（`METHOD` 不是 `NONE`）、带 `MAP`/`BYTERANGE`、没有 `ENDLIST` 的，一律 `source_unsupported` 停下，不想办法解密或拼凑。请求只带 User-Agent：不带 cookie、不带 Referer、不跟随任何跳转。分段全局有界并发、按顺序交付；`#EXT-X-DISCONTINUITY` 把回放切成几部分（拼接处时间戳从头开始、采样率可能不同），每部分喂一个只读标准输入的 ffmpeg（`-protocol_whitelist pipe`），直接编码成 `normalizeAudio` 的格式（16 kHz 单声道 64 kbps MP3），多部分再用 concat demuxer 不重新编码拼成一个文件；没有断点就是一部分，只有这一条路。只留声音，不保存画面；任何一段最终拿不到整个下载就失败，不跳段；每部分和成品的时长都要和列表的 `EXTINF` 对得上（差不超过 max(5 秒, 1%)）。401/403/404/410 是 `source_unavailable`（「小鹅通回放链接已失效，请刷新直播页后重新导入」）：换下一条线路，全部被拒就停，不重试、不绕过。列表和分段地址都带签名（`sign`/`t`/`us`），只在这一次下载调用里存在，不进返回值、错误信息、日志和数据库；日志只记线路的种类（`byte`/`tx`/`hw`，列表在拼接服务上时按分段的域名判断）、段数、部分数、字节和耗时。
