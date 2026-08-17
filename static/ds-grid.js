/* Grid field (2D canvas): node-spring lattice + flow coupling + activity response.

   The lattice itself is a port of deepseek.com/harness — every grid intersection is a
   mass point, the pointer pushes nearby nodes away, a spring pulls them back, damping
   settles them. Constants below are the originals measured off that site.

   Two things upstream does NOT do, both verified in static/demo-bg.html before landing:

   1) FLOW COUPLING. Upstream the fluid and the grid are unrelated layers that merely
      watch the same cursor. Here the grid keeps its own decaying, diffusing velocity
      field (same brush and decay as the fluid's flowmap, so the two stay in phase) and
      every node is pushed by that field as well as by the cursor. Stir in one place and
      the ripple travels outward instead of stopping at the 140px cursor radius.

   2) ACTIVITY RESPONSE. The workbench has real state; a marketing page does not. Idle
      drifts, working pulses along the progress axis, done sends one coral ripple out
      and settles. Driven by app.js via window.vtGrid.setActivity().

   Contract, same as the fluid layer:
     - never runs on coarse pointers (touch) at all
     - stops entirely under data-appearance="calm"
     - renders one static, pointer-inert frame under prefers-reduced-motion
     - sleeps once lattice and field are at rest, wakes on pointer input
     - pauses while scrolled out of view or the page is hidden
*/
(() => {
  'use strict';

  const canvas = document.querySelector('[data-grid-canvas]');
  if (!canvas) return;

  // ── 官网原值,不动 ──────────────────────────────────────────────
  const SPACING = 90;
  const INFLUENCE = 140;
  const PUSH = 30;
  const PUSH_SCALE = 0.1;
  const SPRING = 0.05;
  const DAMPING = 0.85;
  const END_GAP = 10;
  const MIN_EDGE = 20;
  const DOT_HALF = 1.8;
  const DOT_GROW = 2;
  const DOT_ALPHA_GAIN = 2;
  const FRAME = 1000 / 30;
  const REST_EPSILON = 0.01;

  // ── 新增:流场 ──────────────────────────────────────────────────
  // 分辨率刻意压得很低。这一层要的是"大尺度的势",不是细节;低分辨率也让每帧的
  // 衰减与扩散足够便宜,30fps 下开销可以忽略。
  const FLOW_COLS = 56;
  const FLOW_ROWS = 32;
  const FLOW_DECAY = 0.94;      // 略慢于流体的 .925,尾迹在格子上留得久一点
  const FLOW_DIFFUSE = 0.14;    // 每帧向邻域扩散的比例 —— 波纹能传多远全靠它
  const FLOW_BRUSH = 2.2;       // 笔刷半径,单位是流场格
  const FLOW_PUSH = 26;         // 节点受流场力的强度
  const FLOW_INJECT_STEPS = 6;  // 沿本帧鼠标轨迹补几个采样点,快速划动不断线

  const root = document.documentElement;
  const coarse = matchMedia('(hover: none), (pointer: coarse)');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let nodes = [];
  let cols = 0;
  let rows = 0;
  let width = 0;
  let height = 0;
  let raf = 0;
  let sleeping = false;
  let lastFrame = 0;
  let resizeTimer = 0;
  let onScreen = true;
  const pointer = { x: NaN, y: NaN, px: NaN, py: NaN };

  // 流场三通道:强度 + 速度分量。用平坦数组,避免每帧产生对象。
  let flowR = new Float32Array(FLOW_COLS * FLOW_ROWS);
  let flowX = new Float32Array(FLOW_COLS * FLOW_ROWS);
  let flowY = new Float32Array(FLOW_COLS * FLOW_ROWS);
  const swapR = new Float32Array(FLOW_COLS * FLOW_ROWS);
  const swapX = new Float32Array(FLOW_COLS * FLOW_ROWS);
  const swapY = new Float32Array(FLOW_COLS * FLOW_ROWS);

  // 活动状态
  const activity = { state: 'idle', progress: 0, phase: 0, ripple: -1 };

  const palette = { line: 'rgba(168,203,242,.16)', dot: 'rgba(198,224,252,.07)', accent: 'rgba(200,95,113,' };

  const options = { coupling: true, activityEnabled: true };

  function calm() { return root.dataset.appearance === 'calm'; }

  function readPalette() {
    const s = getComputedStyle(canvas);
    const line = s.getPropertyValue('--grid-line').trim();
    const dot = s.getPropertyValue('--grid-dot').trim();
    if (line) palette.line = line;
    if (dot) palette.dot = dot;
  }

  function build() {
    cols = Math.ceil(width / SPACING) + 1;
    rows = Math.ceil(height / SPACING) + 1;
    const offsetX = (width - (cols - 1) * SPACING) / 2;
    const offsetY = (height - (rows - 1) * SPACING) / 2;
    nodes = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const x = offsetX + SPACING * c;
        const y = offsetY + SPACING * r;
        nodes.push({ restX: x, restY: y, x, y, vx: 0, vy: 0, heat: 0 });
      }
    }
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  /* ── 流场 ─────────────────────────────────────────────────────── */

  function injectFlow(x0, y0, x1, y1) {
    // 沿本帧鼠标扫过的线段补点。只打终点的话,快速划动会留下一串断珠而不是一道尾迹。
    for (let s = 0; s <= FLOW_INJECT_STEPS; s += 1) {
      const t = s / FLOW_INJECT_STEPS;
      const px = (x0 + (x1 - x0) * t) / width * FLOW_COLS;
      const py = (y0 + (y1 - y0) * t) / height * FLOW_ROWS;
      const vx = (x1 - x0) / width * FLOW_COLS;
      const vy = (y1 - y0) / height * FLOW_ROWS;
      stamp(px, py, vx, vy, 1);
    }
  }

  function stamp(px, py, vx, vy, strength) {
    const radius = FLOW_BRUSH;
    const minC = Math.max(0, Math.floor(px - radius));
    const maxC = Math.min(FLOW_COLS - 1, Math.ceil(px + radius));
    const minR = Math.max(0, Math.floor(py - radius));
    const maxR = Math.min(FLOW_ROWS - 1, Math.ceil(py + radius));
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const dx = c - px;
        const dy = r - py;
        const fall = Math.exp(-(dx * dx + dy * dy) / (radius * radius * 0.5));
        if (fall < 0.01) continue;
        const i = r * FLOW_COLS + c;
        flowR[i] = Math.min(1.6, flowR[i] + fall * strength);
        flowX[i] += vx * fall * 0.5;
        flowY[i] += vy * fall * 0.5;
      }
    }
  }

  function stepFlow() {
    // 衰减 + 邻域扩散。扩散是"波纹会传出去"的唯一来源:每格把一部分强度和动量
    // 交给四邻,下一帧再往外传一层,于是搅动会以可见的速度向远处推进。
    for (let r = 0; r < FLOW_ROWS; r += 1) {
      for (let c = 0; c < FLOW_COLS; c += 1) {
        const i = r * FLOW_COLS + c;
        const l = c > 0 ? i - 1 : i;
        const rt = c < FLOW_COLS - 1 ? i + 1 : i;
        const up = r > 0 ? i - FLOW_COLS : i;
        const dn = r < FLOW_ROWS - 1 ? i + FLOW_COLS : i;
        const avgR = (flowR[l] + flowR[rt] + flowR[up] + flowR[dn]) * 0.25;
        const avgX = (flowX[l] + flowX[rt] + flowX[up] + flowX[dn]) * 0.25;
        const avgY = (flowY[l] + flowY[rt] + flowY[up] + flowY[dn]) * 0.25;
        swapR[i] = (flowR[i] + (avgR - flowR[i]) * FLOW_DIFFUSE) * FLOW_DECAY;
        swapX[i] = (flowX[i] + (avgX - flowX[i]) * FLOW_DIFFUSE) * FLOW_DECAY;
        swapY[i] = (flowY[i] + (avgY - flowY[i]) * FLOW_DIFFUSE) * FLOW_DECAY;
      }
    }
    flowR.set(swapR); flowX.set(swapX); flowY.set(swapY);
  }

  function sampleFlow(x, y, out) {
    const fx = Math.min(FLOW_COLS - 1, Math.max(0, x / width * FLOW_COLS));
    const fy = Math.min(FLOW_ROWS - 1, Math.max(0, y / height * FLOW_ROWS));
    const i = Math.round(fy) * FLOW_COLS + Math.round(fx);
    out.r = flowR[i]; out.vx = flowX[i]; out.vy = flowY[i];
  }

  /* ── 活动状态 ─────────────────────────────────────────────────── */

  function stepActivity() {
    if (!options.activityEnabled) return;
    activity.phase += 0.02;
    if (activity.state === 'working') {
      // 一道沿水平推进的行波,对应"任务正在被逐段处理"
      const band = (activity.phase * 0.35) % 1.4 - 0.2;
      const px = band * FLOW_COLS;
      for (let r = 0; r < FLOW_ROWS; r += 2) stamp(px, r, 0.5, 0, 0.06);
    }
    if (activity.ripple >= 0) {
      // 完成:一圈从中心扩散的环,推完就散
      activity.ripple += 1.1;
      const cx = FLOW_COLS / 2;
      const cy = FLOW_ROWS / 2;
      const radius = activity.ripple;
      const steps = Math.max(12, Math.round(radius * 6));
      for (let s = 0; s < steps; s += 1) {
        const a = (s / steps) * Math.PI * 2;
        const px = cx + Math.cos(a) * radius;
        const py = cy + Math.sin(a) * radius * 0.6;
        if (px < 0 || px > FLOW_COLS || py < 0 || py > FLOW_ROWS) continue;
        stamp(px, py, Math.cos(a) * 1.6, Math.sin(a) * 1.6, 0.5);
      }
      if (radius > FLOW_COLS * 0.75) { activity.ripple = -1; if (activity.state === 'done') activity.state = 'idle'; }
    }
  }

  /* ── 物理与绘制 ───────────────────────────────────────────────── */

  const sample = { r: 0, vx: 0, vy: 0 };

  function settle() {
    let peak = 0;
    const { x: mx, y: my } = pointer;
    const live = !Number.isNaN(mx) && !Number.isNaN(my);
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      // ① 官网原有的近场斥力,原样保留
      if (live) {
        const dx = node.x - mx;
        const dy = node.y - my;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < INFLUENCE && d > 0.1) {
          const force = (1 - d / INFLUENCE) * PUSH;
          node.vx += (dx / d) * force * PUSH_SCALE;
          node.vy += (dy / d) * force * PUSH_SCALE;
        }
      }

      // ② 新增的远场:流场推着走,搅动因此能传到指针够不到的地方
      if (options.coupling) {
        sampleFlow(node.x, node.y, sample);
        if (sample.r > 0.004) {
          node.vx += sample.vx * sample.r * FLOW_PUSH * 0.01;
          node.vy += sample.vy * sample.r * FLOW_PUSH * 0.01;
          node.heat = Math.max(node.heat, Math.min(1, sample.r));
        }
      }
      node.heat *= 0.94;

      node.vx += SPRING * (node.restX - node.x);
      node.vy += SPRING * (node.restY - node.y);
      node.vx *= DAMPING;
      node.vy *= DAMPING;
      node.x += node.vx;
      node.y += node.vy;
      const speed = Math.abs(node.vx) + Math.abs(node.vy);
      if (speed > peak) peak = speed;
    }
    return peak;
  }

  function edge(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < MIN_EDGE) return;
    const ux = dx / len;
    const uy = dy / len;
    ctx.beginPath();
    ctx.moveTo(a.x + END_GAP * ux, a.y + END_GAP * uy);
    ctx.lineTo(b.x - END_GAP * ux, b.y - END_GAP * uy);
    ctx.stroke();
  }

  function paint() {
    ctx.clearRect(0, 0, width, height);

    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 0.5;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) edge(nodes[r * cols + c], nodes[r * cols + c + 1]);
    }
    for (let c = 0; c < cols; c += 1) {
      for (let r = 0; r < rows - 1; r += 1) edge(nodes[r * cols + c], nodes[(r + 1) * cols + c]);
    }

    const { x: mx, y: my } = pointer;
    const live = !Number.isNaN(mx) && !Number.isNaN(my);
    const hot = activity.ripple >= 0 || activity.state === 'done';
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      let half = DOT_HALF;
      let alpha = 1;
      if (live) {
        const dx = node.x - mx;
        const dy = node.y - my;
        const near = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / INFLUENCE);
        half = DOT_HALF + DOT_GROW * near;
        alpha = 1 + DOT_ALPHA_GAIN * near;
      }
      // 被流场扫过的格子短暂发亮;完成涟漪经过时透出品牌珊瑚色
      if (node.heat > 0.02) {
        half += node.heat * 1.4;
        alpha += node.heat * 1.6;
      }
      ctx.fillStyle = (hot && node.heat > 0.05)
        ? `${palette.accent}${Math.min(0.5, node.heat * 0.6).toFixed(3)})`
        : palette.dot;
      ctx.globalAlpha = alpha;
      ctx.fillRect(node.x - half, node.y - half, half * 2, half * 2);
    }
    ctx.globalAlpha = 1;
  }

  function tick(now) {
    if (document.hidden || !onScreen) { sleeping = true; return; }
    if (now - lastFrame < FRAME) { raf = requestAnimationFrame(tick); return; }
    lastFrame = now - ((now - lastFrame) % FRAME);

    if (canvas.clientWidth !== width || canvas.clientHeight !== height) {
      if (resize()) { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { build(); wake(); }, 150); }
    }

    stepActivity();
    if (options.coupling) stepFlow();
    const peak = settle();
    paint();

    let energy = 0;
    for (let i = 0; i < flowR.length; i += 7) energy += flowR[i];
    if (peak < REST_EPSILON && energy < 0.02 && activity.state === 'idle' && activity.ripple < 0) sleeping = true;
    else raf = requestAnimationFrame(tick);
  }

  function wake() {
    if (calm()) return;
    sleeping = false;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  }

  // 减少动态:只画一帧规整网格,永不接指针,也不接活动状态。
  function paintStatic() {
    if (!resize()) return;
    build();
    pointer.x = NaN; pointer.y = NaN;
    flowR.fill(0); flowX.fill(0); flowY.fill(0);
    paint();
  }

  function stop() {
    cancelAnimationFrame(raf);
    clearTimeout(resizeTimer);
    sleeping = true;
    if (width && height) ctx.clearRect(0, 0, width, height);
  }

  function start() {
    if (calm()) { stop(); return; }
    readPalette();
    if (reduceMotion.matches) { stop(); paintStatic(); return; }
    if (!resize()) return;
    build();
    wake();
  }

  if (!coarse.matches) {
    window.addEventListener('mousemove', (event) => {
      if (reduceMotion.matches || calm()) return;
      const box = canvas.getBoundingClientRect();
      const nx = event.clientX - box.left;
      const ny = event.clientY - box.top;
      if (options.coupling && !Number.isNaN(pointer.x)) injectFlow(pointer.x, pointer.y, nx, ny);
      pointer.px = pointer.x; pointer.py = pointer.y;
      pointer.x = nx; pointer.y = ny;
      wake();
    }, { passive: true });
  }

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (resize()) { build(); wake(); } }, 150);
  }, { passive: true });

  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else start(); });

  // 滚出视口就停,回来再续 —— 首屏之外没人看得见这一层,不该继续烧帧。
  if (window.IntersectionObserver) {
    new IntersectionObserver((entries) => {
      onScreen = entries[0].isIntersecting;
      if (onScreen) wake(); else stop();
    }, { threshold: 0 }).observe(canvas);
  }

  // 主题或外观切换后重新取色并重画;calm 直接停。
  new MutationObserver(() => start())
    .observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-appearance'] });

  reduceMotion.addEventListener('change', start);

  // app.js 用它把真实任务状态接进来
  window.vtGrid = {
    setCoupling(on) { options.coupling = !!on; wake(); },
    setActivity(state) {
      activity.state = state;
      if (state === 'done') { activity.ripple = 0; }
      wake();
    },
    options,
  };

  start();
})();
