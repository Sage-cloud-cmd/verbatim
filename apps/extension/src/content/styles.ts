// Styles for the in-page launcher and panel, inside their closed shadow root. Colors, materials
// and curves are the website's design tokens (apps/web/src/styles/tokens.css); the page's own CSS
// never reaches in, and `all: initial` keeps the page's inherited styles out too.

const light = `
  --card: #ffffff;
  --field: #f2f2f7;
  --ink: #1c1c1e;
  --ink-2: #3a3a3c;
  --mute: #8e8e93;
  --mute-2: #aeaeb2;
  --chip: rgba(60, 60, 67, 0.07);
  --sep: rgba(60, 60, 67, 0.12);
  --hairline: rgba(0, 0, 0, 0.08);
  --logo-tile: #0b4f57;
  --logo-ring: rgba(255, 255, 255, 0.24);
  --logo-edge: rgba(255, 255, 255, 0.6);
  --logo-arc: #ffffff;
  --accent: #0e7c86;
  --on-accent: #ffffff;
  --accent-soft: rgba(14, 124, 134, 0.08);
  --accent-tint: rgba(14, 124, 134, 0.1);
  --accent-track: rgba(14, 124, 134, 0.15);
  --warn: #b25000;
  --warn-bg: rgba(255, 149, 0, 0.12);
  --error: #d70015;
  --error-bg: rgba(255, 59, 48, 0.08);
  --glass: rgba(255, 255, 255, 0.72);
  --glass-border: rgba(0, 0, 0, 0.07);
  --glass-shadow: 0 6px 18px rgba(0, 0, 0, 0.07);
  --pop-shadow: 0 16px 44px rgba(0, 0, 0, 0.16);
  --tab-off: #636366;
  --seg-track: rgba(118, 118, 128, 0.12);
  --seg-thumb: #ffffff;
  --seg-thumb-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
`;

const dark = `
  --card: #1c1c1e;
  --field: #2c2c2e;
  --ink: #f2f2f7;
  --ink-2: rgba(235, 235, 245, 0.78);
  --mute: rgba(235, 235, 245, 0.55);
  --mute-2: rgba(235, 235, 245, 0.35);
  --chip: rgba(255, 255, 255, 0.08);
  --sep: rgba(84, 84, 88, 0.5);
  --hairline: rgba(255, 255, 255, 0.09);
  --accent: #4fc3c9;
  --on-accent: #002326;
  --accent-soft: rgba(79, 195, 201, 0.15);
  --accent-tint: rgba(79, 195, 201, 0.16);
  --accent-track: rgba(79, 195, 201, 0.2);
  --warn: #ffb340;
  --warn-bg: rgba(255, 159, 10, 0.15);
  --error: #ff6961;
  --error-bg: rgba(255, 69, 58, 0.14);
  --glass: rgba(44, 44, 46, 0.72);
  --glass-border: rgba(255, 255, 255, 0.1);
  --glass-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
  --pop-shadow: 0 16px 44px rgba(0, 0, 0, 0.6);
  --tab-off: rgba(235, 235, 245, 0.6);
  --seg-track: rgba(118, 118, 128, 0.24);
  --seg-thumb: #636366;
  --seg-thumb-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  --logo-tile: #141518;
  --logo-ring: rgba(79, 195, 201, 0.2);
  --logo-edge: rgba(79, 195, 201, 0.45);
  --logo-arc: #4fc3c9;
`;

