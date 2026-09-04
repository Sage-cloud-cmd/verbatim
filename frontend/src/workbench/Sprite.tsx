/**
 * 图标精灵：平台形状（i-*）与状态角标形状（f-*）。
 *
 * 每行都要用到这两组图形，逐行内联会让 DOM 体积随任务数线性膨胀；
 * 这里在页面根部渲染一次 <symbol>，行里只写 <use href="#i-bili"/>。
 * 造型与 v3 效果图逐条一致（形状 = 平台 / 状态，颜色另由 CSS 给）。
 *
 * 描边、线宽、颜色一律**不写在 symbol 里**，由引用它的 <svg> 用可继承属性给下来
 * （fill / stroke / stroke-width 都是可继承属性，跨 <use> 边界同样生效）。
 * 只有需要实心填充的那几个形状必须自己覆盖，写成 currentColor 而不是写死颜色，
 * 这样同一个形状在白色角标里和在徽章里都能用。
 */
const SOLID = { fill: "currentColor", stroke: "none" } as const;

export function Sprite() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true" focusable="false">
      <defs>
        <symbol id="i-bili" viewBox="0 0 24 24">
          <rect x="3.5" y="7.5" width="17" height="12.5" rx="3.5" />
          <path d="M8.6 3.5L11.2 7" />
          <path d="M15.4 3.5L12.8 7" />
          <path d="M9 12.6v2.4" />
          <path d="M15 12.6v2.4" />
        </symbol>
        <symbol id="i-douyin" viewBox="0 0 24 24">
          <path d="M9.6 14.4a3.6 3.6 0 103.6 3.6V3.6c.5 2.6 2.3 4 5.2 4.2" />
        </symbol>
        <symbol id="i-xiaoe" viewBox="0 0 24 24">
          <path d="M12 4.2l8.8 4-8.8 4-8.8-4 8.8-4z" />
          <path d="M6.8 10.6v4.7c0 1.5 2.3 2.6 5.2 2.6s5.2-1.1 5.2-2.6v-4.7" />
        </symbol>
        <symbol id="i-youtube" viewBox="0 0 24 24">
          <rect x="2.6" y="5.6" width="18.8" height="12.8" rx="4" />
          <path d="M10.4 9.4l5 2.6-5 2.6z" />
        </symbol>
        <symbol id="i-file" viewBox="0 0 24 24">
          <path d="M13.6 3.4H7.4a2 2 0 00-2 2v13.2a2 2 0 002 2h9.2a2 2 0 002-2V8.4z" />
          <path d="M13.6 3.4v5h5" />
        </symbol>
        <symbol id="i-caption" viewBox="0 0 24 24">
          <rect x="3" y="5.4" width="18" height="13.2" rx="3.2" />
          <path d="M7.4 11.4h4.2" />
          <path d="M14.6 11.4h2" />
          <path d="M7.4 14.6h2" />
          <path d="M12.4 14.6h4.2" />
        </symbol>

        {/* 状态角标：⋯ 排队 / ▸ 转录中 / ✓ 已完成 / ! 失败。不靠颜色也能分辨。 */}
        <symbol id="f-pending" viewBox="0 0 12 12">
          <circle {...SOLID} cx="2.9" cy="6" r=".95" />
          <circle {...SOLID} cx="6" cy="6" r=".95" />
          <circle {...SOLID} cx="9.1" cy="6" r=".95" />
        </symbol>
        <symbol id="f-processing" viewBox="0 0 12 12">
          <path {...SOLID} d="M4.2 3.1l4.6 2.9-4.6 2.9z" />
        </symbol>
        <symbol id="f-success" viewBox="0 0 12 12">
          <path d="M3.1 6.2l2.2 2.3 3.7-4.4" />
        </symbol>
        <symbol id="f-failed" viewBox="0 0 12 12">
          <path d="M6 2.9v4.2" />
          <circle {...SOLID} cx="6" cy="9.3" r="1" />
        </symbol>
      </defs>
    </svg>
  );
}
