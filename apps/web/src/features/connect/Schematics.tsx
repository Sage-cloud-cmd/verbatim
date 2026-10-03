// Small drawings of the browser for the install steps: the address bar, the developer-mode switch,
// dropping the zip onto the page, and the fallback's load button. Drawn from the theme's tokens (connect.css), never screenshots,
// so they follow dark mode and stay true whatever the browser's own colors are.
import type { ReactNode } from "react";
import type { BrowserGuide } from "./browserGuide";

const W = 320;
const H = 132;
/** Where the page starts under the tab strip and the toolbar. */
const PAGE_TOP = 59;

function Window({
  label,
  tab,
  address,
  newTab = false,
  children,
}: {
  label: string;
  tab: string;
  address: string;
  /** Draw this page's tab plus a new one in front (step 3: paste into a new tab). */
  newTab?: boolean;
  children: ReactNode;
}) {
  const active = newTab ? 104 : 10;
  return (
    <svg className="schematic" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <rect className="sc-window" x="0.5" y="0.5" width={W - 1} height={H - 1} rx="12" />
      {newTab ? (
        <>
          <rect className="sc-logo" x="16" y="13" width="9" height="9" rx="2.5" />
          <text className="sc-mute" x="30" y="21">
            {tab}
          </text>
        </>
      ) : null}
      <path
        className="sc-page"
        d={`M${active} 30 V14 a8 8 0 0 1 8 -8 H${active + 84} a8 8 0 0 1 8 8 V30 Z`}
      />
      <text className="sc-text" x={active + 12} y="22">
        {newTab ? "新标签页" : tab}
      </text>
      <text className="sc-mute" x={active + 108} y="22">
        ＋
      </text>
      <rect className="sc-page" x="1" y="30" width={W - 2} height="28" />
      <circle className="sc-bar" cx="15" cy="44" r="4" />
      <circle className="sc-bar" cx="29" cy="44" r="4" />
      <rect className="sc-field" x="42" y="35" width="226" height="18" rx="9" />
      <text className="sc-mono" x="54" y="47.5">
        {address}
      </text>
      <line className="sc-sep" x1="1" y1="58.5" x2={W - 1} y2="58.5" />
      <path
        className="sc-page"
        d={`M1 ${PAGE_TOP} H${W - 1} V${H - 12} a11 11 0 0 1 -11 11 H12 a11 11 0 0 1 -11 -11 Z`}
      />
      {children}
    </svg>
  );
}

/** A switch that is on. */
function Toggle({ x, y, w = 26, h = 14 }: { x: number; y: number; w?: number; h?: number }) {
  return (
    <>
      <rect className="sc-accent" x={x} y={y} width={w} height={h} rx={h / 2} />
      <circle className="sc-knob" cx={x + w - h / 2} cy={y + h / 2} r={h / 2 - 2} />
    </>
  );
}

/** Extension cards on the page, as plain blocks. */
function Cards({ x, y, w, count = 2 }: { x: number; y: number; w: number; count?: number }) {
  const gap = 8;
  const cw = (w - gap * (count - 1)) / count;
  const lefts = Array.from({ length: count }, (_, i) => x + i * (cw + gap));
  return (
    <>
      {lefts.map((left) => (
        <g key={left}>
          <rect className="sc-card" x={left} y={y} width={cw} height="40" rx="6" />
          <rect className="sc-bar" x={left + 8} y={y + 9} width="12" height="12" rx="3" />
          <rect className="sc-bar" x={left + 26} y={y + 11} width={cw * 0.45} height="4" rx="2" />
          <rect className="sc-bar" x={left + 26} y={y + 19} width={cw * 0.3} height="4" rx="2" />
        </g>
      ))}
    </>
  );
}

/** Chrome's page header: menu, title, and the developer-mode switch at the right. */
function ChromeHeader({ browser, ring }: { browser: BrowserGuide; ring: boolean }) {
  return (
    <>
      <rect className="sc-bar" x="13" y="68" width="10" height="2" rx="1" />
      <rect className="sc-bar" x="13" y="72" width="10" height="2" rx="1" />
      <rect className="sc-bar" x="13" y="76" width="10" height="2" rx="1" />
      <text className="sc-title" x="31" y="77">
        {browser.pageTitle}
      </text>
      <text className="sc-text" x="272" y="76.5" textAnchor="end">
        {browser.devMode}
      </text>
      <Toggle x={280} y={66} />
      {ring ? <rect className="sc-focus" x="212" y="61" width="100" height="24" rx="12" /> : null}
    </>
  );
}

/** Edge's left sidebar with the developer-mode switch at its foot. */
function EdgeSidebar({ browser, ring }: { browser: BrowserGuide; ring: boolean }) {
  return (
    <>
      <line className="sc-sep" x1="104.5" y1={PAGE_TOP} x2="104.5" y2={H - 1} />
      <text className="sc-title" x="12" y="76">
        {browser.pageTitle}
      </text>
      <rect className="sc-bar" x="12" y="85" width="64" height="5" rx="2.5" />
      <rect className="sc-bar" x="12" y="95" width="48" height="5" rx="2.5" />
      <text className="sc-mute" x="12" y="120">
        {browser.devMode}
      </text>
      <Toggle x={74} y={111} w={22} h={12} />
      {ring ? <rect className="sc-focus" x="6" y="106" width="95" height="22" rx="11" /> : null}
    </>
  );
}

