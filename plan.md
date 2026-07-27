<!-- EXECUTION PROTOCOL (每轮必读，这是你的执行指南)
1. file_read(plan.md)，找到第一个 [ ] 项
2. 该步标注了SOP → file_read 该SOP的🔑速查段
3. 执行该步骤 + Mini验证产出
4. file_patch 标记 [ ] → [✓]+简要结果，然后回到步骤1继续下一个[ ]
5. 所有步骤（包括验证步骤）标记完成后 → 终止检查：file_read(plan.md)确认0个[ ]残留
⚠ 禁止凭记忆执行 | 禁止跳过验证步骤 | 禁止未经终止检查就结束 | 禁止停下来输出纯文字汇报
💡 搬砖活（读大量代码/文件/网页/重复操作）优先委托subagent，保持主agent上下文干净
-->
# 私人视频转录与 AI 总结 Web App
需求：结合 videotranscriber.ai 与两张截图，从空目录实现可本地使用的视频/音频导入、转录、时间轴阅读与高质量总结工作台。 | 约束：不宣称未验证的营销能力；不得读取密钥文件；优先本地隐私；关键路径必须有真实状态、错误反馈与降级方案。

## 探索发现
- 工作目录初始为空；本机实测 Python 3.9.6、Git、Swift 可用，但 PATH 中无 Node/npm/npx，因此采用 Python Web 服务 + 原生 HTML/CSS/JavaScript，避免把 Node 安装作为前置条件。（来源：`exploration_findings.md` / `code_run`）
- 参考产品包含两个核心状态：首页导入/文件管理，以及视频详情双栏工作台；两张截图均为 2560×1242（1280×621 CSS 视口、DPR 2）。（来源：`sips`、Vision OCR、浏览器计算样式）
- 核心交互包括上传/链接/录制入口、任务状态、播放器与时间戳联动、转写/字幕/章节 Tabs、AI 笔记/问答/思维导图 Tabs、复制/编辑/导出/分享/总结反馈。（来源：`web_scan`、OCR）
- 视觉基线为白/浅灰 AI SaaS 工作台、固定窄侧栏、蓝色 `#2563EB` 主色、细边框、6–16px 圆角、Roboto Flex/Inter 风格；窄屏需收起侧栏并将双栏改为上下布局。（来源：DOM/计算样式/截图）
- 不确定点：目标站真实 API、账号/付费、导出菜单、移动端细节未做副作用验证；实现不复制其第三方身份、分析和客服脚本。
- 技术风险：本地转录依赖 ffmpeg 与 Whisper 模型，首次安装/下载可能耗时；URL 抽取受站点策略影响；高质量生成式总结需要用户自行配置兼容 API，未配置时必须提供可用的本地结构化摘要降级。

## 执行计划
1. [✓] 建立项目骨架、运行配置与持久化模型（FastAPI/Uvicorn 实际启动；`/api/health` 与首页 200；SQLite `tasks` 表和运行目录验证通过）
   SOP: (无)
   操作：创建 Python 服务入口、静态前端目录、`data/uploads/exports` 运行目录、SQLite schema、配置样例、README 与 `.gitignore`；所有路径限制在项目目录，令牌只允许从环境变量读取。
   Mini验证：启动最小服务，`GET /api/health` 返回版本、依赖能力与可写目录状态；SQLite 初始化成功。

2. [D] [x] 实现后端媒体任务管线与 API（委托 subagent）
   SOP: subagent.md
   依赖：1
   操作：实现上传与公开 URL 任务创建、类型/大小/URL 校验、任务队列和状态机；探测/接入 ffmpeg；优先使用本地 faster-whisper/兼容 Whisper 引擎生成带时间戳片段，缺依赖时返回明确可恢复错误而非伪造结果；实现任务列表、详情、删除和演示任务种子。
   安全：文件名净化、扩展名与 MIME 双检、URL 仅 http/https 且阻断 localhost/私网 SSRF、子进程参数化、异常不泄露系统路径。
   Mini验证：API 集成测试覆盖上传成功、非法类型、空/私网 URL、处理中→成功/失败状态、任务重启后持久化；用短样例媒体跑至少一次真实探测/转录或明确记录依赖门控。

3. [D] [x] 实现总结、章节、问答与导出能力（委托 subagent）
   SOP: subagent.md
   依赖：2
   操作：由转录片段生成章节与结构化 AI 笔记；支持用户通过环境变量配置 OpenAI-compatible API（模型/base URL 可配），不记录令牌；无 API 时使用确定性本地算法输出标题、要点、时间轴和关键词；实现基于当前转录的问答、Markdown 内容，以及 TXT/SRT/VTT/Markdown 导出。
   Mini验证：固定 transcript fixture 检查章节有时间范围、摘要非空且可追溯、SRT/VTT 时间格式合法、API 未配置/超时/错误均能降级并给出可理解状态。

