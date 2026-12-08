'use strict';
(function () {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;

  const SWATCHES = ['#f59e0b', '#10b981', '#a78bfa', '#38bdf8', '#4f9cf9', '#f472b6', '#ef4444'];
  const DEFAULT_SLOTS = [
    { provider: 'claude', window: 'weekly', colorHex: '#f59e0b' },
    { provider: 'codex', window: '5h', colorHex: '#10b981' },
    { provider: 'gemini', window: '5h', colorHex: '#a78bfa' },
  ];
  const SHORT_NAMES = { claude: 'Claude', codex: 'GPT', gemini: 'Gemini', agy3p: '3P' };
  const FULL_NAMES = { claude: 'Claude', codex: 'GPT (Codex)', gemini: 'Gemini (Antigravity)', agy3p: 'Antigravity 3P' };
  const ACCENTS = { claude: '#f59e0b', codex: '#10b981', gemini: '#a78bfa', agy3p: '#38bdf8' };
  const WIN_LABELS = { '5h': '5-Hour', daily: 'Daily', weekly: 'Weekly' };
  const WIN_ORDER = ['5h', 'daily', 'weekly'];

  function loadCfg() {
    try {
      const saved = JSON.parse(localStorage.getItem('qr.cfg') || '{}');
      return {
        slots: Array.isArray(saved.slots) && saved.slots.length === 3 ? saved.slots : DEFAULT_SLOTS.map((s) => ({ ...s })),
        barModeLeft: saved.barModeLeft !== undefined ? !!saved.barModeLeft : true,
        compactStyle: saved.compactStyle === 'bar' ? 'bar' : 'orb',
        orbSize: ['S', 'M', 'L'].includes(saved.orbSize) ? saved.orbSize : 'M',
        opacity: typeof saved.opacity === 'number' ? Math.max(0.45, Math.min(1, saved.opacity)) : 0.96,
        warnAt: typeof saved.warnAt === 'number' ? saved.warnAt : 70,
        dangerAt: typeof saved.dangerAt === 'number' ? saved.dangerAt : 90,
        refreshSeconds: typeof saved.refreshSeconds === 'number' ? saved.refreshSeconds : 60,
        alwaysOnTop: saved.alwaysOnTop !== undefined ? !!saved.alwaysOnTop : true,
        isPinned: !!saved.isPinned,
        expW: typeof saved.expW === 'number' ? Math.max(280, Math.min(560, saved.expW)) : 326,
        expH: typeof saved.expH === 'number' ? Math.max(320, Math.min(860, saved.expH)) : 510,
      };
    } catch {
      return {
        slots: DEFAULT_SLOTS.map((s) => ({ ...s })),
        barModeLeft: true,
        compactStyle: 'orb',
        orbSize: 'M',
        opacity: 0.96,
        warnAt: 70,
        dangerAt: 90,
        refreshSeconds: 60,
        alwaysOnTop: true,
        isPinned: false,
        expW: 326,
        expH: 510,
      };
    }
  }

  const state = {
    cfg: loadCfg(),
    snapshot: { now: Date.now(), providers: {}, sources: {} },
    expanded: false,
    tab: 'details',
    hovered: false,
    refreshing: false,
  };

  function saveCfg() {
    localStorage.setItem('qr.cfg', JSON.stringify(state.cfg));
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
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
    return ms < 60000 ? 'just now' : `${fmtRel(ms)} ago`;
  }

  function fmtAt(ts, now) {
    const d = new Date(ts);
    const n = new Date(now);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    return same ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }

  function activeSlots() {
    return state.cfg.slots.filter((s) => s.provider !== 'none');
  }

  function windowForSlot(slot) {
    if (slot.provider === 'none') return null;
    const p = state.snapshot.providers[slot.provider];
    if (!p || !p.windows) return null;
    return p.windows[slot.window] || Object.values(p.windows)[0] || null;
  }

  function displayPct(win) {
    if (!win || typeof win.used !== 'number') return 0;
    return state.cfg.barModeLeft ? Math.max(0, Math.min(100, 100 - win.used)) : Math.max(0, Math.min(100, win.used));
  }

  function alertColor(win, fallback) {
    if (!win || typeof win.used !== 'number') return fallback;
    if (win.used >= state.cfg.dangerAt) return '#ef4444';
    if (win.used >= state.cfg.warnAt) return '#f59e0b';
    return fallback;
  }

  function compactDimensions() {
    const sz = state.cfg.orbSize;
    if (state.cfg.compactStyle === 'bar') {
      const cnt = Math.max(1, activeSlots().length);
      const per = sz === 'S' ? 78 : sz === 'M' ? 90 : 102;
      const h = sz === 'S' ? 46 : sz === 'M' ? 52 : 58;
      return { w: cnt * per + 34, h };
    }
    const d = sz === 'S' ? 76 : sz === 'M' ? 98 : 124;
    return { w: d, h: d };
  }

  async function syncWindowSize() {
    if (state.expanded) {
      await invoke('set_window_mode', { expanded: true, width: state.cfg.expW, height: state.cfg.expH });
    } else {
      const { w, h } = compactDimensions();
      await invoke('set_window_mode', { expanded: false, width: w, height: h });
    }
  }

  async function setExpanded(expanded) {
    if (state.expanded === expanded) return;
    state.expanded = expanded;
    state.hovered = false;
    render();
    await syncWindowSize();
  }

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
        const win = windowForSlot(slot);
        const pct = win ? displayPct(win) : 0;
        const col = alertColor(win, slot.colorHex);
        const circ = 2 * Math.PI * r;
        const dash = (circ * pct) / 100;
        return (
          `<circle cx="50" cy="50" r="${r}" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="${lw}"/>` +
          (win && pct > 0.5
            ? `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${esc(col)}" stroke-width="${lw}" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-linecap="${pct >= 99 ? 'butt' : 'round'}" transform="rotate(-90 50 50)"/>`
            : '')
        );
      })
      .join('');

    const center = centerText
      ? `<text x="50" y="54" text-anchor="middle" font-size="13" font-weight="700" fill="#f8fafc">${esc(centerText)}</text>`
      : `<path d="M50 43c.5 4 3 6.5 7 7-4 .5-6.5 3-7 7-.5-4-3-6.5-7-7 4-.5 6.5-3 7-7z" fill="rgba(255,255,255,0.9)"/>`;

    return `<svg width="${size}" height="${size}" viewBox="0 0 100 100">${circles}${center}</svg>`;
  }

  function miniRingSvg(pct, color, size) {
    const r = 5.2;
    const circ = 2 * Math.PI * r;
    const dash = (circ * Math.max(0, Math.min(100, pct))) / 100;
    return `<svg width="${size}" height="${size}" viewBox="0 0 14 14"><circle cx="7" cy="7" r="${r}" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="2.2"/>${
      pct > 0.5
        ? `<circle cx="7" cy="7" r="${r}" fill="none" stroke="${esc(color)}" stroke-width="2.2" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-linecap="${pct >= 98 ? 'butt' : 'round'}" transform="rotate(-90 7 7)"/>`
        : ''
    }</svg>`;
  }

  function renderCompact() {
    const opStyle = `opacity:${state.cfg.opacity}`;
    if (state.cfg.compactStyle === 'bar') {
      const ringSz = state.cfg.orbSize === 'S' ? 13 : state.cfg.orbSize === 'M' ? 15 : 17;
      const items = activeSlots()
        .map((slot) => {
          const win = windowForSlot(slot);
          const pct = displayPct(win);
          const col = alertColor(win, slot.colorHex);
          return `<span class="minibar-item">${miniRingSvg(win ? pct : 0, col, ringSz)}<span class="minibar-name">${esc(SHORT_NAMES[slot.provider] || slot.provider)}</span><span class="minibar-pct" style="color:${win ? esc(col) : 'rgba(255,255,255,0.4)'}">${win ? Math.round(pct) + '%' : '–'}</span></span>`;
        })
        .join('');
      return `<div class="minibar-shell" id="compact-surface" style="${opStyle}">${items}</div>`;
    }

    const ringSz = state.cfg.orbSize === 'S' ? 50 : state.cfg.orbSize === 'M' ? 66 : 88;
    const vals = activeSlots()
      .map((s) => windowForSlot(s))
      .filter(Boolean)
      .map((w) => displayPct(w));
    const badge = state.hovered && vals.length ? `${Math.round(state.cfg.barModeLeft ? Math.min(...vals) : Math.max(...vals))}%` : null;
    return `<div class="orb-shell" id="compact-surface" style="${opStyle}">${concentricRingsSvg(ringSz, badge)}</div>`;
  }

  function renderDetailsTab() {
    const now = state.snapshot.now || Date.now();
    const heroRows = activeSlots()
      .map((slot) => {
        const win = windowForSlot(slot);
        const pct = displayPct(win);
        const col = alertColor(win, slot.colorHex);
        const wTag = slot.window === 'weekly' ? 'W' : slot.window;
        const reset = win && win.resetsAt ? fmtAt(win.resetsAt, now) : '';
        return `<div class="hero-row">
          <span class="hero-left"><span class="dot" style="background:${esc(col)}"></span>${esc(SHORT_NAMES[slot.provider] || slot.provider)} <span class="muted">(${esc(wTag)})</span></span>
          <span class="hero-right"><strong style="color:${win ? esc(col) : 'rgba(255,255,255,0.4)'}">${win ? Math.round(pct) + '%' : '–'}</strong>${reset ? `<span class="muted">${esc(reset)}</span>` : ''}</span>
        </div>`;
      })
      .join('');

    const providerIds = ['claude', 'codex', 'gemini', 'agy3p'];
    const cards = providerIds
      .map((id) => {
        const p = state.snapshot.providers[id];
        const srcName = id === 'claude' ? 'claude' : id === 'codex' ? 'codex' : 'agy';
        const meta = state.snapshot.sources[srcName] || { fetchedAt: null, error: null, notInstalled: false };
        const winsObj = (p && p.windows) || {};
        const winKeys = Object.keys(winsObj).sort(
          (a, b) => (WIN_ORDER.indexOf(a) + 1 || 99) - (WIN_ORDER.indexOf(b) + 1 || 99)
        );
        if (!winKeys.length && meta.notInstalled) return '';

        const badge = (p && (p.plan || p.group)) ? `<span class="badge">${esc(p.plan || p.group)}</span>` : '';
        const ago = meta.fetchedAt ? fmtAgo(now - meta.fetchedAt) : 'no data';
        const accent = ACCENTS[id] || '#4f9cf9';
        let body = '';
        if (!winKeys.length) {
          body = `<div class="muted">${esc(meta.error || (id === 'claude' ? 'Waiting for Claude Code response...' : 'No cached data yet'))}</div>`;
        } else {
          body = winKeys
            .map((wk) => {
              const w = winsObj[wk];
              const pct = displayPct(w);
              const col = alertColor(w, accent);
              const reset = w.resetsAt ? ` · ${fmtRel(w.resetsAt - now)}` : '';
              return `<div>
                <div class="win-top"><span>${esc(WIN_LABELS[wk] || wk)}</span><span><strong>${state.cfg.barModeLeft ? 'Left' : 'Used'} ${Math.round(pct)}%</strong><span class="muted">${esc(reset)}</span></span></div>
                <div class="track"><div class="fill" style="width:${pct.toFixed(1)}%;background:${esc(col)}"></div></div>
              </div>`;
            })
            .join('');
        }
        return `<div class="box">
          <div class="prov-head"><span class="prov-title"><span class="dot" style="background:${accent}"></span>${esc(FULL_NAMES[id] || id)} ${badge}</span><span class="muted">${esc(ago)}</span></div>
          ${body}
        </div>`;
      })
      .join('');

    return `<div class="box hero-box">${concentricRingsSvg(74, null)}<div class="hero-legend">${heroRows}</div></div>
      <div class="scroll-area">${cards}</div>`;
  }

  function renderCustomizeTab() {
    const c = state.cfg;
    const slotNames = ['Outer', 'Middle', 'Inner'];
    const slotsHtml = c.slots
      .map((slot, idx) => {
        const sw = SWATCHES.map(
          (hex) =>
            `<button class="swatch${slot.colorHex === hex ? ' active' : ''}" style="background:${hex}" data-action="slot-color" data-idx="${idx}" data-hex="${hex}"></button>`
        ).join('');
        return `<div class="slot-row">
          <div class="slot-top">
            <span class="dot" style="background:${esc(slot.colorHex)}"></span>
            <span class="slot-name">${slotNames[idx]}</span>
            <select class="sel" data-slot-prov="${idx}">
              ${['claude', 'codex', 'gemini', 'agy3p', 'none']
                .map((id) => `<option value="${id}"${slot.provider === id ? ' selected' : ''}>${id === 'none' ? 'Off' : SHORT_NAMES[id]}</option>`)
                .join('')}
            </select>
            <select class="sel" data-slot-win="${idx}" style="max-width:74px"${slot.provider === 'none' ? ' disabled' : ''}>
              <option value="5h"${slot.window === '5h' ? ' selected' : ''}>5h</option>
              <option value="weekly"${slot.window === 'weekly' ? ' selected' : ''}>Weekly</option>
            </select>
          </div>
          <div class="swatches">${sw}</div>
        </div>`;
      })
      .join('');

    return `<div class="scroll-area">
      <div class="box">
        <span class="sec-label">Presets</span>
        <div class="chip-row">
          <button class="chip" data-action="preset" data-id="default">Default</button>
          <button class="chip" data-action="preset" data-id="5h">5h All</button>
          <button class="chip" data-action="preset" data-id="minibar">Mini Bar</button>
          <button class="chip" data-action="preset" data-id="claude">Claude</button>
        </div>
      </div>

      <div class="box">
        <span class="sec-label">Floating Widget Appearance</span>
        <div class="row-between">
          <span>Style</span>
          <div class="chip-row">
            <button class="chip${c.compactStyle === 'orb' ? ' active' : ''}" data-action="set-style" data-val="orb">3-Ring Orb</button>
            <button class="chip${c.compactStyle === 'bar' ? ' active' : ''}" data-action="set-style" data-val="bar">Mini Bar</button>
          </div>
        </div>
        <div class="row-between">
          <span>Size</span>
          <div class="chip-row">
            ${['S', 'M', 'L'].map((sz) => `<button class="chip${c.orbSize === sz ? ' active' : ''}" data-action="set-size" data-val="${sz}">${sz}</button>`).join('')}
          </div>
        </div>
        <div class="row-between">
          <span>Opacity ${Math.round(c.opacity * 100)}%</span>
          <input type="range" id="opacity-slider" min="45" max="100" step="5" value="${Math.round(c.opacity * 100)}" />
        </div>
        <div class="row-between">
          <span>Always on Top</span>
          <button class="chip${c.alwaysOnTop ? ' active' : ''}" data-action="toggle-top">${c.alwaysOnTop ? 'On' : 'Off'}</button>
        </div>
      </div>

      <div class="box">
        <span class="sec-label">Ring Slots (Outer → Inner)</span>
        ${slotsHtml}
      </div>

      <div class="box">
        <span class="sec-label">Alerts & Polling</span>
        <div class="row-between">
          <span>Warn / Danger (%)</span>
          <div class="chip-row">
            <input class="num-in" type="number" id="warn-in" min="10" max="95" step="5" value="${c.warnAt}" />
            <input class="num-in" type="number" id="danger-in" min="20" max="100" step="5" value="${c.dangerAt}" />
          </div>
        </div>
        <div class="row-between">
          <span>Refresh</span>
          <div class="chip-row">
            ${[30, 60, 120, 300].map((sec) => `<button class="chip${c.refreshSeconds === sec ? ' active' : ''}" data-action="set-refresh" data-val="${sec}">${sec}s</button>`).join('')}
          </div>
        </div>
        <button class="chip" style="width:100%" data-action="reset-defaults">Reset All to Defaults</button>
      </div>
    </div>`;
  }

  function renderExpanded() {
    return `<div class="card-shell">
      <div class="header">
        <div class="drag-title" id="header-drag" title="Drag to move · Double-click to collapse">
          <span class="drag-grip-dots">☰</span><span>QuotaRings</span>
        </div>
        <button class="hbtn${state.cfg.isPinned ? ' active' : ''}" data-action="toggle-pin" title="Pin open">📌</button>
        <button class="hbtn" data-action="refresh" ${state.refreshing ? 'disabled' : ''} title="Refresh now"><span class="${state.refreshing ? 'spin' : ''}">↻</span></button>
        <button class="hbtn" data-action="collapse" title="Collapse (Esc)">−</button>
      </div>
      <div class="tabs">
        <button class="tab${state.tab === 'details' ? ' active' : ''}" data-action="tab" data-val="details">Details</button>
        <button class="tab${state.tab === 'customize' ? ' active' : ''}" data-action="tab" data-val="customize">Customize</button>
      </div>
      ${state.tab === 'details' ? renderDetailsTab() : renderCustomizeTab()}
      <div class="footer">
        <button class="hbtn" data-action="toggle-mode">Mode: ${state.cfg.barModeLeft ? 'Left ⇄' : 'Used ⇄'}</button>
        <span style="flex:1"></span>
        <button class="link-btn" data-action="hide">Hide</button>
        <span class="muted">·</span>
        <button class="link-btn" data-action="quit">Quit</button>
        <div class="resize-grip" id="resize-grip" title="Drag to resize">⤢</div>
      </div>
    </div>`;
  }

  const root = document.getElementById('root');

  function render() {
    root.innerHTML = state.expanded ? renderExpanded() : renderCompact();
    bindDynamicHandlers();
  }

  function bindDynamicHandlers() {
    const compact = document.getElementById('compact-surface');
    if (compact) {
      compact.addEventListener('mouseenter', () => {
        if (!state.hovered) {
          state.hovered = true;
          render();
        }
      });
      compact.addEventListener('mouseleave', () => {
        if (state.hovered) {
          state.hovered = false;
          render();
        }
      });
      let downPt = null;
      let dragging = false;
      compact.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        downPt = { x: e.screenX, y: e.screenY };
        dragging = false;
      });
      compact.addEventListener('mousemove', (e) => {
        if (!downPt || dragging) return;
        if (Math.hypot(e.screenX - downPt.x, e.screenY - downPt.y) > 4) {
          dragging = true;
          downPt = null;
          invoke('start_drag');
        }
      });
      compact.addEventListener('mouseup', () => {
        if (downPt && !dragging) {
          downPt = null;
          setExpanded(true);
        }
        downPt = null;
        dragging = false;
      });
    }

    const headerDrag = document.getElementById('header-drag');
    if (headerDrag) {
      headerDrag.addEventListener('mousedown', (e) => {
        if (e.detail === 2) {
          setExpanded(false);
          return;
        }
        if (e.button === 0) invoke('start_drag');
      });
    }

    const grip = document.getElementById('resize-grip');
    if (grip) {
      grip.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const startX = e.screenX;
        const startY = e.screenY;
        const startW = window.innerWidth;
        const startH = window.innerHeight;
        const onMove = (ev) => {
          const nw = Math.max(280, Math.min(560, startW + (ev.screenX - startX)));
          const nh = Math.max(320, Math.min(860, startH + (ev.screenY - startY)));
          state.cfg.expW = Math.round(nw);
          state.cfg.expH = Math.round(nh);
          invoke('resize_by_delta', { width: nw, height: nh });
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          saveCfg();
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }
  }

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const act = btn.dataset.action;
    if (act === 'collapse') setExpanded(false);
    else if (act === 'toggle-pin') { state.cfg.isPinned = !state.cfg.isPinned; saveCfg(); render(); }
    else if (act === 'refresh') doRefresh(true);
    else if (act === 'tab') { state.tab = btn.dataset.val; render(); }
    else if (act === 'toggle-mode') { state.cfg.barModeLeft = !state.cfg.barModeLeft; saveCfg(); render(); }
    else if (act === 'hide') { setExpanded(false); invoke('hide_widget'); }
    else if (act === 'quit') invoke('quit_app');
    else if (act === 'set-style') { state.cfg.compactStyle = btn.dataset.val; saveCfg(); render(); }
    else if (act === 'set-size') { state.cfg.orbSize = btn.dataset.val; saveCfg(); render(); }
    else if (act === 'toggle-top') {
      state.cfg.alwaysOnTop = !state.cfg.alwaysOnTop;
      saveCfg();
      invoke('set_always_on_top', { enabled: state.cfg.alwaysOnTop });
      render();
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
      const id = btn.dataset.id;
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
      saveCfg();
      render();
    } else if (act === 'reset-defaults') {
      localStorage.removeItem('qr.cfg');
      state.cfg = loadCfg();
      invoke('set_always_on_top', { enabled: state.cfg.alwaysOnTop });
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
    } else if (t.id === 'warn-in') {
      state.cfg.warnAt = Math.max(10, Math.min(95, Number(t.value) || 70));
      saveCfg();
      render();
    } else if (t.id === 'danger-in') {
      state.cfg.dangerAt = Math.max(20, Math.min(100, Number(t.value) || 90));
      saveCfg();
      render();
    }
  });

  root.addEventListener('input', (e) => {
    if (e.target.id === 'opacity-slider') {
      state.cfg.opacity = Number(e.target.value) / 100;
      saveCfg();
      const lbl = e.target.previousElementSibling;
      if (lbl) lbl.textContent = `Opacity ${e.target.value}%`;
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.expanded) setExpanded(false);
  });

  window.addEventListener('blur', () => {
    if (state.expanded && !state.cfg.isPinned) setExpanded(false);
  });

  async function loadCache() {
    try {
      state.snapshot = await invoke('load_usage');
      render();
    } catch {
      // ignore
    }
  }

  async function doRefresh(force) {
    if (state.refreshing) return;
    state.refreshing = true;
    render();
    try {
      state.snapshot = await invoke('refresh_usage', {
        force: !!force,
        minIntervalMs: Math.max(15, state.cfg.refreshSeconds - 10) * 1000,
      });
    } finally {
      state.refreshing = false;
      render();
    }
  }

  let refreshTimer = null;
  function restartRefreshLoop() {
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => doRefresh(false), Math.max(15, state.cfg.refreshSeconds) * 1000);
  }

  listen('qr-tray', async (ev) => {
    const cmd = ev.payload;
    if (cmd === 'details') { state.tab = 'details'; await setExpanded(true); }
    else if (cmd === 'customize') { state.tab = 'customize'; await setExpanded(true); }
    else if (cmd === 'refresh') doRefresh(true);
    else if (cmd === 'reset') {
      state.expanded = false;
      const { w, h } = compactDimensions();
      await invoke('reset_position', { width: w, height: h });
      render();
    }
  });

  // Boot
  (async () => {
    await invoke('set_always_on_top', { enabled: state.cfg.alwaysOnTop });
    const { w, h } = compactDimensions();
    await invoke('reset_position', { width: w, height: h });
    await loadCache();
    doRefresh(false);
    setInterval(loadCache, 5000);
    restartRefreshLoop();
  })();
})();