/** Step 2: paste the address into a new tab's address bar, then Enter. */
export function AddressSchematic({ browser }: { browser: BrowserGuide }) {
  return (
    <Window
      label={`示意图：在新标签页的地址栏粘贴 ${browser.address}，按回车`}
      tab="Verbatim"
      address={browser.address}
      newTab
    >
      <rect className="sc-focus" x="40" y="33" width="230" height="22" rx="11" />
      <rect className="sc-tint" x="276" y="36" width="36" height="16" rx="5" />
      <text className="sc-accent-text" x="294" y="47.5" textAnchor="middle">
        回车
      </text>
      <rect className="sc-field" x="80" y="82" width="160" height="20" rx="10" />
      <rect className="sc-bar" x="112" y="112" width="96" height="5" rx="2.5" />
    </Window>
  );
}

/** Edge's main area: the 「已安装的扩展」 heading, which the load button shares a line with. */
function EdgeHeading() {
  return (
    <text className="sc-text" x="114" y="78">
      已安装的扩展
    </text>
  );
}

/** Step 3: where the developer-mode switch is. */
export function DevModeSchematic({ browser }: { browser: BrowserGuide }) {
  const label = `示意图：${browser.devModeWhere}的「${browser.devMode}」开关`;
  return (
    <Window label={label} tab={browser.pageTitle} address={browser.address}>
      {browser.layout === "edge" ? (
        <>
          <EdgeSidebar browser={browser} ring />
          <EdgeHeading />
          <Cards x={114} y={86} w={196} />
        </>
      ) : (
        <>
          <ChromeHeader browser={browser} ring />
          <Cards x={12} y={92} w={296} count={3} />
        </>
      )}
    </Window>
  );
}

/** A zip file being dragged onto the page, the pointer on it. */
function DraggedZip({ x, y }: { x: number; y: number }) {
  return (
    <>
      <path
        className="sc-file"
        d={`M${x + 2} ${y} H${x + 14} L${x + 22} ${y + 8} V${y + 26} a2 2 0 0 1 -2 2 H${x + 2} a2 2 0 0 1 -2 -2 V${y + 2} a2 2 0 0 1 2 -2 Z`}
      />
      <text className="sc-file-label" x={x + 11} y={y + 19} textAnchor="middle">
        ZIP
      </text>
      <path
        className="sc-cursor"
        d={`M${x + 19} ${y + 19} v12 l3 -3 l2.6 5.4 l2.2 -1 l-2.6 -5.4 h4.2 Z`}
      />
    </>
  );
}

/** Step 4: drop the downloaded zip onto the extensions page. */
export function DropSchematic({ browser }: { browser: BrowserGuide }) {
  const label = "示意图：把下载好的 zip 文件拖到扩展管理页上松手";
  return (
    <Window label={label} tab={browser.pageTitle} address={browser.address}>
      {browser.layout === "edge" ? (
        <>
          <EdgeSidebar browser={browser} ring={false} />
          <EdgeHeading />
          <rect className="sc-drop" x="110.5" y="86.5" width="201" height="38" rx="10" />
          <DraggedZip x={150} y={91} />
          <text className="sc-accent-text" x="188" y="110">
            拖到这里松手
          </text>
        </>
      ) : (
        <>
          <ChromeHeader browser={browser} ring={false} />
          <rect className="sc-drop" x="8.5" y="89.5" width="303" height="36" rx="10" />
          <DraggedZip x={110} y={93} />
          <text className="sc-accent-text" x="148" y="111">
            拖到这里松手
          </text>
        </>
      )}
    </Window>
  );
}

/** The fallback: the load button that appears once developer mode is on. */
export function LoadSchematic({ browser }: { browser: BrowserGuide }) {
  const label = `示意图：${browser.loadButtonWhere}的「${browser.loadButton}」按钮`;
  return (
    <Window label={label} tab={browser.pageTitle} address={browser.address}>
      {browser.layout === "edge" ? (
        <>
          <EdgeSidebar browser={browser} ring={false} />
          <EdgeHeading />
          <rect className="sc-tint" x="180" y="66" width="90" height="18" rx="9" />
          <text className="sc-accent-text" x="225" y="78.5" textAnchor="middle">
            {browser.loadButton}
          </text>
          <rect className="sc-outline" x="274.5" y="66.5" width="34" height="17" rx="8.5" />
          <text className="sc-mute" x="291.5" y="78" textAnchor="middle">
            更新
          </text>
          <rect className="sc-focus" x="177" y="63" width="96" height="24" rx="12" />
          <Cards x={114} y={94} w={196} />
        </>
      ) : (
        <>
          <ChromeHeader browser={browser} ring={false} />
          <rect className="sc-tint" x="12" y="92" width="118" height="18" rx="9" />
          <text className="sc-accent-text" x="71" y="104.5" textAnchor="middle">
            {browser.loadButton}
          </text>
          <rect className="sc-outline" x="136.5" y="92.5" width="70" height="17" rx="8.5" />
          <text className="sc-mute" x="171.5" y="104" textAnchor="middle">
            打包扩展程序
          </text>
          <rect className="sc-outline" x="212.5" y="92.5" width="38" height="17" rx="8.5" />
          <text className="sc-mute" x="231.5" y="104" textAnchor="middle">
            更新
          </text>
          <rect className="sc-focus" x="9" y="89" width="124" height="24" rx="12" />
          <Cards x={12} y={118} w={296} count={3} />
        </>
      )}
    </Window>
  );
}
