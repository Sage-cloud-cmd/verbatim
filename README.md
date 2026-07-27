# 私人 Video Transcriber

本地优先的视频/音频转录服务。任务与真实转录片段持久化到 SQLite；处理失败时不会生成占位转录。

## 启动

先安装系统级 `ffmpeg`/`ffprobe`，再安装 Python 依赖（包含默认转录后端 `faster-whisper`）：

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
```

本机推荐使用一键脚本，它会同时管理 Web 与独立 worker；端口冲突时会明确退出，不会终止占用者：

```bash
cp .env.local.example .env.local  # 可选；按本机路径调整，切勿提交密钥
bash start_local.sh --check       # 只检查依赖、工具路径和端口
bash start_local.sh
```

GUI 或受限 PATH 环境会自动补充 `/opt/homebrew/bin` 与 `/usr/local/bin`；也可在 `.env.local` 通过 `VIDEO_TRANSCRIBER_TOOL_PATHS`、`VIDEO_TRANSCRIBER_PORT` 和 `VIDEO_TRANSCRIBER_DATA_DIR` 显式配置。

手动启动时必须让两个进程使用同一 `VIDEO_TRANSCRIBER_DATA_DIR`：

```bash
uvicorn app:app --host 127.0.0.1 --port 8765
# 另开一个终端，使用同一虚拟环境和数据目录启动独立转录 worker
python3 worker.py
```

Web 进程只把任务持久化为排队状态，不执行转录，因此生产部署必须同时运行一个独立 `python3 worker.py` 进程（建议由 systemd 分别托管 Web 与 worker）。`TRANSCRIBE_WORKERS` 控制 worker 内并发槽数，只允许 `1..3`，默认 `1`；这是生产默认值，目标 2 核 ARM 服务器建议保持默认值，系统硬上限为 `3`。worker 使用 lease/心跳领取任务，进程崩溃或重启后，过期任务会自动回到队列。`WHISPER_CPU_THREADS` 默认 `2`，用于限制每个模型实例的 CPU 线程。本机也可运行 `bash start_local.sh`，脚本会同时启动 Web 与独立 worker，并在 Web 退出时清理 worker。

默认转录模型固定为 `large-v3-turbo`，因此按上述命令直接重启时仍会使用该模型。需要临时覆盖时，可在启动前设置 `WHISPER_MODEL` 环境变量；`.env.example` 同步记录了当前默认选择。

健康检查：`GET http://127.0.0.1:8765/api/health`。响应中的 `capabilities` 会分别报告 `yt_dlp`、`ffmpeg`、`ffprobe`、`whisper`，`gates` 会列出当前缺少的运行能力。部署前应确认前三项均为 `true`，并安装至少一种 Whisper 引擎。

## 自动保留与清理

- 任务首次成功完成后默认保留 72 小时；到期后自动删除该任务的受控原媒体、任务 ID 对应的历史导出制品，以及 SQLite 中的转录、章节、摘要和任务记录。
- 成功后的转录或笔记编辑不会延长保留期。失败任务重试时会清空旧完成时间，并在再次成功后重新开始计时。
- 应用启动时立即扫描一次，运行期间默认每小时扫描；单个任务文件删除失败时保留数据库记录，后续扫描会继续重试，避免静默遗留文件。
- `VIDEO_TRANSCRIBER_RETENTION_HOURS` 可覆盖保留小时数，`VIDEO_TRANSCRIBER_CLEANUP_INTERVAL_SECONDS` 可覆盖扫描间隔秒数。默认分别为 `72` 和 `3600`。

## 媒体依赖门控

真实任务需要：

1. `requirements.txt` 中锁定的 `yt-dlp`，用于 YouTube、抖音公开内容的元数据读取和受控下载；
2. 系统 `ffmpeg` 与 `ffprobe`，分别用于媒体转换/平台音频处理和真实媒体探测；
3. `faster-whisper` 或 `openai-whisper`，用于真实带时间戳转录；
4. Whisper 模型下载/缓存所需的磁盘空间。

缺少任一运行依赖时任务进入 `failed`，并返回可恢复诊断；不会伪造 `segments`。`python-multipart` 虽保留在依赖中以兼容后续表单接口，但当前上传端点使用原始请求体流，因此即使未安装它也能加载路由。

## API

