# 隔离浏览器验证环境（harness）

对仓库只读；这个目录本身、以及它下面的所有产物，都在 scratchpad 里，不在
git worktree 里，不会被提交。`repo/` 是仓库的 rsync 副本（构建产物、临时数据
都在副本里产生），不是原 worktree。

## 目录里有什么

```
harness/
  repo/            仓库的隔离副本（sync.sh 生成，vite build 产物也在这里）
  data/            隔离环境自己的数据目录（app.db / uploads / exports），不是真实 data/
  sync.sh          把 worktree 重新同步进 repo/，并在副本里跑一次 vite build
  serve.sh         前台启动隔离服务器（端口 8814），一般不直接跑
  restart.sh       kill 旧进程、后台重启、轮询 /api/health，日志到 serve.log
  seed.py          建一套可复现的账号 + 任务种子数据（见下）
  cdp.mjs          CDP 封装：headless Chrome 自动化的最小工具集
  mock_ai.py       OpenAI 兼容的 mock AI 服务（127.0.0.1:8812）
  smoke_check.mjs  冒烟脚本：跑一遍本 README「冒烟结果」里的每一项，截图落到 smoke/
  smoke/           冒烟截图
  chrome-*/        Chrome.launch() 用的 user-data-dir，按 name 复用；可以随时整个删掉重建
  serve.log / serve.pid   restart.sh 起的服务器的日志和 pid
```

## 脚本用法

```bash
# 1) 首次同步 + 构建前端（改了 frontend/ 之后要重新跑一次）
bash sync.sh

# 2) 起隔离服务器（端口 8814），等 /api/health 就绪
bash restart.sh

# 3) 灌种子数据（见下面「种子数据」）——服务器不需要停，可以在服务已经跑着时直接跑
/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python seed.py

# 4) 起 mock AI 服务（可选，只有 curl 直连能用得上，见下面「已知限制」）
python3 mock_ai.py                      # 前台；要长期跑就自己扔进后台

# 5) 冒烟验证（起 headless Chrome，需要服务器已经在跑）
node smoke_check.mjs
```

`cdp.mjs` 不单独运行，是给 `smoke_check.mjs` 这类脚本 `import` 的库：

```js
import { Chrome } from "./cdp.mjs";
const chrome = await Chrome.launch({ name: "probe", width: 1440, height: 900 });
await chrome.login("owner@example.test", "probe-pass-12345", { baseUrl: "http://127.0.0.1:8814" });
await chrome.shot("/tmp/x.png");
await chrome.close();
```

沙箱无法启动 Chrome 时，在沙箱外启动专用实例，再在沙箱内设置 `CDP_PORT`：
```bash
# 沙箱外（保持运行；用完 Ctrl-C）
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir=/tmp/vt-harness-shared-chrome --no-first-run --disable-gpu
# 沙箱内
cd /tmp/vt-harness-d && CDP_PORT=9222 node smoke_check.mjs
```
也可直接 `Chrome.connect({ port: 9222 })`。设置 `CDP_PORT` 后原有 `launch()` 调用自动附着，
每次在独立临时上下文中新开页面并设置视口，隔离登录状态；`name`、`userDataDir`、启动参数不生效。
附着时 `close()` 只断开连接，临时上下文、页面和外部 Chrome 留给启动者清理；未设置变量时仍启动并清理自己的进程。

方法一览：`viewport(w,h,mobile?,touch?)`、`goto(url, wait?)`、`js(expr)`、
`click(selector)` / `clickAt(x,y)`、`type(selector, text)`、`key(name, modifiers?)`、
`shot(path, {clip, fullPage}?)`、`emulate_media(features)`、`touch(on)`、
`console_errors()`、`requests()` / `reset_requests()`、`login(email, password)`、
`findByText(text)` / `clickText(text)`（按文案定位没有 id 的下拉菜单项）、`close()`。
每个方法头上都有一行用法注释，细节直接看 `cdp.mjs`。

## 环境变量 / 数据目录 / 端口约定

| 用途 | 值 |
| --- | --- |
| 隔离服务器 | `http://127.0.0.1:8814`（`serve.sh` 里硬编码，绝不是 8765） |
| 隔离数据目录 | `VIDEO_TRANSCRIBER_DATA_DIR=harness/data/`（`app.db` / `uploads/` / `exports/`） |
| 站长引导账号 | `VIDEO_TRANSCRIBER_ADMIN_EMAIL=owner@example.test`，密码见下 |
| mock AI 服务 | `http://127.0.0.1:8812`，无需任何环境变量 |
| 队列/并发相关 | `serve.sh` 里给了默认值：`QUEUE_LIMIT=10`、`TRANSCRIBE_ACTIVE_LIMIT_PER_USER=3`、`TRANSCRIBE_WORKERS=1`、`SUMMARY_WORKERS=1` 等，需要不同值时用同名环境变量覆盖后再跑 `restart.sh` |
| 共享 AI 配置 | `serve.sh` 里显式 `unset AI_API_KEY AI_BASE_URL AI_MODEL`，默认不连任何 AI |
| 所有探针密码 | 统一 `probe-pass-12345`（`seed.py` 里的 `PROBE_PASSWORD`，仅用于本隔离环境） |

