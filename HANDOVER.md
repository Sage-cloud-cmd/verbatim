# 交接：新版前端「交互流畅度」改进（Claude ↔ Codex 文档协作）

分支 `claude/videotranscriber-frontend-rebuild-d61e14`（git worktree，位于 `.claude/worktrees/videotranscriber-frontend-rebuild-d61e14`）。**这条分支只在本机，从未推送到 GitHub**（`origin` = `github.com/Sage-cloud-cmd/video-transcriber`，`main` 停在 `26ea8b2`）。仓库规则见 `AGENTS.md`，Codex 会自动读取。

**协作方式（2026-09-08 起）**：Claude 负责需求拆解、环境准备、写任务书（§8）、验收；Codex 在同一个 worktree 目录里执行，把结果与状态写回 §9；Claude 复跑测试、核对浏览器数值，再决定提交。不再用 `codex exec` 互相派发，一切走本文档。

**开工前按顺序读**：§7 环境准备（Chrome 绕行，跳过必卡死）→ §8 本轮任务书 → §4 收口流程 → §6 纪律。

## 0. 产品目标（用户原话）

> 不要一味跟原项目的前端页面做得一模一样。我在不断改进用户使用的流畅度，改进项目与人之间的交互体验，越流畅越好。你去挖掘与改善项目的页面交互体验。

判断标准写在 `scripts/ux-harness/UX-RUBRIC.md`：按下即反馈、乐观更新、等待可信、步数最少、无死胡同、状态记忆、焦点不丢、高频动作不做动画、手机同样顺。**所有改动都要在真实浏览器里量出前后数值**，不能只跑单元测试。

## 1. 已完成（都已提交）

| 提交 | 内容 |
|---|---|
| `d3d33a7` … `4d671e2` | 新版前端整体落地：工作台 `/`、详情页 `/tasks/{id}`（转录、AI 笔记、问答、思维导图）、登录 `/login`、后台 `/admin`、五个低频弹窗；新页面已接管正式路径，`/next/*` 为 302 兼容跳转；旧页面与原型已删除 |
| `4078c68` | **WIP 检查点**：交互流畅度审计后的四批改进（下表），四批的**代码都已写完**，缺的是浏览器数值验证 |
| `17f6d14` | 修掉 `4078c68` 带出的两条过时断言（`test_queue_experience.py`、`test_workbench_next_contract.py`），六次突变检查 |
| `44ef70a` | `scripts/ux-harness/seed.py` 缺 `seed_mindmap.py` 时降级为提示（该模块在抢救时丢失，**要验证思维导图得先重写它**） |
| `33498a8` | `cdp.mjs` 增加附着模式：设 `CDP_PORT` 后 `Chrome.launch()` 自动改走附着，现成探针一行不用改 |
| `f47d88c` | 四个页面外壳补 `<meta name="robots">`、删三个零引用的失败态令牌、四份文档清理失效引用 |
| `9aa859a` | 问答「正在回答」加载点在 `prefers-reduced-motion` 下保持转动 |
| `330e6c5` | 交接文档补第一轮状态 |

四批改进的状态（**实现都已落地，剩验证**）：

| 批 | 范围 | 实现 | 契约断言 + 突变检查 | 浏览器前后对比 |
|---|---|---|---|---|
| S 外壳 | `components/Toast*`、`Dialog.module.css`、`design/global.css`、`tokens.css`、`frontend/*.html`、`videotranscriber/web/application.py`（gzip） | ✅ | ✅ 14/14 | ✅（gzip：首屏 568KB→184KB，Fast 3G 白屏 3984→2112ms） |
| L 登录/后台 | `auth/**`、`admin/**` | ✅ | ✅ 37/37 | ✅（报错时按钮位移 65px→0；第二次 429 改文案+60s；键盘批准后焦点落行内；停用/恢复启用 toast 带撤销；批准 11.8ms 乐观；`?next=/admin` 非站长 1 跳；操作记录可筛选） |
| D 详情页 | `detail/**`、`transcript/**`、`player/**`（新文件 `transcript/follow.ts`、`hitTest.ts`、`player/rate.ts`、`resume.ts`、`detail/swipe.ts`） | ✅ | ✅ 34/34 | ❌ **一项未测**（中断前唯一读数：正文点击命中率 41%→94%）。清单见 §3.1，任务书见 §8.1 |
| W 工作台 | `workbench/**`、`api/tasks.ts`（新文件 `workbench/deleteQueue.ts`、`filterUrl.ts`、`mediaDuration.ts`） | ✅ | ✅ | ❌ **一项未测**。清单见 §3.2，任务书见 §8.2 |

## 2. 当前基线（2026-09-08，Claude 亲手复跑）

工作区**干净**，无未提交改动。

| 检查 | 命令 | 结果 |
|---|---|---|
| typecheck | `cd frontend && npx tsc -p ../tsconfig.json --noEmit` | 0 错 |
| 后端 + 契约 | `.venv/bin/python -m pytest -q` | 945 通过 |
| 前端逻辑 | `cd frontend && node --test tests/*.test.ts` | 343 通过 |
| 扩展 | `node --test extension/tests/*.test.js`（仓库根） | 21 通过 |

第一轮 Codex 留下的一份半成品（详情页视图切换）**已丢弃**，原因：不编译、18 项一项没量、把 `.paragraph` 的 `content-visibility: auto` 直接删掉却没有任何性能读数、四条新测试全是「断言某字符串出现在某源文件里」。它里面**三个想法值得保留**，已写进 §8.1 的「参考思路」，不必再去翻那份补丁：

1. 用 `event.detail > 0` 区分鼠标点击与键盘触发的 click，只有鼠标切视图才移焦点；
2. 切视图时在 `onView()` **之前**存 `scrollTop`，别放在 effect 里（那时新视图已经把 scrollTop 夹到自己的范围了）；
3. 阅读区滚动容器加 `tabIndex={-1}` + `role="region"`，让焦点能落进正文、快捷键接得住。

## 3. 还没做完的

### 3.1 D 批浏览器验证（用 §5 的环境；J2 的探针在 `scripts/ux-harness/probes/j2-*.mjs`，`probes/seed_j2.py` 造 720 秒 testsrc 视频 + 600 句任务）

| 项 | 审计原值 | 目标 |
|---|---|---|
| 播放中拖滚动条 +1200px，1s 内是否被抢回 | 526ms 抢回 | 不抢回；面板头出现「回到正在播的这一句」；点它/按 `.` 恢复 |
| 活动句在阅读区的相对位置 | 贴底 | 上 1/3，走出中间 60% 才滚 |
| 点一句后可见段落 y 位移 | 44px | 0 |
| 6×3px 网格点击命中率 | 41% | ≥90%（中断前读到 94%） |
| 高亮滞后中位 | 166ms | <50ms |
| 点过「逐句」按钮后空格/→ | 失效 | 可用（→ 走 5s） |
| `<video>` 有焦点时 → | 7.2s | 5s 或不可聚焦 |
| 正文→逐句→正文 scrollTop | 归 0 | 恢复 |
| 播放到 500s 刷新后 currentTime | 0 | ≈500 且有一次性提示；<10s 不续 |
| 编辑保存 409 | 「请刷新」死胡同 | 自动重拉 + 「用我的内容再试」，草稿不丢 |
| 分栏拖拽跟手误差 / 松手回弹 | 52px / 200ms | <5px / 0 |
| 接缝拖到 53% 时画面高度 | 292 不变、偏好被改 | 上限夹住 |
| `]` 两次 → `playbackRate`，刷新后仍在 | 无 | 1.5 |
| 375：切「AI 工作区」后 tab 的 `top` | -887 | ≥0 |
| 375：正文可读区占比 | 21% | ≥45% |
| 375：在 AI 面板左滑 280px | 不切 | 切到转录栏 |
| 默认折叠段数 / 跟随进入折叠段 | 38/38 | 只有超长段折叠；跟随自动展开 |

### 3.2 W 批浏览器验证（J1 探针 `probes/j1-*.mjs`）

| 项 | 原值 | 目标 |
|---|---|---|
| 4G 档提交链接：按下→行出现 | 387ms | <100ms |
| 确认删除→行消失；toast 带「撤销」 | 382ms | <50ms |
| 撤销 → 行回来，DELETE 请求 0；不撤销 5s 后 DELETE 恰 1；删除后立刻刷新页面 `pagehide` keepalive 仍发出 | — | ✓ |
| 提交成功 toast「打开任务」；duplicate 原行滚入视口高亮 + 「打开原任务」 | 无 | ✓ |
| 删除 / 重命名 Esc 后 `activeElement` | body | 下一行「⋯」/ 该行「⋯」 |
| 冷加载后焦点在输入框；`/` 聚焦 | body | ✓ |
| 容量满时 CLS | 0.054 | <0.01 |
| 筛选「已完成」刷新后保留，URL `?status=` | 丢 | ✓ |
| 筛选切换稳定时间 | 332ms | ≤220ms |
| 空态三卡可点；页面级粘贴灌链接 | 0 可点 | ✓ |
| 12s 内 `/api/capacity` 请求数 | 6 | ≤2 |
| worker 停摆且有活动任务 → 横幅 | 无 | ✓ |
| 66 分钟 mp3 上传 | 被接受 | 当场拦下，0 请求 |
| 375：输入框宽度 | 132px | ≥299px |
| 375：粘贴抖音链接 | 死胡同 | 「粘贴字幕」「选择文件」两颗按钮可点，提示不重复 |

注意上一位验证者遇到的两个探针伪影：把鼠标停在按钮上会读到 hover 的 1px 位移（先把鼠标挪开）；CDP 某些调用会把页面切成 `visibilityState: hidden` 导致 rAF 冻结（`Emulation`/`Page.bringToFront` 那一带，逐个排查）。

### 3.3 A 批：AI 工作区（尚未开始；范围 `notes/**`、`chat/**`、`mindmap/**`、`detail/DetailPage.tsx`、`detail/DetailTopBar.tsx`，后端 `videotranscriber/api/routes/content.py` 与 `services/content.py` 允许改）

审计（J3）量出的问题，按优先级：

1. **三个 tab 互切整块卸载**：丢问答草稿、丢未保存的笔记编辑（无提示）、丢导图缩放/折叠/密度、丢滚动位置；正在同步生成的笔记切走再回来显示「还没有笔记」且能再点一次生成（会发两次 AI 调用）。改法：三个面板常驻挂载 + `hidden`；「这条任务正在生成」提到页面层或 react-query mutation 缓存；`rightTab` 持久化（`vt-detail-right-tab`，按 `preferences.ts` 分区键规范）。
2. **后台生成完成时不在笔记 tab 就没有任何提示**：`useSummaryJob` 轮询提到 `DetailPage` 层，完成 toast 由页面层发，tab 上加「已完成」角标。
3. **AI 出错是死胡同**：上游 401/429 在问答里被静默降级成「转录检索」，与没配 AI 长得一样；笔记 429 的 toast 指路「返回首页到 AI 设置」而详情页没有 AI 设置入口。改法：后端问答响应加 `fallback_reason`，前端在「转录检索」角标旁展示并给「去配置 AI」；把 `AiSettingsDialog` 挂到 `DetailTopBar` 的账号菜单；toast 带「打开 AI 设置」动作；配置完从工作台后退回详情页（bfcache）时监听 `pageshow` 重读配置。
4. **问答 14 秒纯等待**：占位气泡加已用秒数与分阶段文案、`AbortSignal` 取消；**根治：`POST /api/tasks/{id}/questions` 加 SSE 流式**（`services/content.py` 对上游已有 `_stream`），前端逐字渲染，保留非流式 JSON 作为回退。
5. **思维导图**：默认 50% 缩放标题只有 7px（`initialViewport` 可读下限 ≥85%，首屏只 fit 根+第一层）；单击卡片不 seek（改成整卡 `jump:true`，拖动/按钮区除外，或时间戳胶囊命中区 ≥32px）；节点保存无完成反馈（工具条「已保存」1.5s 淡出）；后台进度条从 219px 倒退到 11px 且阶段与步数打架（`jobPercent` 单调、`generating_sync` 只在确认同步后进入）；手机上控件随 `scale` 缩到 6px（触屏最小缩放按 44/scale 反推，或控件按 `1/scale` 反缩放）；画布吞掉 73% 的纵向滑动（画布填满剩余视口，不再需要容器滚动）。
6. 无 AI 时三处提示不一致（问答什么都不说）；笔记/导图到问答没有「追问这一点」直达（预填 draft + `setRightTab("ask")`）；「重新生成」要 3 步（主按钮直接同模板 + 内联确认，换模板放 `⌄`）；模板菜单选完不自动关；生成完成后焦点掉 body（移到笔记标题 `tabIndex=-1`）；刷新后级联清空的原因丢失（服务端记标记或比对签名）；`useSummaryJob` 每次挂载都重拉（`staleTime` 1000ms）；笔记时间戳胶囊 32px（触屏 44）；问答发送键在 375 被切出屏幕 13px、textarea 不自动增高（composer `position: sticky; bottom: 0`，textarea 自动增高上限 4 行）；「＋新对话」36px。

AI 链路验证方法：`scripts/ux-harness/mock_ai.py` 起在 8812；后端拒绝本机/内网地址但只看主机名字面量，**`http://lvh.me:8812/v1`**（公共 DNS 指向 127.0.0.1）可以填进「AI 设置」走真实链路；mock 支持 `/ok`、`/e401`、`/e404`、`/e429`、`/slow`、`/dNNNN/`（延迟毫秒）前缀。