- `POST /api/tasks/upload`：请求体为媒体字节，必须提供 `X-Filename` 与准确 `Content-Type`，可选 `X-Language`；
- `POST /api/tasks/url`：提交 YouTube、Bilibili 或抖音公开链接，JSON `{"url":"https://www.youtube.com/watch?v=...","language":"auto"}`；不支持任意网站或媒体直链；
- `GET /api/tasks`、`GET /api/tasks/{id}`：列表/详情；
- `POST /api/tasks/{id}/retry`：重试失败的真实媒体任务；
- `DELETE /api/tasks/{id}`：删除任务及其受控上传文件；
- `POST /api/tasks/demo`：创建明确标为未转录的 UI 种子，不含伪造片段。

上传示例：

```bash
curl -i -X POST http://127.0.0.1:8765/api/tasks/upload \
  -H 'X-Filename: sample.mp3' -H 'Content-Type: audio/mpeg' \
  --data-binary @sample.mp3
```

## 安全边界

- 单个媒体默认最大 4 GiB、最长 4 小时；管理员可分别通过 `MAX_MEDIA_BYTES`（字节）和 `MAX_MEDIA_DURATION_SECONDS`（秒）按服务器容量调整，这两项是可配置默认值而非不可放宽的硬封顶；文件流式写入，超限清理临时文件；
- 扩展名与 MIME 双重白名单，文件名净化；
- 链接入口仅接受 YouTube、Bilibili、抖音白名单域名上的无凭据 HTTP(S) 公开链接；DNS 解析结果必须全部为公网地址，每次重定向重新校验，拒绝本机、私网、链路本地和保留地址；
- 平台内容可用性受服务器出口 IP/地区、平台限流、登录或年龄验证及规则变化影响；系统不使用 cookies、代理、账号、解密或其他方式绕过访问控制，无法访问时任务会安全失败；
- 目标 2 核 ARM 纯 CPU 服务器应保持 `TRANSCRIBE_WORKERS=1` 和 `WHISPER_CPU_THREADS=2` 的保守默认值；长视频下载、探测和 Whisper 转录可能耗时较长，需在目标机实测吞吐、温度、内存和磁盘余量；
- `ffprobe` 使用固定参数数组调用，不经过 shell；内部异常不向 API 泄露路径或堆栈；
- 令牌只允许来自环境变量，不写数据库或日志。本步骤不读取任何密钥文件。

## 测试

```bash
.venv/bin/python -m pytest -q
```

测试使用隔离临时数据库和明确的 fixture adapter 验证状态机，不把 fixture 文本声称为真实转录。真实运行能力以 `/api/health` 和实际安装的 `ffprobe`/Whisper 引擎为准。

## 当前用户确认状态

- 转录文字编辑与保存已由用户使用真实任务实测可用；当前体验略不流畅，作为体验问题记录，不影响功能可用结论。
- TXT 文本导出已由用户使用真实任务实测正常，项目验收状态更新为：**通过**。
- 转录模型已确定继续使用 `large-v3-turbo`；源码默认值与 `.env.example` 已统一固定该选择。
- AI 笔记模型尚未确定；以下内容仅为选型建议，未配置或修改任何 AI API。

## AI 笔记模型推荐

### 首选：`gpt-4.1-mini`

适合本项目当前的主要输出：根据可能较长的带时间戳转录，生成结构化中文 Markdown 笔记，并严格保留时间戳、避免补充转录外事实。其指令遵循、长文本处理和结构化输出能力较均衡，同时成本与响应速度通常比大型旗舰模型更适合频繁总结。

### 备选：`gpt-4o-mini`

当成本、速度和接口成熟度优先时使用。它足以完成常规中文摘要、要点提炼和基于少量转录证据的问答，而且与项目当前的 OpenAI 兼容 Chat Completions 调用方式匹配；但面对超长、信息密集或层级复杂的转录时，结构稳定性和细节保真度通常不如首选。

### 选择依据

1. 项目要求输出中文 Markdown，并保持清晰的标题、要点和时间轴结构；
2. 系统提示明确要求只依据转录、不得补充外部事实，因此指令遵循和内容忠实度比开放式创作能力更重要；
3. 输入可能是完整长视频转录，需要兼顾长上下文处理、生成速度与调用成本；
4. 当前还包含基于转录证据的问答，模型应能保留引用时间戳，并在证据不足时明确说明；
5. 暂不建议一开始使用昂贵的大型旗舰模型：先以 `gpt-4.1-mini` 验证真实视频总结质量；若更重视低成本与速度，则使用 `gpt-4o-mini`。
