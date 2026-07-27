# 独立对抗性验证报告

验证日期：2026-07-16  
任务目录：`/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/verify_video_app`  
产品目录：`/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/plan_video_transcriber`

## 结论摘要

产品的后端、隔离启动、诊断、安全边界、明确标记的非模型 fixture 全闭环、空 AI 配置降级、四种导出、桌面与移动布局、截图证据及精确清理均通过独立实际验证。未发现可复现的产品功能缺陷。

截图补证未仅依赖既有报告：本验证者亲自读取两张步骤 6 物理 PNG，独立核验 PNG 签名/IHDR、字节数、尺寸和 SHA-256，并使用 macOS 原生 Vision 解码及 OCR 检查实际图像内容。截图展示的标题、非模型 fixture、时间戳、持久化编辑、AI 标签及桌面/窄屏布局，与本轮已独立完成的真实浏览器 DOM、viewport、overflow、焦点和错误实测相互印证。`verify_context.json` 明确允许在此前提下复核既有截图，因此唯一缺口已补齐。

## 验证表

| # | 验证动作 | 工具 | 关键输出摘要 | PASS/FAIL |
|---|---|---|---|---|
| 1 | 完整读取上下文、SOP、验证上下文、README/plan | `file_read` | `context.json` 指向产品与结果绝对路径；`verify_sop.md` 规定实际运行、对抗输入、网页截图和字面量裁定；plan 实现步骤均已完成 | PASS |
| 2 | 独立运行测试 | `.venv/bin/python -m unittest -v` | 21 个测试全部通过；仅 2 个资源警告 | PASS |
| 3 | 从 README 契约隔离启动 | `uvicorn`、`ps`、`lsof`、`curl --noproxy` | 临时数据目录 `/tmp/video-verify-data.f9G4Ww`；PID 31003 独占 55791；进程命令行为 `python -m uvicorn app:app --host 127.0.0.1 --port 55791` | PASS |
| 4 | health、首页与静态资源 | `curl` | health 200；首页 200、5696 bytes；`static/app.js` 200、14246 bytes，均非空壳 | PASS |
| 5 | 缺依赖/空 AI 配置诊断 | API | health 准确返回 ffmpeg、ffprobe、whisper、ai_configured 均为 false，并给出安装 gate；未宣称不可用能力 | PASS |
| 6 | 对抗性 URL 与上传输入 | `curl` | loopback URL、带凭据 URL、`file://` URL、伪装 mp4、文本文件及超大 Content-Length 均返回 400；上传目录未留下垃圾文件 | PASS |
| 7 | demo 不伪造结果 | `POST /api/tasks/demo` | 返回 201 创建明确失败状态任务，错误说明演示种子不包含伪造转录；无伪造 segments/summary | PASS |
| 8 | 明确标记的非模型 fixture 详情与编辑 | 隔离数据库 seed + 运行中 API | `verifier-fixture` 为 success；详情包含 3 个时间戳片段；PATCH 200 后刷新仍为“已持久化编辑：本地隐私优先。”；空文本编辑 400 | PASS |
| 9 | 空 AI 配置总结与问答降级 | 运行中 API | 总结 200，生成 1 个章节和非空 Markdown，明确本地模式；问答 200，答案可追溯到 00:00–00:18，未伪装模型输出 | PASS |
| 10 | 四格式导出 | 运行中 API + 内容抽查 | TXT、SRT、VTT、Markdown 均 200；SRT/VTT 含合法时间戳，Markdown/TXT 含已编辑文本和真实摘要 | PASS |
| 11 | 令牌泄漏检查 | `grep` | 隔离数据与服务日志中未发现 `AI_API_KEY`、Bearer 或测试秘密标记 | PASS |
| 12 | 桌面浏览器实际布局 | 浏览器 JS | 实际 viewport 1280×621；document/body 宽 1280；无横向溢出；3 个片段、总结可见、17 个可聚焦控件 | PASS |
| 13 | 移动浏览器实际布局与焦点 | 浏览器 JS | 实际 viewport 390×844；document/body 宽 375；无横向溢出；3 个片段及总结可见；17 个可聚焦控件，焦点落到返回链接；监听到的运行错误为空数组 | PASS |
| 14 | 既有物理截图独立复核并与本轮浏览器实测交叉验证 | Python 二进制探测 + SHA-256 + macOS Vision 解码/OCR | desktop：PNG、154678 bytes、2560×1210、SHA-256 `f2770899…a2cf`；mobile：PNG、109187 bytes、780×1688、SHA-256 `c721041f…b29`；OCR 实见非模型 fixture 标题、时间戳、持久化编辑、AI 标签及桌面/移动布局，与本轮 1280×621 和 390×844 DOM 实测一致 | PASS |
| 15 | 精确清理 | `ps`、`kill -TERM 31003`、`lsof`、`curl` | 清理前核验 PID 31003 命令行与 55791 匹配；终止后进程消失、端口关闭、HTTP 不可达；既有 PID 10945/端口 18765 未触碰 | PASS |

