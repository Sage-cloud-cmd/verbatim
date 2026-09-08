# VideoTranscriber 视觉规范

当前视觉系统以 `workbench-home-dark-v2.html`（已删除） 为唯一母版：冷中性深色、克制的珊瑚主操作、清晰的内容层级和接近桌面工具的高信息密度。

## 核心令牌

```css
--bg: oklch(17% .006 250);
--surface: oklch(21% .007 250);
--fg: oklch(96% .002 250);
--muted: oklch(70% .008 250);
--border: oklch(100% 0 0 / .08);
--accent: oklch(65% .17 35);
```

## 字体

- Display: `"Avenir Next", "PingFang SC", "Hiragino Sans GB", sans-serif`
- Body: `"SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
- Mono: `"SFMono-Regular", "JetBrains Mono", Consolas, Menlo, monospace`

## 视觉语言

1. 页面背景与表面保持冷灰同色相，只用亮度建立层级。
2. 珊瑚色只承担当前页面最重要的提交动作，不用于装饰。
3. 外层工作区可使用 14px 圆角，内部控件使用 6-10px，数据列表优先用分隔线而不是卡片。
4. 标题使用 Avenir Next，中文标题字距为 0，正文使用 1.7 行高；数字与时间使用等宽字体和等宽数字。
5. 动效只说明反馈和状态变化，常规反馈 100-150ms，并完整支持 `prefers-reduced-motion`。