export const css = `
:host {
  all: initial;
  ${light}
  --font: -apple-system, BlinkMacSystemFont, "PingFang SC", "SF Pro Text", "Hiragino Sans GB",
    "Microsoft YaHei", sans-serif;
  --mono: ui-monospace, Menlo, Consolas, monospace;
  --spring-press: cubic-bezier(0.3, 1.6, 0.5, 1);
  --spring-sheet: cubic-bezier(0.3, 1.25, 0.5, 1);
  --spring-slide: cubic-bezier(0.3, 1.35, 0.5, 1);
}
@media (prefers-color-scheme: dark) {
  :host { ${dark} }
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  :host { --glass: rgba(255, 255, 255, 0.97); }
  @media (prefers-color-scheme: dark) {
    :host { --glass: rgba(44, 44, 46, 0.97); }
  }
}

*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
button {
  margin: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
button:disabled { cursor: default; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

/* ---------------------------------------------------------------- launcher (glass control) */

.launcher {
  position: fixed; right: 0; top: clamp(96px, 60vh, calc(100vh - 72px));
  z-index: 2147483645;
  display: flex; align-items: center; gap: 7px;
  height: 38px; max-width: 168px; padding: 0 12px 0 7px;
  border: 0.5px solid var(--glass-border); border-right: 0; border-radius: 19px 0 0 19px;
  background: var(--glass);
  -webkit-backdrop-filter: blur(24px) saturate(180%); backdrop-filter: blur(24px) saturate(180%);
  box-shadow: var(--glass-shadow);
  color: var(--ink); font: 600 12.5px/1 var(--font); white-space: nowrap;
  transform-origin: right center;
  transition: transform 0.45s var(--spring-press), padding 0.3s;
}
.launcher:hover { padding-right: 16px; }
.launcher:active { transform: scale(0.93); }
.launcher .mark { width: 24px; height: 24px; }
.logo { display: block; flex: none; }
.logo-tile, .logo-dot { fill: var(--logo-tile); }
.logo-ring { fill: none; stroke: var(--logo-ring); stroke-width: 13; }
.logo-edge { fill: none; stroke: var(--logo-edge); stroke-width: 0.6; }
.logo-arc { fill: none; stroke: var(--logo-arc); stroke-width: 12; stroke-linecap: round; }
.logo-head { fill: var(--logo-arc); }
.launcher .label { overflow: hidden; text-overflow: ellipsis; }
.launcher .dot { flex: none; width: 6px; height: 6px; border-radius: 3px; background: var(--accent); }
.launcher[data-tone="busy"] .label { color: var(--accent); }
.launcher[data-tone="error"] .label { color: var(--error); }

/* ---------------------------------------------------------------- panel (opaque card) */

.panel {
  position: fixed; top: var(--top, 72px); right: var(--right, 16px);
  z-index: 2147483646;
  width: 380px; max-height: max(200px, calc(100vh - var(--top, 72px) - 24px));
  display: flex; flex-direction: column;
  border-radius: 20px; background: var(--card); color: var(--ink);
  box-shadow: var(--pop-shadow), 0 0 0 0.5px var(--hairline);
  font: 14px/1.75 var(--font); text-align: left; overflow: hidden; overflow-wrap: anywhere;
  animation: panel-in 0.5s var(--spring-sheet);
}
@media (max-width: 479px) {
  .panel { width: calc(100vw - 24px); }
}
@keyframes panel-in {
  from { opacity: 0; transform: translateY(16px) scale(0.96); }
}

.head {
  flex: none; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 6px;
  padding: 14px 10px 10px 18px;
  cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none;
}
.head.dragging { cursor: grabbing; }
.title {
  font-size: 15px; font-weight: 600; line-height: 1.4; letter-spacing: -0.01em;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}
.status { grid-column: 1; font-size: 12.5px; line-height: 1.5; color: var(--mute); }
.status[data-tone="busy"] { color: var(--accent); }
.status[data-tone="error"] { color: var(--error); }
.tools { grid-column: 2; grid-row: 1 / span 2; align-self: start; display: flex; gap: 2px; }
.tool {
  height: 30px; padding: 0 10px; border-radius: 15px;
  color: var(--ink-2); font-size: 12.5px; font-weight: 500; line-height: 30px; white-space: nowrap;
  transition: transform 0.45s var(--spring-press), background-color 0.2s;
}
.tool:hover { background: var(--chip); }
.tool:active:not(:disabled) { transform: scale(0.93); }
.tool:disabled { opacity: 0.45; }
.tool.close { width: 30px; padding: 0; font-size: 19px; font-weight: 400; color: var(--mute); }

.progress { flex: none; padding: 0 18px 12px; }
.progress-line { margin: 0 0 14px; }
.stage { font-size: 13px; font-weight: 600; color: var(--accent); }
.bar { height: 4px; margin-top: 6px; border-radius: 2px; background: var(--accent-track); overflow: hidden; }
.bar > i { display: block; height: 100%; border-radius: inherit; background: var(--accent); transition: width 0.6s ease; }
.bar[data-indeterminate] > i { width: 32%; animation: bar-slide 1.3s ease-in-out infinite; }
@keyframes bar-slide {
  from { transform: translateX(-100%); }
  to { transform: translateX(320%); }
}

.tabs {
  flex: none; position: relative; display: flex; margin: 0 18px 10px; padding: 2px;
  border-radius: 10px; background: var(--seg-track);
}
.tabs button {
  position: relative; z-index: 1; flex: 1; height: 28px; border-radius: 8px;
  color: var(--tab-off); font-size: 13px; font-weight: 600; line-height: 28px;
  transition: color 0.2s;
}
.tabs button[aria-selected="true"] { color: var(--ink); }
.tabs button[data-alert]::after {
  content: ""; display: inline-block; width: 6px; height: 6px; margin-left: 5px;
  border-radius: 3px; background: var(--error); vertical-align: 2px;
}
.thumb {
  position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc(50% - 2px);
  border-radius: 8px; background: var(--seg-thumb); box-shadow: var(--seg-thumb-shadow);
  transition: transform 0.45s var(--spring-slide);
}
.tabs[data-tab="transcript"] .thumb { transform: translateX(100%); }

.view {
  position: relative; flex: 1 1 auto; min-height: 0; overflow-y: auto;
  overscroll-behavior: contain; scrollbar-width: none;
  padding: 2px 18px 18px;
}
.view::-webkit-scrollbar { display: none; }

/* ---------------------------------------------------------------- messages and buttons */

.empty { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; padding: 6px 0 4px; color: var(--mute); }
.empty p { margin: 0; }
.empty .lead { color: var(--ink); font-size: 15px; font-weight: 600; }
.sub { margin: 0; font-size: 12.5px; color: var(--mute); }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.btn {
  display: inline-flex; align-items: center; justify-content: center;
  height: 34px; padding: 0 15px; border-radius: 17px;
  background: var(--chip); color: var(--ink); font-size: 13px; font-weight: 600; line-height: 1; white-space: nowrap;
  transition: transform 0.45s var(--spring-press), background-color 0.2s, opacity 0.2s;
}
.btn:active:not(:disabled) { transform: scale(0.93); }
.btn:disabled { opacity: 0.45; }
.btn.primary { background: var(--accent); color: var(--on-accent); }
.btn.quiet { height: 30px; padding: 0 12px; background: none; color: var(--mute); font-weight: 500; }
.note {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px;
  margin: 0 0 12px; padding: 10px 12px; border-radius: 14px;
  font-size: 13px; line-height: 1.6;
}
.note > .text { flex: 1 1 200px; min-width: 0; }
.note .detail { display: block; margin-top: 2px; opacity: 0.8; font-size: 12px; white-space: pre-wrap; }
.note .btn { height: 30px; padding: 0 12px; background: var(--card); color: var(--ink); }
.note .btn.primary { background: var(--accent); color: var(--on-accent); }
.note[data-tone="info"] { background: var(--accent-tint); color: var(--accent); }
.note[data-tone="warn"] { background: var(--warn-bg); color: var(--warn); }
.note[data-tone="error"] { background: var(--error-bg); color: var(--error); }
.error-text { margin: 0; color: var(--error); font-size: 13px; }
.meta { margin: 16px 0 0; padding-top: 10px; border-top: 0.5px solid var(--sep); font-size: 12px; color: var(--mute-2); }

/* ---------------------------------------------------------------- transcript */

.para {
  display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px;
  margin: 0 -10px; padding: 7px 10px; border-radius: 12px;
  transition: background-color 0.4s;
}
.para[data-active="true"] { background: var(--accent-soft); }
.para > p { margin: 0; }
.para[data-active="true"] .stamp { background: var(--accent); color: var(--on-accent); }
.so-far-line { margin-top: 10px; }
.speaker { margin-right: 6px; font-size: 12px; font-weight: 600; color: var(--accent); white-space: nowrap; }
.speaker[data-speaker="1"] { color: var(--tab-off); }
.stamp {
  align-self: start; height: 22px; margin-top: 2px; padding: 0 7px; border-radius: 11px;
  background: var(--accent-soft); color: var(--accent);
  font: 600 11.5px/22px var(--mono); white-space: nowrap; vertical-align: 1px;
  transition: transform 0.45s var(--spring-press), background-color 0.3s, color 0.3s;
}
.stamp:active { transform: scale(0.86); }
.resume {
  position: absolute; left: 50%; bottom: 14px; z-index: 2; transform: translateX(-50%);
  height: 32px; padding: 0 14px; border-radius: 16px;
  border: 0.5px solid var(--glass-border); background: var(--glass);
  -webkit-backdrop-filter: blur(24px) saturate(180%); backdrop-filter: blur(24px) saturate(180%);
  box-shadow: var(--glass-shadow); color: var(--accent); font-size: 12.5px; font-weight: 600; white-space: nowrap;
  transition: transform 0.45s var(--spring-press);
}
.resume:active { transform: translateX(-50%) scale(0.93); }
.panel[data-update] .resume { bottom: 52px; }

/* ---------------------------------------------------------------- 学丞 course pages */

.courses { display: flex; flex-direction: column; gap: 10px; }
.note.run .bar { margin-top: 8px; }
.course { padding: 10px 12px; border-radius: 14px; background: var(--field); }
.course-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 8px; }
.course-title { min-width: 0; flex: 1 1 140px; }
.course-name { font-size: 14px; font-weight: 600; line-height: 1.45; }
.course-meta { font-size: 12px; line-height: 1.5; color: var(--mute); }
.btn.small { height: 30px; padding: 0 12px; font-size: 12.5px; }
.btn.quiet.small { height: 28px; padding: 0 10px; color: var(--accent); font-weight: 600; }
.lessons-note { margin-top: 8px; }
.lessons { margin: 8px 0 0; padding: 0; list-style: none; border-top: 0.5px solid var(--sep); }
.lesson {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 7px 0; border-bottom: 0.5px solid var(--sep);
}
.lesson:last-child { border-bottom: 0; padding-bottom: 0; }
.lesson-text { min-width: 0; flex: 1 1 auto; }
.lesson-name { font-size: 13px; line-height: 1.5; color: var(--ink); }
.lesson-meta { font-size: 11.5px; line-height: 1.5; color: var(--mute); }
.lesson-side { flex: none; display: flex; align-items: center; gap: 4px; }
.state { font-size: 11.5px; font-weight: 600; color: var(--mute); white-space: nowrap; }
.state[data-tone="accent"] { color: var(--accent); }
.state[data-tone="error"] { color: var(--error); }
.state[data-tone="busy"] { color: var(--ink-2); }

/* ---------------------------------------------------------------- Bilibili parts (分 P) */

.parts-bar {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin: 0 18px 10px; padding: 6px 6px 6px 12px; border-radius: 14px; background: var(--field);
  font-size: 13px; line-height: 1.5;
}
.parts-bar > .text { min-width: 0; color: var(--ink-2); }
.parts .lesson { padding: 0; }
.part {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin: 0 -8px; padding: 7px 8px; border-radius: 10px; text-align: left;
  width: calc(100% + 16px); transition: background-color 0.2s;
}
.part:hover { background: var(--chip); }
.part[aria-current="true"] { background: var(--accent-soft); }
.part[aria-current="true"] .lesson-name { color: var(--accent); font-weight: 600; }
.part .lesson-text, .part .lesson-name, .part .lesson-meta { display: block; }
.parts-foot { margin-top: 12px; justify-content: flex-end; }

/* ---------------------------------------------------------------- extension update */

.update {
  flex: none; margin: 0; padding: 8px 18px 10px; border-top: 0.5px solid var(--sep);
  font-size: 12px; line-height: 1.5; color: var(--mute);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.update-link { color: var(--accent); font-weight: 600; }
.update-link:hover { text-decoration: underline; text-underline-offset: 0.2em; }

/* ---------------------------------------------------------------- notes Markdown */

.markdown > :first-child { margin-top: 0; }
.markdown :is(h2, h3, h4, h5, h6) { margin: 18px 0 4px; line-height: 1.45; font-weight: 700; letter-spacing: -0.01em; }
.markdown h2 { font-size: 17px; }
.markdown h3 { font-size: 15.5px; }
.markdown :is(h4, h5, h6) { font-size: 14px; }
.markdown p { margin: 10px 0 0; }
.markdown :is(h2, h3, h4, h5, h6) + p { margin-top: 0; }
.markdown :is(ul, ol) { margin: 4px 0 0; padding-left: 20px; }
.markdown li { margin: 2px 0; }
.markdown li::marker { color: var(--mute-2); font: 600 12px var(--mono); }
.markdown li li { color: var(--ink-2); }
.markdown li > p { margin: 0; }
.markdown li :is(ul, ol) { margin-top: 0; }
.markdown strong { font-weight: 600; }
.markdown a { color: var(--accent); text-decoration: none; }
.markdown a:hover { text-decoration: underline; }
.markdown code { padding: 1px 6px; border-radius: 6px; background: var(--chip); font: 12.5px var(--mono); }
.markdown pre { margin: 10px 0 0; padding: 10px 12px; border-radius: 12px; background: var(--field); overflow-x: auto; font: 12.5px/1.6 var(--mono); }
.markdown pre code { padding: 0; background: none; }
.markdown blockquote { margin: 10px 0 0; padding: 10px 14px; border-radius: 12px; background: var(--field); color: var(--ink-2); }
.markdown blockquote > :first-child { margin-top: 0; }
.markdown hr { margin: 16px 0; border: 0; border-top: 0.5px solid var(--sep); }
.markdown .table-scroll { margin: 10px 0 0; overflow-x: auto; scrollbar-width: none; }
.markdown table { width: 100%; border-collapse: collapse; font-size: 13px; }
.markdown :is(th, td) { min-width: 4.5em; padding: 6px 12px 6px 0; border-bottom: 0.5px solid var(--sep); text-align: left; vertical-align: top; }
.markdown th { font-size: 12px; font-weight: 500; color: var(--mute); }
.markdown tr:last-child td { border-bottom: 0; }
.markdown input[type="checkbox"] { margin: 0 6px 0 0; vertical-align: -1px; }
.markdown .raw { font: 12.5px/1.6 var(--mono); white-space: pre-wrap; color: var(--mute); }
.markdown .stamp { margin-left: 6px; }
.stamp-heading {
  margin-left: 0.15em; border-radius: 5px;
  color: var(--accent); font: 600 0.8em var(--mono); letter-spacing: 0; white-space: nowrap;
  transition: transform 0.45s var(--spring-press);
}
.stamp-heading .bracket { color: var(--mute); font-weight: 400; }
.stamp-heading:hover .time { text-decoration: underline; text-underline-offset: 0.22em; }
.stamp-heading:active { transform: scale(0.94); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important; animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
`;