真正的转录 worker（`videotranscriber.jobs.transcription_worker`）**没有**在这套环境里跑——
原因和取舍写在 `serve.sh` 顶部注释里：种子任务的 processing/success/failed 状态是
`seed.py` 直接写库模拟的，没有真实媒体文件，起 worker 只会因为文件缺失报错、污染
任务状态。`/api/health` 因此会稳定返回 `"ok": false`（worker 未启动），这是预期
行为，`restart.sh` 只等 HTTP 200，不等 `ok: true`。

## 种子数据（`seed.py`）

跑一次建出：

- 站长 `owner@example.test`（role=admin）
- 会员 7 个：`member-active-1`（已启用，无任务）、`member-active-2`（已启用，挂着
  下面 6 条任务）、`member-pending-1` / `2`（待审核）、`member-disabled`（已停用）、
  `member-rejected`（已拒绝）、`member-mustchange`（已启用但 `must_change_password`）
- `member-active-2` 名下 6 条任务：3 条 success（2 条 completed_at 分别是 10/9 天前，
  1 条是半天前）、2 条 failed、1 条 processing；success 任务都带 `segments`
- 2 个邀请码（`probe-invite-1` / `2`，7 天有效期，各 1 次使用）

**幂等方式**：不整个清空 `data/` 目录，而是先删掉本脚本认识的那些账号（级联删它
们的任务）和 `probe-invite` 开头的邀请码，再重建——这样可以在服务器已经在跑的
时候直接对着同一个 `app.db` 重新灌数据（SQLite WAL 允许多进程并发读写），不需要
先停服务。

**这个设计直接决定了怎么验证"清理已过期"**：`web/application.py` 的 `startup()`
每次启动都会跑一次 `run_cleanup_once()`（之后每 `VIDEO_TRANSCRIBER_CLEANUP_INTERVAL_SECONDS`
默认 3600 秒再跑一次），把「完成时间早于账号 retention_days（默认 7 天）」的
success/failed 任务自动删掉。也就是说：

- 如果 `restart.sh` 重启过服务器之后才跑 `seed.py`，下一次重启会立刻把两条
  "9/10 天前完成" 的 success 任务自动清空——这是产品的正常行为，但也意味着来不及
  在浏览器里点开「清理已过期」看着它们消失。
- 正确顺序：`restart.sh` 只做一次 → 之后直接跑 `seed.py`（不再 restart）→ 这时
  数据库里确实有这两条过期样本，浏览器打开存储清理面板点「清理已过期」才能看到
  它们真的被清掉。
- 想从空库重新开始，就先停服务、手工清空 `harness/data/`、`restart.sh` 建一个全新
  库，再照上面的顺序跑一次 `seed.py`。

## mock AI 服务（`mock_ai.py`）

`127.0.0.1:8812`，纯标准库（`http.server` + `threading`），不装依赖。OpenAI 兼容
`GET /v1/models`、`POST /v1/chat/completions`，按路径前缀切换行为：

| 前缀 | 行为 |
| --- | --- |
| `/ok/...`（或不带前缀直接访问） | 200，正常 mock 回复 |
| `/e401/...` | 401，`{"error": {...}}` |
| `/e404/...` | 404，`{"error": {...}}` |
| `/e429/...` | 429，`{"error": {...}}` |
| `/slow/...` | 先 sleep 40 秒再 200（用于验证客户端超时，服务端默认 30 秒超时） |

例：`curl -X POST http://127.0.0.1:8812/e401/v1/chat/completions -d '{}'` → 401。

## 冒烟验证结果

以下每一项都在 `smoke_check.mjs` 里跑通并留了截图（`harness/smoke/`）：

| 项目 | 结果 | 截图 |
| --- | --- | --- |
| `restart.sh` → `/api/health` 200 | 通过 | — |
| `seed.py` 建号/建任务成功，且再次运行保持幂等 | 通过（连续跑两次，账号/任务数不变） | — |
| CDP 登录 owner 后 `/next` | 通过：0 条任务（owner 名下确实没有任务） | `smoke/owner-next.png` |
| CDP 登录 owner 后 `/next/admin` | 通过：待审核账号 2、活动队列 1/10、剩余名额 12/20、本地上传失败 2 —— 与种子数据逐项对上 | `smoke/owner-next-admin.png` |
| 登录会员后顶栏菜单能打开「AI 设置」弹窗 | 通过 | `smoke/member-topbar-menu.png`（菜单展开）、`smoke/member-ai-settings-dialog.png`（弹窗） |
| `requests()` 统计到 `/api/tasks` | 通过：reload `/next` 后抓到 `GET /api/tasks?view=list` | — |
| 暗色 `emulate_media` 生效 | 通过：`matchMedia('(prefers-color-scheme: dark)').matches === true`，并截了浅色对照图 | `smoke/member-next-dark.png`（暗）、`smoke/member-next-light.png`（对照） |
| 触屏模拟下 `matchMedia('(pointer: coarse)').matches === true` | 通过 | `smoke/member-next-touch-mobile.png`（390×844 移动视口 + 触屏模拟） |

