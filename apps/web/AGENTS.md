# apps/web

React 单页应用，独立部署为静态文件。

- 所有接口调用经过一个从 `@verbatim/contract` 的 `routes` 推导类型的客户端；登录、登出、改密码用 Better Auth 的客户端。页面里不手写 URL 和响应类型。
- 时间戳格式、跳转链接、段落分组用 `@verbatim/core` 的纯函数，和 MCP、导出保持一致。
- 视觉以用户在 Claude Design 的定稿为准：颜色、材质、动效在 `src/styles/tokens.css`，共用组件样式在 `src/styles/ui.css`，各页自己的样式和页面放在一起。改外观先改变量和共用组件，不在页面里写死颜色。
- 涉及页面、播放器和响应式的改动，在真实浏览器里走一遍主要流程，并分别列出已验证和未验证。
- 扩展安装页 `/connect/extension`：浏览器和系统相关的文案（地址、按钮名、开关位置、步骤）只在 `features/connect/browserGuide.ts` 改；本地调试用 mock 的 `/downloads/extension.json`（`MOCK_EXTENSION_LATEST`），扩展在不在可以在控制台模拟 `verbatim.present` 应答。
