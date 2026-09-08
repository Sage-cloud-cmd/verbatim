# 交接：新版前端「交互流畅度」改进（交给 Codex 继续）

写于 2026-09-09。分支 `claude/videotranscriber-frontend-rebuild-d61e14`（git worktree，位于 `.claude/worktrees/videotranscriber-frontend-rebuild-d61e14`），未合并到 `main`。仓库规则见 `AGENTS.md`（Codex 会自动读取），本文只讲「做到哪了、还差什么、怎么验」。

## 0. 产品目标（用户原话）

> 不要一味跟原项目的前端页面做得一模一样。我在不断改进用户使用的流畅度，改进项目与人之间的交互体验，越流畅越好。你去挖掘与改善项目的页面交互体验。

判断标准写在 `scripts/ux-harness/UX-RUBRIC.md`：按下即反馈、乐观更新、等待可信、步数最少、无死胡同、状态记忆、焦点不丢、高频动作不做动画、手机同样顺。**所有改动都要在真实浏览器里量出前后数值**，不能只跑单元测试。

## 1. 已完成（都已提交）

| 提交 | 内容 |
|---|---|
| `d3d33a7` … `4d671e2` | 新版前端整体落地：工作台 `/`、详情页 `/tasks/{id}`（转录、AI 笔记、问答、思维导图）、登录 `/login`、后台 `/admin`、五个低频弹窗；新页面已接管正式路径，`/next/*` 为 302 兼容跳转；旧页面与原型已删除 |
| `4078c68` | **WIP 检查点**：交互流畅度审计后的四批改进（下表）。typecheck 通过；前端 node 343 / 扩展 21 全绿；pytest 938 通过、**2 条红**（见 §2） |

四批改进的状态：

| 批 | 范围 | 实现 | 契约断言 + 突变检查 | 浏览器前后对比 |
|---|---|---|---|---|
| S 外壳 | `components/Toast*`、`Dialog.module.css`、`design/global.css`、`tokens.css`、`frontend/*.html`、`videotranscriber/web/application.py`（gzip） | ✅ | ✅ 14/14 | ✅（gzip：首屏 568KB→184KB，Fast 3G 白屏 3984→2112ms） |
| L 登录/后台 | `auth/**`、`admin/**` | ✅ | ✅ 37/37 | ✅（报错时按钮位移 65px→0；第二次 429 改文案+60s；键盘批准后焦点落行内；停用/恢复启用 toast 带撤销；批准 11.8ms 乐观；`?next=/admin` 非站长 1 跳；操作记录可筛选） |
| D 详情页 | `detail/**`、`transcript/**`、`player/**`（新文件 `transcript/follow.ts`、`hitTest.ts`、`player/rate.ts`、`resume.ts`、`detail/swipe.ts`） | ✅ | ✅ 34/34 | **进行到一半被中断**（最后一次读数：正文点击命中率 41%→94%）。剩余清单见 §3.1 |
| W 工作台 | `workbench/**`、`api/tasks.ts`（新文件 `workbench/deleteQueue.ts`、`filterUrl.ts`、`mediaDuration.ts`） | ✅ | ✅ | **进行到一半被中断**（探针在写）。剩余清单见 §3.2；两条红测试由本批触发 |

## 2. 先修的两条红测试（都是「旧断言过时」，不是回归）

1. `tests/test_queue_experience.py::test_frontend_shows_wait_time_without_overflowing_the_status_column`
   断言 `TaskRow.tsx` 含字面量 `排在第 {task.queue_position} 位`；W 批把它改成了 JS 模板串 `` `排在第 ${task.queue_position} 位 · ` `` 并在无 ETA 时显示「预计时间待估算」（`TaskRow.tsx` L206–213）。**改断言**去匹配新写法，并补一条「无 ETA 时显示『预计时间待估算』」。
2. `tests/test_workbench_next_contract.py::test_focus_lands_somewhere_useful_after_a_destructive_action`
   断言 `focusAfterDelete` 函数体含 `[data-row-menu]`；新实现按行 `[data-task-id]` 定位邻居再聚焦 `[data-row-menu="…"]`（`WorkbenchPage.tsx` L296–315，注释解释了为什么按行不按按钮）。**改断言**为匹配 `[data-row-menu`（不带右括号）或 `data-task-id` 的两步逻辑，并做突变检查。

修完跑：`/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python -m pytest -q`（venv 在主仓库，不在 worktree 里）。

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

脚本里写死了旧的临时目录路径，先替换：

```bash
NEW=/tmp/vt-harness && mkdir -p "$NEW" && cp -R scripts/ux-harness/. "$NEW"/ && \
grep -rl 'claude-501' "$NEW" | xargs sed -i '' "s#/private/tmp/claude-501/[^\"' ]*scratchpad/harness#$NEW#g"
```