### 3.4 需要用户拍板的视觉取舍（做完后用前后截图问，别自作主张）

- **手机单栏视频预览的高度**（D 批把 `max-height` 从 `34vh` 改成 `15dvh`，375×812 下画面约 215px → 135px，换来首屏正文 37.7% → 45.6%）。前后截图：`/tmp/vt-d-0908-review/out/r2/before/mobile/mobile-initial.png` 与 `final/mobile-initial.png`。改回去是 `player.module.css` 一行。已于 2026-09-09 交给用户看。
- 详情页手机顶栏怎么压缩（D 批已按「标题+元信息合一行、单栏切换进顶栏、滚动收起」实现，需用户看图确认）。
- 弹窗在手机上是否改成贴底抽屉（现在是 351px 居中小窗，粘贴字幕/数据与空间两个几乎满屏，「点外面关」只剩 20px）。
- 默认左右分栏比例（D 批改为 50%）。
- 单击句子是否自动起播（现在会）。
- 段落默认折叠阈值。
- 高频控件 220ms 颜色过渡是否压到 120–150ms（S 批只改了弹窗和后台）。

### 3.5 早先记下的小项

「追问这一点」按钮（并入 A 批）；无人引用的令牌 `--state-failed-tint/-edge/-glow`；问答「正在回答」点动画缺 `data-motion="essential"`；`.sentence` 17px 行内例外；导图世界层上的 `data-layout-ms` 调试属性（保留是为了让性能结论可复验，不想要就删一行）；新页面外壳缺 `<meta name="robots" content="noindex,nofollow">`；`design.md`、`redesign_plan_checkpoint.md`、`static/brand-spec.md`、`static/videotranscriber-detail-redesign-plan.md` 仍提到已删原型。

## 4. 每批的收口流程（缺一不可）

1. 实现 → 纯逻辑进 `frontend/tests/*.test.ts`（`node --test`），页面契约进 `tests/test_*_next_contract.py`；**每条新断言做突变检查**（把实现改坏 → 测试必须失败 → 恢复），报告里列表。
2. `cd frontend && npx tsc -p ../tsconfig.json --noEmit`；`cd frontend && node --test tests/*.test.ts`；`node --test extension/tests/*.test.js`；`/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python -m pytest -q`。
3. 在 §5 的隔离环境里做浏览器前后对比（数值 + 截图），`console_errors()` 全程为空，触屏命中区 ≥44、无横向滚动。
4. 从**仓库根**跑 `npx vite build`（`cd frontend` 会找不到根 `vite.config.ts`），确认 `static/app/*.html` 引用的 chunk 都存在、无旧 hash 残留，**产物一起提交**（服务器无 Node）。
5. 提交信息用中文、说清做了什么与数值；一批一提交。

## 5. 验证环境（`scripts/ux-harness/`，从会话临时目录抢救出来的）

脚本里写死了旧的临时目录路径，**替换命令见 §7.1 第 2 步**（这里原来那条只覆盖了一种路径形状，已作废）。

铺好之后读 `$NEW/README.md`：`sync.sh`（rsync worktree → `$NEW/repo/` 并在副本里构建，**原 worktree 不被触碰**）→ `restart.sh`（uvicorn 127.0.0.1:8814，数据目录 `$NEW/data/`，不是真实 `data/`）→ `seed.py`（站长 `owner@example.test`、会员若干含待审核/停用/拒绝/须改密、任务、邀请码，密码 `probe-pass-12345`）→ `cdp.mjs`（无依赖 CDP 封装：`Chrome.launch/goto/js/click/type/key/shot/emulate_media/touch/console_errors/requests/login/findByText/clickText/close`；Node 22+）。`probes/` 是五条旅程审计与各批验证用过的探针，改端口即可复用。已知限制：无转录 worker（`processing/success` 由 seed 写库模拟）；后端拒绝内网 AI 地址；服务启动会先跑一次过期清理。

**⚠ `lvh.me` 这条路 2026-09-12 起不通了**：本机现在把 `lvh.me` 解析成 `198.18.0.199`（Clash 的 Fake-IP 段），系统代理还会接管这个请求，于是 mock AI 收不到。A2 那轮的绕法是**只在临时 Web 进程里**把 `lvh.me` 指到 `127.0.0.1`，并给 `lvh.me`/`localhost`/`127.0.0.1` 设 `NO_PROXY`；没有改系统代理、hosts，也没有动生产的 SSRF 校验（`transcription.py` 里那套有 Clash Fake-IP 兼容要求，改它之前先读现行实现和安全测试）。下次要走真实 AI 链路，照这个做，别再直接指望 `lvh.me`。**做完必须 kill 自己起的 Chrome 与 8814/8812；用户自己的服务在 8765，绝对不动。**

## 6. 纪律（AGENTS.md 之外的本项目约定）

- 不读 `.env*`，不打印密钥/Cookie/令牌；不对真实 `data/` 跑任何东西。
- 不改 `frontend/src/design/tokens.css` 的颜色体系（新粗野主义：奶油画布、2px 墨描边、零模糊硬阴影、饱和色只给主操作/选中态/状态角标；`--text-on-accent` 只能落在饱和填充上）。
- 不用 `@container`；字号只用 `--fs-*`；hover 不能是唯一显形手段；`prefers-reduced-motion` 归零；不装新依赖；不新建规划/说明文档。
- 不 `git stash`；worktree 里可能有别人的改动，改前 `git status`。
- 手机上横向滑动的 tab 条用户明确否决过——折行。
- 测试范围按 `AGENTS.md` 的「测试范围（防止测试过头）」执行：不给可逆小改动写测试；断言行为不断言源码字面量；测试通过后没有新改动/新失败/新疑点就收工，不再扩大或重跑。

## 7. 环境准备：每次开工照抄这一段

### 7.1 Chrome 沙箱绕行（跳过这一步必然卡死）

**Codex 的沙箱里跑不了 headless Chrome。** 启动后立刻 SIGABRT，stdout/stderr 全空；`--no-sandbox`、全新 profile、补兼容参数都无效。CLI 和桌面应用是同一套沙箱机制，桌面应用同样跑不了。前两批（D、W）就是卡在这里，一项数值都没量出来。

唯一的绕法：**浏览器由沙箱外提供，脚本用 `CDP_PORT` 附着上去。**

**第 0 步 · 连通性自检（先做这个，别急着干活）。** 沙箱不但起不了 Chrome，还可能**连不出去**——macOS 的 Seatbelt 在 workspace-write 下会挡掉本机端口的连接。附着模式要求你能从沙箱里连上 9222 和 8814，这一点上一轮从未真正验证过。所以第一件事是：

```bash
curl -fsS http://127.0.0.1:9222/json/version | head -c 80   # Chrome 通不通
curl -fsS http://127.0.0.1:8814/api/health   | head -c 80   # 隔离服务通不通（要先做完第 3 步）
```

两条都能打印出内容才算通。**连不上有两种完全不同的原因，长得一模一样（都是 `curl: (7) Couldn't connect to server`），必须先分清再动作**：

| 原因 | 怎么确认 | 怎么办 |
|---|---|---|
| A. 端口上根本没人监听（Chrome 没起 / 已经死了） | 请用户在**他自己的终端**里跑 `lsof -nP -i :9222 -sTCP:LISTEN`，没有输出就是这种 | 请用户按第 1 步重起 Chrome。**这是更常见的一种** |
| B. 沙箱挡住了本机连接 | 上面那条 `lsof` 有输出（外面确实在监听），但沙箱里 `curl` 仍然连不上 | 停下来，告诉用户「需要在 Codex 里把这个项目的沙箱权限放开到允许访问本机网络」 |

在没做完 A 的排查之前**不要**下「是沙箱挡的」这个结论。两种情况都不要试图绕过沙箱，也不要改 `cdp.mjs`。

**第 1 步 · 在沙箱外起 Chrome。** 在你自己的终端窗口里跑（不要交给沙箱里的命令执行），跑完让它一直开着：

```bash
nohup "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
  --user-data-dir=/tmp/vt-shared-chrome-9222 --no-first-run --disable-gpu \
  >/tmp/vt-chrome-9222.log 2>&1 & disown
```

确认活着：`curl -fsS http://127.0.0.1:9222/json/version | head -c 120`，能打印出 `"Browser": "Chrome/..."` 才算成功。

**必须是用户自己终端里的一条常驻进程。** 由 agent 的「后台任务」起的 Chrome 会在那次工具调用结束时连同进程组一起被回收，于是沙箱里看到的现象和「沙箱挡住了」一模一样（2026-09-08 已经踩过一次）。要在 agent 里起，就得 `setsid`/双重 fork 脱离会话，起完再 `pgrep -f 'remote-debugging-port=9222'` 复查一次。用完收工：`pkill -f 'remote-debugging-port=9222'`。

**第 2 步 · 铺一份 harness 副本并改掉写死的旧路径。** 路径有**两种形状**（`…/scratchpad/ux-audit/jN` 和 `…/scratchpad/harness-jN/…`），两条 `sed` 都要跑，顺序不能反。下面这段 Claude 实跑验证过，跑完 `grep -rn claude-501` 应当无残留：

```bash
cd /Users/adong/Documents/ToolsPackage/VideoTranscriber/.claude/worktrees/videotranscriber-frontend-rebuild-d61e14
NEW=/tmp/vt-harness-d && rm -rf "$NEW" && mkdir -p "$NEW"/out "$NEW"/smoke && cp -R scripts/ux-harness/. "$NEW"/
grep -rl 'claude-501' "$NEW" | xargs sed -i '' \
  -e "s#/private/tmp/claude-501/[^\"' )]*/scratchpad/ux-audit#$NEW/out#g" \
  -e "s#/private/tmp/claude-501/[^\"' )]*/scratchpad/harness[^/\"' )]*#$NEW#g"
grep -rn 'claude-501' "$NEW" || echo "路径已全部改掉 ✓"
```

**必须用当前 `scripts/ux-harness/` 里的 `cdp.mjs`**（附着模式是 `33498a8` 才加的）。用旧副本 → `CDP_PORT` 被忽略 → 又去沙箱里启动 Chrome → SIGABRT。上一轮 W 批就死在这里。自查一句：`grep -c CDP_PORT "$NEW"/cdp.mjs` 必须 > 0。

**第 3 步 · 起隔离服务与种子数据。**

```bash
cd /tmp/vt-harness-d
bash sync.sh          # rsync worktree → repo/ 并在副本里构建，原 worktree 不被触碰
bash restart.sh       # uvicorn 127.0.0.1:8814，数据目录 /tmp/vt-harness-d/data
/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python seed.py
/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python probes/seed_j2.py   # D 批要：720 秒视频 + 600 句
```

`/api/health` 返回 `ok:false` 是**正常的**（隔离环境没有转录 worker），别去修。

**第 4 步 · 冒烟。每一条驱动浏览器的命令都要带 `CDP_PORT=9222`，无一例外：**

```bash
cd /tmp/vt-harness-d && CDP_PORT=9222 node smoke_check.mjs
cd /tmp/vt-harness-d && CDP_PORT=9222 node probes/j2-j2_hit.mjs
cd /tmp/vt-harness-d && CDP_PORT=9222 node probes/j2-j2_follow.mjs
```

漏写 `CDP_PORT` 的表现就是「卡在启动 Chrome，没有任何输出」。上一轮 D 批就是这么卡的。看到这个现象先查环境变量，不要去改 `cdp.mjs`。

### 7.2 探针的两个已知伪影

- **鼠标停在按钮上会读到 hover 的 1px 位移**。量位移前先把鼠标挪开（`clickAt` 到空白处）。
- **CDP 的某些调用会把页面切成 `visibilityState: hidden`，导致 rAF 冻结**、动画和 `requestAnimationFrame` 计时全部失真。嫌疑集中在 `Emulation.*` / `Page.bringToFront` 那一带，逐个排查。量任何和时间有关的数值之前，先 `chrome.js("document.visibilityState")` 确认是 `"visible"`。

- **共享 Chrome 跑久了会失去响应**（进程还在、`lsof` 还监听，但 HTTP 3 秒超时、WebSocket 10 秒超时、CPU 打满）。真因是附着模式 `close()` 只断开连接、不销毁自己建的浏览器上下文，于是每跑一个探针就留下一个还在轮询、还开着 `video` 的详情页；实测每轮泄漏 3 个页面，跑够久必卡。**已在 `cdp.mjs` 修掉**（`close()` 现在会 `Target.disposeBrowserContext`），突变验证过：修好后连跑 5 轮页面数不变，把回收去掉立刻变成 4→7→10→13→16→19。仍然卡的话先 `curl http://127.0.0.1:9222/json/list | grep -c '"id"'` 看页面数有没有在涨。

### 7.3 收工必做

```bash
lsof -i :8814 -i :8812 -i :9222 -i :8765
```

kill 掉自己起的 8814 / 8812 / 9222。**8765 是用户自己的服务器，绝对不动**——它出现在上面这条命令里只是为了确认你没碰它。

## 8. 本轮任务书

三批的**代码都已经写完并提交在 `4078c68`**，这一轮做的是「按目标表量数值 → 没达标就改 → 再量」，不是从零实现。派发顺序：**8.1（D）→ 8.2（W）→ 8.3（A）**，8.3 必须等 8.1 落地才能开。

### 8.1 D 批：详情页浏览器验证【本轮先做这个】

**目标**：把 §3.1 表里 18 项逐条量出来，未达标的改到达标。