4. [D] [✓] 精确实现首页/导入与文件管理界面（委托 subagent；首页静态三件套与真实 API 已统一，DOM/JS 契约零缺失、20 项 pytest 通过；真实 Chrome 1280×621 与窄屏 390/500px 无横向溢出，Tabs、URL 校验、任务刷新、键盘可达和未来详情入口契约通过；报告：`../implement_home_ui/implementation_report.md`）
   SOP: subagent.md
   依赖：1,2
   操作：按截图实现固定侧栏、H1/能力徽标、视频音频/链接/录制 Tabs、拖拽上传、URL 输入与“获取转录”、任务卡片/示例/所有文件；接入真实 API 与 pending/progress/error/success 状态、Toast 和空态；录制使用 MediaRecorder，浏览器不支持时明确提示。
   Mini验证：浏览器实测上传、URL 校验、Tab 键导航、任务状态刷新、进入详情；窄屏侧栏与内容无横向溢出。

5. [D] [✓] 精确实现详情双栏工作台（委托 subagent；详情页面/API/持久化/seek/Tabs/总结问答/四格式导出完成；unittest 9/9、专项 pytest 7/7；1280×621 与 CDP 390×844 Mini 通过；报告：`../implement_detail_ui/implementation_report.md`）
   SOP: subagent.md
   依赖：2,3,4
   操作：实现顶栏、16:9 播放器、转写/字幕/章节 Tabs、带时间戳片段、当前片段高亮与点击 seek、片段编辑/复制；右侧实现 AI 笔记/询问 AI/思维导图、总结模板、复制/导出/分享菜单与 Toast；支持桌面独立滚动和移动端上下布局。
   Mini验证：真实或种子媒体可播放；点击至少 3 个时间戳后 `currentTime` 对应；编辑持久化；Tabs 内容不串组；导出文件可下载且内容正确。

6. [D] [✓] 完成自动化测试、视觉对照与端到端修复（委托 subagent；pytest 21/21、unittest 9/9、AI 空配置定向测试 1/1；桌面/移动 E2E 与精确停机完成；报告：`../finalize_video_app/finalization_report.md`）
   SOP: subagent.md, vision_sop.md
   依赖：1,2,3,4,5
   操作：运行后端单元/集成测试与前端静态检查；启动服务后在 1280×621 桌面视口和窄屏视口逐页操作；截取首页与详情页，与两张参考图对照布局、间距、颜色、层级和溢出；修复阻断/高优先级问题。初始化 Git 并提交完整可运行版本。
   Mini验证：测试全绿；健康检查成功；首页→建任务→详情→时间戳→总结/问答→导出主链路闭环；记录截图与测试日志路径；`git status` 干净。

---

## 验证检查点
7. [✓] **[VERIFY] 启动独立验证 subagent**（独立实际验证完成：pytest 21/21、隔离 API/安全/导出/桌面与移动浏览器闭环、物理 PNG + Vision OCR 交叉复核、精确停机；报告：`result.md`，最终 `VERDICT: PASS`）
   SOP: verify_sop.md, plan_sop.md, subagent.md
   依赖：1,2,3,4,5,6
   操作：读 `plan_sop.md` 第四章 → 准备 `verify_context.json` → 启动从未参与实现的验证 subagent；对抗性检查安装与启动、API/安全边界、真实媒体主链路、总结降级、各导出格式、桌面/移动端视觉和键盘可访问性；读取 `result.md` 最后一行 `VERDICT`。FAIL/PARTIAL 时追加修复步骤并重新验证，PASS 后方可结束。
   ⚠ 不可跳过，不可在未启动 subagent 的情况下标记完成。

---

## 验收标准
- 新环境按 README 的命令可启动；首页、详情页和 `/api/health` 均可访问，刷新后任务仍在。
- 用户能上传受支持媒体或提交安全的公开 URL；状态变化真实可见，非法/失败输入有明确反馈，不展示伪造转录。
- 至少一个短样例媒体可完成“媒体→带时间戳转录→章节/总结→播放器 seek→TXT/SRT/VTT/Markdown 导出”闭环；若本机缺模型/ffmpeg，安装/配置诊断必须精确且演示任务仍可验 UI。
- 配置兼容 AI API 时可生成结构化总结与问答；无令牌或 API 故障时自动降级到本地摘要，且令牌不落库、不入日志、不进入 Git。
- 1280×621 下结构与参考图一致：窄侧栏、居中导入卡、详情近似等宽双栏、蓝色主操作、清晰 Tabs/时间戳；≤768px 时无横向溢出且核心操作可达。
- 后端测试覆盖核心成功/失败/安全分支；独立验证最终 `VERDICT: PASS`；终止检查 0 个 `[ ]` 残留。
