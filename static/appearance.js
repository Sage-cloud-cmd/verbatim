(() => {
  'use strict';

  const APPEARANCE_KEY = 'vt-appearance';
  const THEME_KEY = 'vt-theme';
  const appearances = new Set(['glass', 'calm']);
  const themes = new Set(['system', 'light', 'dark']);
  const root = document.documentElement;
  const opticShellSelector = '.sidebar,.continue-card,.import-card,.create-guide';
  const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const reducedTransparencyQuery = matchMedia('(prefers-reduced-transparency: reduce)');
  const finePointerQuery = matchMedia('(hover: hover) and (pointer: fine)');
  let overlay = null;
  let returnFocus = null;
  let opticFrame = 0;
  let opticBound = false;
  let ambientFrame = 0;
  let ambientBound = false;
  let ambientTargetX = 0;
  let ambientTargetY = 0;
  let ambientCurrentX = 0;
  let ambientCurrentY = 0;

  function canUseOpticLight() {
    return currentAppearance() === 'glass'
      && finePointerQuery.matches
      && !reducedMotionQuery.matches
      && !reducedTransparencyQuery.matches;
  }

  function clearOpticLight(shell) {
    shell.removeAttribute('data-optic-shell');
    shell.removeAttribute('data-optic-hover');
    shell.style.removeProperty('--vt-light-x');
    shell.style.removeProperty('--vt-light-y');
    shell.style.removeProperty('--vt-card-tilt-x');
    shell.style.removeProperty('--vt-card-tilt-y');
    shell.style.removeProperty('--vt-card-shift-x');
    shell.style.removeProperty('--vt-card-shift-y');
  }

  function clearAmbientLight() {
    cancelAnimationFrame(ambientFrame);
    ambientFrame = 0;
    ambientTargetX = 0;
    ambientTargetY = 0;
    ambientCurrentX = 0;
    ambientCurrentY = 0;
    root.style.removeProperty('--vt-ambient-x');
    root.style.removeProperty('--vt-ambient-y');
  }

  function settleAmbientLight() {
    ambientCurrentX += (ambientTargetX - ambientCurrentX) * 0.13;
    ambientCurrentY += (ambientTargetY - ambientCurrentY) * 0.13;
    root.style.setProperty('--vt-ambient-x', `${ambientCurrentX.toFixed(2)}px`);
    root.style.setProperty('--vt-ambient-y', `${ambientCurrentY.toFixed(2)}px`);
    if (Math.abs(ambientTargetX - ambientCurrentX) > 0.08 || Math.abs(ambientTargetY - ambientCurrentY) > 0.08) {
      ambientFrame = requestAnimationFrame(settleAmbientLight);
    } else {
      ambientFrame = 0;
    }
  }

  function updateAmbientLight(event) {
    if (!canUseOpticLight()) return;
    ambientTargetX = ((event.clientX / Math.max(1, window.innerWidth)) - 0.5) * 14;
    ambientTargetY = ((event.clientY / Math.max(1, window.innerHeight)) - 0.5) * 10;
    if (!ambientFrame) ambientFrame = requestAnimationFrame(settleAmbientLight);
  }

  function syncAmbientLight() {
    if (!canUseOpticLight()) {
      clearAmbientLight();
      return;
    }
    if (!ambientBound) {
      window.addEventListener('pointermove', updateAmbientLight, { passive: true });
      ambientBound = true;
    }
  }

  function updateOpticLight(event) {
    if (!canUseOpticLight()) return;
    const shell = event.currentTarget;
    const rect = shell.getBoundingClientRect();
    const x = Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100));
    const y = Math.min(100, Math.max(0, ((event.clientY - rect.top) / rect.height) * 100));
    cancelAnimationFrame(opticFrame);
    opticFrame = requestAnimationFrame(() => {
      opticFrame = 0;
      shell.style.setProperty('--vt-light-x', `${x.toFixed(1)}%`);
      shell.style.setProperty('--vt-light-y', `${y.toFixed(1)}%`);
      if (shell.matches('.continue-card')) {
        const offsetX = (x - 50) / 50;
        const offsetY = (y - 50) / 50;
        shell.style.setProperty('--vt-card-tilt-x', `${(-offsetY * 0.72).toFixed(3)}deg`);
        shell.style.setProperty('--vt-card-tilt-y', `${(offsetX * 0.72).toFixed(3)}deg`);
        shell.style.setProperty('--vt-card-shift-x', `${(offsetX * 1.4).toFixed(2)}px`);
        shell.style.setProperty('--vt-card-shift-y', `${(offsetY * 1.1).toFixed(2)}px`);
      }
      shell.dataset.opticHover = '';
    });
  }

  function resetOpticLight(event) {
    const shell = event.currentTarget;
    cancelAnimationFrame(opticFrame);
    opticFrame = 0;
    shell.removeAttribute('data-optic-hover');
    shell.style.setProperty('--vt-light-x', '50%');
    shell.style.setProperty('--vt-light-y', '22%');
    if (shell.matches('.continue-card')) {
      shell.style.setProperty('--vt-card-tilt-x', '0deg');
      shell.style.setProperty('--vt-card-tilt-y', '0deg');
      shell.style.setProperty('--vt-card-shift-x', '0px');
      shell.style.setProperty('--vt-card-shift-y', '0px');
    }
  }

  function syncOpticLight() {
    const shells = [...document.querySelectorAll(opticShellSelector)];
    if (!canUseOpticLight()) {
      shells.forEach(clearOpticLight);
      syncAmbientLight();
      return;
    }
    shells.forEach((shell) => {
      shell.dataset.opticShell = '';
      if (!shell.style.getPropertyValue('--vt-light-x')) resetOpticLight({ currentTarget: shell });
      if (!opticBound) {
        shell.addEventListener('pointermove', updateOpticLight, { passive: true });
        shell.addEventListener('pointerleave', resetOpticLight, { passive: true });
      }
    });
    opticBound = true;
    syncAmbientLight();
  }

  function safeGet(key, fallback) {
    try { return localStorage.getItem(key) || fallback; } catch (_) { return fallback; }
  }

  function safeSet(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* Private browsing may disable storage. */ }
  }

  function currentAppearance() {
    const value = root.dataset.appearance || safeGet(APPEARANCE_KEY, 'glass');
    return appearances.has(value) ? value : 'glass';
  }

  function currentTheme() {
    const value = root.dataset.theme || safeGet(THEME_KEY, 'system');
    return themes.has(value) ? value : 'system';
  }

  function resolvedTheme(theme) {
    return theme === 'system'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : theme;
  }

  function apply(appearance, theme, persist = true) {
    const nextAppearance = appearances.has(appearance) ? appearance : 'glass';
    const nextTheme = themes.has(theme) ? theme : 'system';
    root.dataset.appearance = nextAppearance;
    root.dataset.theme = nextTheme;
    root.style.colorScheme = nextTheme === 'system' ? 'light dark' : nextTheme;
    if (persist) {
      safeSet(APPEARANCE_KEY, nextAppearance);
      safeSet(THEME_KEY, nextTheme);
    }
    const resolved = resolvedTheme(nextTheme);
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
      meta.content = resolved === 'dark' ? '#0f141b' : '#f3f5f7';
    });
    document.querySelectorAll('[data-appearance-current]').forEach((node) => {
      node.textContent = nextAppearance === 'glass' ? '液态玻璃' : '静谧简洁';
    });
    syncDialog();
    syncOpticLight();
  }

  function syncDialog() {
    if (!overlay) return;
    overlay.querySelectorAll('[data-appearance-option]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.appearanceOption === currentAppearance()));
    });
    overlay.querySelectorAll('[data-theme-option]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.themeOption === currentTheme()));
    });
  }

  function closeDialog() {
    if (!overlay) return;
    overlay.hidden = true;
    document.body.style.removeProperty('overflow');
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
  }

  function ensureDialog() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'appearance-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
      <section class="appearance-dialog" role="dialog" aria-modal="true" aria-labelledby="appearance-title" aria-describedby="appearance-description">
        <header class="appearance-dialog-head">
          <div><h2 id="appearance-title">外观</h2><p id="appearance-description">选择适合当前设备和阅读习惯的界面。</p></div>
          <button class="appearance-close" type="button" aria-label="关闭外观设置">×</button>
        </header>
        <div class="appearance-group">
          <span>界面材质</span>
          <div class="appearance-options">
            <button class="appearance-option" type="button" data-appearance-option="glass" aria-pressed="false"><strong>液态玻璃</strong><small>通透、有层次，保留项目的 iOS 风格。</small></button>
            <button class="appearance-option" type="button" data-appearance-option="calm" aria-pressed="false"><strong>静谧简洁</strong><small>减少透明效果，适合低性能设备和长时间阅读。</small></button>
          </div>
        </div>
        <div class="appearance-group">
          <span>明暗模式</span>
          <div class="theme-options" role="group" aria-label="明暗模式">
            <button class="theme-option" type="button" data-theme-option="system" aria-pressed="false">跟随系统</button>
            <button class="theme-option" type="button" data-theme-option="light" aria-pressed="false">浅色</button>
            <button class="theme-option" type="button" data-theme-option="dark" aria-pressed="false">深色</button>
          </div>
        </div>
        <p class="appearance-foot">设置立即生效，并保存在当前浏览器中。</p>
      </section>`;
    document.body.appendChild(overlay);
    overlay.querySelector('.appearance-close').addEventListener('click', closeDialog);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeDialog();
      const appearanceButton = event.target.closest('[data-appearance-option]');
      if (appearanceButton) apply(appearanceButton.dataset.appearanceOption, currentTheme());
      const themeButton = event.target.closest('[data-theme-option]');
      if (themeButton) apply(currentAppearance(), themeButton.dataset.themeOption);
    });
    return overlay;
  }

  function openDialog(trigger) {
    returnFocus = trigger;
    const dialog = ensureDialog();
    syncDialog();
    dialog.hidden = false;
    document.body.style.overflow = 'hidden';
    dialog.querySelector('.appearance-close').focus();
  }

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-appearance-settings]');
    if (trigger) openDialog(trigger);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && overlay && !overlay.hidden) closeDialog();
    if (event.key === 'Tab' && overlay && !overlay.hidden) {
      const focusable = [...overlay.querySelectorAll('button:not(:disabled)')];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  window.addEventListener('storage', (event) => {
    if (event.key === APPEARANCE_KEY || event.key === THEME_KEY) {
      apply(safeGet(APPEARANCE_KEY, 'glass'), safeGet(THEME_KEY, 'system'), false);
    }
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (currentTheme() === 'system') apply(currentAppearance(), 'system', false);
  });
  [reducedMotionQuery, reducedTransparencyQuery, finePointerQuery].forEach((query) => {
    query.addEventListener?.('change', () => {
      syncOpticLight();
      syncAmbientLight();
    });
  });

  apply(currentAppearance(), currentTheme(), false);
})();