**可以改的文件**：`frontend/src/detail/**`、`frontend/src/transcript/**`、`frontend/src/player/**`，及其对应的 `frontend/tests/*.test.ts`、`tests/test_detail_*_contract.py`。

**不要碰**：`frontend/src/workbench/**`、`notes/**`、`chat/**`、`mindmap/**`、`auth/**`、`admin/**`（分别属于 W 批和 A 批，改了会撞车）；`frontend/src/design/tokens.css` 的颜色体系；后端。

**验收标准**：§3.1 表的「目标」列就是验收线，逐行给出「原值 → 实测值 → 达标 ✓/✗」。达标的不用改代码，只要贴数值和截图；没达标的改完再量一次，前后两个数都要写。

**参考思路**（第一轮丢弃的半成品里唯一值得留的三点，见 §2）：`event.detail > 0` 区分鼠标/键盘触发；切视图时在 `onView()` **之前**存 `scrollTop`；阅读区滚动容器加 `tabIndex={-1}` + `role="region"`。

**注意两个陷阱**：

- `.paragraph` 上的 `content-visibility: auto` + `contain-intrinsic-size` 是给几千句长转录用的性能优化，`tests/test_detail_transcript_contract.py` 里有一条断言守着它。如果你怀疑它导致「点一句后段落位移 44px」或跟随锚点漂移，**先量出证据**（有它 / 没它两组数值 + 长转录的渲染耗时），再决定是改成固定 `contain-intrinsic-size`、加 `overflow-anchor`，还是真的删掉。不要为了让某一项达标就把它删了了事。
- 那条断言的注释写着「前提变了本测试要重看」——那是让你**重新论证**，不是让你把断言翻个面接着跑。

**本轮不提交、不跑 `npx vite build`**（§4 第 4、5 步这次由 Claude 做）。改动留在工作区，结果写进 §9，Claude 复跑测试 + 看 `git diff` 后统一构建并提交。如果这一批做得久、怕丢，可以打一个 `WIP D 批：…` 的提交，但**不要**带构建产物。

**用得上的探针**：`probes/j2-*.mjs`（`j2_hit` 命中率、`j2_follow` 跟随、`j2_clip*` 分栏与接缝、`j2_keys*` 快捷键、`j2_edit`/`j2_conflict` 编辑与 409、`j2_cold` 冷加载）。改端口和任务 id 就能复用。

### 8.1b D 批第 2 轮【当前派发】

第 1 轮（2026-09-08，报告见 §9）17 行里量完 4 行、改了 6 个文件，中途被共享 Chrome 卡死打断。**Chrome 卡死的真因已查明并修好**（§7.2 最后一条），不是 Chrome 的问题，重跑不会再遇到。

Claude 复跑结果，与 Codex 自述完全一致：tsc 0 错、pytest 944 通过 1 跳过、前端 343、扩展 21。

**收下、不用再动的四处**（已看过 diff）：`detail.module.css` 的 `display:flex` + `flex-wrap:nowrap`（`.titleZone` 原来是 grid，`flex-direction` 根本没生效，这是真 bug）；`PanelBody` 的可选 `label` 语义；`PanelTabs` 把整个 `MouseEvent` 交给调用方而不是自己判定；`TranscriptPanel` 在 `onView()` 之前存 `scrollTop` + 改用 `useLayoutEffect`。

**要返工的四处**：

1. **`tests/test_detail_browser_next_contract.py` 位置和形态都不对，请删掉重来。** 问题：40 行 JS 塞在 Python 字符串里，没有语法检查也没人敢改；默认 `skip`，于是被它替换掉的那条测试的覆盖直接归零；依赖 harness 种子里的 `member-active-2@example.test` 和任务 `j2-video`，仓库里并不存在；`currentTime === 205` 是浮点相等，迟早偶发红。
   **正确的分工**（§4 第 1、3 步已经写了）：浏览器数值归 `scripts/ux-harness/probes/*.mjs`，那是它的家；仓库里的测试测**纯逻辑**——把「切视图时该恢复到哪个 scrollTop」抽成一个小模块，照 `transcript/follow.ts`、`transcript/hitTest.ts`、`player/rate.ts` 的样子写，用 `frontend/tests/*.test.ts` 的 `node --test` 覆盖。
   你删掉原来那条 `test_each_transcript_view_remembers_where_you_were_reading` 的理由是对的（它只查源码字串，实际偏 14px 时照样绿），**删得对，别恢复**；缺的是一个测行为的替代品。

2. **`swipe.ts` 的回绕超出了目标。** 现在 `transcript` 右滑会跳到 `aside`——右滑本该是「往回」，结果往前跳了一栏。「两端不回绕」原来是有意的决定，有测试守着。目标只要求「AI 面板左滑回转录」。改成不对称：**最后一栏的 `next` 回绕到第一栏，第一栏的 `previous` 仍然不动**，测试同步改回来。

3. **`rootRef.current?.parentElement?.focus()` 太脆。** 靠 DOM 相邻关系拿焦点目标，将来在 `PanelBody` 和滚动根之间插一层，就会静默把焦点放到错的节点上，而且不会有任何测试变红。改成给 `PanelBody` 转发 ref，或者由 `TranscriptPanel` 自己持有那个可聚焦节点的 ref。

4. **补回被删的注释。** `useLayoutEffect` 里 40ms 那次补校为什么存在（三个视图内容高度差六倍，滚动范围要等一帧才稳）——这行解释删掉了，定时器还留着，下一个人会以为是可以删的魔法数字。本仓库注释密度是有意的。

**然后继续量剩下的 13 行**，重点是第 1 轮标「✗ 待复验」的四项（空格/→、正文↔逐句 scrollTop、375 正文占比、375 左滑），它们的改动已经落地但没在浏览器里复验过。

**边界不变**：只动 `detail/**`、`transcript/**`、`player/**` 及其测试；不提交、不跑 `npx vite build`；改完把第 2 轮的结果**追加**到 §9，不要覆盖第 1 轮的记录。

### 8.2 W 批：工作台浏览器验证【已完成】

D 批 `4613fd3`（17/17）、W 批 `6583548`（15/15）都已由 Claude 复跑验收并统一构建提交。§3.2 表实际是 **15 行**，此前写「16 项」是把表头算进去了。

Claude 在验收 W 批时补了一处：`Composer.tsx` 里新加的 `crypto.randomUUID()` 没有兜底，而非安全上下文（局域网 http 访问）下它是 `undefined`，会让「开始转录」直接抛错。仓库里另外两个调用点（`api/detail.ts`、`extension/popup.js`）都有兜底，已按同样写法补上。**新代码用平台 API 前先在仓库里搜一遍既有写法**。

### 8.3 A1 批：AI 工作区的状态与出路【已完成 `ad5e525`】

§3.3 那张清单太大，拆成两轮。**本轮只做第 1、2、3、6 组，不碰第 4 组（SSE 流式）和第 5 组（思维导图）。**

**可以改的文件**：`frontend/src/notes/**`、`frontend/src/chat/**`、`frontend/src/detail/DetailPage.tsx`、`frontend/src/detail/DetailTopBar.tsx`，后端 `videotranscriber/api/routes/content.py` 与 `videotranscriber/services/content.py`（只为第 3 组的 `fallback_reason` 字段），及其测试。

**不要碰**：`frontend/src/mindmap/**`（第 5 组，下一轮）、`transcript/**`、`player/**`、`workbench/**`、`auth/**`、`admin/**`。问答的 SSE 流式**留到下一轮**，这一轮只做占位气泡的已用秒数、分阶段文案和 `AbortSignal` 取消。

**验收标准**（每条都要浏览器读数或截图，照 §9 的格式写回）：

1. **三个 tab 互切不再丢东西**：问答草稿、未保存的笔记编辑、导图的缩放/折叠/密度、各自的滚动位置，切走再回来全部还在；正在生成的笔记切走再回来不显示「还没有笔记」、也不能再点一次生成（现在会发两次 AI 调用）。改法见 §3.3 第 1 条：三面板常驻挂载 + `hidden`，生成态提到页面层或 mutation 缓存，`rightTab` 按 `preferences.ts` 的分区键规范持久化。
2. **后台生成完成时不在笔记 tab 也有提示**：`useSummaryJob` 的轮询提到 `DetailPage` 层，完成 toast 由页面层发，tab 上加「已完成」角标。
3. **AI 出错不再是死胡同**：后端问答响应加 `fallback_reason`，前端在「转录检索」角标旁展示原因并给「去配置 AI」；`AiSettingsDialog` 挂到 `DetailTopBar` 的账号菜单；toast 带「打开 AI 设置」动作；配置完从工作台后退回详情页时监听 `pageshow` 重读配置。
4. **§3.3 第 6 组里与本轮范围重叠的那些**：无 AI 时三处提示统一（问答现在什么都不说）；笔记/导图到问答的「追问这一点」直达（预填 draft + `setRightTab("ask")`）；「重新生成」从 3 步压到 1 步（主按钮直接同模板 + 内联确认，换模板放 `⌄`）；模板菜单选完自动关；生成完成后焦点从 body 移到笔记标题；`useSummaryJob` 每次挂载都重拉改为 `staleTime` 1000ms；笔记时间戳胶囊 32px → 触屏 44px；问答 composer 在 375 下 `position: sticky; bottom: 0`、textarea 自动增高上限 4 行；「＋新对话」36px → 44px。

**AI 链路怎么通**：`scripts/ux-harness/mock_ai.py` 起在 8812，支持 `/ok`、`/e401`、`/e404`、`/e429`、`/slow`、`/dNNNN/`（延迟毫秒）前缀。后端拒绝内网 AI 地址但只看主机名字面量，所以「AI 设置」里填 **`http://lvh.me:8812/v1`**（公共 DNS 指向 127.0.0.1）就能走真实链路。

**边界不变**：不提交、不跑 `npx vite build`；改后端要记得 Web 与 worker 是两个进程；结果追加到 §9，不覆盖前三轮记录；8765 不碰。

### 8.4 A2 批：问答流式 + 思维导图【已完成 `c977e46`】

A1 已由 Claude 复跑验收并统一构建提交（`ad5e525`，17/17）。Claude 在验收时补了一处：`_question_fallback_reason` 靠中文错误消息做子串匹配，却没有东西把它和真正的 raise 点钉在一起，已按仓库「两边互相点名」的惯例加交叉引用。**这一轮改后端错误文案时先看那两处注释。**

**这是最后一批实现工作。** 做完之后只剩 §3.4 那 7 条等用户拍板的视觉取舍。

第 4 组（`POST /api/tasks/{id}/questions` 加 SSE 流式，`services/content.py` 对上游已有 `_stream`，前端逐字渲染并保留非流式 JSON 回退）和第 5 组（思维导图六项）。

**开工前必须先重写丢失的 `scripts/ux-harness/probes/seed_mindmap.py`**——`seed.py` 现在缺它只打印提示并跳过，没有导图种子数据就没法验证第 5 组。

### 8.5 A2 最后一轮：补完验收【已完成，并入 `c977e46`】

2026-09-12：共享 Chrome 不是卡死，是**进程已经不在了**（隔了几天，多半被重启带走）。已用干净 profile 重起，现在是 Chrome 153、监听 9222。这不是上下文泄漏，`cdp.mjs` 的回收仍然有效。

Claude 已复跑四套并确认与你自述一致：tsc 0 错、pytest 954、前端 node 359、扩展 node 21。SSE 两端的实现也看过，没有要返工的地方。所以这一轮只剩：

1. **整轮浏览器复验**（你自己列的十几组，跑完确认 `console_errors()` 为空、页面数前后一致）。
2. **两项还没做的浏览器突变检查**。
3. **补一条断连回收的验收**（Claude 复查时新增）：SSE 生成到一半让客户端断开，确认
   (a) 这一轮问答**没有**被写进对话（`complete()` 里 `cancelled.is_set()` 那道闸真的拦住了）；
   (b) 断开之后**紧接着再问一次能正常回答**——`asyncio.to_thread` 起的生产者线程会一直卡在 urllib 的读上直到超时，线程池被占满就会表现为「后面的问答全都排队等着」。这一条是这次 SSE 改动引入的新失败模式，现有测试覆盖不到。

做完照 §9 格式追加，**不要覆盖前四轮记录**。规矩不变：`CDP_PORT=9222`；不提交、不跑 `npx vite build`；改后端记得 Web 与 worker 是两个进程；8765 不碰。

### 8.6 实现工作已全部结束

S、L、D、W、A1、A2 六批全部落地并由 Claude 复跑验收、统一构建提交。**代码没有待办了。**

剩下的只有 §3.4 那 7 条视觉取舍，需要用户看前后截图后拍板；那不是 Codex 的活，别自行决定。如果用户后续开新方向（例如第二版前端），从 §0 重新确认目标，不要沿用本文档里已完成批次的结论当新方向的依据。

## 9. 执行回写区（Codex 填，Claude 读）

每批做完，在这里加一节，Claude 会照着这里复跑验收。格式：

```markdown
### <批次> · <日期>

**结论**：达标 N/M 项；改了 X 个文件。

| 项（照抄 §3.x 的行） | 原值 | 实测 | 目标 | 达标 | 证据 |
|---|---|---|---|---|---|
| … | … | … | … | ✓/✗ | 截图或探针输出路径 |

**改了什么**：文件 + 一句话为什么。
**新增/改动的测试**：每条写清楚断言的是什么行为，以及突变检查的结果（把实现改坏 → 是否变红）。
**自查四件套**：tsc / pytest / 前端 node / 扩展 node 各自的通过数。
**没做到的**：哪几项、卡在哪、需要什么。
**环境**：起了哪些端口、是否都已 kill。
```

