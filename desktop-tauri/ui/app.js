'use strict';
(function () {
  const root = document.getElementById('root');
  const TAURI = window.__TAURI__;
  if (!TAURI || !TAURI.core || typeof TAURI.core.invoke !== 'function') {
    root.innerHTML =
      '<div class="fatal" role="alert">QuotaRings could not reach its backend (Tauri API unavailable).</div>';
    return;
  }
  const { invoke } = TAURI.core;
  const listen = TAURI.event && TAURI.event.listen;
  const noop = () => {};

  // ---------- i18n ----------

  const I18N = {
    en: {
      tabUsage: 'Usage',
      tabCustomize: 'Customize',
      tablist: 'Views',
      pin: 'Keep open (pin)',
      refresh: 'Refresh now',
      collapse: 'Collapse (Esc)',
      dragHint: 'Drag to move · Double-click to collapse',
      resize: 'Drag to resize',
      orbLabel: 'QuotaRings usage. Press Enter to open details.',
      mode: 'Mode',
      left: 'Left',
      used: 'Used',
      hide: 'Hide',
      quit: 'Quit',
      justNow: 'just now',
      ago: '{t} ago',
      noData: 'no data',
      waitingClaude: 'Run `claude` in a terminal once to collect usage (the Claude GUI extension does not trigger statusLine hooks).',
      waitingClaudePoll: 'Usage is read automatically through the claude CLI and will appear shortly.',
      claudeNoCli: 'The claude CLI was not found, so usage cannot be read automatically. Install Claude Code to start.',
      noCache: 'No cached data yet',
      stale: 'reset passed, waiting for a fresh reading',
      staleShort: 'waiting',
      fallbackTitle: '{wanted} is not reported; showing {actual}',
      lastRefreshFailed: 'Last refresh failed: {e}',
      startupFailed: 'Could not load usage: {e}',
      retry: 'Retry',
      windows: { '5h': '5-Hour', daily: 'Daily', weekly: 'Weekly' },
      errors: {
        not_installed: 'CLI not installed',
        invalid_path: 'Configured CLI path is not usable',
        timeout: 'CLI did not respond in time',
        cli_error: 'CLI error',
        parse_error: 'Could not read CLI output',
        no_data: 'CLI returned no usage data',
        write_error: 'Could not save usage cache',
        rate_limited: 'Too many requests; automatic checks pause for a while',
        unsupported_cli: 'This claude CLI version cannot report usage without spending tokens; update Claude Code',
        unknown: 'Error',
      },
      hookConnect: 'Connect Claude Code',
      hookUpdate: 'Update Hook',
      hookWorking: 'Connecting…',
      hookHint: {
        not_configured: 'Connect the Claude Code status-line hook to show Claude usage.',
        missing: 'The Claude Code hook script is missing.',
        outdated: 'The installed Claude Code hook is outdated.',
        other: 'Claude Code already uses another status line.',
        invalid_json: '{file} could not be read. Fix it manually first.',
        invalid_shape: '{file} is not a JSON object. Fix it manually first.',
      },
      hookOptional: 'Optional: connect the Claude Code status-line hook for instant updates after each response.',
      hookPollNote: 'Usage is still read automatically through the claude CLI.',
      hookConfirm: 'Replace the existing statusLine? A backup is saved as settings.json.ai-usage-bar.bak.',
      replace: 'Replace',
      cancel: 'Cancel',
      hookDone: 'Connected. Usage now also updates right after each response from `claude` in a terminal (the GUI extension does not trigger statusLine hooks).',
      hookFailed: 'Could not connect the hook: {e}',
      hookReasons: {
        unsafe_path: 'the hook path contains characters that cannot be quoted safely',
        write_failed: 'could not write files',
      },
      presets: 'Presets',
      presetNames: { default: 'Default', '5h': '5h All', minibar: 'Mini Bar', claude: 'Claude' },
      appearance: 'Floating Widget',
      style: 'Style',
      orb: '3-Ring Orb',
      bar: 'Mini Bar',
      size: 'Size',
      opacity: 'Opacity {v}%',
      onTop: 'Always on Top',
      on: 'On',
      off: 'Off',
      waylandNote: 'Wayland: the compositor controls window position and stacking, so these may be ignored.',
      noTrayNote: 'No reliable tray icon on this desktop, so “Hide” is disabled. Use Collapse or Quit.',
      slots: 'Ring Slots (Outer → Inner)',
      slotNames: ['Outer', 'Middle', 'Inner'],
      slotProvider: '{slot} ring provider',
      slotWindow: '{slot} ring window',
      color: 'Color {hex}',
      alerts: 'Alerts & Polling',
      warnDanger: 'Warn / Danger (%)',
      warnLabel: 'Warn threshold (%)',
      dangerLabel: 'Danger threshold (%)',
      refreshEvery: 'Refresh',
      claudePoll: 'Claude CLI Auto-Poll (5m)',
      claudePollNote: 'Runs `claude -p /usage` every 5 minutes. No model tokens are spent.',
      language: 'Language',
      auto: 'Auto',
      resetAll: 'Reset All to Defaults',
    },
    ko: {
      tabUsage: '사용량',
      tabCustomize: '설정',
      tablist: '보기',
      pin: '열어 두기(고정)',
      refresh: '지금 새로고침',
      collapse: '접기 (Esc)',
      dragHint: '드래그해 이동 · 더블클릭해 접기',
      resize: '드래그해 크기 조절',
      orbLabel: 'QuotaRings 사용량. Enter 키로 자세히 엽니다.',
      mode: '표시',
      left: '남음',
      used: '사용',
      hide: '숨기기',
      quit: '종료',
      justNow: '방금',
      ago: '{t} 전',
      noData: '데이터 없음',
      waitingClaude: '터미널에서 `claude` CLI를 한 번 실행해 응답을 받으면 수집됩니다 (GUI 확장에서는 훅이 호출되지 않습니다).',
      waitingClaudePoll: '사용량은 claude CLI로 자동 조회하며 곧 표시됩니다.',
      claudeNoCli: 'claude CLI를 찾을 수 없어 자동 조회할 수 없습니다. Claude Code를 설치하면 시작됩니다.',
      noCache: '아직 저장된 데이터 없음',
      stale: '리셋 시각이 지나 새 값을 기다리는 중',
      staleShort: '대기',
      fallbackTitle: '{wanted} 값이 없어 {actual} 값을 표시합니다',
      lastRefreshFailed: '마지막 새로고침 실패: {e}',
      startupFailed: '사용량을 불러오지 못했습니다: {e}',
      retry: '다시 시도',
      windows: { '5h': '5시간', daily: '일간', weekly: '주간' },
      errors: {
        not_installed: 'CLI 미설치',
        invalid_path: '설정한 CLI 경로를 쓸 수 없음',
        timeout: 'CLI 응답 시간 초과',
        cli_error: 'CLI 오류',
        parse_error: 'CLI 출력을 읽지 못함',
        no_data: 'CLI 가 사용량을 돌려주지 않음',
        write_error: '사용량 캐시 저장 실패',
        rate_limited: '요청이 너무 많아 자동 조회를 잠시 쉽니다',
        unsupported_cli: '이 claude CLI 버전은 토큰을 쓰지 않고 사용량을 조회할 수 없습니다. Claude Code를 업데이트하세요',
        unknown: '오류',
      },
      hookConnect: 'Claude Code 연결',
      hookUpdate: '훅 업데이트',
      hookWorking: '연결 중…',
      hookHint: {
        not_configured: 'Claude Code 상태줄 훅을 연결하면 Claude 사용량이 표시됩니다.',
        missing: 'Claude Code 훅 스크립트가 없습니다.',
        outdated: '설치된 Claude Code 훅이 오래되었습니다.',
        other: 'Claude Code에 다른 상태줄이 이미 설정되어 있습니다.',
        invalid_json: '{file} 을 읽을 수 없습니다. 먼저 직접 고쳐 주세요.',
        invalid_shape: '{file} 이 JSON 객체가 아닙니다. 먼저 직접 고쳐 주세요.',
      },
      hookOptional: '선택 사항: Claude Code 상태줄 훅을 연결하면 응답할 때마다 바로 갱신됩니다.',
      hookPollNote: '사용량은 claude CLI로 계속 자동 조회합니다.',
      hookConfirm: '기존 statusLine 을 바꿀까요? 백업은 settings.json.ai-usage-bar.bak 에 저장됩니다.',
      replace: '바꾸기',
      cancel: '취소',
      hookDone: '연결했습니다. 이제 터미널의 `claude` CLI가 응답할 때마다 사용량이 바로 갱신됩니다 (GUI 확장은 훅 미호출).',
      hookFailed: '훅을 연결하지 못했습니다: {e}',
      hookReasons: {
        unsafe_path: '훅 경로에 안전하게 인용할 수 없는 문자가 있습니다',
        write_failed: '파일을 쓰지 못했습니다',
      },
      presets: '프리셋',
      presetNames: { default: '기본', '5h': '모두 5시간', minibar: '미니 바', claude: 'Claude' },
      appearance: '플로팅 위젯',
      style: '모양',
      orb: '3링 오브',
      bar: '미니 바',
      size: '크기',
      opacity: '불투명도 {v}%',
      onTop: '항상 위',
      on: '켬',
      off: '끔',
      waylandNote: 'Wayland: 창 위치와 쌓임 순서는 컴포지터가 정하므로 적용되지 않을 수 있습니다.',
      noTrayNote: '이 데스크톱에는 믿을 만한 트레이 아이콘이 없어 "숨기기"를 끕니다. 접기나 종료를 쓰세요.',
      slots: '링 슬롯 (바깥 → 안쪽)',
      slotNames: ['바깥', '가운데', '안쪽'],
      slotProvider: '{slot} 링 도구',
      slotWindow: '{slot} 링 구간',
      color: '색상 {hex}',
      alerts: '경고 및 새로고침',
      warnDanger: '주의 / 위험 (%)',
      warnLabel: '주의 기준 (%)',
      dangerLabel: '위험 기준 (%)',
      refreshEvery: '새로고침',
      claudePoll: 'Claude CLI 자동 조회(5분)',
      claudePollNote: '5분마다 `claude -p /usage` 를 실행합니다. 모델 토큰은 쓰지 않습니다.',
      language: '언어',
      auto: '자동',
      resetAll: '모두 기본값으로',
    },
  };

  function fmt(t, vars) {
    return String(t).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] !== undefined ? String(vars[k]) : ''));
  }

  function lang() {
    if (state.cfg.lang === 'en' || state.cfg.lang === 'ko') return state.cfg.lang;
    const nav = (navigator.language || '').toLowerCase();
    return nav.startsWith('ko') ? 'ko' : 'en';
  }

  function S() {
    return I18N[lang()];
  }

  function errorText(code, detail) {
    const table = S().errors;
    const label = code ? table[code] || table.unknown : '';
    const extra = typeof detail === 'string' ? detail.trim() : '';
    if (!label) return extra;
    // These labels say everything; the English detail would only repeat them.
    if (!extra || ['timeout', 'not_installed', 'rate_limited', 'unsupported_cli'].includes(code)) return label;
    return `${label}: ${extra}`;
  }

  function errMsg(e) {
    if (e && typeof e === 'object' && e.message) return String(e.message);
    return String(e);
  }

  // ---------- config ----------

  const SWATCHES = ['#f59e0b', '#10b981', '#a78bfa', '#38bdf8', '#4f9cf9', '#f472b6', '#ef4444'];
  const PROVIDERS = ['claude', 'codex', 'gemini', 'agy3p'];
  const DEFAULT_SLOTS = [
    { provider: 'claude', window: 'weekly', colorHex: '#f59e0b' },
    { provider: 'codex', window: '5h', colorHex: '#10b981' },
    { provider: 'gemini', window: '5h', colorHex: '#a78bfa' },
  ];
  const SHORT_NAMES = { claude: 'Claude', codex: 'GPT', gemini: 'Gemini', agy3p: '3P' };
  const FULL_NAMES = { claude: 'Claude', codex: 'GPT (Codex)', gemini: 'Gemini (Antigravity)', agy3p: 'Antigravity 3P' };
  const ACCENTS = { claude: '#f59e0b', codex: '#10b981', gemini: '#a78bfa', agy3p: '#38bdf8' };
  const WIN_ORDER = ['5h', 'daily', 'weekly'];
  const WIN_TAGS = { '5h': '5h', daily: 'D', weekly: 'W' };
  const REFRESH_CHOICES = [30, 60, 120, 300];

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const isHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

  function sanitizeSlot(s, fallback) {
    if (!s || typeof s !== 'object') return { ...fallback };
    return {
      provider: PROVIDERS.includes(s.provider) || s.provider === 'none' ? s.provider : fallback.provider,
      window: typeof s.window === 'string' && s.window ? s.window : fallback.window,
      colorHex: isHex(s.colorHex) ? s.colorHex : fallback.colorHex,
    };
  }

  function fixThresholds(c) {
    c.warnAt = clamp(Math.round(c.warnAt), 10, 95);
    c.dangerAt = clamp(Math.round(c.dangerAt), 20, 100);
    if (c.warnAt >= c.dangerAt) {
      c.dangerAt = Math.min(100, c.warnAt + 5);
      c.warnAt = Math.min(c.warnAt, c.dangerAt - 5);
    }
  }

  function loadCfg() {
    let saved = {};
    try {
      const parsed = JSON.parse(localStorage.getItem('qr.cfg') || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
    } catch {
      saved = {};
    }
    const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const c = {
      slots:
        Array.isArray(saved.slots) && saved.slots.length === 3
          ? saved.slots.map((s, i) => sanitizeSlot(s, DEFAULT_SLOTS[i]))
          : DEFAULT_SLOTS.map((s) => ({ ...s })),
      barModeLeft: saved.barModeLeft !== undefined ? !!saved.barModeLeft : true,
      compactStyle: saved.compactStyle === 'bar' ? 'bar' : 'orb',
      orbSize: ['S', 'M', 'L'].includes(saved.orbSize) ? saved.orbSize : 'M',
      opacity: clamp(num(saved.opacity, 0.96), 0.45, 1),
      warnAt: num(saved.warnAt, 70),
      dangerAt: num(saved.dangerAt, 90),
      refreshSeconds: REFRESH_CHOICES.includes(saved.refreshSeconds) ? saved.refreshSeconds : 60,
      claudeCliPoll: saved.claudeCliPoll !== false,
      alwaysOnTop: saved.alwaysOnTop !== undefined ? !!saved.alwaysOnTop : true,
      isPinned: !!saved.isPinned,
      expW: clamp(num(saved.expW, 326), 280, 560),
      expH: clamp(num(saved.expH, 510), 320, 860),
      lang: saved.lang === 'en' || saved.lang === 'ko' ? saved.lang : 'auto',
    };
    fixThresholds(c);
    return c;
  }

  const state = {
    cfg: loadCfg(),
    snapshot: { now: Date.now(), providers: {}, sources: {} },
    loaded: false,
    expanded: false,
    tab: 'details',
    hovered: false,
    refreshing: false,
    error: null,
    platform: { platform: '', isWayland: false, hasTray: true, canHide: true, canPosition: true },
    hook: null,
    hookBusy: false,
    hookConfirm: false,
    hookMsg: null,
  };

  function saveCfg() {
    try {
      localStorage.setItem('qr.cfg', JSON.stringify(state.cfg));
    } catch {
      // storage full / disabled: keep the in-memory settings
    }
  }

  // ---------- formatting ----------

  function esc(s) {
    return String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  }

  function fmtRel(ms) {
    if (ms <= 0) return '0m';
    const mins = Math.floor(ms / 60000);
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d >= 1) return `${d}d ${h}h`;
    if (h >= 1) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function fmtAgo(ms) {
    return ms < 60000 ? S().justNow : fmt(S().ago, { t: fmtRel(ms) });
  }

  function fmtAt(ts, now) {
    const d = new Date(ts);
    const n = new Date(now);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    return same ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }

  function winLabel(name) {
    return S().windows[name] || name;
  }

  function winTag(name) {
    return WIN_TAGS[name] || name;
  }

  function sortedWindowKeys(windows) {
    return Object.keys(windows || {}).sort(
      (a, b) => (WIN_ORDER.indexOf(a) + 1 || 99) - (WIN_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b)
    );
  }

  // ---------- data helpers ----------

  function activeSlots() {
    return state.cfg.slots.filter((s) => s.provider !== 'none');
  }

  // The configured window, or (if the provider does not report it) another window labelled
  // with its REAL name — never weekly numbers under a "5h" label.
  function resolveSlot(slot) {
    if (!slot || slot.provider === 'none') return null;
    const p = state.snapshot.providers[slot.provider];
    if (!p || !p.windows) return null;
    if (p.windows[slot.window]) return { win: p.windows[slot.window], name: slot.window, fallback: false };
    const keys = sortedWindowKeys(p.windows);
    if (!keys.length) return null;
    const k = keys.find((key) => !p.windows[key].stale) || keys[0];
    return { win: p.windows[k], name: k, fallback: true };
  }

  // Percentage to draw, or null when unknown (no data / stale window after its reset).
  function displayPct(win) {
    if (!win || win.stale || typeof win.used !== 'number') return null;
    return state.cfg.barModeLeft ? clamp(100 - win.used, 0, 100) : clamp(win.used, 0, 100);
  }

  function alertColor(win, fallback) {
    if (!win || typeof win.used !== 'number' || win.stale) return fallback;
    if (win.used >= state.cfg.dangerAt) return '#ef4444';
    if (win.used >= state.cfg.warnAt) return '#f59e0b';
    return fallback;
  }

  // Whether Claude is actually being polled now, not just switched on: the CLI must exist and not
  // be blocked (a version that would spend tokens).
  function claudePollActive() {
    const src = state.snapshot.sources.claude || {};
    return state.cfg.claudeCliPoll && !src.notInstalled && !src.blocked;
  }

  // Mini bar metrics per size. Font sizes and gaps must match the .minibar-* rules in style.css.
  const MINIBAR = {
    S: { per: 82, h: 46, ring: 13, name: 9.5, pct: 10 },
    M: { per: 94, h: 52, ring: 15, name: 11, pct: 12 },
    L: { per: 106, h: 58, ring: 17, name: 11, pct: 12 },
  };

  let measureCtx = null;
  function textWidth(text, px, weight) {
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    if (!measureCtx) return text.length * px * 0.65;
    measureCtx.font = `${weight} ${px}px ${getComputedStyle(document.body).fontFamily}`;
    return measureCtx.measureText(text).width;
  }

  // Window width that fits every slot at "100%", so nothing is cut off whatever the values are.
  function minibarWidth() {
    const m = MINIBAR[state.cfg.orbSize];
    const slots = activeSlots();
    const items = slots.map((slot) => {
      const res = resolveSlot(slot);
      const tag = res && res.fallback ? 2 + textWidth(winTag(res.name), 9, 500) : 0;
      return m.ring + 4 + textWidth(SHORT_NAMES[slot.provider] || slot.provider, m.name, 500) + tag + 4 + textWidth('100%', m.pct, 700) + 1;
    });
    if (state.error) items.push(textWidth('!', 12, 700) + 1);
    const content = items.reduce((a, b) => a + b, 0) + 10 * Math.max(0, items.length - 1);
    // + shell padding (24), border (2.2) and #root padding (12)
    return Math.max(Math.max(1, slots.length) * m.per + 34, Math.ceil(content + 39));
  }

  function compactDimensions() {
    const sz = state.cfg.orbSize;
    if (state.cfg.compactStyle === 'bar') return { w: minibarWidth(), h: MINIBAR[sz].h };
    const d = sz === 'S' ? 76 : sz === 'M' ? 98 : 124;
    return { w: d, h: d };
  }

  let compactWidth = 0; // last width sent to the backend

  async function syncWindowSize() {
    try {
      if (state.expanded) {
        await invoke('set_window_mode', { expanded: true, width: state.cfg.expW, height: state.cfg.expH });
      } else {
        const { w, h } = compactDimensions();
        compactWidth = w;
        await invoke('set_window_mode', { expanded: false, width: w, height: h });
      }
    } catch (e) {
      console.error('set_window_mode failed', e);
    }
  }

  async function setExpanded(expanded, opts = {}) {
    if (state.expanded === expanded) return;
    state.expanded = expanded;
    state.hovered = false;
    render();
    await syncWindowSize();
    if (opts.focus) {
      const el = expanded ? root.querySelector('[role="tab"][aria-selected="true"]') : document.getElementById('compact-surface');
      if (el) el.focus();
    }
  }

  // ---------- SVG ----------

  function concentricRingsSvg(size, centerText) {
    const specs = [
      { r: 42, lw: 7.5 },
      { r: 31, lw: 7.5 },
      { r: 20, lw: 7.0 },
    ];
    const circles = state.cfg.slots
      .map((slot, idx) => {
        if (slot.provider === 'none') return '';
        const { r, lw } = specs[idx];
        const res = resolveSlot(slot);
        const win = res && res.win;
        const pct = displayPct(win);
        const col = alertColor(win, slot.colorHex);
        const circ = 2 * Math.PI * r;
        const dash = (circ * (pct || 0)) / 100;
        return (
          `<circle cx="50" cy="50" r="${r}" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="${lw}"/>` +
          (pct !== null && pct > 0.5
            ? `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${esc(col)}" stroke-width="${lw}" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-linecap="${pct >= 99 ? 'butt' : 'round'}" transform="rotate(-90 50 50)"/>`
            : '')
        );
      })
      .join('');

    const center = centerText
      ? `<text x="50" y="54" text-anchor="middle" font-size="13" font-weight="700" fill="#f8fafc">${esc(centerText)}</text>`
      : `<path d="M50 43c.5 4 3 6.5 7 7-4 .5-6.5 3-7 7-.5-4-3-6.5-7-7 4-.5 6.5-3 7-7z" fill="rgba(255,255,255,0.9)"/>`;

    return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">${circles}${center}</svg>`;
  }

  function miniRingSvg(pct, color, size) {
    const r = 5.2;
    const circ = 2 * Math.PI * r;
    const p = pct === null ? 0 : clamp(pct, 0, 100);
    const dash = (circ * p) / 100;
    return `<svg width="${size}" height="${size}" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="${r}" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="2.2"/>${
      p > 0.5
        ? `<circle cx="7" cy="7" r="${r}" fill="none" stroke="${esc(color)}" stroke-width="2.2" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-linecap="${p >= 98 ? 'butt' : 'round'}" transform="rotate(-90 7 7)"/>`
        : ''
    }</svg>`;
  }

  // ---------- views ----------

  function slotSummary(slot) {
    const res = resolveSlot(slot);
    const pct = res ? displayPct(res.win) : null;
    const name = SHORT_NAMES[slot.provider] || slot.provider;
    const mode = state.cfg.barModeLeft ? S().left : S().used;
    return `${name} ${res ? winTag(res.name) : ''} ${pct === null ? '–' : `${mode} ${Math.round(pct)}%`}`;
  }

  function renderCompact() {
    const opStyle = `opacity:${state.cfg.opacity}`;
    const summary = activeSlots().map(slotSummary).join(', ');
    const label = `${S().orbLabel} ${summary}${state.error ? ` — ${state.error}` : ''}`;
    const a11y = `id="compact-surface" role="button" tabindex="0" aria-label="${esc(label)}" title="${esc(state.error || summary)}"`;
    if (state.cfg.compactStyle === 'bar') {
      const ringSz = MINIBAR[state.cfg.orbSize].ring;
      const items = activeSlots()
        .map((slot) => {
          const res = resolveSlot(slot);
          const win = res && res.win;
          const pct = displayPct(win);
          const col = alertColor(win, slot.colorHex);
          const tag = res && res.fallback ? `<span class="minibar-tag">${esc(winTag(res.name))}</span>` : '';
          return `<span class="minibar-item">${miniRingSvg(pct, col, ringSz)}<span class="minibar-name">${esc(SHORT_NAMES[slot.provider] || slot.provider)}${tag}</span><span class="minibar-pct" style="color:${pct !== null ? esc(col) : 'rgba(255,255,255,0.4)'}">${pct !== null ? Math.round(pct) + '%' : '–'}</span></span>`;
        })
        .join('');
      const err = state.error ? '<span class="minibar-err" aria-hidden="true">!</span>' : '';
      return `<div class="minibar-shell size-${state.cfg.orbSize}" ${a11y} style="${opStyle}">${items}${err}</div>`;
    }

    const ringSz = state.cfg.orbSize === 'S' ? 50 : state.cfg.orbSize === 'M' ? 66 : 88;
    const vals = activeSlots()
      .map((s) => resolveSlot(s))
      .map((r) => (r ? displayPct(r.win) : null))
      .filter((v) => v !== null);
    let badge = null;
    if (state.error) badge = '!';
    else if (state.hovered && vals.length) badge = `${Math.round(state.cfg.barModeLeft ? Math.min(...vals) : Math.max(...vals))}%`;
    return `<div class="orb-shell${state.error ? ' has-error' : ''}" ${a11y} style="${opStyle}">${concentricRingsSvg(ringSz, badge)}</div>`;
  }

  function renderHookBox() {
    const h = state.hook;
    const s = S();
    const msg = state.hookMsg
      ? `<div class="${state.hookMsg.ok ? 'ok-line' : 'err-line'}" role="status">${esc(state.hookMsg.text)}</div>`
      : '';
    if (!h || h.status === 'connected') return msg;
    // With auto-poll running the hook is optional; any other hook state does not stop collection.
    let hint = fmt(s.hookHint[h.status] || '', { file: h.settingsFile || '~/.claude/settings.json' });
    if (claudePollActive()) hint = h.status === 'not_configured' ? s.hookOptional : `${hint} ${s.hookPollNote}`.trim();
    if (h.status === 'invalid_json' || h.status === 'invalid_shape') {
      return `<div class="hook-box"><div class="muted-line">${esc(hint)}</div>${msg}</div>`;
    }
    if (state.hookConfirm) {
      return `<div class="hook-box" role="group" aria-label="${esc(s.hookConnect)}">
        <div class="muted-line">${esc(s.hookConfirm)}</div>
        ${h.command ? `<code class="cmd" title="${esc(h.command)}">${esc(h.command)}</code>` : ''}
        <div class="chip-row">
          <button class="btn-primary" data-action="hook-install" data-val="overwrite"${state.hookBusy ? ' disabled' : ''}>${esc(s.replace)}</button>
          <button class="chip" data-action="hook-cancel">${esc(s.cancel)}</button>
        </div>${msg}</div>`;
    }
    const label = state.hookBusy
      ? s.hookWorking
      : h.status === 'missing' || h.status === 'outdated'
        ? s.hookUpdate
        : s.hookConnect;
    return `<div class="hook-box">
      <div class="muted-line">${esc(hint)}</div>
      <button class="btn-primary" data-action="hook-install" data-val="${h.status === 'other' ? 'ask' : 'plain'}"${state.hookBusy ? ' disabled' : ''}>${esc(label)}</button>
      ${msg}</div>`;
  }

  function claudeWaitingText(meta) {
    const s = S();
    if (claudePollActive()) return s.waitingClaudePoll;
    return state.cfg.claudeCliPoll && meta.notInstalled ? s.claudeNoCli : s.waitingClaude;
  }

  function renderDetailsTab() {
    const s = S();
    const now = Date.now();
    const heroRows = activeSlots()
      .map((slot) => {
        const res = resolveSlot(slot);
        const win = res && res.win;
        const pct = displayPct(win);
        const col = alertColor(win, slot.colorHex);
        const tagName = res ? res.name : slot.window;
        const title = res && res.fallback ? ` title="${esc(fmt(s.fallbackTitle, { wanted: winLabel(slot.window), actual: winLabel(res.name) }))}"` : '';
        const reset = win && win.resetsAt && !win.stale ? fmtAt(win.resetsAt, now) : win && win.stale ? s.staleShort : '';
        return `<div class="hero-row"${title}>
          <span class="hero-left"><span class="dot" style="background:${esc(col)}"></span><span class="hero-name">${esc(SHORT_NAMES[slot.provider] || slot.provider)}</span> <span class="muted">(${esc(winTag(tagName))}${res && res.fallback ? '*' : ''})</span></span>
          <span class="hero-right"><strong style="color:${pct !== null ? esc(col) : 'rgba(255,255,255,0.4)'}">${pct !== null ? Math.round(pct) + '%' : '–'}</strong>${reset ? `<span class="muted">${esc(reset)}</span>` : ''}</span>
        </div>`;
      })
      .join('');

    const cards = PROVIDERS.map((id) => {
      const p = state.snapshot.providers[id];
      const srcName = id === 'claude' ? 'claude' : id === 'codex' ? 'codex' : 'agy';
      const meta = state.snapshot.sources[srcName] || {};
      const winsObj = (p && p.windows) || {};
      const winKeys = sortedWindowKeys(winsObj);
      if (!winKeys.length && meta.notInstalled && id !== 'claude') return '';
      if (!winKeys.length && id === 'agy3p') return '';

      const badge = p && (p.plan || p.group) ? `<span class="badge" title="${esc(p.plan || p.group)}">${esc(p.plan || p.group)}</span>` : '';
      const ago = meta.fetchedAt ? fmtAgo(now - meta.fetchedAt) : s.noData;
      const accent = ACCENTS[id] || '#4f9cf9';
      const errText = meta.errorCode || meta.error ? errorText(meta.errorCode, meta.error) : '';
      let body;
      if (!winKeys.length) {
        body = errText
          ? `<div class="err-line">${esc(errText)}</div>`
          : `<div class="muted-line">${esc(id === 'claude' ? claudeWaitingText(meta) : s.noCache)}</div>`;
      } else {
        body = winKeys
          .map((wk) => {
            const w = winsObj[wk];
            const pct = displayPct(w);
            const col = alertColor(w, accent);
            if (pct === null) {
              return `<div>
                <div class="win-top"><span>${esc(winLabel(wk))}</span><span><strong class="dim">–</strong> <span class="muted">${esc(s.stale)}</span></span></div>
                <div class="track stale"></div>
              </div>`;
            }
            const reset = w.resetsAt ? ` · ${fmtRel(w.resetsAt - now)}` : '';
            return `<div>
              <div class="win-top"><span>${esc(winLabel(wk))}</span><span><strong>${esc(state.cfg.barModeLeft ? s.left : s.used)} ${Math.round(pct)}%</strong><span class="muted">${esc(reset)}</span></span></div>
              <div class="track" role="progressbar" aria-label="${esc(`${FULL_NAMES[id] || id} ${winLabel(wk)}`)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><div class="fill" style="width:${pct.toFixed(1)}%;background:${esc(col)}"></div></div>
            </div>`;
          })
          .join('');
        if (errText) body += `<div class="err-line">${esc(fmt(s.lastRefreshFailed, { e: errText }))}</div>`;
      }
      const hookBox = id === 'claude' ? renderHookBox() : '';
      return `<div class="box">
        <div class="prov-head"><span class="prov-title"><span class="prov-main" title="${esc(FULL_NAMES[id] || id)}"><span class="dot" style="background:${accent}"></span><span class="prov-name">${esc(FULL_NAMES[id] || id)}</span></span>${badge}</span><span class="muted">${esc(ago)}</span></div>
        ${body}${hookBox}
      </div>`;
    }).join('');

    return `<div class="box hero-box">${concentricRingsSvg(74, null)}<div class="hero-legend">${heroRows}</div></div>
      <div class="scroll-area">${cards}</div>`;
  }

  function chip(active, attrs, text, extra = '') {
    return `<button class="chip${active ? ' active' : ''}" ${attrs} aria-pressed="${active ? 'true' : 'false'}"${extra}>${esc(text)}</button>`;
  }

  function renderCustomizeTab() {
    const c = state.cfg;
    const s = S();
    const pf = state.platform;
    const slotsHtml = c.slots
      .map((slot, idx) => {
        const slotName = s.slotNames[idx];
        const sw = SWATCHES.map(
          (hex) =>
            `<button class="swatch${slot.colorHex === hex ? ' active' : ''}" style="background:${hex}" data-action="slot-color" data-idx="${idx}" data-hex="${hex}" aria-label="${esc(fmt(s.color, { hex }))}" aria-pressed="${slot.colorHex === hex}"></button>`
        ).join('');
        const winOpts = ['5h', 'weekly'].includes(slot.window) ? ['5h', 'weekly'] : ['5h', 'weekly', slot.window];
        return `<div class="slot-row">
          <div class="slot-top">
            <span class="dot" style="background:${esc(slot.colorHex)}"></span>
            <span class="slot-name">${esc(slotName)}</span>
            <select class="sel" id="slot-prov-${idx}" data-slot-prov="${idx}" aria-label="${esc(fmt(s.slotProvider, { slot: slotName }))}">
              ${PROVIDERS.concat('none')
                .map((id) => `<option value="${id}"${slot.provider === id ? ' selected' : ''}>${esc(id === 'none' ? s.off : SHORT_NAMES[id])}</option>`)
                .join('')}
            </select>
            <select class="sel" id="slot-win-${idx}" data-slot-win="${idx}" style="max-width:84px" aria-label="${esc(fmt(s.slotWindow, { slot: slotName }))}"${slot.provider === 'none' ? ' disabled' : ''}>
              ${winOpts.map((w) => `<option value="${esc(w)}"${slot.window === w ? ' selected' : ''}>${esc(winLabel(w))}</option>`).join('')}
            </select>
          </div>
          <div class="swatches">${sw}</div>
        </div>`;
      })
      .join('');

    const waylandNote = pf.isWayland ? `<div class="note">${esc(s.waylandNote)}</div>` : '';
    const trayNote = !pf.canHide ? `<div class="note">${esc(s.noTrayNote)}</div>` : '';

    return `<div class="scroll-area">
      <div class="box">
        <span class="sec-label">${esc(s.presets)}</span>
        <div class="chip-row">
          ${['default', '5h', 'minibar', 'claude'].map((id) => `<button class="chip" data-action="preset" data-id="${id}">${esc(s.presetNames[id])}</button>`).join('')}
        </div>
      </div>

      <div class="box">
        <span class="sec-label">${esc(s.appearance)}</span>
        <div class="row-between">
          <span>${esc(s.style)}</span>
          <div class="chip-row">
            ${chip(c.compactStyle === 'orb', 'data-action="set-style" data-val="orb"', s.orb)}
            ${chip(c.compactStyle === 'bar', 'data-action="set-style" data-val="bar"', s.bar)}
          </div>
        </div>
        <div class="row-between">
          <span>${esc(s.size)}</span>
          <div class="chip-row">
            ${['S', 'M', 'L'].map((sz) => chip(c.orbSize === sz, `data-action="set-size" data-val="${sz}"`, sz)).join('')}
          </div>
        </div>
        <div class="row-between">
          <label for="opacity-slider" id="opacity-label">${esc(fmt(s.opacity, { v: Math.round(c.opacity * 100) }))}</label>
          <input type="range" id="opacity-slider" min="45" max="100" step="5" value="${Math.round(c.opacity * 100)}" />
        </div>
        <div class="row-between">
          <span>${esc(s.onTop)}</span>
          ${chip(c.alwaysOnTop, 'data-action="toggle-top"', c.alwaysOnTop ? s.on : s.off)}
        </div>
        ${waylandNote}${trayNote}
      </div>

      <div class="box">
        <span class="sec-label">${esc(s.slots)}</span>
        ${slotsHtml}
      </div>

      <div class="box">
        <span class="sec-label">${esc(s.alerts)}</span>
        <div class="row-between">
          <span>${esc(s.warnDanger)}</span>
          <div class="chip-row">
            <input class="num-in" type="number" id="warn-in" min="10" max="95" step="5" value="${c.warnAt}" aria-label="${esc(s.warnLabel)}" />
            <input class="num-in" type="number" id="danger-in" min="20" max="100" step="5" value="${c.dangerAt}" aria-label="${esc(s.dangerLabel)}" />
          </div>
        </div>
        <div class="row-between">
          <span>${esc(s.refreshEvery)}</span>
          <div class="chip-row">
            ${REFRESH_CHOICES.map((sec) => chip(c.refreshSeconds === sec, `data-action="set-refresh" data-val="${sec}"`, `${sec}s`)).join('')}
          </div>
        </div>
        <div class="row-between">
          <span>${esc(s.claudePoll)}</span>
          ${chip(c.claudeCliPoll, `data-action="toggle-claude-poll" aria-label="${esc(s.claudePoll)}"`, c.claudeCliPoll ? s.on : s.off)}
        </div>
        <div class="note">${esc(s.claudePollNote)}</div>
        <div class="row-between">
          <span>${esc(s.language)}</span>
          <div class="chip-row">
            ${chip(c.lang === 'auto', 'data-action="set-lang" data-val="auto"', s.auto)}
            ${chip(c.lang === 'en', 'data-action="set-lang" data-val="en"', 'English', ' lang="en"')}
            ${chip(c.lang === 'ko', 'data-action="set-lang" data-val="ko"', '한국어', ' lang="ko"')}
          </div>
        </div>
        <button class="chip" style="width:100%" data-action="reset-defaults">${esc(s.resetAll)}</button>
      </div>
    </div>`;
  }

  function renderStatus() {
    if (!state.error) return '';
    return `<div class="err-banner" role="alert"><span>${esc(fmt(S().startupFailed, { e: state.error }))}</span><button class="chip" data-action="retry">${esc(S().retry)}</button></div>`;
  }

  function renderExpanded() {
    const s = S();
    const tab = (id, label) =>
      `<button class="tab${state.tab === id ? ' active' : ''}" role="tab" id="tab-${id}" aria-selected="${state.tab === id}" aria-controls="tab-body" tabindex="${state.tab === id ? 0 : -1}" data-action="tab" data-val="${id}">${esc(label)}</button>`;
    return `<div class="card-shell">
      <div class="header">
        <div class="drag-title" id="header-drag" title="${esc(s.dragHint)}">
          <span class="drag-grip-dots" aria-hidden="true">☰</span><span>QuotaRings</span>
        </div>
        <button class="hbtn${state.cfg.isPinned ? ' active' : ''}" data-action="toggle-pin" title="${esc(s.pin)}" aria-label="${esc(s.pin)}" aria-pressed="${state.cfg.isPinned}"><span aria-hidden="true">📌</span></button>
        <button class="hbtn" id="refresh-btn" data-action="refresh" ${state.refreshing ? 'disabled' : ''} title="${esc(s.refresh)}" aria-label="${esc(s.refresh)}"><span class="${state.refreshing ? 'spin' : ''}" aria-hidden="true">↻</span></button>
        <button class="hbtn" data-action="collapse" title="${esc(s.collapse)}" aria-label="${esc(s.collapse)}"><span aria-hidden="true">−</span></button>
      </div>
      <div id="status-line">${renderStatus()}</div>
      <div class="tabs" role="tablist" aria-label="${esc(s.tablist)}">
        ${tab('details', s.tabUsage)}${tab('customize', s.tabCustomize)}
      </div>
      <div id="tab-body" class="tab-body" role="tabpanel" aria-labelledby="tab-${state.tab}">
        ${state.tab === 'details' ? renderDetailsTab() : renderCustomizeTab()}
      </div>
      <div class="footer">
        <button class="hbtn" data-action="toggle-mode">${esc(s.mode)}: ${esc(state.cfg.barModeLeft ? s.left : s.used)} ⇄</button>
        <span style="flex:1"></span>
        ${state.platform.canHide ? `<button class="link-btn" data-action="hide">${esc(s.hide)}</button><span class="muted" aria-hidden="true">·</span>` : ''}
        <button class="link-btn" data-action="quit">${esc(s.quit)}</button>
        <div class="resize-grip" id="resize-grip" title="${esc(s.resize)}" aria-hidden="true">⤢</div>
      </div>
    </div>`;
  }

  // ---------- rendering with preserved scroll / focus ----------

  function focusKey(el) {
    if (!el || !root.contains(el) || el === root) return null;
    if (el.id) return `#${el.id}`;
    const d = el.dataset || {};
    return ['action', 'val', 'idx', 'hex', 'id'].map((k) => d[k] || '').join('|');
  }

  function findByFocusKey(key) {
    if (!key) return null;
    if (key.startsWith('#')) return document.getElementById(key.slice(1));
    return (
      Array.from(root.querySelectorAll('button,select,input,[tabindex]')).find((el) => focusKey(el) === key) || null
    );
  }

  function preserving(container, fn) {
    const sc = container.querySelector('.scroll-area');
    const top = sc ? sc.scrollTop : 0;
    const key = focusKey(document.activeElement);
    fn();
    const sc2 = container.querySelector('.scroll-area');
    if (sc2) sc2.scrollTop = top;
    const el = findByFocusKey(key);
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  }

  let lastSig = '';
  let renderedView = '';

  function dataSig() {
    return JSON.stringify([
      state.snapshot.providers,
      state.snapshot.sources,
      state.hook,
      state.hookBusy,
      state.hookConfirm,
      state.hookMsg,
      state.error,
      Math.floor(Date.now() / 60000), // relative times ("5m ago")
    ]);
  }

  function render() {
    document.documentElement.lang = lang();
    const view = state.expanded ? `x:${state.tab}` : 'c';
    const sameView = view === renderedView;
    const draw = () => {
      root.innerHTML = state.expanded ? renderExpanded() : renderCompact();
    };
    if (sameView) preserving(root, draw);
    else draw();
    renderedView = view;
    lastSig = dataSig();
  }

  function isEditing() {
    const a = document.activeElement;
    return !!a && root.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName);
  }

  function patchStatus() {
    const btn = document.getElementById('refresh-btn');
    if (btn) {
      btn.disabled = state.refreshing;
      const span = btn.querySelector('span');
      if (span) span.className = state.refreshing ? 'spin' : '';
    }
    const st = document.getElementById('status-line');
    if (st) {
      const html = renderStatus();
      if (st.innerHTML !== html) st.innerHTML = html;
    }
  }

  // New data arrived: re-render only what changed, never the Customize tab or a focused control.
  function onData() {
    const sig = dataSig();
    if (sig === lastSig) {
      patchStatus();
      return;
    }
    if (!state.expanded) {
      render();
      // A slot switched to a fallback window (extra tag) or an error mark appeared.
      if (compactWidth && compactDimensions().w !== compactWidth) syncWindowSize();
      return;
    }
    patchStatus();
    if (state.tab !== 'details' || isEditing()) return;
    const body = document.getElementById('tab-body');
    if (!body) {
      render();
      return;
    }
    preserving(body, () => {
      body.innerHTML = renderDetailsTab();
    });
    lastSig = sig;
  }

  // ---------- pointer / keyboard (delegated on #root, so re-renders never drop handlers) ----------

  let downPt = null;
  let dragging = false;

  function startDrag() {
    invoke('start_drag').catch(noop);
  }

  root.addEventListener('mouseenter', () => {
    if (!state.expanded && !state.hovered) {
      state.hovered = true;
      render();
    }
  });
  root.addEventListener('mouseleave', () => {
    if (!state.expanded && state.hovered) {
      state.hovered = false;
      render();
    }
  });

  root.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!state.expanded && e.target.closest('#compact-surface')) {
      downPt = { x: e.screenX, y: e.screenY };
      dragging = false;
      return;
    }
    if (e.target.closest('#header-drag')) {
      if (e.detail === 2) setExpanded(false);
      else startDrag();
      return;
    }
    if (e.target.closest('#resize-grip')) {
      e.preventDefault();
      const startX = e.screenX;
      const startY = e.screenY;
      const startW = window.innerWidth;
      const startH = window.innerHeight;
      const onMove = (ev) => {
        const nw = clamp(startW + (ev.screenX - startX), 280, 560);
        const nh = clamp(startH + (ev.screenY - startY), 320, 860);
        state.cfg.expW = Math.round(nw);
        state.cfg.expH = Math.round(nh);
        invoke('resize_by_delta', { width: nw, height: nh }).catch(noop);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        saveCfg();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }
  });

  root.addEventListener('mousemove', (e) => {
    if (!downPt || dragging) return;
    if (Math.hypot(e.screenX - downPt.x, e.screenY - downPt.y) > 4) {
      dragging = true;
      downPt = null;
      startDrag(); // the backend persists the new position once the move settles
    }
  });

  root.addEventListener('mouseup', () => {
    if (downPt && !dragging) {
      downPt = null;
      setExpanded(true);
    }
    downPt = null;
    dragging = false;
  });

  root.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && t.id === 'compact-surface' && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) {
      e.preventDefault();
      setExpanded(true, { focus: true });
      return;
    }
    if (t && t.getAttribute && t.getAttribute('role') === 'tab' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      state.tab = state.tab === 'details' ? 'customize' : 'details';
      render();
      const el = root.querySelector('[role="tab"][aria-selected="true"]');
      if (el) el.focus();
    }
  });

  // ---------- actions ----------

  function applyPreset(id) {
    if (id === 'default') {
      state.cfg.slots = DEFAULT_SLOTS.map((s) => ({ ...s }));
      state.cfg.compactStyle = 'orb';
      state.cfg.barModeLeft = true;
    } else if (id === '5h') {
      state.cfg.slots = [
        { provider: 'claude', window: '5h', colorHex: '#f59e0b' },
        { provider: 'codex', window: '5h', colorHex: '#10b981' },
        { provider: 'gemini', window: '5h', colorHex: '#a78bfa' },
      ];
      state.cfg.compactStyle = 'orb';
    } else if (id === 'minibar') {
      state.cfg.slots = DEFAULT_SLOTS.map((s) => ({ ...s }));
      state.cfg.compactStyle = 'bar';
    } else if (id === 'claude') {
      state.cfg.slots = [
        { provider: 'claude', window: '5h', colorHex: '#4f9cf9' },
        { provider: 'claude', window: 'weekly', colorHex: '#f59e0b' },
        { provider: 'none', window: '5h', colorHex: '#a78bfa' },
      ];
      state.cfg.compactStyle = 'orb';
    }
  }

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.action;
    if (act === 'collapse') setExpanded(false);
    else if (act === 'toggle-pin') {
      state.cfg.isPinned = !state.cfg.isPinned;
      saveCfg();
      render();
    } else if (act === 'refresh') doRefresh(true);
    else if (act === 'retry') {
      loadCache().then(() => doRefresh(true));
    } else if (act === 'tab') {
      state.tab = btn.dataset.val === 'customize' ? 'customize' : 'details';
      render();
    } else if (act === 'toggle-mode') {
      state.cfg.barModeLeft = !state.cfg.barModeLeft;
      saveCfg();
      render();
    } else if (act === 'hide') {
      setExpanded(false).then(() => invoke('hide_widget').catch(noop));
    } else if (act === 'quit') invoke('quit_app').catch(noop);
    else if (act === 'set-style') {
      state.cfg.compactStyle = btn.dataset.val === 'bar' ? 'bar' : 'orb';
      saveCfg();
      render();
    } else if (act === 'set-size') {
      state.cfg.orbSize = btn.dataset.val;
      saveCfg();
      render();
    } else if (act === 'set-lang') {
      state.cfg.lang = btn.dataset.val;
      saveCfg();
      render();
    } else if (act === 'toggle-top') {
      state.cfg.alwaysOnTop = !state.cfg.alwaysOnTop;
      saveCfg();
      invoke('set_always_on_top', { enabled: state.cfg.alwaysOnTop }).catch(noop);
      render();
    } else if (act === 'toggle-claude-poll') {
      state.cfg.claudeCliPoll = !state.cfg.claudeCliPoll;
      saveCfg();
      restartRefreshLoop();
      render();
      if (state.cfg.claudeCliPoll) doRefresh(false);
    } else if (act === 'set-refresh') {
      state.cfg.refreshSeconds = Number(btn.dataset.val);
      saveCfg();
      restartRefreshLoop();
      render();
    } else if (act === 'slot-color') {
      state.cfg.slots[Number(btn.dataset.idx)].colorHex = btn.dataset.hex;
      saveCfg();
      render();
    } else if (act === 'preset') {
      applyPreset(btn.dataset.id);
      saveCfg();
      render();
    } else if (act === 'reset-defaults') {
      try {
        localStorage.removeItem('qr.cfg');
      } catch {
        // ignore
      }
      state.cfg = loadCfg();
      invoke('set_always_on_top', { enabled: state.cfg.alwaysOnTop }).catch(noop);
      restartRefreshLoop(); // e.g. 300 s → back to 60 s
      render();
      syncWindowSize();
    } else if (act === 'hook-install') {
      if (btn.dataset.val === 'ask') {
        state.hookConfirm = true;
        state.hookMsg = null;
        render();
      } else installHook(btn.dataset.val === 'overwrite');
    } else if (act === 'hook-cancel') {
      state.hookConfirm = false;
      render();
    }
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.slotProv !== undefined) {
      state.cfg.slots[Number(t.dataset.slotProv)].provider = t.value;
      saveCfg();
      render();
    } else if (t.dataset.slotWin !== undefined) {
      state.cfg.slots[Number(t.dataset.slotWin)].window = t.value;
      saveCfg();
      render();
    } else if (t.id === 'warn-in' || t.id === 'danger-in') {
      const c = state.cfg;
      const v = Math.round(Number(t.value));
      if (t.id === 'warn-in') {
        c.warnAt = clamp(Number.isFinite(v) && t.value !== '' ? v : 70, 10, 95);
        if (c.dangerAt <= c.warnAt) c.dangerAt = Math.min(100, c.warnAt + 5);
      } else {
        c.dangerAt = clamp(Number.isFinite(v) && t.value !== '' ? v : 90, 20, 100);
        if (c.warnAt >= c.dangerAt) c.warnAt = Math.max(10, c.dangerAt - 5);
      }
      saveCfg();
      // patch in place: keep focus and scroll in the Customize tab
      const w = document.getElementById('warn-in');
      const d = document.getElementById('danger-in');
      if (w) w.value = String(c.warnAt);
      if (d) d.value = String(c.dangerAt);
    }
  });

  root.addEventListener('input', (e) => {
    if (e.target.id === 'opacity-slider') {
      state.cfg.opacity = Number(e.target.value) / 100;
      saveCfg();
      const lbl = document.getElementById('opacity-label');
      if (lbl) lbl.textContent = fmt(S().opacity, { v: e.target.value });
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.expanded) setExpanded(false, { focus: true });
  });

  window.addEventListener('blur', () => {
    if (state.expanded && !state.cfg.isPinned) setExpanded(false);
  });

  // ---------- backend ----------

  async function loadCache() {
    try {
      state.snapshot = await invoke('load_usage');
      state.loaded = true;
      state.error = null;
    } catch (e) {
      state.error = errMsg(e);
    }
    onData();
  }

  async function loadHookStatus() {
    try {
      state.hook = await invoke('get_claude_hook_status');
    } catch (e) {
      console.error('get_claude_hook_status failed', e);
    }
    onData();
  }

  async function installHook(overwrite) {
    if (state.hookBusy) return;
    state.hookBusy = true;
    state.hookMsg = null;
    onData();
    const s = S();
    try {
      // Replace only the exact command the user saw and approved; if it changed meanwhile the
      // backend answers has_other again with the new command.
      const expectedCommand = overwrite && state.hook && state.hook.status === 'other' ? state.hook.command || null : null;
      const res = await invoke('install_claude_hook', { overwrite, expectedCommand });
      if (res && res.ok) {
        state.hookConfirm = false;
        state.hookMsg = { ok: true, text: s.hookDone };
      } else if (res && res.reason === 'has_other') {
        state.hookConfirm = true;
        if (state.hook) state.hook = { ...state.hook, status: 'other', command: res.existingCommand || state.hook.command };
      } else {
        const reason = res && res.reason;
        const file = (res && res.settingsFile) || '~/.claude/settings.json';
        const text =
          (reason && (fmt(s.hookHint[reason] || '', { file }) || s.hookReasons[reason])) || (res && res.message) || reason || 'unknown';
        state.hookMsg = { ok: false, text: fmt(s.hookFailed, { e: res && res.message && reason !== 'unsafe_path' ? `${text} (${res.message})` : text }) };
      }
    } catch (e) {
      state.hookMsg = { ok: false, text: fmt(s.hookFailed, { e: errMsg(e) }) };
    } finally {
      state.hookBusy = false;
    }
    await loadHookStatus();
  }

  async function doRefresh(force) {
    if (state.refreshing) return;
    state.refreshing = true;
    patchStatus();
    try {
      state.snapshot = await invoke('refresh_usage', {
        force: !!force,
        minIntervalMs: Math.max(15, state.cfg.refreshSeconds - 10) * 1000,
        claudeCliPoll: state.cfg.claudeCliPoll,
      });
      state.loaded = true;
      state.error = null;
    } catch (e) {
      state.error = errMsg(e);
    } finally {
      state.refreshing = false;
      onData();
    }
  }

  let refreshTimer = null;
  function restartRefreshLoop() {
    clearInterval(refreshTimer);
    // Claude has its own 5-minute interval, so look at least once a minute while it is polled.
    // The backend skips every source whose interval has not elapsed.
    const every = Math.max(15, state.cfg.claudeCliPoll ? Math.min(60, state.cfg.refreshSeconds) : state.cfg.refreshSeconds);
    refreshTimer = setInterval(() => doRefresh(false), every * 1000);
  }

  if (typeof listen === 'function') {
    listen('qr-tray', async (ev) => {
      const cmd = ev.payload;
      if (cmd === 'details' || cmd === 'customize') {
        state.tab = cmd;
        if (state.expanded) render();
        else await setExpanded(true);
      } else if (cmd === 'refresh') doRefresh(true);
      else if (cmd === 'reset') {
        state.expanded = false;
        const { w, h } = compactDimensions();
        await invoke('reset_position', { width: w, height: h }).catch(noop);
        render();
      }
    }).catch((e) => console.error('tray listener unavailable', e));
  }

  // ---------- boot ----------

  (async () => {
    render();
    try {
      state.platform = { ...state.platform, ...(await invoke('get_platform_info')) };
    } catch (e) {
      console.error('get_platform_info failed', e);
    }
    invoke('set_always_on_top', { enabled: state.cfg.alwaysOnTop }).catch(noop);
    const { w, h } = compactDimensions();
    await syncWindowSize();
    if (state.platform.canPosition) {
      await invoke('restore_window_position', { width: w, height: h }).catch((e) => console.error(e));
    }
    await loadCache();
    loadHookStatus();
    doRefresh(false);
    setInterval(loadCache, 5000);
    setInterval(loadHookStatus, 30000);
    restartRefreshLoop();
  })().catch((e) => {
    state.error = errMsg(e);
    render();
  });
})();