然后读 `$NEW/README.md`：`sync.sh`（rsync worktree → `$NEW/repo/` 并在副本里构建，**原 worktree 不被触碰**）→ `restart.sh`（uvicorn 127.0.0.1:8814，数据目录 `$NEW/data/`，不是真实 `data/`）→ `seed.py`（站长 `owner@example.test`、会员若干含待审核/停用/拒绝/须改密、任务、邀请码，密码 `probe-pass-12345`）→ `cdp.mjs`（无依赖 CDP 封装：`Chrome.launch/goto/js/click/type/key/shot/emulate_media/touch/console_errors/requests/login/findByText/clickText/close`；Node 22+）。`probes/` 是五条旅程审计与各批验证用过的探针，改端口即可复用。已知限制：无转录 worker（`processing/success` 由 seed 写库模拟）；后端拒绝内网 AI 地址（用 `lvh.me` 绕）；服务启动会先跑一次过期清理。**做完必须 kill 自己起的 Chrome 与 8814/8812；用户自己的服务在 8765，绝对不动。**

## 6. 纪律（AGENTS.md 之外的本项目约定）

- 不读 `.env*`，不打印密钥/Cookie/令牌；不对真实 `data/` 跑任何东西。
- 不改 `frontend/src/design/tokens.css` 的颜色体系（新粗野主义：奶油画布、2px 墨描边、零模糊硬阴影、饱和色只给主操作/选中态/状态角标；`--text-on-accent` 只能落在饱和填充上）。
- 不用 `@container`；字号只用 `--fs-*`；hover 不能是唯一显形手段；`prefers-reduced-motion` 归零；不装新依赖；不新建规划/说明文档。
- 不 `git stash`；worktree 里可能有别人的改动，改前 `git status`。
- 手机上横向滑动的 tab 条用户明确否决过——折行。

## 7. 2026-09-08 停止时的状态（Codex 接手后的第一轮）

执行方式：Claude 只做拆解、环境准备与验收，实现全部交给 Codex CLI 的 `gpt-6-astra`（用户在 Codex CLI 里选定，推理档 medium）。并行方式是同时起多个 `codex exec`，各自的文件范围互不重叠。

**已完成并提交**

| 提交 | 内容 |
|---|---|
| `17f6d14` | 第 2 节的两条过时断言，六次突变检查，pytest 940 通过 |
| `44ef70a` | `scripts/ux-harness/seed.py` 缺 `seed_mindmap.py` 时降级为提示（该模块在抢救时丢失，需要验证思维导图时得重写） |
| `33498a8` | `cdp.mjs` 增加附着模式（见下） |
| `f47d88c` | 四个页面外壳补 `robots`、删三个零引用的失败态令牌、四份文档清理失效引用 |
| `9aa859a` | 问答加载点在 reduced-motion 下保持转动 |

**关键环境结论：Codex 沙箱里跑不了 Chrome**

`headless Chrome` 在 Codex 的 workspace-write 沙箱里启动后立即 SIGABRT，`--no-sandbox`、全新 profile、补兼容参数都无效，stdout/stderr 为空。所以浏览器必须由沙箱外提供：

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
  --user-data-dir=/tmp/vt-shared-chrome-9222 --no-first-run --disable-gpu &
```

然后所有驱动浏览器的命令都带 `CDP_PORT=9222`，`cdp.mjs` 会自动改走附着模式，现成探针一行都不用改。附着模式下 `close()` 只断连，不杀外部浏览器。

**踩过的两个坑，重开时注意**

1. 铺 harness 副本时必须用当前的 `scripts/ux-harness/cdp.mjs`。W 批那次副本是在附着模式合入之前铺的，`CDP_PORT` 被忽略，agent 在冒烟就卡死。
2. 任务书里要把 `CDP_PORT=...` 写进每一条示例命令。D 批那次 agent 直接跑了不带环境变量的 `node smoke_check.mjs`，同样卡在启动 Chrome。

**未完成**

- **D 批（第 3.1 节）**：agent 没能进入浏览器，整张表一项未测。但它确实改了代码又在报告里写「改动 0」，这份改动**没有编译通过**（`TranscriptPanel.tsx` 的加载分支引用了只在 `LoadedTranscript` 内部定义的 `changeView`，tsc 报 TS2304）。改动仍在工作区未提交，同时备份在 `/tmp/vt-d-partial-20260908.patch` 与 `/tmp/vt-d-partial-新增测试文件.py`。要么补完（思路是把 `changeView` 提到两个分支都能用的位置），要么 `git checkout --` 丢弃。
- **W 批（第 3.2 节）**：因为上面第 1 个坑，一项未测，代码零改动。
- **A 批（第 3.3 节）**：未开始。它要动 `detail/DetailPage.tsx`，与 D 批冲突，必须等 D 落地再发。
- 第 3.4 节的视觉取舍仍等用户拍板；第 3.5 节只剩已并入 A 批的「追问这一点」等条目。

**收工时的进程状态**：Codex 全部停止，两台共享 Chrome（9222/9223）与两套隔离服务（8814/8824）都已 kill，用户自己的 8765 全程未碰。