**注意**：Claude 会**独立复跑**所有测试套件并亲自看 `git diff`，不以本节的自述为准。上一轮出现过「报告写改动 0、工作区里却有一批改不通过编译的代码」，所以照实写比写好看重要。

### D 批 · 2026-09-08（中途阻塞，不能验收）

**结论**：按 §3.1 实际的 **17 行**计，完整验证通过 4/17；其余未完成或仅覆盖部分条件。修改了 7 个源码／测试文件，加本交接共 8 个文件，全部未提交。**修正后的浏览器复验尚未完成，不能据此标记 D 批完成。**

第 0 步最初成功：9222 返回 Chrome/152.0.7977.83；隔离服务 8814 返回健康 JSON（无 worker 的 `ok:false` 为预期）。之后 9222 从可用变为 HTTP 请求 3 秒超时、WebSocket 连接 10 秒超时；`lsof` 仍显示 PID 60227 监听，主进程 CPU 约 110%。这不是“未监听”，也没有证据认为是沙箱拦截。已请求用户在自己的终端重启外部 Chrome，等待恢复。

| 项（照抄 §3.1 的行） | 原值 | 实测 | 目标 | 达标 | 证据 |
|---|---|---|---|---|---|
| 播放中拖滚动条 +1200px，1s 内是否被抢回 | 526ms 抢回 | 程序化滚动 5571→6771；+3s/+6.5s 均6771，面板头存在恢复按钮；真实拖条、按钮及 `.` 恢复待补 | 不抢回；面板头出现「回到正在播的这一句」；点它/按 `.` 恢复 | 未完成 | `/tmp/vt-d-0908-review/out/follow-valid.log` |
| 活动句在阅读区的相对位置 | 贴底 | 尚未取得锚点比例与带内不滚的完整读数 | 上 1/3，走出中间 60% 才滚 | 未测 | — |
| 点一句后可见段落 y 位移 | 44px | 点击第98句，段落 y=564.125→564.125，400ms 后差0px，鼠标已移开 | 0 | ✓ | `out/core.json` 的 click-drift；`out/core-desktop.png` |
| 6×3px 网格点击命中率 | 41% | 尚未测；旧探针只统计原生元素命中，正式复测应把正文空白的 sentenceAtPoint 兜底纳入实际点击验证 | ≥90% | 未测 | — |
| 高亮滞后中位 | 166ms | 361帧、约17ms间隔，5次边界均0ms；测量精度限于帧间隔 | <50ms | ✓ | `out/follow-valid.log`；`out/j2/j2-follow-rec.json` |
| 点过「逐句」按钮后空格/→ | 失效 | 修改前：空格仍paused=true；→仍200s。已改焦点转移，修改后未复测 | 可用（→走5s） | ✗ 待复验 | `out/core.json`；`regression.mjs`；新增浏览器回归测试 |
| `<video>` 有焦点时 → | 7.2s | 200→205s | 5s 或不可聚焦 | ✓ | `out/core.json` 的 video-right |
| 正文→逐句→正文 scrollTop | 归0 | 修改前两次：2400→2414、2405→2419，偏14px。已调整保存时机，修改后未复测 | 恢复 | ✗ 待复验 | `out/geometry.json`；`regression.mjs` |
| 播放到500s刷新后 currentTime | 0 | 刷新500s成功；续播提示在后续截图可见。一次性消失和<10s不续未补测 | ≈500且有一次性提示；<10s不续 | 未完成 | `out/core.json` 的 resume；`out/mobile-before.png` |
| 编辑保存409 | 「请刷新」死胡同 | 尚未测 | 自动重拉+「用我的内容再试」，草稿不丢 | 未测 | — |
| 分栏拖拽跟手误差/松手回弹 | 52px/200ms | 初次探针读到27.8～87.8px误差、0px回弹；存在驱动事件缺少初始mouseMoved的疑点，已修正临时探针但尚未重跑，不能据此归因产品 | <5px/0 | 待复测 | `out/geometry.json` 的 divider；`geometry.mjs` |
| 接缝拖到53%时画面高度 | 292不变、偏好被改 | 一次拖至视口y=477，画面338px、aria-valuenow=43=aria-valuemax；尚需按父容器53%严格复测 | 上限夹住 | 未完成 | `out/geometry.json` 的 seam |
| `]` 两次→playbackRate，刷新后仍在 | 无 | 1.5，刷新后仍1.5 | 1.5 | ✓ | `out/core.json` 的 rate/resume |
| 375：切「AI 工作区」后tab的top | -887 | 已测一次top=273.1875≥0；从正文滚至1200再切的场景待补 | ≥0 | 未完成 | `out/geometry.json`；`out/mobile-ai-before.png` |
| 375：正文可读区占比 | 21% | 375×812、带续播提示及恢复按钮的状态：85.8125px/812=10.57%；截图确认顶栏元信息竖排。已修正flex布局和nowrap，干净初始状态与滚动阅读状态均待复验 | ≥45% | ✗ 待复验 | `out/mobile-before.png`；`out/geometry.json` |
| 375：在AI面板左滑280px | 不切 | 修改前仍aside；现已改为两栏循环切换，逻辑测试通过，真实触屏待复验 | 切到转录栏 | ✗ 待复验 | `out/geometry.json` 的 left-swipe；`out/mutations.log` |
| 默认折叠段数/跟随进入折叠段 | 38/38 | 普通600句为0/38折叠；超长段fixture与跟随展开尚未验证 | 只有超长段折叠；跟随自动展开 | 未完成 | `out/core.json` 的 fold |

以上相对证据路径均以 `/tmp/vt-d-0908-review/` 为根。数值来自修改前当前源码，不是从4078c68重新实现或恢复旧补丁。首次跟随探针因外部Chrome不接受launch的自动播放参数，出现NotAllowedError，**该轮已作废**；在临时探针里将测试视频静音后重测，`follow-valid.log` 对应有效播放和空控制台。core/geometry也均为 `console_errors=[]`。没有声明修正后全程无错误。

**改了什么**：
- `frontend/src/detail/Panels.tsx`：tab回调传入真实鼠标事件；可选给阅读容器可聚焦region语义，不改变其他PanelBody的焦点行为。
- `frontend/src/transcript/TranscriptPanel.tsx`：在onView之前保存滚动位置；鼠标点击将焦点转入阅读区，键盘激活保留tab焦点；改用layout effect恢复。尚不能排除14px偏移还涉及滚动锚定，需要恢复浏览器后复测。
- `frontend/src/detail/detail.module.css`：手机titleZone原为grid，flex-direction无效；明确display:flex，并禁用meta的flex换行。仅2条布局声明，未动颜色体系。
- `frontend/src/detail/swipe.ts`：按本轮目标让AI工作区左滑回转录，两栏循环切换。
- `frontend/tests/detail-swipe.test.ts`：更新端点行为断言。
- `tests/test_detail_transcript_contract.py`：移除只查savedScroll/previousView源码字串的旧测试；它在实际偏14px时仍通过，不证明恢复正确。
- `tests/test_detail_browser_next_contract.py`：改为真实浏览器验证鼠标tab后空格、5秒前进、滚动恢复和键盘tab焦点。未提供隔离环境时明确skip，限定127.0.0.1:8814/8815，防止误测8765。

**新增/改动的测试**：
- 横滑：先跑新目标，旧实现4通过/1失败；修正后5通过。分别突变为“AI左滑不切”和“转录右滑不切”，两次均exit=1；恢复后5通过。见 `out/mutations.log`、`out/swipe-tests.log`。
- 浏览器：修改前 `/tmp/vt-d-0908-review/regression.mjs` 已实际检出空格失败、200≠205、2419≠2405；键盘tab焦点通过。新增pytest包装的浏览器测试**尚未运行成功，也未完成其突变检查**，不能算已验收。恢复后使用 `CDP_PORT=9222 UX_TEST_BASE=http://127.0.0.1:8815 /Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python -m pytest -q tests/test_detail_browser_next_contract.py`。

**自查四件套**：
- tsc：通过，0错误。
- 前端node：343通过。
- 扩展node：21通过。
- pytest全量：944通过、1失败（旧previousView字串断言）；替换该测试后仅复跑受影响文件，31通过、1跳过。**未宣称最终全量已全绿；跳过项就是待恢复CDP的浏览器测试。**日志见 `out/pytest.log`、`out/pytest-targeted.log`、`out/frontend-tests.log`、`out/extension-tests.log`。

**没做到的**：上表未完成项、修正后浏览器复验、浏览器测试突变、完整触屏44px检查以及锚点/命中率/409/超长段证据。9222无响应阻塞浏览器工作；需要用户重启原外部Chrome。未修改分栏或content-visibility，避免在证据不足时猜修。

**环境**：本轮独立目录 `/tmp/vt-d-0908-review`；同步时排除`.env*`、真实data和.venv，未执行sync.sh中的构建。8814使用隔离数据；8815为临时Vite源码预览，API代理到8814。所有浏览器驱动命令均显式带 `CDP_PORT=9222`。未运行 `npx vite build`，未动static/app，未提交，未访问或停止8765；未启动8812或Chrome。临时目录保留复测脚本、隔离数据和证据，不作为完成产物。

收尾端口复查：自己启动的8814与8815均已停止；8812无监听；外部9222仍由PID60227监听且未被本轮终止。8765未被访问或操作。`git diff --check`通过。

### D 批第 2 轮 · 2026-09-08

**结论**：§3.1 实际17行，**17/17达标**。§8.1b的四处返工全部完成；结果追加在此，第1轮记录未覆盖。最终工作区含16个源码／测试／探针文件的改动（含上轮保留项），另修改本交接文档；未提交、未构建。

**证据根目录**：`/tmp/vt-d-0908-review/out/r2/`。表中 `final/` 相对该目录。汇总 `final/acceptance.json` 保留逐项读数及来源：完整最终探针JSON和补测持久化的 `final/drag.json`。桌面1280×900，手机375×812、真实触屏事件；所有计时开始前检查 `document.visibilityState === "visible"`。有效轮 `console_errors=[]`，每轮页面数4→4。

| 项（照抄 §3.1 的行） | 原值 | 实测 | 目标 | 达标 | 证据 |
|---|---|---|---|---|---|
| 播放中拖滚动条 +1200px，1s 内是否被抢回 | 526ms抢回 | 真实拖条5237→6496（+1259），1.1s后仍6496，恢复按钮出现；另精确设置+1200：5263→6463，1.1s后不变；按钮与`.`均恢复 | 不抢回；面板头出现「回到正在播的这一句」；点它/按`.`恢复 | ✓ | `final/acceptance.json` follow；`final/follow-yield.png`、`final/follow-anchor.png` |
| 活动句在阅读区的相对位置 | 贴底 | 恢复锚点33.34%；句子在47.66%～62.84%时scrollTop保持2018；走到104.67%后滚至33.29% | 上1/3，走出中间60%才滚 | ✓ | band、follow读数；`final/band.png` |
| 点一句后可见段落y位移 | 44px | 550.125→550.125，400ms后差0px，指针已移开 | 0 | ✓ | quality读数；`final/quality.png` |
| 6×3px网格点击命中率 | 41% | 11249/11800=95.33%；含正文空白兜底，另抽8个空白点真实点击，8/8发起seek | ≥90% | ✓ | hit读数；`final/hit.png` |
| 高亮滞后中位 | 166ms | 390帧、6次句边界，中位0ms（采样分辨率约一帧，不能解读为物理零延迟） | <50ms | ✓ | quality读数 |
| 点过「逐句」按钮后空格/→ | 失效 | 第1轮改前：paused=true、200→200；现：空格播放、200→205（断言容差0.1s）；键盘激活仍保留tab焦点。额外插一层包装后也通过 | 可用（→走5s） | ✓ | keyboard读数；`final/keyboard.png` |
| `<video>`有焦点时→ | 7.2s | 200→205s | 5s或不可聚焦 | ✓ | quality读数 |
| 正文→逐句→正文scrollTop | 归0；第1轮偏14px | 经逐句、章节再返回，2400→2400、6500→6500 | 恢复 | ✓ | scroll读数；`final/scroll.png` |
| 播放到500s刷新后currentTime | 0 | 刷新500s，续播提示恰1条；收起后继续播放不再出现；7s刷新为0且无提示 | ≈500且有一次性提示；<10s不续 | ✓ | resume读数；`final/resume.png` |
| 编辑保存409 | 「请刷新」死胡同 | PATCH409→GET200→“用我的内容再试”PATCH200；草稿原样保留，保存后编辑器关闭，revision=2 | 自动重拉+「用我的内容再试」，草稿不丢 | ✓ | conflict读数；`final/conflict.png` |
| 分栏拖拽跟手误差/松手回弹 | 52px/200ms | 本轮改前误差8.30～9.80px、回弹-4.69px；修正后最大0.015625px、回弹0px | <5px/0 | ✓ | `before/split/drag.json`为有效媒体下的改前对照；`final/drag.json`、`final/drag.png`为最终 |
| 接缝拖到53%时画面高度 | 292不变、偏好被改 | 父容器796px，拖至其53%处y=509.88；画面上限288px，当前值=max=37%，实际保存值也为37% | 上限夹住 | ✓ | `final/drag.json`（包含saved值）；`final/drag.png` |
| `]`两次→playbackRate，刷新后仍在 | 无 | 1→1.5，刷新仍1.5 | 1.5 | ✓ | quality读数 |
| 375：切「AI工作区」后tab的top | -887 | 正文滚至1200，再切AI，tab top=177.1875px | ≥0 | ✓ | mobile读数；`final/mobile-ai.png` |
| 375：正文可读区占比 | 21%；第1轮带续播状态10.57% | 本轮干净首屏改前37.66%→改后370.203/812=45.59%；横向溢出0px | ≥45% | ✓ | `before/mobile/mobile-initial.png`为有效媒体下的改前对照；`final/mobile-initial.png`为最终 |
| 375：在AI面板左滑280px | 不切 | aside→transcript；再在转录右滑280px仍transcript，不向前回绕 | 切到转录栏 | ✓ | mobile读数；`final/mobile-reading.png` |
| 默认折叠段数/跟随进入折叠段 | 38/38 | 普通600句0/38折叠；超长段种子每段30句，3/4折叠（首段播放自动展开）；进入最后一段后自动展开，活动句304.156～332.906px，完整落在360px阅读区内 | 只有超长段折叠；跟随自动展开 | ✓ | fold读数；`final/fold.png` |

