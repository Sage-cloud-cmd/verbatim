## 环境现状

### 输入、输出与规模
- 探索上下文：`/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/explore_video_transcriber/context.json`，共 15 行；其声明的工作目录为 `/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/plan_video_transcriber`。
- 工作目录存在，但探测时为**空目录（顶层 0 项）**；没有源码、`package.json`、锁文件、构建配置或 README。因此当前没有可直接继承的项目技术栈。
- 截图 1：`/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/desktop_uploads/collab/9cdbab49b815__image.png`，**2560×1242**，PNG、8-bit RGBA、非交错，**404,759 B（约 395.3 KiB）**。
- 截图 2：`/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/desktop_uploads/collab/1fb04a44a674__image.png`，**2560×1242**，PNG、8-bit RGBA、非交错，**993,276 B（约 970.0 KiB）**。
- 唯一允许写入的交付物：`/Applications/GenericAgent.app/Contents/Resources/runtime/app/temp/plan_video_transcriber/exploration_findings.md`。

### 本机可用开发环境（只读命令实测）
- `python3 --version` → **Python 3.9.6**。
- `git --version` → **git 2.50.1 (Apple Git-155)**。
- `swift --version` → **Apple Swift 6.3.2**，目标 `arm64-apple-macosx26.0`；本次已用 macOS Vision 原生 OCR 成功读取两张截图。
- `node`、`npm`、`npx` 均返回 `FileNotFoundError`，即当前 PATH 中**没有 Node.js 前端工具链**。
- Python 环境没有 Pillow（`ModuleNotFoundError: PIL`），但系统 `sips`、`file` 与 Swift/Vision 可完成图片元数据和 OCR 探测。

### 目标站技术栈证据
- 页面存在 `#__nuxt` 根节点及 `window.__NUXT__`，脚本和样式来自 `.../pages/public/_nuxt/...`，可明确判断为 **Nuxt/Vue SPA**。
- DOM 大量使用 `flex`、`grid`、`rounded-*`、`text-muted-*`、`dark:*`、响应式 `max-lg:* / md:* / xl:*` 等原子类，强烈指向 **Tailwind CSS 或其 Nuxt UI/Tairo 风格封装**。
- 图标类如 `iconify i-hugeicons:*`、`i-solar:*`，证明采用 **Iconify**；Tab/Popover 元素含 `data-reka-*`、`reka-tabs-*`，证明采用 **Reka UI（Vue 无样式组件）**一类交互基元。
- 在线页共检测到 **7 个外部脚本、11 个样式表**；包括 Nuxt 主 bundle、YouTube iframe API、Google Identity、Google Analytics 与 Crisp 客服脚本。
- 浏览器实测视口为 **1280×621、DPR 2**，正好对应两张 2560×1242 的物理像素截图。
- 计算样式证据：页面语言 `zh-CN`；正文栈为 **Roboto Flex, sans-serif**，主标题为 **Inter, sans-serif、36px、700**。页面同时提供 `dark:` 主题类。

## 关键发现

### 要实现的网站功能
1. **视频/音频导入与转录**
   - 首页主任务是“在线免费视频转文字工具”。支持三种入口：本地“视频、音频”上传、粘贴公开“链接”、浏览器“录制”。
   - 链接说明明确支持 YouTube、TikTok、Instagram、Google Drive、Dropbox 及 MP3/MP4 链接，并强调链接必须公开可访问。
   - 产品卖点在首屏集中展示：准确率 99.9%、200+ 语言、无限制时长、说话人识别、私密安全；按钮“获取转录”启动处理。
2. **资源管理**
   - 首页有“我的文件 / 示例 / 所有文件”区域，用于展示历史转录任务或示例卡片；侧栏另有“我的资源”。
   - 支持“新建视频”、登录和升级/价格入口。
3. **视频详情与文本联动**
   - 详情页顶部展示视频标题，并提供返回、分享、反馈、“翻译与配音”和“新建视频”。
   - 左侧上方是 16:9 视频封面/播放器；左侧下方切换“转写 / 字幕 / 章节”。转写按时间戳分段，时间戳和句子均表现为可点击，预期与播放进度跳转联动。
   - 转写全局操作含翻译、复制、导出和更多设置；单段 hover 操作含复制、编辑、翻译。列表独立滚动。
4. **AI 内容工作台**
   - 右侧切换“AI 笔记 / 询问 AI / 思维导图”。
   - “总结”是主要 CTA，旁边下拉箭头暗示可选总结模板/提示词；另有翻译、设置。
   - AI 笔记以 Markdown 富文本卡片输出，包含 H1/H2、段落、列表、加粗和表格，且独立滚动。
5. **辅助功能**
   - 站点还暴露“AI 视频转录工具”“AI 视频翻译器”“AI 工具”“YouTube 扩展程序”等产品入口，并带主题、语言/翻译、促销和客服能力。

### 页面结构

#### 截图 1：首页/导入页
- **固定左侧导航栏**：Logo/Video Transcriber → 新建视频 → 首页 → AI 视频转录工具 → AI 视频翻译器（New）→ AI 工具 → YouTube 扩展程序 → 我的资源 → 价格/50% Off → 底部登录。
- **主内容首屏**：居中的 H1、产品副标题、五项能力徽标。
- **导入模式 Tabs**：“视频、音频 / 链接 / 录制”；截图选中“链接”，中央是说明、粘贴链接输入框和“获取转录”按钮。
- **文件区**：底部“我的文件 / 示例”切换、任务卡片与“所有文件 >”。