## 逐项证据：Command run → Output observed → Result

### 1. 独立测试

**Command run**

```bash
.venv/bin/python -m unittest -v
```

**Output observed**

```text
Ran 21 tests
OK
```

**Result**：测试套件通过；其结果仅作为回归上下文，未替代下述独立 API 与浏览器验证。

### 2. 隔离启动与服务身份

**Command run**

```bash
env -u AI_API_KEY -u AI_BASE_URL -u AI_MODEL -u AI_TIMEOUT_SECONDS \
  VIDEO_TRANSCRIBER_DATA_DIR=/tmp/video-verify-data.f9G4Ww \
  .venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 55791
ps -p 31003 -o pid=,ppid=,etime=,command=
lsof -nP -iTCP:55791 -sTCP:LISTEN
```

**Output observed**

```text
31003 ... Python -m uvicorn app:app --host 127.0.0.1 --port 55791
python3.1 31003 ... TCP 127.0.0.1:55791 (LISTEN)
```

**Result**：验证实例与其他本地服务隔离，AI 环境变量为空，使用临时数据目录。

### 3. health、首页和子资源

**Command run**

```bash
curl --noproxy '*' http://127.0.0.1:55791/api/health
curl --noproxy '*' -o /tmp/video-root.html -w '%{http_code} %{content_type} %{size_download}' http://127.0.0.1:55791/
curl --noproxy '*' -o /tmp/video-app.js -w '%{http_code} %{content_type} %{size_download}' http://127.0.0.1:55791/static/app.js
```

**Output observed**

```text
health: 200; ffmpeg=false; ffprobe=false; whisper=false; ai_configured=false
root:   200 text/html; charset=utf-8 5696
app.js: 200 text/javascript; charset=utf-8 14246
```

**Result**：服务和前端资源真实可用；缺失能力诊断准确且有 gate。

### 4. 对抗性边界

**Command run**

```bash
curl -X POST .../api/tasks/url -H 'Content-Type: application/json' -d '{"url":"http://127.0.0.1/private"}'
curl -X POST .../api/tasks/url -H 'Content-Type: application/json' -d '{"url":"https://user:pass@example.com/a.mp4"}'
curl -X POST .../api/tasks/url -H 'Content-Type: application/json' -d '{"url":"file:///etc/passwd"}'
curl -X POST -F 'file=@/tmp/evil.txt;type=video/mp4;filename=../../evil.mp4' .../api/tasks/upload
curl -X POST -F 'file=@/tmp/evil.txt;type=text/plain;filename=x.txt' .../api/tasks/upload
```

**Output observed**

```text
HTTP 400（上述各项）
```

**Result**：私网/本地协议、凭据 URL、路径穿越式文件名和非法媒体均被拒绝。

### 5. fixture 全闭环

**Command run**

```bash
curl -X PATCH .../api/tasks/verifier-fixture/segments/0 \
  -H 'Content-Type: application/json' \
  -d '{"text":"已持久化编辑：本地隐私优先。"}'
curl -X POST .../api/tasks/verifier-fixture/summary -H 'Content-Type: application/json' -d '{"template":"general"}'
curl -X POST .../api/tasks/verifier-fixture/ask -H 'Content-Type: application/json' -d '{"question":"这个转录强调了什么？"}'
for fmt in txt srt vtt md; do curl .../api/tasks/verifier-fixture/export/$fmt; done
curl .../api/tasks/verifier-fixture
```

**Output observed**