**改了什么**：
- 保留收下的四处：手机titleZone的flex修正与meta不换行；PanelBody可选label；PanelTabs传递完整MouseEvent；切视图前保存scrollTop及layout effect恢复。
- `transcript/viewScroll.ts` + `frontend/tests/transcript-view-scroll.test.ts`：将各视图位置记忆抽成不依赖DOM的模块；覆盖独立视图、回顶部、跨任务隔离、亚像素和非法值。没有恢复查源码字串的旧测试。
- `detail/Panels.tsx`、`transcript/TranscriptPanel.tsx`：PanelBody接收明确的bodyRef，鼠标切换聚焦该节点，不再依赖parentElement；补回40ms补校的原因注释。
- `detail/swipe.ts`及测试：只有末栏next回第一栏，首栏previous不动，符合本轮指定的不对称行为。
- `detail/panePosition.ts`、`Workspace.tsx`、`DetailPage.tsx`及测试：指针坐标以grid内容盒计算，扣除padding和半个手柄宽度；保存精确百分比，去掉松手时的取整。前者消除固定偏移，后者消除回弹。
- `transcript/TranscriptDocument.tsx`：展开集合改变后重新校正高亮锚点。只展开而不补校时，活动句底部410.91px，仍在360px视口外；修正后332.91px。**保留content-visibility:auto及原contain-intrinsic-size，未删性能优化。**
- `player/player.module.css`：单栏视频预览上限从34vh改成15dvh，为首屏正文腾出空间；44px接缝和按钮热区保持。375×812的视觉变化见前后截图，仍交由Claude复核后统一构建提交。
- 删除第1轮未跟踪的 `tests/test_detail_browser_next_contract.py`。浏览器回归移到 `scripts/ux-harness/probes/d-detail.mjs`，独立JS文件通过`node --check`，任一验收失败退出非0；只允许8814/8815，必须显式CDP_PORT=9222，并在finally回收自己的上下文。
- 新增 `scripts/ux-harness/probes/d-seed.py`：复用原seed_j2造600句/24句，补120短句的超长段fixture和720秒视频。仅接受/tmp下隔离harness。旧任务删除会删除其媒体，因此新一轮媒体使用独立路径，避免新任务刚建好文件又被旧任务回收；连续重建已通过。基础账号仍由原harness/seed.py提供。

**新增/改动的测试与突变检查**：

| 行为 | 故意改坏的方式 | 结果 |
|---|---|---|
| 视图各记各的位置、未知视图从0开始 | 不保存；混用视图键；未知视图继承其他视图值 | 3个突变均失败 |
| 回顶部覆盖旧值、任务间隔离 | 忽略0；将Map移到模块级共享 | 2个突变均失败 |
| 亚像素及非法值 | 取整；保留负值；保留NaN；保留Infinity | 4个突变均失败 |
| 分栏以内容盒和手柄中心计算 | 漏padding；漏半手柄；错误分母；百分比取整 | 4个突变均失败 |
| 非法分栏几何 | 放过0宽度；放过非有限坐标 | 2个突变均失败 |
| 指定的不对称滑动 | AI左滑仍停留；首栏右滑也回绕 | 2个突变均失败 |
| 明确ref目标，而非DOM邻接 | 改回parentElement.focus；浏览器先插入中间包装层 | 空格失败、200→200，探针非0；恢复后通过 |
| 超长段展开后校正 | 删除expanded依赖 | 句底410.91>360，探针非0；恢复后332.91，通过 |
| 松手不回弹 | 保存百分比重新Math.round | 松手回弹5.109375px，探针非0；恢复后0，通过 |

合计17个纯逻辑突变、3个浏览器突变全部检出，并已恢复源码。日志位于 `mutations/unit.json`、`mutations/browser.json` 及其同目录单项日志；恢复后纯逻辑10项通过，最后整轮浏览器通过。没有新增Python内嵌JS或默认skip的占位测试。

**自查四件套**：tsc 0错误；pytest **944通过、无跳过**；前端node **348通过**；扩展node **21通过**。分别见 `tsc.log`、`pytest.log`、`frontend-tests.log`、`extension-tests.log`。探针JS语法检查、种子Python语法检查及 `git diff --check` 均通过。全绿后没有重复跑全量套件。

**验证说明与没做到的**：
- §3.1无未完成项。375首屏及滚动后已检查自定义按钮／链接／分隔条可见热区，无小于44px项、无页面横向溢出；正文内嵌句子另用网格和实际seek验证，不把它当独立44px按钮排版。
- 对拖条，探针临时显露原生滚动条便于精确落点；mousemove明确携带left按钮和buttons=1。此前缺少该字段的拖动读数不作为验收。接缝额外读取**仅vt-player-height前缀**的偏好值，确认不只是画面夹住、保存值也夹住。
- 种子媒体缺失的探针轮已作废，不计作产品失败或有效结果；最终证据只使用`final/acceptance.json`及其标明的来源。所有有效轮控制台为空、页面数4→4，未再出现上下文累积。
- 本轮验证为8815源码预览→8814隔离API，**没有验证生产构建产物**（遵守“不跑vite build”）；§4的统一构建、产物核验与提交仍由Claude执行。未进入W/A批。

**复跑**（不构建）：已保留临时harness及源码预览入口。若环境已停止，分别长驻启动 `bash /tmp/vt-d-0908-review/serve.sh` 和 `node /tmp/vt-d-0908-review/dev.mjs`；二者仅监听8814/8815。之后从仓库根运行：

```bash
/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python scripts/ux-harness/probes/d-seed.py --harness /tmp/vt-d-0908-review
CDP_PORT=9222 UX_BASE=http://127.0.0.1:8815 UX_OUT=/tmp/vt-d-0908-review/out/recheck node scripts/ux-harness/probes/d-detail.mjs keyboard scroll follow band hit drag mobile resume conflict fold quality
```

**环境**：只起8814隔离后端及8815源码预览；未起8812、worker或Chrome。Chrome使用本轮开始时仓库中的已修复cdp.mjs，未改该文件。未访问8765、未读取.env*、未触碰真实data、未构建、未提交。临时harness的数据、预览入口与证据供Claude复跑保留；端口收尾记录见下。

收尾确认：8814、8815已停止，8812未启动；外部Chrome PID69012仍监听9222，最后有效探针页面数4→4，未终止用户提供的Chrome。8765未访问或操作。为排除缺失媒体对前值的影响，另在完整媒体下做了布局A/B：`before/mobile/`与`before/split/`；恢复源码后 `restored-layout/drag-mobile.json` 再次通过。`HANDOVER.md`仅追加（无删除），`git diff --check`通过。


### W 批 · 2026-09-08

**结论**：§3.2 实际 **15/15 行达标**，各行的组合条件分别验证。§8.2 写「16 项」，但表格只有 15 行；本次未改任务书，也未漏掉删除行中的三个条件。基于 `7b24458`（包含 Claude 验收的 `4613fd3`）工作；改动共 **10 个文件**，全部留在工作区，未提交、未构建，未修改 `static/app/`。

下表证据根目录 **`/tmp/vt-w-0909/out/`**；`final/results.json` 保存全部原始读数和逐组 `pass:true`，可用仓库里的 `scripts/ux-harness/probes/w-workbench.mjs` 复跑。原值按 §3.2 照录；额外列出的「本轮修前」来自本次真实浏览器，而非旧表推算。

| 项（照抄 §3.2 的行） | 原值 | 实测 | 目标 | 达标 | 证据 |
|---|---|---|---|---|---|
| 4G 档提交链接：按下→行出现 | 387ms | 本轮修前 244.7ms → **49.8ms**；170ms 延迟、9/3Mbps；出现的是不可操作的待确认行，响应后替换为真实任务 | <100ms | ✓ | `before/results.json` submit；`final/results.json` submit/failure；`final/submit.png` |
| 确认删除→行消失；toast 带「撤销」 | 382ms | 确认 click → 下一帧读数 **19.3 / 21.4 / 21.2ms**；三次 toast 均有撤销 | <50ms | ✓ | `final/results.json` deletion；`final/undo.png` |
| 撤销 → 行回来，DELETE 请求 0；不撤销 5s 后 DELETE 恰 1；删除后立刻刷新页面 `pagehide` keepalive 仍发出 | — | 撤销后等待 5.5s：行恢复、DELETE 0；未撤销在 2.7s 仍隐藏且请求 0，**5003.8ms** 发出恰 1；刷新记录 `keepalive:true`、服务端新增恰 1 条 DELETE，重载后行不存在 | ✓ | ✓ | `final/results.json` deletion；`backend.log` |
| 提交成功 toast「打开任务」；duplicate 原行滚入视口高亮 + 「打开原任务」 | 无 | 两颗 toast 动作均真实点击并抵达相应任务路径；重复原行从 top **3204.4px** 滚到 **734.4px**，高亮被观察到，未重复创建服务端任务 | ✓ | ✓ | `final/results.json` submit/duplicate；`final/duplicate.png` |
| 删除 / 重命名 Esc 后 `activeElement` | body | 删除后焦点分别落到下一行 `seed-failed-1` / `seed-success-recent` 的菜单；重命名输入框取得焦点后 Esc 回到同一任务菜单 | 下一行「⋯」/ 该行「⋯」 | ✓ | `final/results.json` deletion/rename |
| 冷加载后焦点在输入框；`/` 聚焦 | body | 冷加载聚焦为 true；先移走焦点再按 `/`，聚焦为 true | ✓ | ✓ | `final/results.json` base |
| 容量满时 CLS | 0.054 | 桌面 **0**；375 触屏 **0.00843884**；实际发生未满→满提示切换 | <0.01 | ✓ | `final/results.json` cls/clsMobile；`final/capacity-full.png` |
| 筛选「已完成」刷新后保留，URL `?status=` | 丢 | 重载前后 `?status=done`；选中「已完成 3」，三行均 success | ✓ | ✓ | `final/results.json` filter；`final/filter.png` |
| 筛选切换稳定时间 | 332ms | 本轮修前几何动效 226.4ms → **208.3ms**（FLIP 和指示块均 180ms，计入绘制帧） | ≤220ms | ✓ | `before-extra/results.json` filter；`final/results.json` filter |
| 空态三卡可点；页面级粘贴灌链接 | 0 可点 | 三卡分别聚焦链接、打开系统文件选择器、打开扩展弹窗；页面级 ClipboardEvent 注入后输入值匹配完整链接 | ✓ | ✓ | `final/results.json` empty；`final/empty.png` |
| 12s 内 `/api/capacity` 请求数 | 6 | 有活动任务、页面 visible，连续 12s **2 次** | ≤2 | ✓ | `final/results.json` base |
| worker 停摆且有活动任务 → 横幅 | 无 | 隔离环境无 worker、有 processing，实际渲染「转录服务未运行，任务会一直排队」 | ✓ | ✓ | `final/results.json` base；`final/base.png` |
| 66 分钟 mp3 上传 | 被接受 | 真 MP3、浏览器实际读取元数据，约 **50ms** 显示「1 小时 06 分，超过 60 分钟」；POST/PUT **0** | 当场拦下，0 请求 | ✓ | `final/results.json` upload；`/tmp/vt-w-0909/66min.mp3` |
| 375：输入框宽度 | 132px | input 本体 **307×48px**；document 横向溢出 **0px** | ≥299px | ✓ | `final/results.json` mobile；`final/mobile.png` |
| 375：粘贴抖音链接 | 死胡同 | 提示仅一份，无 `composer-hint` 重复；两个按钮均 **80×44px**，真实触摸分别打开字幕弹窗 / 文件选择器；视口内小于 44px 的操作命中区 0 个 | 「粘贴字幕」「选择文件」两颗按钮可点，提示不重复 | ✓ | ✓ | `final/results.json` mobile；`final/mobile.png` |

**改了什么**：

- `frontend/src/workbench/Composer.tsx`：在等待网络之前通知工作台显示占位；响应或异常只撤掉本次占位，保留失败链接供重试。
- `frontend/src/workbench/optimisticView.ts`：合并服务端任务与本地待确认提交 / 隐藏删除，轮询不能复活待撤销行。
- `frontend/src/workbench/WorkbenchPage.tsx`：持有本地状态并记忆化派生视图；撤销与 DELETE 失败均解除隐藏；既有删除队列、keepalive 路径保留。
- `frontend/src/workbench/TaskList.tsx`：待确认提交在任何筛选下都可见，避免用户提交后无反馈。
- `frontend/src/workbench/TaskRow.tsx`：尚未获得服务端 id 的行只有状态说明，不暴露详情链接或删除菜单。
- `frontend/src/workbench/useFlip.ts`、`workbench.module.css`：FLIP / 指示块同步缩到 180ms；375 下扩大编辑区域、隐藏装饰图标，抖音提示的动作另起一行，避免文字被挤成竖排。颜色体系未动。
- `frontend/tests/workbench-view.test.ts`：新增两组本地视图行为测试。
- `scripts/ux-harness/probes/w-workbench.mjs`：整合 J1 测量方式为 W 验收探针，硬性要求 CDP_PORT=9222，覆盖上述清单和提交失败回滚，失败退出非零，finally 释放自己的上下文。
- `HANDOVER.md`：仅追加本节，保留 D 两轮记录。