#### 截图 2：视频详情/工作台
- **顶栏**：返回胶囊按钮、长标题（省略处理）、分享及一组右侧操作。
- **左列**：视频播放器 → 转写/字幕/章节 Tabs + 版本/操作工具条 → 带时间戳的逐段文本列表。
- **右列**：AI 笔记/询问 AI/思维导图 Tabs + 总结操作条 → Markdown 总结卡片。
- 桌面为近似 **左右等宽双栏**；DOM 响应式类表明窄屏会改为上下布局，并隐藏部分桌面区域/文字。

### 关键交互与状态
- 新建视频按钮进入新的导入任务；导入 Tabs 必须有明确选中态。
- 链接输入需校验空值、URL 格式、来源是否受支持及是否公开；“获取转录”应覆盖提交、处理中、失败、成功状态。
- 点击视频封面启动 YouTube/视频播放器；点击时间戳或转写文本跳转播放位置，播放时应高亮当前段并可选自动滚动。
- 转写、字幕、章节以及 AI 笔记、询问 AI、思维导图是两组互不混淆的 Tabs。
- 复制/编辑/翻译等逐段操作桌面端默认 hover 出现，移动端应常显或通过菜单访问。
- 复制、导出、翻译、分享、总结下拉、设置、更多菜单需要 Popover/Menu/Toast 反馈；导出可能涉及 TXT/SRT/VTT 等格式，但当前页面未展开菜单，格式尚未证实。
- AI 总结结果需要保留 Markdown 层级与表格排版，并支持长内容滚动。
- 左侧栏可折叠；在 `xl` 以下隐藏/移出画布。暗色模式由大量 `dark:` 样式支持。

### 视觉风格
- **整体**：AI SaaS 仪表盘风格，白/浅灰大背景、细灰边框、蓝色品牌主色，信息密度高但分区清楚；同时具备暗色主题。
- **布局**：固定窄侧栏 + 满高主内容；详情页大量使用 `h-screen`、独立滚动区和细分隔线，形成桌面生产力工作台。
- **形状**：按钮和标签多为 6–12px 圆角，重要容器/卡片约 16px 圆角；返回和反馈采用胶囊形；阴影克制，主要靠浅灰底、边框和留白建立层级。
- **颜色**：主操作和当前时间戳使用明亮蓝色（DOM 中可见 `#2563EB`、hover `#3C82F6`）；次级文本为 muted gray；总结按钮为蓝底白字；视频容器为黑色。
- **字体与排版**：正文 Roboto Flex，标题 Inter；主标题 36px/700。内容区常见 14–16px 字号、舒展行高，Markdown 用清晰标题层级、列表缩进和表格。
- **图标**：Hugeicons/Solar 的细线图标，尺寸通常约 20px；图标按钮依靠 hover 变色，整体轻量一致。

## 风险/不确定点

- **本地项目为空**：没有现有代码或依赖可复用；若后续要求实现前端，需要先选型并初始化项目。当前又缺少 Node/npm/npx，Nuxt/React/Vite 等常规前端构建无法直接运行，需先经用户许可安装工具链或采用现有 Python/静态方案。
- **目标范围可能有两种解释**：截图 1 是首页导入流，截图 2 是已完成转录后的详情工作台；完整复刻应至少包含这两个状态及路由/任务状态转换，而不是只做单一静态页。
- **在线标签状态存在 SPA 残留迹象**：地址仍为 `/cn`，但 DOM 扫描同时出现详情工作台内容；这可能是首页中保留的已打开任务、客户端状态恢复或扫描时页面状态变化，不能据此断言真实详情路由。
- **截图仅覆盖桌面视口**：响应式行为只能从 `max-lg/md/xl` 类推断，未实测手机和平板断点；移动端播放器、双栏折叠和侧栏导航细节不确定。
- **未执行有副作用的交互**：按只读限制，没有上传文件、提交 URL、触发转录/总结、登录、导出、翻译或付费。因此 API 契约、限额、等待时间、错误文案、导出格式、总结模板和身份验证流程均未证实。
- **品牌声明不等于验收指标**：99.9% 准确率、无限时长、200+ 语言、无需注册等是页面营销文字；实现时不应在没有后端能力证明的情况下当作真实功能保证。
- **第三方依赖风险**：视频播放依赖 YouTube iframe API，身份可能依赖 Google Identity，分析和客服使用 Google Analytics/Crisp；复刻时需考虑 CSP、隐私合规、Cookie 同意、网络失败和第三方脚本性能。
- **视觉测量有限**：字体和部分颜色有计算样式证据，但未逐元素导出完整设计 token；页面底层 `body` 计算为深色而截图应用层为白色，说明主题/应用容器覆盖关系复杂，应以可见应用容器而非 `body` 单点样式作为实现依据。
- **OCR 边界**：两图尺寸和格式由系统工具精确读取；截图文字则由 macOS Vision OCR 与在线 DOM 交叉验证，个别小图标、被截断长标题和促销文案可能存在识别误差。
