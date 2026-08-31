(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const DURATION = 904;
  const THEME_KEY = "vt-prototype-b3-theme";

  const state = {
    currentTime: 38,
    playing: false,
    playerExpanded: true,
    playTimer: null,
    toastTimer: null,
    replyTimer: null,
  };

  const toast = $("#toast");
  const playerStage = $("#player-stage");
  const frame = $("#player-frame");
  const collapsedPlayer = $("#collapsed-player");
  const progressInputs = [$("#media-progress"), $("#collapsed-media-progress")];
  const timeLabels = [$("#media-time"), $("#collapsed-media-time")];
  const playButtons = [$("#play-toggle"), $("#collapsed-play-toggle")];

  function showToast(message, duration = 2400) {
    if (!toast) return;
    window.clearTimeout(state.toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    state.toastTimer = window.setTimeout(() => {
      toast.hidden = true;
    }, duration);
  }

  function formatTime(seconds) {
    const safe = Math.max(0, Math.min(DURATION, Math.round(Number(seconds) || 0)));
    const minutes = Math.floor(safe / 60);
    const remainder = safe % 60;
    return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }

  function updateTranscriptPosition() {
    const rows = $$(".transcript-row[data-seek]");
    let current = rows[0] || null;
    rows.forEach((row) => {
      if (Number(row.dataset.seek) <= state.currentTime) current = row;
    });
    rows.forEach((row) => {
      const selected = row === current;
      row.classList.toggle("is-current", selected);
      if (selected) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
  }

  function syncPlayer() {
    progressInputs.forEach((input) => {
      if (input) input.value = String(Math.round(state.currentTime));
    });
    const label = `${formatTime(state.currentTime)} / ${formatTime(DURATION)}`;
    timeLabels.forEach((element) => {
      if (element) element.textContent = label;
    });
    playButtons.forEach((button) => {
      if (!button) return;
      button.setAttribute("aria-pressed", String(state.playing));
      button.setAttribute("aria-label", state.playing ? "暂停视频" : "播放视频");
    });
    if (frame) frame.dataset.playing = String(state.playing);
    updateTranscriptPosition();
  }

  function stopPlaybackTimer() {
    if (!state.playTimer) return;
    window.clearInterval(state.playTimer);
    state.playTimer = null;
  }

  function setPlaying(playing) {
    state.playing = Boolean(playing);
    stopPlaybackTimer();
    if (state.playing) {
      state.playTimer = window.setInterval(() => {
        if (state.currentTime >= DURATION) {
          state.currentTime = DURATION;
          setPlaying(false);
          showToast("原型播放已到结尾");
          return;
        }
        state.currentTime += 1;
        syncPlayer();
      }, 1000);
    }
    syncPlayer();
  }

  function seek(seconds, revealPlayer = false) {
    state.currentTime = Math.max(0, Math.min(DURATION, Number(seconds) || 0));
    syncPlayer();
    if (revealPlayer && window.matchMedia("(max-width: 760px)").matches) {
      setMobilePane("transcript");
      window.requestAnimationFrame(() => {
        const target = state.playerExpanded ? playerStage : collapsedPlayer;
        target?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
    }
  }

  function setPlayerExpanded(expanded) {
    state.playerExpanded = Boolean(expanded);
    playerStage.hidden = !state.playerExpanded;
    collapsedPlayer.hidden = state.playerExpanded;
    const collapseButton = $("#player-toggle");
    if (collapseButton) collapseButton.setAttribute("aria-expanded", String(state.playerExpanded));
    showToast(state.playerExpanded ? "视频画面已展开" : "视频画面已收起，播放仍可继续");
  }

  function setupTabs(buttonSelector, panelPrefix, afterActivate) {
    const tabs = $$(buttonSelector);

    function activate(tab, focus = false) {
      tabs.forEach((candidate) => {
        const active = candidate === tab;
        candidate.setAttribute("aria-selected", String(active));
        candidate.tabIndex = active ? 0 : -1;
        const key = candidate.dataset.leftTab || candidate.dataset.aiTab;
        const panel = $(`#${panelPrefix}${key}`);
        if (panel) panel.hidden = !active;
      });
      if (focus) tab.focus();
      afterActivate?.(tab);
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => activate(tab));
      tab.addEventListener("keydown", (event) => {
        let targetIndex = null;
        if (event.key === "ArrowRight") targetIndex = (index + 1) % tabs.length;
        if (event.key === "ArrowLeft") targetIndex = (index - 1 + tabs.length) % tabs.length;
        if (event.key === "Home") targetIndex = 0;
        if (event.key === "End") targetIndex = tabs.length - 1;
        if (targetIndex === null) return;
        event.preventDefault();
        activate(tabs[targetIndex], true);
      });
    });
  }

  function setMobilePane(pane) {
    const showAI = pane === "ai";
    document.body.classList.toggle("mobile-pane-ai", showAI);
    $$('[data-mobile-pane]').forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.mobilePane === pane));
    });
  }

  function installDivider() {
    const divider = $("#prototype-divider");
    const workspace = $("#prototype-workspace");
    if (!divider || !workspace) return;
    const min = Number(divider.getAttribute("aria-valuemin")) || 34;
    const max = Number(divider.getAttribute("aria-valuemax")) || 56;

    function setDivider(percent) {
      const value = Math.max(min, Math.min(max, Number(percent) || 43));
      document.documentElement.style.setProperty("--left-size", `${value}%`);
      divider.setAttribute("aria-valuenow", String(Math.round(value)));
    }

    divider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      divider.setPointerCapture(event.pointerId);
      document.body.classList.add("is-resizing");
    });

    divider.addEventListener("pointermove", (event) => {
      if (!divider.hasPointerCapture(event.pointerId)) return;
      const rect = workspace.getBoundingClientRect();
      setDivider(((event.clientX - rect.left) / rect.width) * 100);
    });

    function releasePointer(event) {
      if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
      document.body.classList.remove("is-resizing");
    }

    divider.addEventListener("pointerup", releasePointer);
    divider.addEventListener("pointercancel", releasePointer);
    divider.addEventListener("dblclick", () => setDivider(43));
    divider.addEventListener("keydown", (event) => {
      const current = Number(divider.getAttribute("aria-valuenow")) || 43;
      const step = event.shiftKey ? 3 : 1;
      let next = null;
      if (event.key === "ArrowLeft") next = current - step;
      if (event.key === "ArrowRight") next = current + step;
      if (event.key === "Home") next = min;
      if (event.key === "End") next = max;
      if (next === null) return;
      event.preventDefault();
      setDivider(next);
    });
  }

  function currentTheme() {
    return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  }

  function applyTheme(theme, persist = true) {
    const resolved = theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = resolved;
    const toggle = $("#theme-toggle");
    const nextLabel = resolved === "dark" ? "浅色" : "深色";
    if (toggle) {
      toggle.textContent = nextLabel;
      toggle.setAttribute("aria-label", `切换到${nextLabel}主题`);
      toggle.setAttribute("aria-pressed", String(resolved === "dark"));
    }
    const themeColor = $("meta[name='theme-color']");
    if (themeColor) themeColor.content = resolved === "dark" ? "#141615" : "#eeebe5";
    if (!persist) return;
    try {
      window.localStorage.setItem(THEME_KEY, resolved);
    } catch (_) {
      return;
    }
  }

  function installTheme() {
    let saved = null;
    try {
      saved = window.localStorage.getItem(THEME_KEY);
    } catch (_) {
      saved = null;
    }
    const initial = saved || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    applyTheme(initial, false);
    $("#theme-toggle")?.addEventListener("click", () => {
      applyTheme(currentTheme() === "dark" ? "light" : "dark");
    });
  }

  async function sharePrototype() {
    const value = window.location.href;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const input = document.createElement("textarea");
        input.value = value;
        input.setAttribute("readonly", "");
        input.className = "sr-only";
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        input.remove();
      }
      showToast("原型页面链接已复制");
    } catch (_) {
      showToast("当前浏览器未允许复制，请从地址栏复制链接");
    }
  }

  function exportMarkdown() {
    const markdown = `# 从“逼自己”到“设计行动”\n\n## 核心结论\n\n行动力不是一种固定性格。更稳定的做法，是设计清楚的下一步、低摩擦环境、可见反馈和允许降级的节奏。\n\n## 四步行动系统\n\n1. 定义动作：把目标改成可观察的下一步。\n2. 降低门槛：先完成最小可执行动作。\n3. 设计环境：让场景自动触发正确动作。\n4. 建立反馈：用检查点记录进展证据。\n`;
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "行动力系统-声迹V原型.md";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    showToast("Markdown 笔记已导出");
  }

  function installSummaryFeedback() {
    const button = $("#summary-button");
    if (!button) return;
    button.addEventListener("click", () => {
      if (button.disabled) return;
      button.disabled = true;
      button.classList.add("is-busy");
      button.setAttribute("aria-busy", "true");
      button.textContent = "正在生成";
      showToast("正在整理当前转录，原有笔记会保持可读");
      window.setTimeout(() => {
        button.disabled = false;
        button.classList.remove("is-busy");
        button.removeAttribute("aria-busy");
        button.textContent = "生成摘要";
        const article = $("#notes-article");
        if (article) article.dataset.refreshed = "true";
        showToast("摘要原型已更新");
      }, 1300);
    });
  }

  function appendMessage(role, text, thinking = false) {
    const list = $("#message-list");
    if (!list) return null;
    const article = document.createElement("article");
    article.className = `message ${role}${thinking ? " is-thinking" : ""}`;
    const name = document.createElement("span");
    name.textContent = role === "user" ? "你" : "声迹 V";
    const body = document.createElement("p");
    body.textContent = text;
    article.append(name, body);
    list.appendChild(article);
    list.scrollTop = list.scrollHeight;
    return article;
  }

  function installQuestionPrototype() {
    const form = $("#ask-form");
    const input = $("#question");
    if (!form || !input) return;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const question = input.value.trim();
      if (!question) {
        input.focus();
        showToast("请先输入问题");
        return;
      }
      appendMessage("user", question);
      input.value = "";
      const thinking = appendMessage("assistant", "正在依据当前转录整理回答", true);
      window.clearTimeout(state.replyTimer);
      state.replyTimer = window.setTimeout(() => {
        thinking?.remove();
        appendMessage("assistant", "可以从最小动作开始：把今天的目标改写成一个十分钟内能够完成、结果看得见的步骤。这个回答只用于验证原型交互。");
      }, 700);
    });
  }

  function installInteractions() {
    playButtons.forEach((button) => button?.addEventListener("click", () => setPlaying(!state.playing)));
    progressInputs.forEach((input) => input?.addEventListener("input", () => seek(input.value)));
    $("#player-toggle")?.addEventListener("click", () => setPlayerExpanded(false));
    $("#player-expand")?.addEventListener("click", () => setPlayerExpanded(true));
    $("#share-button")?.addEventListener("click", sharePrototype);
    $("#export-button")?.addEventListener("click", exportMarkdown);
    $$('[data-seek]').forEach((button) => {
      button.addEventListener("click", () => seek(button.dataset.seek, true));
    });
    $$('[data-toast]').forEach((button) => {
      button.addEventListener("click", () => showToast(button.dataset.toast));
    });
    $$('[data-mobile-pane]').forEach((button) => {
      button.addEventListener("click", () => setMobilePane(button.dataset.mobilePane));
    });
  }

  function init() {
    installTheme();
    setupTabs("[data-left-tab]", "left-panel-");
    setupTabs("[data-ai-tab]", "ai-panel-");
    installDivider();
    installInteractions();
    installSummaryFeedback();
    installQuestionPrototype();
    syncPlayer();
  }

  init();
})();