**新增/改动的测试**：

- Node 两组、8 条行为断言：轮询隐藏待撤销行；撤销后恢复最新数据；尚未拿到列表时也显示占位；占位与新轮询共存；完成/失败移除占位不丢新数据；无数据保留 loading；识别临时任务；真实任务不被识别为临时任务。逐条对应的 8 个突变全部变红，已恢复：`out/unit-mutations.json`。
- 真实浏览器新增路径：提交失败后占位清除、输入保留；占位没有可点击操作；有其他活动任务继续轮询时，待撤销行仍保持隐藏。将提交反馈推迟、取消占位清理、暴露占位操作、移除隐藏状态，4 个突变全部被抓住：`out/browser-mutations.json` 与 `out/mutations/*/results.json`。最后在恢复后的代码上完整复跑，12 个探针组全部 `pass:true`。
- 纯字号/间距/时长没有新增源码字符串测试；既有契约测试按要求保留并通过。

**自查四件套**：`tsc -p tsconfig.json --noEmit` 通过（0 错误）；pytest **944 passed**（4 条既有弃用警告）；前端 Node **350/350**；扩展 Node **21/21**。`node --check scripts/ux-harness/probes/w-workbench.mjs`、`git diff --check` 通过。日志在 `out/tsc.log`、`out/pytest.log`、`out/frontend-tests.log`、`out/extension-tests.log`。未运行任何 Vite build。

**测量边界与探针伪影**：

- 每组计时前确认 `document.visibilityState === 'visible'`，截图和位移采样前移开鼠标；最后全程 `console_errors()=[]`，上下文回收前后页面数 **4→4**。
- 重命名最初在菜单退出完成前发 Esc，会把菜单关闭动作当作重命名取消；改为等「任务名称」输入框真实取得焦点再按 Esc，现有产品代码即通过，没有为此误改焦点逻辑。
- 导航期间 Chrome 的 Network 事件漏掉了 keepalive DELETE（CDP 计数显示 0），不能据此判失败。探针记录原样委派给 fetch 的 `keepalive:true`，同时检查隔离后端访问日志增长恰 1 条及重载列表已删除，三者交叉验证；没有 mock 删除请求。
- 容量满只在浏览器覆盖 `/api/capacity` 响应，避免改真实数据/服务配置；重复滚动场景给列表响应补 20 条只读展示夹具，目标 id、重复响应和 toast 跳转均来自真实隔离后端；失败提交以 700ms 延迟拒绝验证回滚。页面级粘贴使用 ClipboardEvent，文件选择使用真实 chooser 事件，MP3 使用 DOM 文件输入。
- 既有 J1 脚本仍含旧端口/导入路径，本轮没有批量改它们；复跑统一用新 W 探针。

**没做到的**：§3.2 无未达标项。没有验证真实转录 worker 的执行或生产服务；本批是工作台浏览器验收。构建、提交按用户要求留给 Claude，不代做。

**环境**：隔离目录 `/tmp/vt-w-0909`，8814 为独立临时数据库的后端、8815 为当前工作区源码的 Vite dev 预览，均已关闭（本轮 PID 96140 / 95475，先前后端 PID 95469 已在重启时关闭）。用户提供的 9222 Chrome 保留，未启动自己的 Chrome；8765 从未请求、重启或改动。数据和证据保留供复跑，临时改写脚本与 seed 输出已清理。

复跑：启动 `/tmp/vt-w-0909/serve.sh` 并把 stdout/stderr 写到 `/tmp/vt-w-0909/out/backend.log`，启动 `/tmp/vt-w-0909/dev.mjs`；运行该目录 `seed.py` 重置合成账号（输出丢弃），保留 `66min.mp3`。**不要运行 sync.sh**，它会构建。然后从工作区根执行：

```bash
CDP_PORT=9222 UX_OUT=/tmp/vt-w-0909/out/review node scripts/ux-harness/probes/w-workbench.mjs
```

### A1 批 · 2026-09-08

**结论**：§8.3 四组完成，拆分为下表 **17/17 个验收点达标**；改了 **22 个文件**（含 7 个新增文件及本交接记录）。从 `6583548` 开始，未提交、未构建；没有修改 `mindmap/**`、SSE、播放器、转录、工作台、登录或后台页面。

证据根目录为 `/tmp/vt-a1-0908/`。下表路径相对该目录；`out/verified/results.json` 为恢复突变后的十组完整实测。最后只把 NoteBody 多余的 DOM 包裹改成 Fragment，以保留原有标题间距，受影响的 state / polish / mobile 已再次通过，记录为 `out/reading-final/checks.json`；最终阅读截图为 `out/reading-final/reading.png`。原始行为对照在 `out/before.json`、`out/before.png`。

| 项（§3.3 / §8.3） | 原值 / 原行为 | 实测 | 目标 | 达标 | 证据 |
|---|---|---|---|---|---|
| 三个 tab 互切整块卸载：问答草稿 | 切回草稿为空；常驻隐藏面板 0 个 | 草稿逐字保留；对话滚动 **220→220px** | 草稿、滚动不丢 | ✓ | `out/reading-final/checks.json` state |
| 三个 tab 互切整块卸载：笔记编辑与阅读 | 切走丢未保存输入 | 未保存标记保留、textarea 为同一 DOM；阅读 **180→180px**、编辑 **140→140px** | 编辑、滚动不丢 | ✓ | 同上 state |
| 三个 tab 互切整块卸载：导图状态 | 缩放、折叠、密度、视角重置 | 切换前后均 titles / 全部展开；transform 均 `translate(35.5px, -32.75px) scale(0.5)` | 全部保留 | ✓ | 同上 mapBefore / mapAfter；`out/reading-final/state.png` |
| 正在同步生成切走显示空态、可重复生成 | 会发两次 AI 调用 | 来回切仍为“正在生成笔记”；可用生成按钮 **0**；真实 POST `/summary` **1 次** | 不掉生成态、不重复 | ✓ | `out/verified/results.json` sync；`sync.png` |
| rightTab 持久化 | 重载回默认笔记 | 重载仍选中思维导图；键按 `user:{id}`，无身份按 `task:{id}` | 沿用 preferences 分区约定 | ✓ | state.persisted；`frontend/tests/ai-workspace.test.ts` |
| 后台生成完成时不在笔记 tab 没有提示 | 切走后轮询/提示随面板消失 | 210 句长转录真实 202 分段生成；停留问答收到 toast + “已完成”角标；POST **1**、job 续查 **2**；正文回源可读 | 页面层轮询、toast、角标 | ✓ | `out/verified/results.json` background；`background.png` |
| AI 出错是死胡同：问答 | 401/429 均静默回落 | 401 显示身份验证失败，429 显示限流；角标旁原因 + 去配置 AI；toast 带打开 AI 设置，点击打开弹窗 | 有原因、有出路 | ✓ | `out/verified/results.json` fallback；`fallback.png` |
| AI 出错是死胡同：详情入口与返回刷新 | 无 AI 设置入口；返回可能读旧配置 | 账号菜单打开设置；笔记 429 toast 动作打开设置；工作台保存后 history.back 回详情，无 AI 提示消失；另验证 pageshow persisted 事件重读 | 就地配置、返回刷新 | ✓ | settings / noteError；`settings-back.png`、`note-error.png` |
| 无 AI 时三处提示统一 | 文案不一、问答未提示 | 三 tab 均显示同一句“尚未配置 AI：笔记与导图使用本地提纲，问答使用转录检索”；未配置真实问答返回可行动原因 | 一致说明、可配置 | ✓ | settings.notices / unconfigured；`no-ai.png` |
| 笔记/导图“追问这一点”直达 | 无入口 | 笔记段落及选中导图节点“主题 2”各自预填，切到问答且输入框取得焦点 | draft + setRightTab("ask") | ✓ | `out/reading-final/results.json` polish；`checks.json` polish |
| 重新生成步骤与模板菜单 | 3 步路径 | 主按钮内联确认；选择学习笔记菜单自动关、请求 **0**；确认前 **0**，确认后按 `template=study` 发出请求 | 同当前模板直接确认、换模板独立 | ✓ | `out/verified/results.json` regenerate / polish；`regenerate.png` |
| 生成完成后焦点 | 停在 body | 同步完成和后台完成切回后均聚焦笔记 h3“验证笔记” | 聚焦笔记标题 | ✓ | sync.focus / background.focus / regenerate.focus |
| useSummaryJob 每次挂载重拉 | staleTime 0 | staleTime **1000ms**；四次快速切 tab，额外 job 请求 **0** | 1000ms，避免互切重拉 | ✓ | regenerate.tabJobCalls；`notes/useSummary.ts` |
| 笔记时间戳胶囊 | 触屏 32px | 375×812 / coarse，16 个胶囊均 **67.796875×44px** | ≥44px | ✓ | `out/reading-final/checks.json` mobile.stamps |
| 375 问答 composer 与输入高度 | 无 sticky、固定上限 | sticky / bottom **0px**；六行输入高度 **84px = 4×21px**；发送右边界335、底边808.03125；横向溢出 **0** | 贴底、最多4行、无溢出 | ✓ | 同上 mobile.geometry；`mobile.png` |
| ＋新对话 | 36px | **44px** | ≥44px | ✓ | 同上 newHeight |
| 问答等待秒数、阶段与 AbortSignal | 14 秒纯等待、无法取消 | 0/4/10秒分别显示读取/等待/较长等待；取消 **62ms** 移除占位并恢复问题，等待上游迟到响应后草稿仍保留 | 可理解等待、可取消 | ✓ | `out/verified/results.json` cancel；`cancel.png`；请求层 AbortSignal 测试 |

**改了什么**：

- `detail/DetailPage.tsx`、`notes/RetainedPanel.tsx`、`workspace.module.css`、`workspaceState.ts`：三面板常驻、页级生成与轮询、完成角标、分区 tab 偏好、统一无 AI 提示和追问跳转。隐藏面板同时使用 hidden / inert / aria-hidden，并保留最近尺寸；单纯 display:none 会触发画布的 0×0 ResizeObserver，实测会把视角移走，因此使用离屏且不可交互的隐藏布局。
- `notes/useSummary.ts`、`NotesPanel.tsx`：页级数据 hook、1000ms 新鲜期、完成版本计数与标题焦点；重新生成内联确认，模板选择独立且自动收起；错误 toast 提供设置动作。
- `notes/NoteBody.tsx`、`notes.module.css`：段落追问、触屏时间戳 44px；用 Fragment 保留正文原来的标题间距。
- `detail/DetailTopBar.tsx`：复用既有 AiSettingsDialog，接入账号菜单，关闭后返回菜单按钮焦点；页面监听 pageshow/storage 重读配置。
- `chat/AskPanel.tsx`、`request.ts`、`MessageList.tsx`、`Composer.tsx`、`chat.module.css`：降级原因与设置入口、草稿预填、分阶段已用秒数、可取消 JSON 请求、375 输入区与44px新对话。未接 SSE。
- `videotranscriber/services/content.py`：只为问答降级响应增加 `fallback_reason` 分类（未配置、鉴权、限流、地址/模型、超时、其他）；新字段不拼接原始上游详情。路由已有透传，不需修改。
- `frontend/tests/ai-workspace.test.ts`、`tests/test_content_api_contract.py`：新增请求/状态纯逻辑和真实 HTTP 路由契约测试；`tests/test_detail_notes_contract.py` 移除两条绑定旧 armedTemplate 实现的断言，以浏览器确认前/后请求代替。
- `scripts/ux-harness/mock_ai.py`、`probes/a1-seed.py`、`probes/a1-workspace.mjs`：可解析的合成 AI 回复、延迟前缀、只允许临时目录的短/长笔记及8轮对话夹具、十组可复跑探针（硬性要求 CDP_PORT=9222，finally 释放自有上下文）。`HANDOVER.md` 仅追加本节。

**新增/改动的测试与突变**：

- 新增 Node 3 组：账号/任务分区与非法 tab 回落；0/4/10秒阶段文案；question/thread 参数、同一 AbortSignal、取消后 Promise 拒绝。对应 **10 个突变**（错分区、有效/非法 tab、三个阶段、问题/线程、断开 signal、吞掉 AbortError）全部变红，已恢复。
- 新增后端 6 个参数化 HTTP 场景：返回200、本地模式、六类精确且不泄露原错误的 reason。**8 个突变**（六种错误映射、错误 mode、让降级变成400）全部变红，已恢复。上述18项日志为 `out/mutations/results.json` 和同目录各日志。
- 浏览器 **4 个突变**：隐藏即卸载导致状态丢失；总用general忽略所选study；跳过覆盖确认；追问后仍留在笔记 tab。全部被探针抓住，console均空、页面数均4→4；见 `out/browser-mutations/results.json`。恢复后十组完整复跑全绿；末尾 DOM 间距修正后受影响三组再次全绿。
- 既有笔记契约曾因旧 `runGenerate(armedTemplate)` 源码断言失败（949通过、1失败）；该旧实现要求与A1独立模板菜单相冲突，已删除这两条源码实现断言，保留其他原契约。内联确认是否阻止请求、确认后是否使用所选模板由上面的真实链路和反向突变验证，没有换成新变量名的字符串测试。

