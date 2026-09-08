# VideoTranscriber 页面设计规范与 Agent 执行指南

> **参考基准**：[AIHOT](https://aihot.virxact.com/)（AI 行业动态聚合与精选终端）  
> **视觉母版**：`workbench-home-dark-v2.html`（已删除）（冷中性深色、高密度桌面级专业工具终端）  
> **文档定位**：VideoTranscriber 产品的唯一权威视觉与交互设计系统（Design System）。指导 UI 开发、前端重构、Agent 自主生成与多端界面统一。  
> **最新基准版本**：2026-08-29 深度实测与工程级对齐

---

## 目录

1. [设计哲学与核心心智模型](#1-设计哲学与核心心智模型)
2. [AIHOT 风格基因深度解构与融合规则](#2-aihot-风格基因深度解构与融合规则)
3. [完整色彩系统与令牌（Design Tokens）](#3-完整色彩系统与令牌design-tokens)
4. [排版与文字阶梯（Typography System）](#4-排版与文字阶梯typography-system)
5. [间距、容器、圆角与表面层级（Elevation & Geometry）](#5-间距容器圆角与表面层级elevation--geometry)
6. [图标、状态指示与数据可视化元素（Visual Elements & Badges）](#6-图标状态指示与数据可视化元素visual-elements--badges)
7. [核心组件库设计规范（Component Specifications）](#7-核心组件库设计规范component-specifications)
8. [页面布局与工作面设计规范（Layout & Workspaces）](#8-页面布局与工作面设计规范layout--workspaces)
   - 8.1 [工作台主页（Workbench / Home）](#81-工作台主页workbench--home)
   - 8.2 [转录与学习详情页（Transcript & Learning Detail）](#82-转录与学习详情页transcript--learning-detail)
   - 8.3 [音视频库 / 任务聚合页（Media Library & Daily Stream）](#83-音视频库--任务聚合页media-library--daily-stream)
   - 8.4 [导入 / 上传工作流（Import & Extraction Hub）](#84-导入--上传工作流import--extraction-hub)
   - 8.5 [认证、设置与偏好页（Auth & Settings）](#85-认证设置与偏好页auth--settings)
9. [多端响应式与自适应架构（Responsive Architecture）](#9-多端响应式与自适应架构responsive-architecture)
10. [微交互、动效与状态反馈（Micro-interactions & Motion）](#10-微交互动效与状态反馈micro-interactions--motion)
11. [设计禁令与负向约束（Design Guardrails & Anti-Patterns）](#11-设计禁令与负向约束design-guardrails--anti-patterns)
12. [Agent 执行指令与代码实现映射（Agent Execution Protocol）](#12-agent-执行指令与代码实现映射agent-execution-protocol)

---

## 1. 设计哲学与核心心智模型

VideoTranscriber 是一款面向高阶知识工作者、研究员与内容创作者的**音视频智能转录与深度认知加工工作台**。

### 1.1 核心设计心智：从“音视频播放器”到“编辑部式学习终端”
- **第一手证据（Ground Truth）**：逐字稿是核心信息载体，用户通过文本快速扫描、搜索、定位时间锚点。视频播放器是**按需查证工具**，而非占据屏幕 70% 的主舞台。
- **第二脑学习画布（Cognitive Canvas）**：AI 提炼的概要、要点卡片、结构化大纲、衍生问答与思维导图拥有充足的横向阅读宽度与排版舒适度。
- **低认知负荷的工具密度（Pro-density without Clutter）**：摒弃消费级产品的浮夸渐变、大面积重投影与无意义空白；采用冷中性同色相多阶表面、精细半透明边框（Subtle Border）与 1px 分割线，让信息自身构建层级。

---

## 2. AIHOT 风格基因深度解构与融合规则

通过对 `https://aihot.virxact.com/` 的系统级拆解，提炼出其卓越质感背后的 6 大核心机制，并深度融合到 VideoTranscriber 场景中：

| AIHOT 核心机制 | 原站设计事实与工程实现 | VideoTranscriber 融合重构落地 |
| :--- | :--- | :--- |
| **三阶背景冷灰体系** | `--bg-0: #10151c`, `--bg-1: #171d26`, `--bg-2: #1b2230`，利用微量冷色（Hue 250°）降低视觉疲劳 | 主工作区基底采用 `--bg-0`，侧栏及卡片面板采用 `--bg-1`，弹窗/浮层/悬浮态采用 `--bg-2`，形成克制沉浸的暗色空间 |
| **极细半透明多层边框** | `--border: rgba(255,255,255,0.08)`, `--border-strong: rgba(255,255,255,0.12)`, 几乎无阴影 | 舍弃大阴影，全面使用 1px 极细微透明边框界定工作区与模块，保持极高信息密度的利落感 |
| **四色功能语义标签群** | 严谨分配：`Cyan`（技术/模型）、`Amber`（观点/重要度）、`Rose`（热点/警示/高优）、`Emerald`（成功/教程/已完成） | 贯穿转录全生命周期：`Cyan`（Whisper/LLM 处理中）、`Amber`（待校对/关键论点）、`Rose`（高光片段/热度指数）、`Emerald`（转录完成/已精校） |
| **紧凑双模式侧边栏** | 宽度 `180px`（折叠或移动端自适应），包含极简 Brand Logo、高对比 Active 状态胶囊、底部折叠/设置 | VideoTranscriber 统一采用 `180px - 220px` 侧栏，一级导航配合微弱高亮背景与左侧指示条，底部放置账户与存储配额 |
| **时间轴 / 摘要连续阅读流** | 时间点、圆点连线、多级段落（Title + Body + Reason Clamp + Tag Chips）同层整合 | 转录时间轴与章节视图采用此结构：左侧等宽时间戳，居中细线连接点，右侧为带发言人徽标的结构化逐字稿 |
| **极简高对比度顶栏 (Topbar)** | `sticky top-0`，背景模糊（`backdrop-filter: blur(12px)`），内置紧凑 Segmented Tabs、过滤 Chip 与搜索框 | 详情页与主页顶栏均整合紧凑面包屑、媒体快捷控制栏、转录状态指示与导出/分享主操作 |

---

## 3. 完整色彩系统与令牌（Design Tokens）

全面采用 OKLCH 色彩空间与 CSS 自定义属性体系，确保暗色（Dark）为主基准，同时无缝兼容浅色（Light）模式。

### 3.1 核心主色与中性表面（Neutral Surfaces）

```css
:root, [data-theme="dark"] {
  /* 基础背景层级（同色相不同明度） */
  --bg-0: #10151c;               /* oklch(17% 0.006 250) - 页面最底层画板 */
  --bg-1: #171d26;               /* oklch(21% 0.007 250) - 侧栏、工作面板、内容卡片 */
  --bg-2: #1b2230;               /* oklch(25% 0.009 250) - 浮层、Hover 态、输入框背景 */
  --bg-elevated: #222a3b;        /* 下拉菜单、模态框、Tooltip */

  /* 半透明表面覆盖层 */
  --surface-0: rgba(255, 255, 255, 0.03);
  --surface-1: rgba(255, 255, 255, 0.05);
  --surface-2: rgba(255, 255, 255, 0.08);
  --surface-card: #171d26;
  --surface-card-hover: #1b2230;

  /* 文字墨色（高对比度可读性） */
  --text-0: #e8ebf2;             /* oklch(96% 0.002 250) - 主标题、关键正文 */
  --text-1: #98a2b3;             /* oklch(72% 0.008 250) - 二级说明、正文内容、标签 */
  --text-2: #7b869a;             /* oklch(58% 0.010 250) - 时间戳、元数据、辅助提示 */
  --text-muted: #535d6e;         /* 占位符、禁用文字 */

  /* 边界与分割线（Subtle Wireframes） */
  --border: rgba(255, 255, 255, 0.08);          /* 常规容器边框、行分割线 */
  --border-strong: rgba(255, 255, 255, 0.14);   /* 输入框聚焦前、卡片边框 */
  --border-focus: #4fa3b3;                      /* 聚焦状态青色高亮 */
  --border-emphasis: rgba(255, 255, 255, 0.24);/* 激活 Tab、选中项 */

  /* 品牌主动作与强调色（珊瑚色 Primary + 青色 Secondary） */
  --accent-primary: #f26549;     /* oklch(65% 0.17 35) - 关键提交、开始转录、主 CTA */
  --accent-primary-hover: #fa7b62;
  --accent-primary-weak: rgba(242, 101, 73, 0.12);
  
  --theme-accent: #4fa3b3;       /* oklch(68% 0.09 210) - 交互链接、AI 分析、播放高亮 */
  --theme-accent-fg: #6cb8c6;
  --theme-accent-weak: rgba(79, 163, 179, 0.12);

  /* 功能语义色彩矩阵 */
  --accent-cyan: #4fa3b3;
  --accent-cyan-fg: #6cb8c6;
  --accent-cyan-bg: rgba(79, 163, 179, 0.12);
  
  --accent-amber: #d3b26a;
  --accent-amber-fg: #e2c582;
  --accent-amber-bg: rgba(211, 178, 106, 0.12);
  
  --accent-rose: #d86a52;
  --accent-rose-fg: #e8826d;
  --accent-rose-bg: rgba(216, 106, 82, 0.12);
  
  --accent-emerald: #5fc79a;
  --accent-emerald-fg: #76dab0;
  --accent-emerald-bg: rgba(95, 199, 154, 0.12);

  /* 阴影（弱化投影，注重利落边框） */
  --shadow-none: none;
  --shadow-soft: 0 4px 16px rgba(0, 0, 0, 0.35);
  --shadow-elevated: 0 16px 40px rgba(0, 0, 0, 0.45);
}

[data-theme="light"] {
  --bg-0: #f4f5f6;
  --bg-1: #ffffff;
  --bg-2: #eff1f2;
  --bg-elevated: #ffffff;
  --text-0: #10151c;
  --text-1: #475467;
  --text-2: #667085;
  --border: #e2e4e7;
  --border-strong: #cfd4dc;
  --shadow-soft: 0 2px 8px rgba(16, 21, 28, 0.06);
  --shadow-elevated: 0 12px 32px rgba(16, 21, 28, 0.12);
}
```

---

## 4. 排版与文字阶梯（Typography System）

严格区分**展示标题（Display）**、**长文阅读（Body）**与**等宽数据（Mono/Numeric）**。

### 4.1 字体栈声明
- **Display 标题字体**：`"Avenir Next", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif`（字形干练，中英文混排自然）
- **Body 正文字体**：`"SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`（高 X 高度，长文不易疲劳）
- **Mono 等宽字体**：`"SFMono-Regular", "JetBrains Mono", Consolas, Menlo, Monaco, monospace`（用于时间戳 `00:14:32`、音频采样率 `44.1kHz`、Token 消耗、快捷键）

### 4.2 阶梯比例（Scale & Vertical Rhythm）

| 令牌名称 | 字号 (px/rem) | 行高 | 字重 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `--text-2xl` | `24px` (1.5rem) | 1.25 | 600 / SemiBold | 工作台大标题、详情页视频主标题 |
| `--text-xl` | `20px` (1.25rem) | 1.3 | 600 / SemiBold | 模块大组标题（如“AI 深度总结”、“逐字稿与时间线”） |
| `--text-lg` | `18px` (1.125rem) | 1.4 | 600 / Medium | 卡片标题、章节小节标题（Chapter Title） |
| `--text-base`| `14px` (0.875rem) | 1.7 | 400 / Regular | **核心逐字稿长文、AI 笔记正文**、输入框文本 |
| `--text-sm`  | `13px` (0.8125rem)| 1.5 | 500 / Medium | 侧栏导航、二级操作按钮、Chip 标签、发言人名称 |
| `--text-xs`  | `12px` (0.75rem) | 1.4 | 500 / 400 | 时间戳数字（Tabular Num）、元数据、快捷键 Badge |

> **关键排版纪律**：  
> 1. 中文大标题字距收紧至 `0` 或 `-0.01em`；正文保持 `1.7` 黄金阅读行高，段间距 `12px`。  
> 2. 所有时间戳（如 `01:28:45`）必须强制启用 `font-variant-numeric: tabular-nums`，确保播放跳动时无横向抖动。

---

## 5. 间距、容器、圆角与表面层级（Elevation & Geometry）

### 5.1 间距系统（4px 基础网格）
- `--space-1`: `4px`（图标与文字间隙、紧凑 Badge 边距）
- `--space-2`: `8px`（按钮内部 Padding、表单控件行隙）
- `--space-3`: `12px`（卡片内部紧凑间距、列表项 Gap）
- `--space-4`: `16px`（标准卡片 Padding、面板内边距）
- `--space-5`: `24px`（主工作面区隔、模块外边距）
- `--space-6`: `32px`（页面级顶部/底部呼吸空间）

### 5.2 几何圆角规范（AIHOT 风格延续）
- 外层主工作区与大卡片：`12px - 14px`（`--radius: 12px`, `--radius-lg: 14px`）
- 内部输入控件、按钮、标签：`8px - 10px`（`--radius-sm: 8px`）
- 胶囊型 Chip、状态徽标：`9999px`（Pill-shaped）
- 极小时间点与指示圆点：`50%`

---

## 6. 图标、状态指示与数据可视化元素

### 6.1 图标体系
- 统一使用 `16px / 18px / 20px` 细线条线性图标（`stroke-width: 1.75`），与文字保持基线居中对齐。
- 绝不使用大面积多色填充图标，保持单色随父容器 `--text-1` 继承。

### 6.2 状态胶囊矩阵（Status Chips）
- **处理中（Transcribing / Summarizing）**：
  ```html
  <span class="chip chip-cyan"><span class="dot-pulse"></span> Whisper-Large 处理中</span>
  ```
- **完成/已校验（Completed）**：
  ```html
  <span class="chip chip-emerald"><svg class="icon-check">...</svg> 已完成 (98.6% 置信度)</span>
  ```
- **高光/重点（Highlight / Hot）**：
  ```html
  <span class="chip chip-rose">高光论点 · 04:12</span>
  ```
- **待人工介入/警示（Review Needed）**：
  ```html
  <span class="chip chip-amber">低信噪比片段</span>
  ```

---

## 7. 核心组件库设计规范（Component Specifications）

### 7.1 侧边栏导航组件（Sidebar Navigation）
- 宽度保持 `180px - 200px`，深灰背景 `--bg-1`，右侧 `1px solid var(--border)`。
- **Logo 规范**：简洁矢量标 + `Avenir Next` 粗体字标，高度 `40px`。
- **导航项（Nav Item）**：
  - 高度 `36px`，圆角 `8px`，左侧图标 `18px`，右侧文字 `13px`。
  - Hover 态：`background: var(--surface-1); color: var(--text-0);`
  - Active 态：`background: var(--surface-2); color: var(--text-0); font-weight: 600;` 并在左侧显示 3px 珊瑚色/青色指示条。

### 7.2 按钮体系（Buttons）
- **Primary 按钮**：`background: var(--accent-primary); color: #fff; border-radius: 8px; font-weight: 600;`（仅用于一页唯一的核心动作，如“开始智能转录”、“导出精修笔记”）。
- **Secondary / Surface 按钮**：`background: var(--surface-2); color: var(--text-0); border: 1px solid var(--border);`
- **Ghost 按钮**：无背景，无边框，Hover 时显示 `--surface-1`。
- **Action Button with Shortcut**：右侧内置等宽小字 Badge（如 `Cmd + K`）。

### 7.3 分段切换器（Segmented Switcher）
- 背景采用 `--bg-0` 或 `--surface-0`，外层包裹 `1px solid var(--border)`，圆角 `8px`，内部 Padding `3px`。
- 选中 Tab：`background: var(--bg-2); color: var(--text-0); box-shadow: 0 1px 3px rgba(0,0,0,0.2);`，切换时配合 `120ms` 丝滑平移过渡。

### 7.4 输入框与搜索栏（Input & Search Bar）
- 高度 `36px - 40px`，背景 `--bg-2`，边框 `1px solid var(--border-strong)`，内置前缀放大镜图标。
- Focus 态：边框过渡到 `--theme-accent`，外围扩展 `0 0 0 3px var(--theme-accent-weak)`。

---

## 8. 页面布局与工作面设计规范（Layout & Workspaces）

### 8.1 工作台主页（Workbench / Home）
- **左侧**：常驻窄侧栏（180px）。
- **主视区**：
  - **顶部 Hero 工作卡**：快速粘贴音视频 URL（Bilibili、YouTube、播客 RSS、本地文件拖拽区），极简输入框 + 一键 Primary 珊瑚色“开始提取与转录”按钮。
  - **任务进展流水线（Processing Pipeline）**：卡片式列表，显示音频提取、VAD 分句、Whisper 转录、LLM 结构化各阶段进度条与耗时。
  - **最近转录库（Recent Library）**：借鉴 AIHOT Feed 流布局，采用高密度列表视图。每行包含：视频封面缩略图（16:9，圆角 6px）、标题、来源平台 Badge、时长等宽标签、AI 提炼的核心论点 One-liner、处理时间。

### 8.2 转录与学习详情页（Transcript & Learning Detail）—— **黄金双工作面架构**

从根本上解决“视频过大挤压阅读”与“AI 总结沦为狭窄侧栏”的痛点：

```
+-------------------------------------------------------------------------------------------------------+
|  TOPBAR: 面包屑 / 媒体标题 / 导出格式 / 快捷键帮助 / 用户设置                                         |
+-----------------------------+-------------------------------------------------------------------------+
|  左侧：音视频与查证证据区    |  右侧：深度学习与认知加工画布 (AI Learning Canvas - 60%~65% 黄金宽度)  |
|  (Evidence Hub - 35%~40%)   |                                                                         |
|                             |  [ Segment Tabs: 智能摘要 | 结构大纲 | 问答追问 | 脑图导图 ]            |
|  [ 16:9 铺满视频播放器 ]    |  ---------------------------------------------------------------------  |
|  (按需播放, 无冗余黑边)     |                                                                         |
|                             |  # 核心认知摘要 (Executive Summary)                                     |
|  [ 播放控制器与声波条 ]     |  • 论点 1：...                                                          |
|                             |  • 论点 2：...                                                          |
|  [ 逐字稿 / 章节过滤栏 ]    |                                                                         |
|  -------------------------  |  ## 章节深度笔记 (Deep Notes by Chapter)                                 |
|  00:12 [发言人 A]           |  [时间锚点 04:15] 详细原理解析...                                       |
|  逐字稿片段 1 (点击跳转)...  |                                                                         |
|                             |  ---------------------------------------------------------------------  |
|  01:45 [发言人 B]           |  [ 底部交互式 AI 对话追问框: 输入问题，基于当前逐字稿精准溯源解答... ] |
|  逐字稿片段 2 (当前高亮)...  |                                                                         |
+-----------------------------+-------------------------------------------------------------------------+
```

#### 左侧证据工作面（Evidence Hub）规范
1. **视频播放区**：严格保持 16:9 比例，宽度铺满左侧工作面。支持播放速率切换（`1.0x`, `1.25x`, `1.5x`, `2.0x`），键盘快捷键（`Space` 暂停，`J/L` 快退/快进 5 秒）。
2. **逐字稿连续流（Transcript Stream）**：
   - 采用类似 AIHOT 时间线设计：左侧为等宽浅灰时间戳（`04:28`），中间为 1px 竖向连接线，右侧为文本块。
   - 随视频播放**当前句平滑高亮**：背景注入 `--theme-accent-weak`，文字加亮为 `--text-0`，左侧出现小青点。
   - 支持逐字稿双击就地编辑与校对修正，实时保存。

#### 右侧 AI 学习画布（AI Learning Canvas）规范
1. **排版尊严**：给予 60% 以上的充裕宽度，标题与正文严格遵循 Markdown 格式化排版，行高 1.75，支持代码块高亮、数学公式与引用卡片。
2. **时间戳双向联动**：AI 笔记中提及的所有 `[03:42]` 引用均渲染为交互式 Chip，点击瞬间驱动左侧播放器跳转到对应秒数，并高亮左侧逐字稿。
3. **交互追问（Contextual Q&A）**：底部常驻提问栏，输入后在右侧画布无缝追加流式对话气泡。

---

## 9. 多端响应式与自适应架构（Responsive Architecture）

严格遵循 AIHOT 的断点系统：
- **桌面超宽屏（> 1200px）**：双工作面完整展开（左 38% : 右 62%），侧栏保持展开（180px）。
- **标准桌面屏（961px - 1200px）**：左 42% : 右 58%，侧栏保持展开。
- **平板端（641px - 960px）**：
  - 侧栏自动折叠为仅图标栏（64px）。
  - 双工作面转为垂直堆叠或顶部提供分段切换器（`[ 查证与逐字稿 | AI 学习笔记 ]`），避免双栏挤压至不可读。
- **移动端（≤ 640px）**：
  - 侧栏转为底部固定导航栏（`m-tabbar`，高度 54px）。
  - 详情页采用单列全宽模式，顶部固定极简视频悬浮窗，下方通过滑动 Tab 切换“逐字稿”与“AI 笔记”。

---

## 10. 微交互、动效与状态反馈（Micro-interactions & Motion）

1. **响应速度（Duration Tokens）**：
   - 瞬时按压反馈：`80ms` (`--dur-press`)
   - 常规 Hover / 颜色切换：`120ms - 160ms` (`--dur-base`)
   - 抽屉展开 / 模态框进入：`240ms cubic-bezier(0.16, 1, 0.3, 1)`
2. **主题切换平滑性**：
   - 全局启用 `transition: background-color 220ms ease, border-color 180ms ease, color 180ms ease`，避免暗浅色切换时的刺眼闪烁。
3. **无障碍动效支持**：
   - 完整匹配 `@media (prefers-reduced-motion: reduce)`，自动将 transition 时间归零。

---

## 11. 设计禁令与负向约束（Design Guardrails & Anti-Patterns）

- ❌ **严禁滥用大范围彩色渐变**：所有背景必须保持纯净冷中性色（`--bg-0`, `--bg-1`, `--bg-2`），禁止添加高饱和彩虹渐变。
- ❌ **严禁随意使用纯白纯黑**：暗色模式最底层为 `#10151c` 而非 `#000000`；文字为 `#e8ebf2` 而非 `#ffffff`，保护暗光下的视觉疲劳。
- ❌ **严禁视频与逐字稿脱节**：所有时间戳必须可交互，必须带有悬浮反馈与跳播能力。
- ❌ **严禁重阴影与大圆角玩具化**：外层圆角最大不超过 `14px`，禁止使用超过 `24px` 扩散的深色阴影；用 1px 细微透明线替代卡片阴影。
- ❌ **严禁右侧笔记过窄**：任何分辨率下，右侧 AI 笔记工作面的宽度不得低于 `520px`（除非在移动单列模式下）。

---

## 12. Agent 执行指令与代码实现映射（Agent Execution Protocol）

在编写或重构 VideoTranscriber 的 HTML/CSS/JS 代码时，所有代码生成 Agent（Codex / Claude / Open Design）必须严格遵循以下映射：

1. **CSS 文件引用**：所有页面共享统一的 `videotranscriber-ui.css`（已删除），不得在单页内写冲突的行内样式。
2. **类名命名规范**：
   - 布局类：`.app-shell`, `.app-sidebar`, `.app-main`, `.workspace-grid`, `.evidence-pane`, `.canvas-pane`
   - 组件类：`.btn`, `.btn-primary`, `.btn-secondary`, `.chip`, `.chip-cyan`, `.chip-amber`, `.chip-rose`, `.chip-emerald`, `.seg-control`, `.seg-item`
   - 时间轴类：`.transcript-timeline`, `.timeline-row`, `.timeline-stamp`, `.timeline-text`, `.timeline-active`
   - AI 笔记类：`.note-canvas`, `.note-section`, `.note-quote`, `.note-action-bar`
3. **验证与交付自检清单**：
   - [ ] 双工作面比例是否符合桌面端最佳阅读舒适度？
   - [ ] 所有时间戳是否具备 tabular-nums 等宽排版且能点击跳播？
   - [ ] 颜色与边框是否完全取自 Token 系统？
   - [ ] 平板与手机端断点是否平滑切换？