跑的过程中 `console_errors()` 全程为空数组（owner 和 member 两条会话都是）。

## 已知限制

1. **没有起转录 worker**——`processing`/`success`/`failed` 状态全是 `seed.py`
   直接写库模拟的，不是真的跑过转录。要验证「排队位次」「worker 心跳」「真实转录
   进度」这类必须有真 worker 的场景，需要另外单独拉起
   `videotranscriber.jobs.transcription_worker`（同样指向 `harness/data/`），本次
   没有做。
2. **mock AI 服务连不进产品**——后端 `_host_points_internal`（`web/application.py`）
   和站长后台的共享 AI 配置校验会拒绝任何指向本机/内网的 AI 接口地址，BYOK 的
   `x-ai-base-url` 头和站长的共享 AI 配置都过这道闸。所以 `http://127.0.0.1:8812/...`
   填进「AI 设置」或「共享 AI」会在填的那一步直接 400，走不到真正发请求——这是
   故意的 SSRF 防护。

   **绕法（A1/A2 批实际用过的）**：这道闸只看主机名字面量，所以填一个解析到
   127.0.0.1 的公共域名就能走真实链路，历史上用的是 `http://lvh.me:8812/v1`
   （`mock_ai.py` 支持 `/ok`、`/e401`、`/e404`、`/e429`、`/slow`、`/dNNNN/` 前缀）。

   ⚠ **2026-09-12 起这台机器上 `lvh.me` 不通了**：它被解析成 `198.18.0.199`
   （Clash 的 Fake-IP 段），系统代理还会接管这个请求，mock 收不到。A2 那轮的做法是
   **只在临时 Web 进程里**把 `lvh.me` 指到 `127.0.0.1`，并给 `lvh.me`/`localhost`/
   `127.0.0.1` 设 `NO_PROXY`；没有改系统代理、hosts，也没有动生产的 SSRF 校验
   （`services/transcription.py` 里那套有 Clash Fake-IP 兼容要求，改它之前先读
   现行实现和相关安全测试）。
3. **"清理已过期"的可见窗口很窄**——见上面「种子数据」一节，重启过服务器之后
   9/10 天前完成的两条 success 任务会被自动清理逻辑立刻删掉，必须按"先建库、只
   restart 一次、之后只跑 seed.py 不再 restart"的顺序，才能在浏览器里手动点「清理
   已过期」看到它们消失。这次的冒烟脚本没有覆盖这个手动点击流程（任务书里对冒烟
   项没有要求这一条，只要求种子数据本身要具备可验证条件）。
4. **共享开发机上 Chrome 冷启动可能较慢**——观察到在系统繁忙（多个 agent 并发跑）
   时，`--headless=new` 从 spawn 到 `/json/version` 就绪能超过 20 秒，`cdp.mjs` 里
   已经把这个等待放宽到 60 秒；如果还不够，调大 `Chrome.launch()` 内部
   `waitFor` 的 `timeoutMs`。
5. `list_tasks` / `/api/tasks` 默认不分页、不做已过期任务的隐藏过滤——种子任务里
   两条"过期"的 success 之所以在服务器刚起来时一度看不到，纯粹是因为自动清理把
   它们删了，不是列表接口本身做了什么过滤（见第 3 点）。

## 用完之后要 kill 什么

冒烟做完，已按纪律 kill 掉这次起的进程；下次要重新验证时，跑完记得同样清理：

```bash
# 1) 拿到这次自己起的 pid（uvicorn 8814 / mock_ai 8812）
cat harness/serve.pid harness/mock_ai.pid 2>/dev/null

# 2) kill 掉
kill "$(cat harness/serve.pid)" 2>/dev/null
kill "$(cat harness/mock_ai.pid)" 2>/dev/null

# 3) headless Chrome：只要用 cdp.mjs 的 chrome.close()（smoke_check.mjs 用 try/finally
#    保证了这一点），进程会自己退出，不需要额外 kill；如果脚本异常中断没走到
#    close()，按端口/用户数据目录清一下：
pgrep -fl "remote-debugging|uvicorn|mock_ai"   # 确认只剩和自己无关的进程
```

**用户的正式服务端口 8765 全程没有被这套 harness 碰过**——`serve.sh` 端口硬编码
8814，`mock_ai.py` 默认端口 8812，两者都和 8765 无关；本次验证结束时 8814/8812
均已确认释放（`lsof -i :8814 -i :8812 -i :8765` 三个端口都不在监听）。