**自查四件套**：`npm run typecheck` 两份 tsconfig 均通过（0错误）；pytest **950 passed**（4条既有弃用警告）；前端 Node **353/353**；扩展 Node **21/21**。日志：`out/tsc-final.log`、`out/pytest-verified.log`、`out/frontend-final.log`、`out/extension-final.log`。探针 `node --check`、Python AST 语法检查、`git diff --check` 通过。未运行 Vite build。

**测量边界与探针伪影**：

- 全部浏览器驱动显式 `CDP_PORT=9222`；每次导航确认 visibilityState=visible，截图移开鼠标。完整复跑 `console_errors()=[]`，页面数 **4→4**；最后受影响三组复核仍为空、4→4。
- AI 通过设置 UI 保存 `http://lvh.me:8812/{ok|e401|e429|dNNNN}/v1`，经8815→8814→8812真实请求，未截获伪造 AI API 响应，也未改 SSRF 校验。密钥仅为隔离假值，没读用户配置。
- 保存设置的 toast 会遮发送按钮；探针先关闭通知再点击。触屏后只用 tap；异步追问等待 draft 与焦点真正落定再取值。对话首次加载的 smooth scroll 需先稳定，不能把仍在滚动的220px当成切换前基准。隐藏面板正文用 textContent 取值，不能用 visibility:hidden 下的 innerText 判空。
- “工作台设置后后退”是实际 history.back；pageshow 缓存恢复分支另用 `PageTransitionEvent('pageshow', {persisted:true})` 注入验证。**未声称这次 Vite dev 的后退实际命中了 Chrome bfcache**。
- 取消验证的是客户端 AbortSignal 与界面退出等待；没有声称上游计算或服务端写入也会被撤销。真实转录执行、生产服务、SSE及导图自身的可读性/进度/交互改造均不在本轮。

