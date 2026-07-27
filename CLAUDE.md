# 视频转录工作台

本地 Whisper 转录 B站/YouTube/抖音 → 段落阅读 + AI 笔记 → Obsidian。代码在本目录,端口 8765。

## 单一事实来源
`~/Documents/ObsidianRepos/阿栋知识库/01  项目-Project/视频转录工作台/HANDOFF.md`(2026-07-21 已到 v0.7.0,含启动指南、播放形态定案矩阵、坑清单)。**接手先读它,别凭记忆。**

## 最要命的坑
- **别加 DNS-based SSRF 校验**:用户用 Clash Fake-IP,DNS 解析校验会误杀正常地址。
- 测试有 `conftest.py` 兜底防删真库。
- 改后端要重启 worker + uvicorn。
- B站播放"页内画面 / 丝滑联动 / 零存储"三选二**已定案,别再翻烧饼**。

## 待办
- 部署甲骨文云服务器
- 扩展"转录这条"按钮(搁置)
