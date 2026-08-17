/* Fluid ambient background (WebGL2).

   Port of the shader driving deepseek.com/harness. The GLSL and the dark
   palette are the originals, extracted from the site bundle; the light palette
   is a value-inverted counterpart tuned for this project's light theme.

   Mounts on [data-ambient-canvas] and honours this contract:
     - data-ambient-ready    set once the first frame is on screen
     - data-ambient-fallback set when WebGL2 is unavailable (CSS gradient takes over)
     - stops entirely under data-appearance="calm" (CSS also hides the canvas)
     - renders one static frame under prefers-reduced-motion

   Live tuning from the console: window.dsFluidBg.set({ vignette: 0.2 })
                                 window.dsFluidBg.dump()  -> copyable config */
(() => {
  'use strict';

  const canvas = document.querySelector('[data-ambient-canvas]');
  if (!canvas) return;

  const root = document.documentElement;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const coarsePointer = matchMedia('(hover: none), (pointer: coarse)');
  const darkSystem = matchMedia('(prefers-color-scheme: dark)');

  /* -------------------------------------------------------------------------
     Configuration.

     BASE plus the dark palette is byte-for-byte what deepseek.com/harness ships.
     Anything that reads as light on a dark ground (bloom, vignette, the virtual
     light source) has to be pulled back for the light palette, otherwise it
     blows out to flat white. */

  const BASE = {
    speed: 28,
    scale: 1.77,
    offsetX: -124,
    offsetY: -48,
    grain: 0.005,
    // Mouse flowmap: a brush painted into a decaying velocity buffer.
    mouseRadius: 0.09,
    mouseStrength: 1.8,
    mouseSmoothing: 0.1,
    mouseVelocity: 0.2,
    decay: 0.925,
    distortBoost: 2.2,
    swirlBoost: 0.8,
    lightX: 0.72,
    lightY: 0.46,
    lightFollow: 0.63,
  };

  const PALETTES = {
    // Original. Two blacks bracket the blues; #eed8aa is the single warm accent
    // that the whole look hangs on — do not neutralise it.
    dark: {
      colors: ['#000000', '#1A3870', '#204a7e', '#eed8aa', '#000000'],
      glowColors: ['#fff7d1', '#538dca', '#2d448b'],
      glowIntensity: 0.13,
      lightCore: 0.14,
      lightHalo: 0.2,
      vignette: 0.56,
      bloomThreshold: 0.61,
      bloomRange: 0.18,
      bloomStrength: 0.4,
    },
    // Value-inverted, hue relationships kept. The warm accent survives; bloom
    // and the light source drop hard because the ground is already bright, and
    // the mouse glow goes deeper rather than brighter so it stays visible.
    light: {
      colors: ['#f2f4f5', '#c2d6e8', '#9dbcd8', '#e8d5a8', '#eef1f2'],
      glowColors: ['#fdf3d4', '#7fa8d0', '#4a6ea8'],
      glowIntensity: 0.22,
      lightCore: 0.06,
      lightHalo: 0.1,
      vignette: 0.14,
      bloomThreshold: 0.88,
      bloomRange: 0.1,
      bloomStrength: 0.12,
    },
  };

  /* deepseek.com/harness also disables pointer interaction on Windows outright.
     Kept as a switch rather than a default: it is a silent feature loss for a
     large share of visitors, and nothing about the look depends on it. */
  const DISABLE_INTERACTION_ON_WINDOWS = false;

  const MAX_DPR = 1.5;
  const FLOWMAP_DIVISOR = 4;

  /* The original is hard-locked to 30fps. That is fine for the drifting field
     but too coarse for the cursor wake, so the pointer gets 60fps for a short
     window after it moves. All the per-frame constants below (decay, both
     smoothing factors) are therefore rescaled by elapsed time, otherwise the
     trail would be half as long at 60fps as at 30fps. */
  const BASE_TICK = 1000 / 30;
  const IDLE_INTERVAL = 1000 / 30;
  const ACTIVE_INTERVAL = 1000 / 60;
  const ACTIVE_WINDOW_MS = 520;

  const overrides = {};

  function config() {
    const theme = root.dataset.theme || 'system';
    const resolved = theme === 'system' ? (darkSystem.matches ? 'dark' : 'light') : theme;
    return Object.assign({}, BASE, PALETTES[resolved] || PALETTES.dark, overrides);
  }

  /* ---------------------------------------------------------------------- */

  const VERT = `#version 300 es
in vec4 a_position;
out vec2 vUv;
void main() {
  vUv = a_position.xy * 0.5 + 0.5;
  gl_Position = a_position;
}
`;

  /* Flowmap pass. r = brush influence, gb = mouse velocity encoded around 0.5.
     Everything decays each frame, which is what produces the trailing wake. */
  const FRAG_FLOW = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D u_prev;
uniform vec2 u_mouse;
uniform vec2 u_mousePrev;
uniform vec2 u_velocity;
uniform float u_brushRadius;
uniform float u_brushStrength;
uniform float u_decay;
out vec4 fragColor;

void main() {
  vec4 prev = texture(u_prev, vUv);

  prev.r *= u_decay;
  prev.gb = mix(vec2(0.5), prev.gb, u_decay);

  // Distance to the segment the cursor swept this frame rather than to a single
  // point. Stamping a point per frame leaves one bead per frame as soon as the
  // pointer outruns the brush, and the per-frame decay makes each bead a
  // visibly different brightness - the trail reads as a chain, not a wake.
  vec2 pa = vUv - u_mousePrev;
  vec2 ba = u_mouse - u_mousePrev;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float dist = length(pa - ba * h);

  float influence = exp(-dist * dist / (u_brushRadius * u_brushRadius * 0.5));
  influence = max(0.0, influence - 0.01);

  float speed = length(u_velocity);
  float presenceStrength = u_brushStrength * 0.3;
  float velBonus = min(speed * 3.0, 0.7) * u_brushStrength;
  float totalStrength = presenceStrength + velBonus;

  prev.r = max(prev.r, influence * totalStrength);
  float blendAmt = influence * min(totalStrength, 0.4) * 0.3;
  prev.g = mix(prev.g, clamp(u_velocity.x * 2.0 + 0.5, 0.0, 1.0), blendAmt);
  prev.b = mix(prev.b, clamp(u_velocity.y * 2.0 + 0.5, 0.0, 1.0), blendAmt);

  fragColor = prev;
}
`;

  /* Main pass. Two-level domain warping over simplex noise, curl nudge, five
     colour stops, then self-luminant bloom, a virtual warm light and vignette. */
  const FRAG_FLUID = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec3 u_c1, u_c2, u_c3, u_c4, u_c5;
uniform float u_scale;
uniform vec2 u_offset;
uniform float u_grain;
uniform sampler2D u_flowmap;
uniform float u_distortBoost;
uniform float u_swirlBoost;
uniform float u_glowIntensity;
uniform vec3 u_glowColor1;
uniform vec3 u_glowColor2;
uniform vec3 u_glowColor3;
uniform vec2 u_lightPos;
uniform float u_lightCore;
uniform float u_lightHalo;
uniform float u_vignette;
uniform float u_bloomThreshold;
uniform float u_bloomRange;
uniform float u_bloomStrength;
out vec4 fragColor;

vec3 mod289v3(vec3 x){return x-floor(x*(1./289.))*289.;}
vec4 mod289v4(vec4 x){return x-floor(x*(1./289.))*289.;}
vec4 permute(vec4 x){return mod289v4(((x*34.)+1.)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-.85373472095314*r;}

float snoise(vec3 v){
  const vec2 C=vec2(1./6.,1./3.);
  const vec4 D=vec4(0.,.5,1.,2.);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=mod289v3(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.,i1.z,i2.z,1.))+i.y+vec4(0.,i1.y,i2.y,1.))+i.x+vec4(0.,i1.x,i2.x,1.));
  float n_=.142857142857;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.+1.;
  vec4 s1=floor(b1)*2.+1.;
  vec4 sh=-step(h,vec4(0.));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);
  m=m*m;
  return 42.*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}

float hash(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}

float fbm(vec3 p){
  float v=0.,amp=.6;vec3 shift=vec3(100.);
  for(int i=0;i<1;i++){v+=amp*snoise(p);p=p*2.+shift;amp*=.4;}
  return v;
}

float fluidNoise(vec2 uv,float t){
  float n1=fbm(vec3(uv*.6,t*.06));
  float n2=fbm(vec3(uv*.6+5.2,t*.06+1.3));
  vec2 w1=vec2(n1,n2)*.6;
  float n3=fbm(vec3((uv+w1)*.7+1.7,t*.05+3.1));
  float n4=fbm(vec3((uv+w1)*.7+9.2,t*.05+5.7));
  vec2 w2=vec2(n3,n4)*.5;
  return fbm(vec3((uv+w1+w2)*.5,t*.04));
}

vec2 curlish(vec2 uv,float t){
  float eps=.02;
  float n=snoise(vec3(uv*.8,t));
  float nx=snoise(vec3((uv+vec2(eps,0.))*.8,t));
  float ny=snoise(vec3((uv+vec2(0.,eps))*.8,t));
  return vec2(-(ny-n)/eps,(nx-n)/eps)*.003;
}

void main(){
  float aspect=u_resolution.x/u_resolution.y;
  vec2 uv=gl_FragCoord.xy/u_resolution;
  vec2 suv=vec2(uv.x*aspect, uv.y) * u_scale + u_offset;
  float t=u_time;

  vec4 flow = texture(u_flowmap, uv);
  float influence = flow.r;
  vec2 flowDir = (flow.gb - 0.5) * 2.0;

  suv += flowDir * influence * u_distortBoost * 0.8;

  float swirlAngle = influence * u_swirlBoost * 2.5;
  float cs = cos(swirlAngle), sn = sin(swirlAngle);
  vec2 delta = suv - vec2(uv.x * aspect, uv.y) * u_scale;
  suv += (mat2(cs, sn, -sn, cs) * delta - delta) * influence;

  vec2 curl=curlish(suv,t*.04);
  vec2 uvD=suv+curl*12.;
  float f=fluidNoise(uvD,t);
  float swirl=snoise(vec3(uvD*.8+f*1.5,t*.035))*.5+.5;
  float n=f*.5+.5;
  vec3 col=mix(u_c1,u_c2,smoothstep(.2,.5,n));
  col=mix(col,u_c3,smoothstep(.35,.65,n+swirl*.25));
  col=mix(col,u_c4,smoothstep(.6,.85,swirl)*.55);
  col=mix(col,u_c5,smoothstep(.5,.8,n*swirl)*.35);

  float glow = smoothstep(0.0, 0.8, influence);
  float glowNoise = snoise(vec3(uvD * 1.5, t * 0.08)) * 0.5 + 0.5;
  float glowDist = smoothstep(0.0, 1.0, influence);
  vec3 glowMix = mix(u_glowColor3, u_glowColor2, glowDist);
  glowMix = mix(glowMix, u_glowColor1, glowDist * glowNoise);
  col = mix(col, glowMix, glow * u_glowIntensity);

  if(u_grain>0.0){
    vec2 flowOffset = (uvD - suv) * u_resolution.y;
    vec2 gp = floor((gl_FragCoord.xy + flowOffset) / 5.0);
    float gr=hash(gp)*2.-1.;
    col+=gr*u_grain;
  }

  float luma=dot(col,vec3(.299,.587,.114));
  float bloom=smoothstep(u_bloomThreshold-u_bloomRange,u_bloomThreshold+u_bloomRange,luma);
  col+=(col*.85+vec3(.15,.145,.13))*bloom*u_bloomStrength;

  float ld=length((uv-u_lightPos)*vec2(aspect,1.));
  float core=exp(-ld*ld*4.5);
  float halo=exp(-ld*1.8);
  col+=vec3(1.,.97,.9)*core*u_lightCore+vec3(.72,.8,1.)*halo*u_lightHalo;

  float vig=1.-smoothstep(.35,.75,length(uv-.5));
  col=mix(col*(1.-u_vignette),col,vig);
  fragColor=vec4(col,1.);
}
`;

  /* ---------------------------------------------------------------------- */

  function hexToRgb(hex) {
    const v = String(hex).replace('#', '');
    const full = v.length === 3 ? v.split('').map((c) => c + c).join('') : v;
    const int = parseInt(full, 16);
    if (!Number.isFinite(int)) return [0, 0, 0];
    return [((int >> 16) & 255) / 255, ((int >> 8) & 255) / 255, (int & 255) / 255];
  }

  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: false,
    powerPreference: 'low-power',
  });

  if (!gl) {
    canvas.dataset.ambientFallback = '';
    return;
  }

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('ds-fluid-bg shader:', gl.getShaderInfoLog(shader));
      return null;
    }
    return shader;
  }

  function link(fragSource) {
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, fragSource);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('ds-fluid-bg link:', gl.getProgramInfoLog(program));
      return null;
    }
    return program;
  }

  const flowProgram = link(FRAG_FLOW);
  const fluidProgram = link(FRAG_FLUID);
  if (!flowProgram || !fluidProgram) {
    canvas.dataset.ambientFallback = '';
    return;
  }

  function uniforms(program, names) {
    const map = {};
    names.forEach((name) => { map[name] = gl.getUniformLocation(program, 'u_' + name); });
    return map;
  }

  const flowU = uniforms(flowProgram, ['prev', 'mouse', 'mousePrev', 'velocity', 'brushRadius', 'brushStrength', 'decay']);
  const fluidU = uniforms(fluidProgram, [
    'time', 'resolution', 'c1', 'c2', 'c3', 'c4', 'c5', 'scale', 'offset', 'grain',
    'flowmap', 'distortBoost', 'swirlBoost', 'glowIntensity',
    'glowColor1', 'glowColor2', 'glowColor3',
    'lightPos', 'lightCore', 'lightHalo', 'vignette',
    'bloomThreshold', 'bloomRange', 'bloomStrength',
  ]);

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  function bindQuad(program) {
    const loc = gl.getAttribLocation(program, 'a_position');
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  function makeTarget(w, h, pixels) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels || null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex };
  }

  let width = 0;
  let height = 0;
  let flowWidth = 0;
  let flowHeight = 0;
  let targetA = null;
  let targetB = null;
  let swap = false;

  function allocate() {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (w === width && h === height && targetA) return;

    width = w;
    height = h;
    canvas.width = width;
    canvas.height = height;
    flowWidth = Math.max(1, Math.round(width / FLOWMAP_DIVISOR));
    flowHeight = Math.max(1, Math.round(height / FLOWMAP_DIVISOR));

    // Neutral flowmap: no influence, velocity centred on 0.5.
    const seed = new Uint8Array(flowWidth * flowHeight * 4);
    for (let i = 0; i < flowWidth * flowHeight; i += 1) {
      seed[4 * i] = 0;
      seed[4 * i + 1] = 128;
      seed[4 * i + 2] = 128;
      seed[4 * i + 3] = 255;
    }

    if (targetA) {
      gl.deleteTexture(targetA.tex); gl.deleteFramebuffer(targetA.fbo);
      gl.deleteTexture(targetB.tex); gl.deleteFramebuffer(targetB.fbo);
    }
    targetA = makeTarget(flowWidth, flowHeight, seed);
    targetB = makeTarget(flowWidth, flowHeight, seed);
  }

  /* ---------------------------------------------------------------------- */

  const isWindows = navigator.userAgentData
    ? navigator.userAgentData.platform === 'Windows'
    : navigator.userAgent.includes('Windows');

  const pointer = { x: 0.5, y: 0.5, smoothX: 0.5, smoothY: 0.5, prevX: 0.5, prevY: 0.5, svx: 0, svy: 0 };
  let lastPointerMove = -Infinity;

  function interactive() {
    return !coarsePointer.matches && !(DISABLE_INTERACTION_ON_WINDOWS && isWindows);
  }

  function trackPointer(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointer.x = (event.clientX - rect.left) / rect.width;
    pointer.y = 1 - (event.clientY - rect.top) / rect.height;
    lastPointerMove = performance.now();
  }

  let start = performance.now();
  let frame = 0;
  let lastFrame = 0;
  let ready = false;
  let contextLost = false;

  function active() {
    return !contextLost
      && root.dataset.appearance !== 'calm'
      && !document.hidden;
  }

  function draw(now, step) {
    const cfg = config();
    allocate();

    // step == 1 means "one 30fps tick". Clamped so a tab returning from the
    // background does not decay the whole buffer in a single frame.
    const tick = Math.min(Math.max(step || 1, 0.1), 4);
    const smoothing = 1 - Math.pow(1 - cfg.mouseSmoothing, tick);
    const velocity = 1 - Math.pow(1 - cfg.mouseVelocity, tick);

    pointer.prevX = pointer.smoothX;
    pointer.prevY = pointer.smoothY;
    pointer.smoothX += (pointer.x - pointer.smoothX) * smoothing;
    pointer.smoothY += (pointer.y - pointer.smoothY) * smoothing;
    pointer.svx += ((pointer.x - pointer.smoothX) * 0.5 - pointer.svx) * velocity;
    pointer.svy += ((pointer.y - pointer.smoothY) * 0.5 - pointer.svy) * velocity;

    const canInteract = interactive();
    const read = swap ? targetA : targetB;
    const write = swap ? targetB : targetA;
    swap = !swap;

    // Pass 1 - advance the flowmap.
    gl.bindFramebuffer(gl.FRAMEBUFFER, write.fbo);
    gl.viewport(0, 0, flowWidth, flowHeight);
    gl.useProgram(flowProgram);
    bindQuad(flowProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, read.tex);
    gl.uniform1i(flowU.prev, 0);
    gl.uniform2f(flowU.mouse, pointer.smoothX, pointer.smoothY);
    gl.uniform2f(flowU.mousePrev, pointer.prevX, pointer.prevY);
    gl.uniform2f(flowU.velocity, pointer.svx, pointer.svy);
    gl.uniform1f(flowU.brushRadius, cfg.mouseRadius);
    gl.uniform1f(flowU.brushStrength, canInteract ? cfg.mouseStrength : 0);
    gl.uniform1f(flowU.decay, Math.pow(cfg.decay, tick));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 2 - composite.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(fluidProgram);
    bindQuad(fluidProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, write.tex);
    gl.uniform1i(fluidU.flowmap, 0);

    const time = (now - start) * 0.001 * (cfg.speed / 100);
    gl.uniform1f(fluidU.time, time);
    gl.uniform2f(fluidU.resolution, width, height);
    gl.uniform1f(fluidU.scale, cfg.scale);
    gl.uniform2f(fluidU.offset, cfg.offsetX / 100, cfg.offsetY / 100);
    gl.uniform1f(fluidU.grain, cfg.grain);
    gl.uniform1f(fluidU.distortBoost, cfg.distortBoost);
    gl.uniform1f(fluidU.swirlBoost, cfg.swirlBoost);

    const colors = cfg.colors;
    ['c1', 'c2', 'c3', 'c4', 'c5'].forEach((key, i) => {
      const rgb = hexToRgb(colors[i] || colors[colors.length - 1]);
      gl.uniform3f(fluidU[key], rgb[0], rgb[1], rgb[2]);
    });
    ['glowColor1', 'glowColor2', 'glowColor3'].forEach((key, i) => {
      const rgb = hexToRgb(cfg.glowColors[i]);
      gl.uniform3f(fluidU[key], rgb[0], rgb[1], rgb[2]);
    });
    gl.uniform1f(fluidU.glowIntensity, cfg.glowIntensity);

    const follow = canInteract ? cfg.lightFollow : 0;
    gl.uniform2f(fluidU.lightPos, cfg.lightX + (pointer.smoothX - cfg.lightX) * follow, cfg.lightY);
    // The virtual light source reads as a smear on touch screens with no cursor.
    gl.uniform1f(fluidU.lightCore, coarsePointer.matches ? 0 : cfg.lightCore);
    gl.uniform1f(fluidU.lightHalo, coarsePointer.matches ? 0 : cfg.lightHalo);
    gl.uniform1f(fluidU.vignette, cfg.vignette);
    gl.uniform1f(fluidU.bloomThreshold, cfg.bloomThreshold);
    gl.uniform1f(fluidU.bloomRange, cfg.bloomRange);
    gl.uniform1f(fluidU.bloomStrength, cfg.bloomStrength);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (!ready) {
      ready = true;
      canvas.removeAttribute('data-ambient-fallback');
      canvas.dataset.ambientReady = '';
    }
  }

  function loop(now) {
    frame = requestAnimationFrame(loop);
    const interval = now - lastPointerMove < ACTIVE_WINDOW_MS ? ACTIVE_INTERVAL : IDLE_INTERVAL;
    const elapsed = now - lastFrame;
    if (elapsed < interval) return;
    // Phase-aligned so the cadence does not drift against the display refresh.
    lastFrame = now - (elapsed % interval);
    draw(now, elapsed / BASE_TICK);
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }

  function restart() {
    stop();
    if (!active()) return;
    lastFrame = performance.now();
    if (reduceMotion.matches) {
      // One settled frame instead of motion.
      draw(start + 4000, 1);
      return;
    }
    frame = requestAnimationFrame(loop);
  }

  /* ---------------------------------------------------------------------- */

  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    contextLost = true;
    stop();
    canvas.removeAttribute('data-ambient-ready');
    canvas.dataset.ambientFallback = '';
  });

  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    ready = false;
    width = 0;
    height = 0;
    targetA = null;
    restart();
  });

  addEventListener('resize', () => { if (active()) restart(); }, { passive: true });
  addEventListener('mousemove', trackPointer, { passive: true });
  document.addEventListener('visibilitychange', restart);
  reduceMotion.addEventListener('change', restart);
  coarsePointer.addEventListener('change', restart);
  darkSystem.addEventListener('change', restart);
  new MutationObserver(restart).observe(root, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-appearance'],
  });

  // Console tuning surface. Nothing else should depend on this.
  window.dsFluidBg = {
    set(patch) { Object.assign(overrides, patch); restart(); return config(); },
    // 平滑调参:只改逐帧读取的 uniform,不重建 WebGL 上下文,因此切换状态不会闪。
    tune(patch) { Object.assign(overrides, patch); return config(); },
    reset() { Object.keys(overrides).forEach((k) => delete overrides[k]); restart(); },
    get: config,
    dump() { return JSON.stringify(config(), null, 2); },
  };

  start = performance.now();
  restart();
})();