**没做到的**：§8.3 无遗留验收点；真实 bfcache 命中未观测，已验证对应 pageshow 处理和实际返回配置刷新。§8.4 的 SSE、mindmap/** 完整留到下一轮。构建和提交按要求交给 Claude。

**环境**：隔离目录 `/tmp/vt-a1-0908`，后端8814（PID10656）、源码预览8815（10328）、mock8812（10600）、独立 transcription worker（10660）均已关闭，确认端口不再监听、进程已退出。前一个Web进程10323已在同步后端改动时关闭；本轮同时启动了更新后的Web和独立worker，代码副本与工作区后端一致。用户Chrome9222保留，8765未请求、未重启、未改动。数据、脚本和证据留存供复跑，不包含真实用户数据或AI凭据。

复跑：更新 `/tmp/vt-a1-0908/repo/videotranscriber/services/content.py` 为当前工作区版本；分别启动该目录 `serve.sh`、`dev.mjs`、仓库 `scripts/ux-harness/mock_ai.py --port 8812`。若后端有改动，Web与worker分别重启；worker在临时repo目录下以 `VIDEO_TRANSCRIBER_DATA_DIR=/tmp/vt-a1-0908/data` 运行 `-m videotranscriber.jobs.transcription_worker`。使用主仓库虚拟环境运行种子，然后从工作区根执行（不要运行 sync.sh）：

```bash
/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python scripts/ux-harness/probes/a1-seed.py --harness /tmp/vt-a1-0908
CDP_PORT=9222 UX_OUT=/tmp/vt-a1-0908/out/review node scripts/ux-harness/probes/a1-workspace.mjs
```

### A2 批 · 2026-09-08（实现已落地，最终整轮复验阻塞，暂不能整批验收）

**结论**：§8.4 的 SSE 与导图六项均已实现，七项目标已有分项浏览器证据；**最终恢复代码后的整轮复跑未完成，不能写成最终 7/7 验收通过**。改动共 **28 个文件**（含 4 个新增文件与本记录），起点为 `45655fa`（A1 实现 `ad5e525` 之后的派发文档提交）。未提交、未构建，未触碰8765。

证据根目录 `/tmp/vt-a2-0908/`。下面只引用对应分项真正通过的记录。`out/verified/` 是最后中断的整轮，**不是验收全绿记录**：stream、cancel 通过，compatibility 出现漏点发送的探针伪影，随后 Chrome 失去响应；没有最终 results.json。新的稳定点击探针及无连字符任务 id 已写好，等待恢复9222后重跑。

| 项（§3.3 第4、5组） | 原值 / 原行为 | 分项实测 | 目标 | 达标状态 | 证据 |
|---|---|---|---|---|---|
| 问答 SSE 流式，保留非流式 JSON 回退 | 等完整回答后一次显示 | 首段 **416ms**，完整 **1818ms**，同一次 POST **1**，多个递增文本样本；正文不泄露 JSON answer/followups 结构。上游 JSON、401、429、断流均走真实隔离链路；取消后草稿保留 | 真实增量、完整结果才提交、JSON兼容 | 分项 ✓；整轮待复验 | `out/first/results.json` stream / compatibility；`out/progress/results.json` cancel；旧后端返回JSON的同请求回退另由Node测试覆盖 |
| 默认50%缩放标题只有7px | 50%、7px（原表） | 30 / 206节点均初始 **85%**，原始字号14px，呈现字号 **11.9px**；横向页面溢出0 | 下限≥85%，初始取根与第一层边界 | 分项 ✓ | `out/map-clean/results.json` map.sizes；`seed-mm-rich.png` / `seed-mm-big.png` |
| 单击卡片不seek | 单击只选中 | 视频 **50→0.291364s**；拖动35×25px后仍50s；折叠按钮点击后仍50s | 整卡seek，拖动/按钮区除外 | 分项 ✓；对应浏览器突变重测待做 | 同上 map.seek / afterDrag / afterButton |
| 节点保存无完成反馈 | 无完成提示 | 保存后出现“已保存”，**1650ms**后已移除；样式淡出周期1500ms | 工具条提示，1.5s淡出 | 分项 ✓；对应浏览器突变重测待做 | 同上 map.saved / cleared；`out/map-clean/saved.png` |
| 后台进度倒退，阶段与步数打架 | 219→11px；未确认就显示同步生成阶段 | 真实202后台生成，15次活动job查询；注入同job **65%/2步→2%/0步**旧响应后，显示不回退。可见样本 **2→77% / 10.328125→398.078125px**，之后显示完成正文。请求未返回时只显示“正在准备生成笔记” | 百分比/已完成步数单调，阶段不退回旧响应；不冒认同步 | 行为分项 ✓；最后两处说明文案尚待截图复验 | `out/progress/results.json` progress.trace；最终成功即100%另有纯逻辑测试 |
| 手机控件随scale缩到6px | 原表约6px | 375×812 coarse，连续10次缩小后仍 **100%**；77个节点按钮最小 **44×44px**，opacity均可见 | 缩放后实际热区≥44px且文字可读 | 分项 ✓ | `out/mobile-clean/results.json`；`mobile.png` |
| 画布吞掉73%纵向滑动 | 外层62vh画布造成容器滚动 | 带无AI提示的375×812：画布 top **604.6875**、bottom **790**、高 **185.3125px**；页面高812，横溢出0 | 画布填满剩余视口，无外层滚动需求 | 分项 ✓ | 同上 mobile.values |

**改了什么**：

- `scripts/ux-harness/probes/seed_mindmap.py`（开工先重写）、`scripts/ux-harness/seed.py`：补回仅能写入/tmp隔离目录的导图种子；30/206节点与600句长转录任务、720秒合成灰色视频。最终id为 `seedmmrich` / `seedmmbig` / `seedmmempty`，每个任务独立媒体副本。种子加载前校验storage.DATA_DIR，拒绝已导入真实storage的进程。
- `videotranscriber/services/content.py`：把上游delta边读边交给问答回调；只解析answer字符串的完整前缀，处理跨包Unicode与转义，不显示原始JSON。缺少结束标记、最终JSON残缺时回落转录检索，不保存半截原文。已先读 `_api_request` except 与 `_question_fallback_reason` docstring，并同步补齐这两处对新错误raise点的引用；401/429原文案不变。
- `videotranscriber/api/routes/content.py`：在原questions接口通过Accept协商SSE，保留原JSON路径；delta / done / error事件、有界队列与客户端取消标记，完整结果通过原有revision/owner/thread校验后再原子落库。配置校验仍在流开始之前，保留ValueError→400契约。
- `frontend/src/chat/stream.ts`、`request.ts`、`AskPanel.tsx`、`MessageList.tsx`：消费真实增量、任意UTF-8/帧边界、结束即释放reader；同一个响应回退JSON，不再发第二次POST。临时气泡只显示部分正文，done后接入原有缓存提交；断流/409/取消清除临时回答并保留问题。
- `frontend/src/mindmap/mindmapLayout.ts`、`MindmapPanel.tsx`、`MindmapCard.tsx`、`useMindmap.ts`、`mindmap.module.css`、`detail/DetailPage.tsx`：初始85%与根/第一层边界；整卡seek且排除按钮/编辑/拖动；保存成功版本触发1500ms提示；触屏缩放最低100%以保持44px控件与文字；按激活面板的可见剩余空间定高，隐藏面板不参与测量。
- `frontend/src/notes/notesState.ts`、`useSummary.ts`、`NotesPanel.tsx`：同job保留最大进度/完成步数，新job重置，旧轮询阶段不倒灌；等待POST响应时用requesting状态，不假装同步生成。最后又将说明改为“共Y步，包含分段分析和最终综合”和“已完成X/Y步”，因为Y本来就包含最终综合；这两处文案已过类型/笔记契约检查，Chrome阻塞后未补截图。
- 对应测试：`frontend/tests/question-stream.test.ts`（新增）、`mindmap-layout.test.ts`、`notes-state.test.ts`、`tests/test_content_api_contract.py`、`test_summary_exports.py`。另收窄 `test_detail_mindmap_contract.py` 对所有opacity:0的一刀切禁令（合法的保存提示需要淡出），删除 `test_workbench_dialogs_contract.py` 只检查git diff中不得有任何api改动的过宽测试（本轮合法修改既有SSE路由）；没有换成新变量名的源码字符串测试。
- `scripts/ux-harness/mock_ai.py`、`probes/a2-workspace.mjs`（新增）、`probes/a1-workspace.mjs`：真实增量与JSON/401/429/断流mock，A2六组探针及cardSeek/savedFeedback两个独立复验入口；A1探针只同步准备状态文案。浏览器驱动硬性要求CDP_PORT=9222，正常退出释放自有context并核查其ID已不在Chrome中。`HANDOVER.md`只追加本节。

**新增/改动的测试与突变**：

- 前端：逐字节UTF-8/CRLF帧累计中文与emoji；缺done断流502、error保留409；同一次POST的JSON回退/Accept/AbortSignal；done后立即cancel并release reader；同job百分比/步数/阶段保持、新job重新开始、success=100；85%根居中与触屏缩放下限/焦点稳定。
- 后端：answer前缀安全解码、忽略非answer结构；上游数据在DONE前实时发出、截断流拒绝；残缺JSON最终替换成转录检索；真实HTTP的SSE顺序与完整消息保存；生成中修改真实segments导致SSE error409、对话不落库。
- 上述纯逻辑/HTTP契约共 **25个突变全部变红并已恢复**：增量为空、错误UTF-8、丢完整结果、吞EOF/409、破坏JSON兼容/Accept/Signal/reader释放、五种进度退化、可读/触屏下限、前缀解码/错误泄漏、上游delta与EOF、残缺JSON、错误SSE头/空delta/错存回答/绕过revision。见 `out/mutations/results.json` 与对应日志。
- 浏览器反向验证：不传增量回调、取消触屏缩放下限、恢复62vh画布，**3项有效变红并恢复**。另两项“卡片不seek”“无保存提示”虽然进程失败，但失败发生在不相关探针步骤，**不计为有效突变**；已在 `out/browser-mutations/results.json` 标 `valid_mutation_evidence:false`，需用新增cardSeek/savedFeedback分组重测。不要引用 `out/browser-mutation-run.log` 的初始True汇总作为5/5结论。

**自查四件套**：类型检查两份tsconfig均0错误；pytest **954 passed**（4条既有弃用警告）；前端Node **359/359**；扩展Node **21/21**。日志 `out/tsc-verified.log`、`out/pytest-verified.log`、`out/frontend-verified.log`、`out/extension-verified.log`。最后两处进度说明文案修改后，再检查类型与相关笔记契约 **27 passed**：`out/tsc-last.log`、`out/notes-last.log`。探针node --check、种子/mock/seed的Python AST、git diff --check通过。没有运行Vite build。

**测量边界、失效证据与排障**：

- 全部驱动命令显式CDP_PORT=9222；正常结束各分项console为空，自有context确实释放。共享Chrome还有其他上下文，总页面数受外部活动影响，故以自有context ID回收核查为准，不能仅凭总数变化判断泄漏。
- 所有AI配置来自合成账号设置UI，`http://lvh.me:8812/{ok|json|e401|e429|drop|d200}/v1`，链路8815→8814→8812，未改SSRF规则、未读取真实AI凭据。唯一故障注入是后台job的第2/3次轮询响应，底层POST/实际分段生成仍是真的；目的就是验证乱序/回退显示。
- 取消验证了UI退出等待和草稿保留，服务端在观察到取消后阻止后续写入；不承诺上游阻塞读取立即终止，也不承诺撤销已经提交的写入。
- 最初媒体共享路径导致重复seed误删，已改独立副本；后又定位到生产孤儿清理把带连字符的seed任务id截成seed，故最终改为无连字符id。没有修改生产清理实现。最终用真实sweep函数清理人工老化20分钟的3个媒体文件，全部仍存在：`out/seed-cleanup-check.json`；早期媒体404不计产品seek失败。
- 早期“反向放大热区”虽接近44px但文字随14%缩小，截图判不合格，已弃用；最终是100%触屏下限，`out/mobile-clean/mobile.png`才是有效图。隐藏AI栏的0高/0宽不计有效移动端测量；先真实切到AI栏再量。
- 最后整轮发现CDP工具scrollIntoView后立即取坐标，遇smooth scroll/布局变化会漏点发送或错点保存。新探针先等坐标连续稳定，回退用例核查每次确有一次POST；旧失败没有为它误改业务代码。
- 最后Chrome9222 HTTP连续3/5/10秒超时，已有CDP调用悬挂；监听主进程PID69012，CPU约103%，sample保留 `out/chrome-sample.txt`。释放修饰键及对该PID发送Esc未恢复。**未把未经证实的原因归为context泄漏或产品导图问题**；未重启共享Chrome、未关闭未知页面，已请求允许重启专用9222以继续。

**没做到的 / 接续顺序**：

1. 恢复9222后，先复跑新种子与完整A2六组，要求所有组pass、console空、自有context释放。当前最后一轮卡在共享Chrome，不能作为最终验收。
2. 用cardSeek、savedFeedback各做一次正常基线，再分别把整卡onSelect的jump改false、setSaved(true)改false做反向验证，要求对应数值失败；恢复后重跑相关组。其他25个单元/HTTP突变与3个浏览器突变已有有效结果，不必无故重跑全套。
3. 补最后“共Y步含综合 / 已完成X/Y步”的浏览器截图。最终确认后只更新本A2小节的待验状态；不要覆盖D/W/A1历史。§3.4的七项视觉取舍未动。

**环境与复跑**：临时数据、720秒合成视频、日志与运行脚本均在 `/tmp/vt-a2-0908`；Web与worker历次后端修改均分别重启，最终运行副本与工作区后端一致。当前收尾进程状态见本节末尾。8765从未请求、重启或改动；没有真实转录执行/生产验收声明。

启动 `/tmp/vt-a2-0908/serve.sh`、`dev.mjs` 和仓库mock8812；worker在临时repo内以临时DATA_DIR执行 `-m videotranscriber.jobs.transcription_worker`。不要运行会构建的sync.sh。后端如果再改，分别同步并重启Web与worker，然后：

```bash
/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python scripts/ux-harness/probes/seed_mindmap.py --harness /tmp/vt-a2-0908
CDP_PORT=9222 UX_OUT=/tmp/vt-a2-0908/out/review node scripts/ux-harness/probes/a2-workspace.mjs
CDP_PORT=9222 UX_OUT=/tmp/vt-a2-0908/out/review-targeted node scripts/ux-harness/probes/a2-workspace.mjs cardSeek savedFeedback
```

收尾：已停止本轮mock8812（18537）、Web8814（21726）、dev8815（17578）、worker（21731）和挂起探针（21743）。Chrome主进程69012保留；最后挂起探针因CDP不可用无法确认其context已释放，不能声称最后一轮页面数恢复。恢复/重启专用Chrome后再继续复验。此前正常退出的探针回收记录仍有效。

### A2 收尾 · 2026-09-12（§8.5 三项完成）

**结论**：本轮派发 **3/3 完成**：恢复代码后的整轮浏览器 **9/9 组通过**，两项指定浏览器突变 **2/2 有效变红并恢复**，新增断连验收的“不落库 / 立即再问”两项均通过。A2 原有七项目标全部完成复验，可以交给 Claude 做最终构建与提交。本轮仅继续修改 **2 个文件**：`scripts/ux-harness/probes/a2-workspace.mjs` 与本交接记录；产品代码、SSE两端实现、`cdp.mjs` 都没有返工。前四轮记录逐字保留。

证据根目录 `/tmp/vt-a2-0912/`。**本轮最终整轮证据是 `out/verified/results.json`**，九组为 stream / compatibility / cancel / disconnect / cardSeek / savedFeedback / map / progress / mobile；兼容组包含JSON、401、429、上游断流四个场景，map组包含两种规模、点击/拖动/按钮与保存反馈。每组均pass:true，console为空，页面数 **4→4**，自有context已释放。之后仅为补运行中说明截图扩充探针截图条件，受影响progress组再次通过，见 `out/progress-final/results.json`。

| 项 | 原值 / 上轮遗留 | 本轮最终实测 | 目标 | 达标 | 证据（相对证据根目录） |
|---|---|---|---|---|---|
| 问答SSE与JSON兼容 | 完整整轮复验待补 | 首段 **626ms**、完整 **2100ms**、POST **1**；多段递增正文；上游JSON、401、429、断流各场景通过 | 逐步显示、完整结果提交、兼容回退 | ✓ | `out/verified/results.json` stream / compatibility；`stream.png`、`compatibility.png` |
| 取消等待 | 上轮已有分项证据，整轮待补 | 等到增量出现再取消，退出等待并恢复原问题；迟到响应未覆盖草稿 | 取消后草稿保留 | ✓ | 同上 cancel |
| 默认缩放与可读性 | 原表50% / 7px | 30 / 206节点均 **85%**；字号14px，呈现11.9px；横向页面溢出0 | ≥85%，首屏取根与第一层 | ✓ | 同上 map.sizes；`seedmmrich.png`、`seedmmbig.png` |
| 整卡seek及排除区域 | 整卡不seek；对应突变尚未有效完成 | **50→0.297508s**；拖动后仍50s；折叠按钮后仍50s | 整卡跳转，拖动/按钮不误跳 | ✓ | 同上 map / cardSeek；突变证据见下表 |
| 保存完成反馈 | 上轮对应突变无效 | 保存提示出现，等待 **1650ms** 后移除；独立savedFeedback与整合map两组均通过 | “已保存”1500ms淡出 | ✓ | 同上 savedFeedback / map；`saved.png` |
| 后台进度与步数说明 | 原表219→11px；最后两处文案截图待补 | 真正202生成，15次活动job查询；故意注入65%/2步→2%/0步旧响应，显示不倒退。采样 **2→77% / 10.328125→398.078125px** 后显示完成正文。“共5步，包含分段分析和最终综合”“已完成4/5步”已实拍 | 进度/已完成步数不退；不冒认同步；文案一致 | ✓ | 同上 progress.trace；`out/progress-final/progress-active.png` |
| 触屏控件 | 原表随缩放缩到约6px | 375×812，连续10次缩小后 **100%**；77个节点按钮最小 **44×44px**、均非透明 | 实际控件≥44px且字可读 | ✓ | `out/verified/results.json` mobile；`mobile.png` |
| 画布剩余视口 | 原表画布吞掉73%纵向滑动 | 画布top **519.1875px**、bottom **794px**、高 **274.8125px**；页面高812、横向溢出0 | 无外层滚动需求 | ✓ | 同上 mobile |
| §8.5新增：断连不落库 | 未覆盖 | 流式正文已经出现时取消；随后服务端消息数 **10→12**，只增加下一问的一问一答。被取消问题计数 **0**，下一问题计数 **1**；另直接读隔离数据库核对一致 | 断开的回合不保存 | ✓ | 同上 disconnect；`out/disconnect-db.json` |
| §8.5新增：紧接着再问与线程回收 | 未覆盖生产者占用 | 下一问首段 **603ms**、完成 **2029ms**。取消回合生产者共运行 **717.410ms** 即退出，比下一问生产者启动早 **251.822ms**；下一问生产者运行1732.400ms。观测到的 **10次生产者启动 / 10次结束，最终活动数0** | 下一问正常完成，生产者不残留占用线程 | ✓ | 同上 disconnect；`out/producers.jsonl`、`out/producer-summary.json`；`disconnect.png` |

计时包含探针稳定定位点击的等待，并非精确的服务器首字节时延；线程时间来自隔离Web内实际执行函数的开始/结束，不是靠UI消失推断线程已退出。断连这组在正常持续输出的真实HTTP mock上验证，不据此声称任意上游永久静默时也能即时中断阻塞读取。

**两项指定浏览器突变**：

| 行为 | 正常基线 | 临时破坏 | 精确失败证据 | 恢复后 |
|---|---|---|---|---|
| 整卡seek | cardSeek读到0.293755s | 只把卡片click的 `onSelect(node, true)` 改为false | **seek=50、pass=false**，不是后续保存/导航报错 | 完整整轮cardSeek与map均通过 |
| 保存提示 | seen=true、cleared=true | 只把 `setSaved(true)` 改为false | **seen=false、cleared=true、pass=false**，不是无关步骤异常 | 完整整轮savedFeedback与map均通过 |

两项均进程非零、console空、页面4→4、自有context回收成功；逐字恢复原文件后才进行最终整轮。结果为 `out/mutations/results.json`，分项日志在 `out/mutations/card-seek/` 与 `saved-feedback/`。正常基线在 `out/targeted/results.json` 的前两组；其中第三组当时受代理解析问题影响失败，不作为断连达标证据。断连有效预验为 `out/disconnect-valid/results.json`，最终以完整整轮为准。

**改了什么 / 新增与改动的测试**：

- `probes/a2-workspace.mjs`：新增disconnect组，使用真实UI发问、看到部分回答后取消、立即发下一问，再通过服务端对话API核对两轮的持久化结果；失败判据包含无增量、迟迟不完成、取消问题被保存、新问缺失或多存消息。最终退出还强制检查页面数前后一致。保存设置后改为等待通知自然消失，避免“判断通知还在→等待点击坐标稳定→通知已自动消失”的探针竞争；后台运行中截图不再限定必须恰为65%，因为重新生成可能复用分段缓存直接到77%。
- `HANDOVER.md`：只追加本节。两项暂时性产品突变均恢复，未新增产品逻辑测试或重跑已经由Claude确认的套件。新增断连验收是浏览器行为与独立数据库、线程寿命观测的交叉验证。
- 临时 `/tmp/vt-a2-0912/trace_web.py`：观测 `asyncio.to_thread` 中实际函数执行的start/end，不改线程池容量、不改超时、不替换SSE数据，不在仓库产品代码中插监控接口。日志只含序号、时间、活动数。

**自查四件套**：沿用本轮开始前Claude已复跑确认的 **tsc 0错 / pytest954 / 前端359 / 扩展21**；本轮未改产品源码与这些单测，因此没有无新疑点地重复四套，不把它们写成本轮重跑成绩。当前修改过的mjs已通过 `node --check`，`git diff --check`通过；隔离服务两份content.py与工作区逐字一致。

**环境与测量边界**：

- 第0步：沙箱内连接9222失败，经获准的本机网络访问后返回 **Chrome/153.0.8010.36**。没有排查、修改或重启Chrome与 `cdp.mjs`。旧 `/tmp/vt-a2-0908` 已不存在，本轮在新目录重建隔离服务、合成账号和视频；不依赖已丢失的旧证据。
- 当前系统把 `lvh.me` 解析为 **198.18.0.199**，系统代理也接管了该请求。只在临时Web进程中将指定 `lvh.me` 解析到127.0.0.1，并为lvh.me / localhost / 127.0.0.1设置NO_PROXY；未改系统代理、hosts或生产SSRF实现。浏览器AI设置仍填 `http://lvh.me:8812/.../v1`，mock收到真实HTTP请求。修改这一临时启动环境时，Web与独立worker分别重启。
- 初次完整探针的通知点击竞争和前两次未打通mock的断连失败日志保留，但均不计为产品失败或最终通过。最终整轮没有这些问题。
- 进度65%→2%的故障只作用于两次浏览器GET job响应，底层POST、后台分析与最终正文仍走真实隔离链路。补拍时重用分析缓存，进度到77%后也未被旧响应拉回；证据 `out/progress-final/results.json`。
- 仅验证开发源码预览和合成数据。未运行Vite build，未提交，未接触8765；构建与提交仍交给Claude。所有浏览器驱动命令都显式CDP_PORT=9222。

**没做到的**：§8.5没有剩余验收项；§3.4的视觉取舍仍不在本轮范围。临时进程最终清理状态见下文。

**复跑**：保留 `/tmp/vt-a2-0912/serve.sh`、`trace_web.py`、`dev.mjs` 与数据/证据。启动该Web、8815 dev预览、仓库mock8812，以及以临时DATA_DIR运行的独立worker；不要运行sync.sh或任何build。然后：

```bash
/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python scripts/ux-harness/probes/seed_mindmap.py --harness /tmp/vt-a2-0912
CDP_PORT=9222 UX_OUT=/tmp/vt-a2-0912/out/review node scripts/ux-harness/probes/a2-workspace.mjs stream compatibility cancel disconnect cardSeek savedFeedback map progress mobile
```

收尾确认：8812 mock（66888）、8814 Web（67698）、8815 dev（66874）、独立worker（67703）均已停止，端口无监听、进程已退出。关闭前隔离health为true，Chrome页面数4。保留用户提供的9222 Chrome，所有自有context均已回收；8765未触碰。数据、复跑启动脚本与证据保留，单次突变驱动及报告拼接临时文件已清理。