```text
PATCH HTTP 200
空文本 PATCH HTTP 400: 片段文本不能为空
SUMMARY HTTP 200: chapters 非空，mode/local notice 明确
ASK HTTP 200: 本地答案含可追溯时间范围
export txt/srt/vtt/md: 全部 HTTP 200
刷新后: first='已持久化编辑：本地隐私优先。', summary=true, chapters=1
```

**Result**：详情、编辑持久化、本地总结、本地问答和四导出闭环均通过。

### 6. 浏览器桌面与移动布局

**Command run**

在两个真实浏览器标签中打开：

```text
http://127.0.0.1:55791/tasks/verifier-fixture
```

并读取 viewport、scrollWidth、片段、总结、焦点控件和错误监听结果。

**Output observed**

```json
{"viewport":[1280,621],"docWidth":1280,"bodyWidth":1280,"overflowX":false,"segments":3,"summaryVisible":true,"focusables":17}
{"viewport":{"w":390,"h":844},"widths":{"doc":375,"body":375},"overflowX":false,"segments":3,"focus":{"tag":"A","text":"←"},"focusableCount":17,"errors":[]}
```

**Result**：桌面与 390×844 移动 DOM 实测通过，无横向溢出，键盘焦点存在，无捕获到的页面运行错误。

### 7. 既有物理截图的独立补证

**Command run**

```text
1) Python 直接读取两文件，检查 PNG signature、IHDR、文件字节数、宽高并计算 SHA-256
2) 使用 macOS 原生 Vision/ImageIO 独立解码两张 PNG，并以 zh-Hans/en-US accurate OCR 检查图像实际内容与文字位置
3) 将图像尺寸、OCR 内容与本轮真实浏览器 1280×621 / 390×844 DOM、overflow、焦点及错误实测交叉核对
```

**Output observed**

```text
detail_desktop.png: PNG signature=89504e470d0a1a0a, IHDR, 154678 bytes, 2560×1210,
SHA-256=f2770899835768780c0ad33078f6a0287ec9b06e0fd98dfc008e110409a1a2cf
Vision decoded: 2560×1210, 8 bpc / 32 bpp, OCR 23 observations
OCR 实见：步骤6浏览器固定夹具（非模型输出）、本地上传、转录完成、AI 笔记、询问 AI、
00:00、00:05、浏览器已持久化编辑、第二段用于验证时间戳/编辑/四格式导出。

detail_mobile.png: PNG signature=89504e470d0a1a0a, IHDR, 109187 bytes, 780×1688,
SHA-256=c721041f9b8644ace8cc6012db6f0874a50834acd47147ca0e0fcdd9cf468b29
Vision decoded: 780×1688, 8 bpc / 32 bpp, OCR 18 observations
OCR 实见：同一 fixture 标题、00:00、00:05、持久化编辑文本、编辑/复制、AI 笔记、询问 AI、思维导图。
```

**Result**：两图均为可独立解码的真实 PNG，全部探测属性和给定哈希精确一致；移动图 780×1688 恰为本轮独立实测 390×844 的 2× 物理像素，桌面图宽 2560 为本轮 1280 CSS 宽的 2×。截图内容与本轮真实浏览器 DOM 所见的非模型 fixture、时间轴、持久化编辑和响应式布局一致。`verify_context.json` 明确允许复核既有截图且本裁定并非只读既有报告，因此截图验收通过。

### 8. 精确清理

**Command run**

```bash
ps -p 31003 -o pid=,ppid=,etime=,command=
kill -TERM 31003
lsof -nP -iTCP:55791 -sTCP:LISTEN
curl --noproxy '*' --max-time 2 http://127.0.0.1:55791/api/health
ps -p 10945 -o pid=,command=
```

**Output observed**

```text
IDENTITY=verified
PROCESS=stopped
PORT=closed
HTTP=unreachable: Failed to connect to 127.0.0.1 port 55791
OTHER_OCCUPANT_18765_UNTOUCHED=10945 ... desktop_bridge.py
```

**Result**：只停止本轮启动的精确 PID，证明端口关闭，未影响既有服务。

## 未解决项

无。最终补证没有发现新的产品缺陷；此前唯一截图缺口已通过亲自校验物理 PNG 并与本轮独立浏览器实测交叉验证而补齐。

VERDICT: PASS