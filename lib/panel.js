'use strict';
// 액티비티바 웹뷰 패널(상세 정보 + 하단바 편집 & 프로필 관리).
const crypto = require('crypto');
const { builderScriptSource } = require('./item-builder');
const { getStrings } = require('./i18n');

const VIEW_ID = 'aiUsage.panel';

const escHtml = (s) =>
  String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// <script> 안에 넣을 JSON. </script> 나 <!-- 로 스크립트가 끊기지 않게 < 를 이스케이프한다.
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

function getNonce() {
  return crypto.randomBytes(16).toString('hex');
}

// i18nInfo: { lang, strings } — 첫 상태가 오기 전 화면(탭 이름, 불러오는 중…)도 화면 언어로 그리기 위함.
function buildPanelHtml(webview, nonce, i18nInfo) {
  const info = i18nInfo && i18nInfo.strings ? i18nInfo : { lang: 'en', strings: getStrings('en').panel };
  const P = info.strings;
  const csp = [
    `default-src 'none'`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="${escHtml(info.lang)}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>QuotaRings - AI Usage Bar</title>
<style>
  :root {
    --radius: 6px;
    --border: var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
    --card-bg: var(--vscode-sideBarSectionHeader-background, rgba(128, 128, 128, 0.08));
    --subtle-bg: rgba(128, 128, 128, 0.1);
    --muted: var(--vscode-descriptionForeground, rgba(160, 160, 160, 0.9));
    --accent: var(--vscode-button-background, #4f9cf9);
    --warn: var(--vscode-editorWarning-foreground, #cca700);
    --danger: var(--vscode-errorForeground, #f14c4c);
    --ok: #10b981;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.45;
  }
  button, input, select {
    font-family: inherit;
    font-size: inherit;
    color: inherit;
  }
  .topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    border-bottom: 1px solid var(--border);
  }
  .tabs {
    display: flex;
    flex: 1;
    min-width: 0;
    background: var(--subtle-bg);
    border-radius: var(--radius);
    padding: 2px;
    gap: 2px;
  }
  .tab {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border: none;
    background: transparent;
    color: var(--muted);
    padding: 5px 8px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    transition: background 0.12s, color 0.12s;
  }
  .tab:hover { color: var(--vscode-foreground); }
  .tab.active {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    font-weight: 600;
  }
  .icon-btn {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--vscode-foreground);
    border-radius: var(--radius);
    padding: 4px 8px;
    cursor: pointer;
    font-size: 12px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  .icon-btn:hover { background: var(--subtle-bg); }
  .icon-btn:disabled { opacity: 0.55; cursor: default; }
  .btn {
    border: none;
    border-radius: 4px;
    padding: 5px 10px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    max-width: 100%;
    overflow: hidden;
  }
  .btn:hover { background: var(--vscode-button-hoverBackground, var(--vscode-button-background)); }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .btn-secondary {
    background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.2));
    color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
  }
  .btn-secondary:hover {
    background: var(--vscode-button-secondaryHoverBackground, rgba(128, 128, 128, 0.3));
  }
  .btn-danger {
    background: rgba(241, 76, 76, 0.16);
    color: var(--danger);
    border: 1px solid rgba(241, 76, 76, 0.35);
  }
  .btn-danger:hover { background: rgba(241, 76, 76, 0.28); }
  .btn-xs { padding: 3px 7px; font-size: 11px; }

  .spin { display: inline-block; animation: spin 0.9s linear infinite; }
  @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

  .content { padding: 10px; display: flex; flex-direction: column; gap: 10px; }
  .hidden { display: none !important; }

  .card {
    background: var(--card-bg);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .card-title {
    flex: 1 1 0;
    flex-wrap: wrap;
    row-gap: 3px;
    font-size: 12px;
    font-weight: 600;
    display: flex;
    align-items: center;
    column-gap: 6px;
    min-width: 0;
  }
  /* 아이콘 + 이름. 배지는 다음 줄로 밀려나고, 이름은 한 줄에서 말줄임한다. */
  .title-main {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title-main > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  /* 버튼 문구가 긴 머리줄: 제목이 눌리기 전에 버튼 묶음이 다음 줄로 내려간다. */
  .card-head.wrap { flex-wrap: wrap; }
  .card-head.wrap > .card-title { flex: 1 1 auto; }
  .badge {
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 10px;
    background: var(--subtle-bg);
    color: var(--muted);
    font-weight: 500;
    white-space: nowrap;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .badge-active { background: rgba(79, 156, 249, 0.2); color: #6cb4ff; }
  .badge-ok { background: rgba(16, 185, 129, 0.18); color: #34d399; }
  .badge-warn { background: rgba(204, 167, 0, 0.2); color: var(--warn); }
  .badge-danger { background: rgba(241, 76, 76, 0.2); color: var(--danger); }
  .muted { color: var(--muted); font-size: 11px; }

  .kpi-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .hero-rings {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .hero-svg { flex-shrink: 0; display: block; width: 96px; height: 96px; }
  .hero-legend {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .hero-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    font-size: 11px;
  }
  .hero-name {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 600;
  }
  .hero-name > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .hero-name > .muted { flex-shrink: 0; }
  .hero-val {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .hero-pct { font-weight: 700; font-size: 11.5px; }
  .kpi {
    background: var(--card-bg);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 7px 8px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .kpi-label { font-size: 10px; color: var(--muted); }
  .kpi-value { font-size: 14px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .kpi-sub { font-size: 10px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .quick-profile { display: flex; align-items: center; gap: 6px; }
  .quick-profile select {
    flex: 1;
    min-width: 0;
    background: var(--vscode-dropdown-background, var(--vscode-input-background));
    color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
    border: 1px solid var(--vscode-dropdown-border, var(--border));
    border-radius: 4px;
    padding: 4px 6px;
    font-size: 12px;
  }

  .win-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 8px;
    border-radius: 5px;
    background: rgba(128, 128, 128, 0.06);
  }
  .win-top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 6px; }
  .win-name { font-size: 11px; font-weight: 600; }
  .win-pct { font-size: 12px; font-weight: 700; }
  .win-left { font-size: 11px; color: var(--muted); font-weight: 400; margin-left: 4px; }
  .bar-track {
    position: relative;
    height: 7px;
    border-radius: 99px;
    background: rgba(128, 128, 128, 0.25);
    overflow: hidden;
  }
  .bar-fill { height: 100%; border-radius: 99px; transition: width 0.25s ease; }
  .bar-tick {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1.5px;
    background: var(--vscode-sideBar-background, #1e1e1e);
    opacity: 0.75;
    pointer-events: none;
  }
  .agent-icon { display: inline-block; flex-shrink: 0; vertical-align: -2px; }
  .win-meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; row-gap: 0; font-size: 10.5px; color: var(--muted); }
  .error-box {
    font-size: 11px;
    color: var(--danger);
    background: rgba(241, 76, 76, 0.12);
    border: 1px solid rgba(241, 76, 76, 0.3);
    border-radius: 4px;
    padding: 6px 8px;
    word-break: break-word;
  }
  .hint-box {
    font-size: 11px;
    color: var(--muted);
    background: var(--subtle-bg);
    border-radius: 4px;
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .profile-list { display: flex; flex-wrap: wrap; gap: 5px; }
  .profile-chip {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--vscode-foreground);
    border-radius: 5px;
    padding: 4px 8px;
    cursor: pointer;
    font-size: 11.5px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    white-space: nowrap;
  }
  .profile-chip > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .profile-chip:hover { background: var(--subtle-bg); }
  .profile-chip.active {
    border-color: var(--accent);
    background: rgba(79, 156, 249, 0.16);
    font-weight: 600;
  }
  .profile-chip .tag { font-size: 9.5px; color: var(--muted); }
  .inline-form { display: flex; gap: 5px; align-items: center; margin-top: 2px; }
  .inline-form input { flex: 1; min-width: 0; }

  .preview-shell {
    border-radius: 5px;
    background: var(--vscode-statusBar-background, #007acc);
    color: var(--vscode-statusBar-foreground, #ffffff);
    padding: 4px 8px;
    min-height: 26px;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    font-size: 11.5px;
    border: 1px solid var(--border);
  }
  .preview-shell.align-right { justify-content: flex-end; }
  /* 글자가 바로 든 flex 상자는 말줄임이 안 되므로 inline-block 으로 둔다. */
  .preview-item {
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 1px 5px;
    border-radius: 3px;
    cursor: pointer;
    white-space: nowrap;
    border: 1px solid transparent;
  }
  .preview-item:hover { background: rgba(255, 255, 255, 0.12); }
  .preview-item.selected { border-color: rgba(255, 255, 255, 0.65); }
  .preview-item.lvl-warn-bg {
    background: var(--vscode-statusBarItem-warningBackground, #c98a00);
    color: var(--vscode-statusBarItem-warningForeground, #ffffff) !important;
  }
  .preview-item.lvl-danger-bg {
    background: var(--vscode-statusBarItem-errorBackground, #c72e2e);
    color: var(--vscode-statusBarItem-errorForeground, #ffffff) !important;
  }
  .preview-item.lvl-warn-text { color: var(--warn) !important; }
  .preview-item.lvl-danger-text { color: var(--danger) !important; }
  .pill-svg { display: inline-block; vertical-align: middle; }

  .item-card {
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    background: rgba(128, 128, 128, 0.04);
  }
  .item-card.selected {
    border-color: var(--accent);
    background: rgba(79, 156, 249, 0.06);
  }
  .item-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px; }
  .item-head > .card-title { flex: 1 1 auto; }
  .item-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; flex-shrink: 0; max-width: 100%; }
  .mini-btn {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--vscode-foreground);
    border-radius: 3px;
    padding: 1px 5px;
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mini-btn:hover { background: var(--subtle-bg); }
  .mini-btn:disabled { opacity: 0.35; cursor: default; }
  .mini-btn.del:hover { color: var(--danger); border-color: rgba(241, 76, 76, 0.5); }

  input[type="text"], input[type="number"], select.field-select, textarea.raw-textarea {
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--border));
    border-radius: 4px;
    padding: 4px 7px;
    font-size: 12px;
    width: 100%;
  }
  textarea.raw-textarea {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px;
    line-height: 1.4;
    resize: vertical;
    word-break: break-word;
    min-height: 44px;
  }
  input[type="text"]:focus, input[type="number"]:focus, select.field-select:focus, textarea.raw-textarea:focus {
    outline: 1px solid var(--vscode-focusBorder, var(--accent));
    outline-offset: -1px;
  }
  .builder-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
  .builder-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }
  .builder-label-row { display: flex; align-items: flex-end; gap: 5px; }
  .builder-label-row .field { flex: 1; min-width: 0; }
  .toggle-pill {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    border-radius: 4px;
    padding: 4px 7px;
    font-size: 11px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    height: 25px;
  }
  .toggle-pill.on {
    border-color: var(--accent);
    background: rgba(79, 156, 249, 0.16);
    color: var(--vscode-foreground);
    font-weight: 600;
  }
  .mini-btn.active {
    border-color: var(--accent);
    background: rgba(79, 156, 249, 0.18);
    color: var(--vscode-foreground);
  }
  .color-row { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
  input[type="color"] {
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: transparent;
    cursor: pointer;
    flex-shrink: 0;
  }
  .color-hex {
    width: 66px !important;
    padding: 3px 5px !important;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px !important;
    flex-shrink: 0;
  }
  .swatch {
    width: 13px;
    height: 13px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    cursor: pointer;
    padding: 0;
    flex-shrink: 0;
  }
  .swatch:hover { transform: scale(1.15); }
  .color-reset { margin-left: auto; }

  .token-box {
    border: 1px dashed var(--border);
    border-radius: 5px;
    padding: 7px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    background: rgba(128, 128, 128, 0.05);
  }
  .token-selectors { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
  .chip-row { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip {
    border: 1px solid var(--border);
    background: var(--card-bg);
    color: var(--vscode-foreground);
    border-radius: 4px;
    padding: 2px 6px;
    font-size: 11px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .chip:hover { border-color: var(--accent); background: rgba(79, 156, 249, 0.14); }

  .settings-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
  .field { display: flex; flex-direction: column; gap: 3px; }
  .field label { font-size: 11px; color: var(--muted); }
  .field-full { grid-column: 1 / -1; }

  .sticky-footer {
    position: sticky;
    bottom: 0;
    z-index: 15;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 8px 10px;
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    border-top: 1px solid var(--border);
  }
  .btn-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
  .toast {
    position: fixed;
    right: 10px;
    bottom: 46px;
    z-index: 40;
    background: var(--vscode-notifications-background, #252526);
    color: var(--vscode-notifications-foreground, #eee);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 6px 10px;
    font-size: 11.5px;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.18s;
  }
  .toast.show { opacity: 1; }
  details summary {
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    user-select: none;
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  details summary::-webkit-details-marker { display: none; }
  button.preview-item {
    font: inherit;
    color: inherit;
    background: transparent;
    text-align: left;
  }
  .confirm-overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: rgba(0, 0, 0, 0.35);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .confirm-box {
    background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-width: 320px;
  }
  .win-pct.stale { color: var(--muted); }
  .details-live { display: flex; flex-direction: column; gap: 10px; }

  /* ---------- 좁은 사이드바(170~320px) ---------- */
  @media (max-width: 280px) {
    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .hero-svg { width: 72px; height: 72px; }
    .hero-row { flex-wrap: wrap; gap: 0 4px; }
    .hero-name { max-width: 100%; }
    .inline-form { flex-wrap: wrap; }
    .inline-form input { flex-basis: 100%; }
    .sticky-footer { flex-wrap: wrap; }
  }
  @media (max-width: 240px) {
    .card-head { flex-wrap: wrap; }
    .card-title,
    .card-head.wrap > .card-title,
    .item-head > .card-title { flex-basis: 100%; }
  }
  @media (max-width: 230px) {
    .builder-grid-2, .builder-grid-3, .settings-grid, .token-selectors { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 220px) {
    #refresh-text { display: none; }
    .topbar { padding: 8px 6px; }
    .tab { padding: 5px 4px; }
    .hero-rings { flex-direction: column; align-items: stretch; }
    .hero-svg { align-self: center; }
  }
  @media (max-width: 190px) {
    .kpi-grid { grid-template-columns: minmax(0, 1fr); }
  }
</style>
</head>
<body>
  <div class="topbar">
    <div class="tabs" role="tablist">
      <button class="tab active" id="tab-details" data-tab="details" role="tab" aria-selected="true">${escHtml(P.tabDetails)}</button>
      <button class="tab" id="tab-editor" data-tab="editor" role="tab" aria-selected="false">${escHtml(P.tabEditor)}</button>
    </div>
    <button class="icon-btn" id="btn-refresh-all" title="${escHtml(P.refreshAllTitle)}" aria-label="${escHtml(P.refreshAllTitle)}">
      <span id="refresh-icon" aria-hidden="true">↻</span><span id="refresh-text">${escHtml(P.refresh)}</span>
    </button>
  </div>

  <div id="view-details" class="content"><div class="card"><span class="muted">${escHtml(P.loading)}</span></div></div>
  <div id="view-editor" class="content hidden"></div>

  <div id="editor-footer" class="sticky-footer hidden">
    <span class="muted" id="dirty-label"></span>
    <div class="btn-row">
      <button class="btn btn-secondary btn-xs" id="btn-revert">${escHtml(P.revert)}</button>
      <button class="btn btn-xs" id="btn-apply">${escHtml(P.apply)}</button>
    </div>
  </div>

  <div class="confirm-overlay hidden" id="confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="confirm-text">
    <div class="confirm-box">
      <div id="confirm-text"></div>
      <div class="btn-row">
        <button class="btn btn-xs" id="confirm-ok"></button>
        <button class="btn btn-secondary btn-xs" id="confirm-cancel"></button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast" role="status" aria-live="polite"></div>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const INITIAL_I18N = ${scriptJson(P)};
  const SWATCHES = ['#4f9cf9', '#d98e1f', '#10b981', '#a78bfa', '#f472b6', '#38bdf8', '#ef4444'];
  const TOKEN_RE = /\\{([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)\\.([A-Za-z]+)\\}/g;

  const AGENT_BRAND_COLOR = {
    claude: '#d98e1f',
    codex: '#10b981',
    gemini: '#a78bfa',
    agy3p: '#38bdf8',
  };

  const AGENT_SVG_INNER = {
    claude: '<path d="M11 2h2l.7 6.3 5-3.9 1.4 1.4-3.9 5L22 11v2l-6.3.7 3.9 5-1.4 1.4-5-3.9L13 22h-2l-.7-6.3-5 3.9-1.4-1.4 3.9-5L2 13v-2l6.3-.7-3.9-5 1.4-1.4 5 3.9z"/>',
    codex: '<path fill-rule="evenodd" d="M12 2.2c2.1 0 3.7 1.1 4.4 2.7 1.7.2 3.2 1.3 3.7 3 .6 1.7.1 3.5-1 4.8.8 1.5.7 3.4-.3 4.8-1 1.5-2.8 2.2-4.6 1.9-1 1.4-2.8 2.4-4.6 2.1-1.8-.3-3.2-1.5-3.8-3.1-1.7-.2-3.2-1.3-3.7-3-.6-1.7-.1-3.5 1-4.8-.8-1.5-.7-3.4.3-4.8 1-1.5 2.8-2.2 4.6-1.9C9 2.9 10.4 2.2 12 2.2zm0 5.6L8.4 9.9v4.2L12 16.2l3.6-2.1V9.9L12 7.8z"/>',
    gemini: '<path d="M12 2C12.7 7.6 16.4 11.3 22 12c-5.6.7-9.3 4.4-10 10-.7-5.6-4.4-9.3-10-10 5.6-.7 9.3-4.4 10-10z"/>',
    agy3p: '<path d="M12 3L3 7.8 12 12.6 21 7.8 12 3zM3 11.4l9 4.8 9-4.8v2.3l-9 4.8-9-4.8v-2.3zm0 4.3l9 4.8 9-4.8V18l-9 4.8L3 18v-2.3z"/>',
  };

  const state = {
    tab: 'details',
    data: null,
    draftItems: [],
    draftSettings: null,
    dirty: false,
    // 편집할 때마다 1씩 오른다. 저장 요청 때의 값과 응답 때의 값이 다르면 그 사이 편집이 있었던 것이다.
    draftRev: 0,
    selectedItemIndex: 0,
    rawModes: {},
    tokenProvider: 'claude',
    tokenWindow: '5h',
    profileFormMode: null,
    profileNameInput: '',
    detailsOpen: { tokens: false, settings: true },
    // 선택 상자를 쓰는 동안 상태가 바뀌어, 포커스가 떠나면 다시 그려야 하는지
    selectStale: false,
  };
  const pendingRequests = {};
  let requestSeq = 0;

  const NUMBER_SETTINGS = ['priority', 'warnAt', 'dangerAt', 'refreshSeconds'];
  const DEFAULT_LABELS = { claude: 'Claude', codex: 'GPT', gemini: 'Gemini', agy3p: '3P' };

  // lib/item-builder.js 의 함수를 그대로 넣는다(단위 테스트와 같은 코드).
  ${builderScriptSource()}
  const elDetails = document.getElementById('view-details');
  const elEditor = document.getElementById('view-editor');
  const elFooter = document.getElementById('editor-footer');
  const elDirtyLabel = document.getElementById('dirty-label');
  const elRefreshBtn = document.getElementById('btn-refresh-all');
  const elRefreshIcon = document.getElementById('refresh-icon');
  const elToast = document.getElementById('toast');

  function T() {
    return (state.data && state.data.i18n) || INITIAL_I18N || {};
  }

  // 확장 호스트에 요청을 보내고, 성공/실패 응답(ack)을 받은 뒤에 알림을 띄운다.
  //   opts.success: 성공 시 알림 문구, opts.onDone(ok): 응답 처리 콜백
  function request(msg, opts) {
    const id = ++requestSeq;
    pendingRequests[id] = opts || {};
    vscode.postMessage(Object.assign({}, msg, { requestId: id }));
    return id;
  }

  function handleAck(msg) {
    const pending = pendingRequests[msg.requestId];
    if (!pending) return;
    delete pendingRequests[msg.requestId];
    if (typeof pending.onDone === 'function') pending.onDone(!!msg.ok, msg);
    if (msg.ok) {
      if (pending.success) showToast(pending.success);
    } else if (!msg.cancelled) {
      showToast(fmtStr(T().toastFailed, { error: msg.error || '' }));
    }
  }

  let confirmHandler = null;
  let confirmCancelHandler = null;
  function askConfirm(message, okLabel, cancelLabel, onOk, onCancel) {
    const overlay = document.getElementById('confirm-overlay');
    document.getElementById('confirm-text').textContent = message;
    document.getElementById('confirm-ok').textContent = okLabel;
    document.getElementById('confirm-cancel').textContent = cancelLabel;
    confirmHandler = onOk;
    confirmCancelHandler = onCancel || null;
    overlay.classList.remove('hidden');
    document.getElementById('confirm-cancel').focus();
  }
  function closeConfirm(accepted) {
    document.getElementById('confirm-overlay').classList.add('hidden');
    const fn = accepted ? confirmHandler : confirmCancelHandler;
    confirmHandler = null;
    confirmCancelHandler = null;
    if (fn) fn();
  }
  document.getElementById('confirm-ok').addEventListener('click', () => closeConfirm(true));
  document.getElementById('confirm-cancel').addEventListener('click', () => closeConfirm(false));
  document.getElementById('confirm-overlay').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeConfirm(false);
  });

  // 저장하지 않은 편집이 있으면 버릴지 먼저 묻는다.
  function guardDirty(action, onCancel) {
    if (!state.dirty) return action();
    const t = T();
    askConfirm(t.discardDraftConfirm, t.discardBtn, t.keepEditingBtn, action, onCancel);
  }

  function rerenderCurrentTab() {
    const f = captureFocus();
    if (state.tab === 'details') renderDetails();
    else renderEditor();
    restoreFocus(f);
    updateFooter();
  }

  // 저장 성공 응답을 받으면 편집 중 표시를 지우고 확장의 실제 값으로 다시 맞춘다.
  // 단, 저장하는 동안 더 편집했으면(draftRev 가 보낼 때와 다름) 그 편집을 버리지 않고 편집 중으로 남긴다.
  function afterSaved(ok, submittedRev) {
    if (!ok) return;
    if (state.draftRev !== submittedRev) {
      updateFooter();
      return;
    }
    state.dirty = false;
    syncDraftFromData(false);
    rerenderCurrentTab();
  }

  // 지금 초안을 보내는 저장 요청의 onDone. 보낼 때의 draftRev 를 기억해 둔다.
  function savedHandler(after) {
    const submittedRev = state.draftRev;
    return (ok) => {
      if (after) after(ok);
      afterSaved(ok, submittedRev);
    };
  }

  function requestProfileSwitch(profileId, onCancel) {
    const t = T();
    guardDirty(() => {
      state.profileFormMode = null;
      // 초안은 전환이 성공한 뒤에 버린다. 응답을 기다리는 동안 새로 편집했으면(draftRev 가 바뀜) 그 편집을 남긴다.
      const submittedRev = state.draftRev;
      request({ type: 'switchProfile', profileId }, {
        success: t.toastSwitched,
        onDone: (ok) => {
          if (ok && state.draftRev === submittedRev) syncDraftFromData(true);
          rerenderCurrentTab();
        },
      });
    }, onCancel);
  }

  // 상세 탭에서 하단바에 바로 추가한 항목을 저장하지 않은 초안에도 넣는다.
  // 넣지 않으면 나중에 초안을 적용할 때 방금 추가한 항목이 사라진다.
  function addToDraft(added) {
    if (!state.dirty || !Array.isArray(added)) return;
    const missing = added.filter((it) => it && it.text && !state.draftItems.some((d) => d.text === it.text));
    if (!missing.length) return;
    for (const it of missing) state.draftItems.push({ text: it.text, color: it.color || '' });
    touchDraft();
    rerenderCurrentTab();
  }

  function finiteOr(v, fallback) {
    return Number.isFinite(Number(v)) ? Number(v) : fallback;
  }

  function fmtStr(str, vars) {
    return String(str || '').replace(/\\{(\\w+)\\}/g, (_, k) => (vars && vars[k] !== undefined ? String(vars[k]) : ''));
  }

  function agentIconSvg(id, size, color) {
    const inner = AGENT_SVG_INNER[id];
    if (!inner) return '';
    const sz = size || 15;
    const fill = color || AGENT_BRAND_COLOR[id] || 'currentColor';
    return '<svg class="agent-icon" width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" fill="' + esc(fill) + '">' + inner + '</svg>';
  }

  let toastTimer = null;
  function showToast(msg) {
    elToast.textContent = msg;
    elToast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elToast.classList.remove('show'), 2200);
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
    if (d >= 1) return d + 'd ' + h + 'h';
    if (h >= 1) return h + 'h ' + m + 'm';
    return m + 'm';
  }

  function fmtAt(ts, now) {
    const d = new Date(ts);
    const n = new Date(now);
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    return same ? hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  }

  function fmtBar(used, cells) {
    const c = cells || 5;
    const filled = Math.max(0, Math.min(c, Math.round((used / 100) * c)));
    return '▰'.repeat(filled) + '▱'.repeat(c - filled);
  }

  function pillSvgHtml(pct, color) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
    const w = 34;
    const h = 6;
    const fillW = (w * clamped) / 100;
    const fillColor = color || 'currentColor';
    return '<svg class="pill-svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" rx="3" fill="rgba(128,128,128,0.4)"/>' +
      (fillW > 0 ? '<rect x="0" y="0" width="' + Math.max(fillW, 3).toFixed(1) + '" height="' + h + '" rx="3" fill="' + esc(fillColor) + '"/>' : '') +
      '</svg>';
  }

  function ringSvgHtml(pct, color) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
    const r = 5;
    const circ = 2 * Math.PI * r;
    const dash = (circ * clamped) / 100;
    const fillColor = color || 'currentColor';
    return '<svg class="pill-svg" width="13" height="13" viewBox="0 0 14 14">' +
      '<circle cx="7" cy="7" r="' + r + '" fill="none" stroke="rgba(128,128,128,0.4)" stroke-width="2.2"/>' +
      (clamped > 0 ? '<circle cx="7" cy="7" r="' + r + '" fill="none" stroke="' + esc(fillColor) + '" stroke-width="2.2" stroke-dasharray="' + dash.toFixed(2) + ' ' + circ.toFixed(2) + '" stroke-linecap="' + (clamped >= 98 ? 'butt' : 'round') + '" transform="rotate(-90 7 7)"/>' : '') +
      '</svg>';
  }

  function renderPreviewItemHtml(spec, rawProviders, now, settings) {
    let maxUsed = null;
    const parts = [];
    let lastIndex = 0;
    const text = String(spec.text || '');
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(text)) !== null) {
      if (m.index > lastIndex) parts.push(esc(text.slice(lastIndex, m.index)));
      const [, prov, winName, field] = m;
      const win = rawProviders && rawProviders[prov] && rawProviders[prov].windows && rawProviders[prov].windows[winName];
      const has = !!(win && !win.stale && typeof win.used === 'number' && isFinite(win.used));
      if (has) maxUsed = Math.max(maxUsed === null ? 0 : maxUsed, Math.max(0, Math.min(100, win.used)));
      if (field === 'pill' || field === 'leftPill' || field === 'ring' || field === 'leftRing') {
        const usedPct = has ? Math.max(0, Math.min(100, Math.round(win.used))) : 0;
        const isLeft = field === 'leftPill' || field === 'leftRing';
        const pct = !has ? 0 : (isLeft ? Math.max(0, 100 - usedPct) : usedPct);
        // 남은 한도 막대가 비어 있으면 "소진"처럼 보이므로 값이 없을 때는 – 로 그린다(상태바와 같음).
        if (!has && isLeft) parts.push('–');
        else parts.push((field === 'ring' || field === 'leftRing') ? ringSvgHtml(pct, 'currentColor') : pillSvgHtml(pct, 'currentColor'));
      } else if (!has) {
        parts.push('–');
      } else {
        const used = Math.round(Math.max(0, Math.min(100, win.used)));
        if (field === 'used') parts.push(String(used));
        else if (field === 'left') parts.push(String(Math.max(0, 100 - used)));
        else if (field === 'bar') parts.push(fmtBar(win.used, 5));
        else if (field === 'leftBar') parts.push(fmtBar(Math.max(0, 100 - win.used), 5));
        else if (field === 'reset') parts.push(win.resetsAt ? fmtRel(win.resetsAt - now) : '–');
        else if (field === 'resetAt') parts.push(win.resetsAt ? fmtAt(win.resetsAt, now) : '–');
        else parts.push('–');
      }
      lastIndex = m.index + m[0].length;
    }
    if (lastIndex < text.length) parts.push(esc(text.slice(lastIndex)));
    const warnAt = Number(settings.warnAt);
    const dangerAt = Number(settings.dangerAt);
    const highlight = settings.highlight || 'background';
    const level = maxUsed === null ? 0 : (maxUsed >= dangerAt ? 2 : maxUsed >= warnAt ? 1 : 0);
    let cls = 'preview-item';
    let style = '';
    if (level && highlight === 'background') {
      cls += level === 2 ? ' lvl-danger-bg' : ' lvl-warn-bg';
    } else if (level && highlight === 'text') {
      cls += level === 2 ? ' lvl-danger-text' : ' lvl-warn-text';
    } else if (spec.color) {
      style = 'color:' + esc(spec.color);
    }
    const html = parts.join('').replace(/\\$\\(([a-z0-9-]+)\\)/gi, (_, iconName) => {
      const mAgent = /^aiusage-(claude|codex|gemini|agy3p)$/i.exec(iconName);
      if (mAgent) return agentIconSvg(mAgent[1].toLowerCase(), 13, 'currentColor');
      return '<span class="muted">[' + esc(iconName) + ']</span>';
    });
    return { html: html || '<span class="muted">—</span>', cls, style };
  }

  function applyStaticChrome() {
    const t = T();
    if (!t.tabDetails) return;
    document.getElementById('tab-details').textContent = t.tabDetails;
    document.getElementById('tab-editor').textContent = t.tabEditor;
    document.getElementById('refresh-text').textContent = t.refresh;
    elRefreshBtn.title = t.refreshAllTitle || '';
    // 좁은 폭에서는 글자가 숨겨지므로 이름을 항상 남긴다.
    elRefreshBtn.setAttribute('aria-label', t.refreshAllTitle || t.refresh || '');
    document.getElementById('btn-revert').textContent = t.revert;
    document.getElementById('btn-apply').textContent = t.apply;
  }

  function syncDraftFromData(force) {
    if (!state.data) return;
    if (!force && state.dirty) return;
    const nextItems = (state.data.settings.items || []).map((it) => ({ text: it.text || '', color: it.color || '' }));
    const sameItems = nextItems.length === state.draftItems.length &&
      nextItems.every((it, i) => it.text === state.draftItems[i].text);
    state.draftItems = nextItems;
    state.draftSettings = {
      alignment: state.data.settings.alignment || 'left',
      priority: state.data.settings.priority ?? -100,
      highlight: state.data.settings.highlight || 'background',
      warnAt: state.data.settings.warnAt ?? 70,
      dangerAt: state.data.settings.dangerAt ?? 90,
      tooltip: state.data.settings.tooltip || 'bars',
      barMode: state.data.settings.barMode === 'left' ? 'left' : 'used',
      barColors: { ...(state.data.settings.barColors || { '5h': '#4f9cf9', weekly: '#d98e1f' }) },
      refreshSeconds: state.data.settings.refreshSeconds ?? 60,
      clickAction: state.data.settings.clickAction || 'refresh',
    };
    state.dirty = false;
    // 주기적인 상태 갱신으로 항목이 그대로면 "직접입력" 모드를 유지한다.
    if (force || !sameItems) state.rawModes = {};
    if (state.selectedItemIndex >= state.draftItems.length) {
      state.selectedItemIndex = Math.max(0, state.draftItems.length - 1);
    }
  }

  // 사용자가 초안을 바꿨다.
  function touchDraft() {
    state.dirty = true;
    state.draftRev++;
  }

  function markDirty() {
    touchDraft();
    updateFooter();
    renderPreviewOnly();
  }

  function updateFooter() {
    const t = T();
    const show = state.tab === 'editor';
    elFooter.classList.toggle('hidden', !show);
    if (!show) return;
    elDirtyLabel.textContent = state.dirty ? (t.unsavedChanges || 'Unsaved') : (t.noChanges || 'Synced');
    elDirtyLabel.style.color = state.dirty ? 'var(--warn)' : 'var(--muted)';
    document.getElementById('btn-revert').disabled = !state.dirty;
  }

  // Claude 훅 상태별 안내 + 버튼(예전 버전/파일 없음이면 "훅 업데이트").
  // pollOn: CLI 자동 조회가 켜져 있으면 훅이 없어도 수집되므로 훅 연결을 선택 사항으로 안내한다.
  function hookHintHtml(t, hookStatus, pollOn, settingsFile) {
    let msg = pollOn ? t.claudeNotConnectedPoll : t.claudeNotConnected;
    let btn = t.claudeSetupBtn;
    if (hookStatus === 'connected') msg = pollOn ? t.claudeConnectedPollHint : t.claudeConnectedHint;
    else if (hookStatus === 'other') msg = t.claudeOtherHook;
    else if (hookStatus === 'outdated') { msg = t.claudeOutdatedHook; btn = t.claudeReconnectBtn; }
    else if (hookStatus === 'missing') { msg = t.claudeMissingHook; btn = t.claudeReconnectBtn; }
    else if (hookStatus === 'invalid_json' || hookStatus === 'invalid_shape') msg = t.claudeInvalidSettings;
    msg = msg.replace('{file}', () => settingsFile || '~/.claude/settings.json');
    if (pollOn && ['other', 'outdated', 'missing', 'invalid_json', 'invalid_shape'].includes(hookStatus)) msg += ' ' + t.claudePollNote;
    const btnHtml = hookStatus !== 'connected'
      ? '<div><button class="btn btn-xs" data-action="setup-claude">' + esc(btn) + '</button></div>'
      : '';
    return '<div class="hint-box"><span>' + esc(msg) + '</span>' + btnHtml + '</div>';
  }

  // 상세 탭은 프로필 선택 상자와 나머지(#details-live)로 나뉜다.
  // keepSelect: 선택 상자를 쓰는 중이라 <select> 는 그대로 두고 나머지만 다시 그린다(목록이 닫히지 않게).
  //   선택 상자는 포커스가 떠난 뒤 따라잡는다(state.selectStale).
  function renderDetails(keepSelect) {
    const t = T();
    if (!state.data) {
      elDetails.innerHTML = '<div class="card"><span class="muted">' + esc(t.loading) + '</span></div>';
      return;
    }
    const { providers, summary, profiles, activeProfileId, activeProfileMatched, settings, claudeHook } = state.data;
    // 설정값이 아니라 호스트가 판단한 "지금 실제로 자동 조회 중"인지.
    const pollOn = Boolean(state.data.claudePollActive);
    // 0 도 올바른 기준값이다(상태바와 같게).
    const warnAt = finiteOr(settings.warnAt, 70);
    const dangerAt = finiteOr(settings.dangerAt, 90);
    const peak = summary.maxUsed;
    const peakColor = peak === null ? 'inherit' : peak >= dangerAt ? 'var(--danger)' : peak >= warnAt ? 'var(--warn)' : 'inherit';
    const isLeftMode = settings.barMode === 'left';

    const profileOptions = profiles.map((p) => {
      const selected = p.id === activeProfileId ? ' selected' : '';
      const suffix = p.builtin ? '' : (' (' + t.tagCustom + ')');
      return '<option value="' + esc(p.id) + '"' + selected + '>' + esc(p.name) + suffix + '</option>';
    }).join('');
    const customOption = !activeProfileId ? '<option value="" selected>' + esc(t.customDirect) + '</option>' : '';

    // 좁은 폭에서 잘리는 보조 글자는 툴팁(title)으로 볼 수 있게 한다.
    const kpiSub = (text) => '<span class="kpi-sub" title="' + esc(text) + '">' + esc(text) + '</span>';
    const kpiHtml =
      '<div class="kpi-grid">' +
        '<div class="kpi">' +
          '<span class="kpi-label">' + esc(t.maxUsed) + '</span>' +
          '<span class="kpi-value" style="color:' + peakColor + '">' +
            (summary.maxUsed !== null ? Math.round(summary.maxUsed) + '%' : '–') +
          '</span>' +
          kpiSub(summary.maxProviderLabel || t.noData) +
        '</div>' +
        '<div class="kpi">' +
          '<span class="kpi-label">' + esc(t.nextReset) + '</span>' +
          '<span class="kpi-value">' + esc(summary.nextResetRel || '–') + '</span>' +
          kpiSub(summary.nextResetProvider || t.waiting) +
        '</div>' +
        '<div class="kpi">' +
          '<span class="kpi-label">' + esc(t.statusBar) + '</span>' +
          '<span class="kpi-value">' + esc(fmtStr(t.slots, { n: summary.activeItemCount })) + '</span>' +
          kpiSub(settings.alignment === 'right' ? t.alignRight : t.alignLeft) +
        '</div>' +
      '</div>';

    const profileHeadHtml =
      '<span class="card-title"><span class="title-main"><span>' + esc(t.profileCardTitle) + '</span></span>' + (activeProfileId && !activeProfileMatched ? '<span class="badge badge-warn">' + esc(t.modifiedBadge) + '</span>' : '') + '</span>' +
      '<div class="item-actions">' +
        '<button class="mini-btn" data-action="toggle-bar-mode" title="' + esc(t.barModeTitle) + '">' + esc(isLeftMode ? t.barModeLeft : t.barModeUsed) + '</button>' +
        '<button class="mini-btn" data-action="goto-editor">' + esc(t.editJump) + '</button>' +
      '</div>';
    const profileCardHtml =
      '<div class="card">' +
        '<div class="card-head wrap" id="details-profile-head">' + profileHeadHtml + '</div>' +
        '<div class="quick-profile">' +
          '<select id="quick-profile-select" aria-label="' + esc(t.profileSelectAria) + '">' + customOption + profileOptions + '</select>' +
        '</div>' +
      '</div>';

    const providerCardsHtml = providers.map((p) => {
      const statusBadge = p.notInstalled && !p.windows.length
        ? '<span class="badge">' + esc(t.notInstalledBadge) + '</span>'
        : p.inStatusBar
          ? '<span class="badge badge-active">' + esc(t.shownBadge) + '</span>'
          : '<span class="badge">' + esc(t.hiddenBadge) + '</span>';
      // 훅 연결 상태(배지)와 데이터 수집 상태(아래 갱신 줄)는 서로 독립이다.
      const hookBadge = p.id === 'claude' && claudeHook
        ? (claudeHook.status === 'connected'
          ? '<span class="badge badge-ok">' + esc(t.claudeConnectedBadge) + '</span>'
          : '<span class="badge">' + esc(t.claudeHookOffBadge) + '</span>')
        : '';
      const metaBadge = p.plan
        ? '<span class="badge">' + esc(p.plan) + '</span>'
        : (p.group ? '<span class="badge">' + esc(p.group) + '</span>' : '');
      const refreshLabel = esc(fmtStr(t.refreshSourceAria, { name: p.sourceLabel }));
      const refreshBtn = '<button class="mini-btn" data-action="refresh-source" data-source="' + esc(p.source) + '" title="' + refreshLabel + '" aria-label="' + refreshLabel + '">↻</button>';

      let bodyHtml = '';
      if (p.error) {
        bodyHtml += '<div class="error-box">⚠ ' + esc(p.error) + '</div>';
      }
      if (p.windows.length) {
        bodyHtml += p.windows.map((w) => {
          const fillColor = w.level === 2 ? 'var(--danger)' : w.level === 1 ? 'var(--warn)' : w.color;
          const pctColor = w.level === 2 ? 'var(--danger)' : w.level === 1 ? 'var(--warn)' : 'inherit';
          const hasUsed = typeof w.used === 'number';
          const usedInt = hasUsed ? Math.round(w.used) : null;
          const leftInt = hasUsed ? Math.max(0, 100 - usedInt) : null;
          const barPct = !hasUsed ? 0 : isLeftMode ? Math.max(0, Math.min(100, 100 - w.used)) : Math.max(0, Math.min(100, w.used));
          const warnTick = isLeftMode ? 100 - warnAt : warnAt;
          const dangerTick = isLeftMode ? 100 - dangerAt : dangerAt;
          const pctHtml = !hasUsed
            ? '–'
            : isLeftMode
              ? esc(t.leftLabel) + ' ' + leftInt + '%<span class="win-left">' + esc(t.usedLabel) + ' ' + usedInt + '%</span>'
              : usedInt + '%<span class="win-left">' + esc(t.leftLabel) + ' ' + leftInt + '%</span>';
          const resetLeft = w.stale ? t.staleHint : w.resetsAt ? fmtStr(t.resetIn, { rel: w.resetRel }) : (w.used > 0 ? '' : t.unused);
          const resetRight = w.resetsAt ? esc(w.resetAt) : '';
          return '<div class="win-row">' +
            '<div class="win-top">' +
              '<span class="win-name">' + esc(w.label) + ' <span class="muted">(' + esc(w.name) + ')</span></span>' +
              '<span class="win-pct' + (hasUsed ? '' : ' stale') + '" style="color:' + (hasUsed ? pctColor : 'var(--muted)') + '">' + pctHtml + '</span>' +
            '</div>' +
            '<div class="bar-track">' +
              '<div class="bar-fill" style="width:' + barPct.toFixed(1) + '%;background:' + esc(fillColor) + '"></div>' +
              (warnTick > 0 && warnTick < 100 ? '<div class="bar-tick" style="left:' + warnTick + '%"></div>' : '') +
              (dangerTick > 0 && dangerTick < 100 ? '<div class="bar-tick" style="left:' + dangerTick + '%"></div>' : '') +
            '</div>' +
            '<div class="win-meta"><span>' + esc(resetLeft) + '</span><span>' + resetRight + '</span></div>' +
          '</div>';
        }).join('');
      } else if (p.id === 'claude') {
        if (p.notInstalled) bodyHtml += '<div class="hint-box"><span>' + esc(fmtStr(t.notInstalledHint, { cli: p.cliName || p.source })) + '</span></div>';
        // 자동 조회를 하지 않으면(CLI 없음 등) 훅 기준으로 안내한다.
        bodyHtml += hookHintHtml(t, claudeHook && claudeHook.status, pollOn, claudeHook && claudeHook.settingsFile);
      } else if (p.notInstalled) {
        bodyHtml += '<div class="hint-box"><span>' + esc(fmtStr(t.notInstalledHint, { cli: p.cliName || p.source })) + '</span></div>';
      } else {
        bodyHtml += '<div class="hint-box"><span>' + esc(t.noCachedHint) + '</span></div>';
      }

      if (p.dataOld) {
        // ↻ 로 조회할 수 없는 상태면 그 이유를 대신 알린다.
        const oldHint = p.notInstalled
          ? (p.windows.length ? fmtStr(t.notInstalledHint, { cli: p.cliName || p.source }) : '') // 창이 없으면 위에서 이미 안내했다
          : p.blocked ? t.claudeDataOldBlocked : t.claudeDataOld;
        if (oldHint) bodyHtml += '<div class="hint-box"><span>' + esc(oldHint) + '</span></div>';
      }

      const footerActions = [];
      if (p.id === 'claude' && claudeHook && claudeHook.status !== 'connected' && p.windows.length) {
        const st = claudeHook.status;
        if (st === 'outdated' || st === 'missing') {
          bodyHtml += hookHintHtml(t, st, pollOn, claudeHook.settingsFile);
        } else {
          footerActions.push('<button class="mini-btn" data-action="setup-claude">' + esc(t.claudeSetupBtn) + '</button>');
        }
      }
      if (!p.inStatusBar && (p.windows.length > 0 || !p.notInstalled)) {
        footerActions.push('<button class="mini-btn" data-action="quick-add-provider" data-provider="' + esc(p.id) + '">' + esc(t.addToBar) + '</button>');
      }

      const collectNote = p.id === 'claude' ? ' · ' + (pollOn ? t.claudePollOn : t.claudePollOff) : '';
      return '<div class="card">' +
        '<div class="card-head">' +
          '<span class="card-title"><span class="title-main" title="' + esc(p.label) + '">' + agentIconSvg(p.id, 15) + '<span>' + esc(p.label) + '</span></span>' + metaBadge + hookBadge + '</span>' +
          '<div class="item-actions">' + statusBadge + refreshBtn + '</div>' +
        '</div>' +
        bodyHtml +
        '<div class="card-head wrap">' +
          '<span class="muted">' + esc(t.updatedPrefix) + ' ' + esc(p.fetchedAgo) + esc(collectNote) + '</span>' +
          '<div class="item-actions">' + footerActions.join('') + '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    // 실시간 동심원 3중 링 히어로 (앱 아이콘과 동일한 시그니처 디자인)
    const statusBarWinByProv = {};
    for (const it of (settings.items || [])) {
      TOKEN_RE.lastIndex = 0;
      let m;
      while ((m = TOKEN_RE.exec(String(it.text || ''))) !== null) {
        if (!statusBarWinByProv[m[1]]) statusBarWinByProv[m[1]] = m[2];
      }
    }
    const heroDefs = [
      { id: 'claude', short: 'Claude', r: 44, sw: 8.5, color: '#f59e0b' },
      { id: 'codex', short: 'GPT', r: 32.5, sw: 8.5, color: '#10b981' },
      { id: 'gemini', short: 'Gemini', r: 21, sw: 8, color: '#a78bfa' },
    ];
    const heroItems = heroDefs.map((def) => {
      const prov = providers.find((x) => x.id === def.id);
      const preferredWin = statusBarWinByProv[def.id];
      const win = prov && prov.windows && (
        (preferredWin && prov.windows.find((w) => w.name === preferredWin)) ||
        prov.windows.find((w) => w.name === '5h') ||
        prov.windows[0]
      );
      const has = !!win && typeof win.used === 'number';
      const pct = !has ? 0 : (isLeftMode ? Math.max(0, Math.min(100, 100 - win.used)) : Math.max(0, Math.min(100, win.used)));
      const winTag = win ? (win.name === 'weekly' ? 'W' : win.name) : '';
      return { ...def, has, pct, winTag, resetRel: win && win.resetsAt ? win.resetRel : '', level: win ? win.level : 0 };
    });

    const heroSvgCircles = heroItems.map((h) => {
      const circ = 2 * Math.PI * h.r;
      const dash = (circ * h.pct) / 100;
      const strokeCol = h.level === 2 ? 'var(--danger)' : h.level === 1 ? 'var(--warn)' : h.color;
      return '<circle cx="56" cy="56" r="' + h.r + '" fill="none" stroke="rgba(128,128,128,0.22)" stroke-width="' + h.sw + '"/>' +
        (h.has && h.pct > 0
          ? '<circle cx="56" cy="56" r="' + h.r + '" fill="none" stroke="' + strokeCol + '" stroke-width="' + h.sw + '" stroke-dasharray="' + dash.toFixed(2) + ' ' + circ.toFixed(2) + '" stroke-linecap="' + (h.pct >= 99 ? 'butt' : 'round') + '" transform="rotate(-90 56 56)"/>'
          : '');
    }).join('');

    const heroCardHtml =
      '<div class="card">' +
        '<div class="hero-rings">' +
          '<svg class="hero-svg" width="112" height="112" viewBox="0 0 112 112">' +
            heroSvgCircles +
            '<path d="M56 49C56.5 53 59 55.5 63 56c-4 .5-6.5 3-7 7-.5-4-3-6.5-7-7 4-.5 6.5-3 7-7z" fill="var(--vscode-foreground)" fill-opacity="0.85"/>' +
          '</svg>' +
          '<div class="hero-legend">' +
            heroItems.map((h) => {
              const valColor = h.level === 2 ? 'var(--danger)' : h.level === 1 ? 'var(--warn)' : h.color;
              return '<div class="hero-row">' +
                '<span class="hero-name">' + agentIconSvg(h.id, 13, h.color) + '<span>' + esc(h.short) + '</span>' + (h.winTag ? '<span class="muted">(' + esc(h.winTag) + ')</span>' : '') + '</span>' +
                '<span class="hero-val">' +
                  '<span class="hero-pct" style="color:' + (h.has ? valColor : 'var(--muted)') + '">' + (h.has ? Math.round(h.pct) + '%' : '–') + '</span>' +
                  (h.resetRel ? '<span class="muted">' + esc(h.resetRel) + '</span>' : '') +
                '</span>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>' +
      '</div>';

    const liveHtml = heroCardHtml + kpiHtml + providerCardsHtml;
    const head = keepSelect ? document.getElementById('details-profile-head') : null;
    const live = keepSelect ? document.getElementById('details-live') : null;
    if (head && live) {
      head.innerHTML = profileHeadHtml;
      live.innerHTML = liveHtml;
      state.selectStale = true;
      return;
    }
    state.selectStale = false;
    elDetails.innerHTML = profileCardHtml + '<div id="details-live" class="details-live">' + liveHtml + '</div>';
  }

  function renderPreviewOnly() {
    const t = T();
    const shell = document.getElementById('live-preview-shell');
    if (!shell || !state.data || !state.draftSettings) return;
    shell.className = 'preview-shell' + (state.draftSettings.alignment === 'right' ? ' align-right' : '');
    if (!state.draftItems.length) {
      shell.innerHTML = '<span style="opacity:0.75">' + esc(t.previewEmpty) + '</span>';
      return;
    }
    shell.innerHTML = state.draftItems.map((spec, idx) => {
      const rendered = renderPreviewItemHtml(spec, state.data.rawProviders, state.data.now, state.draftSettings);
      const sel = idx === state.selectedItemIndex ? ' selected' : '';
      return '<button type="button" class="' + rendered.cls + sel + '" style="' + rendered.style + '" data-action="select-item" data-index="' + idx + '" aria-label="' + esc(fmtStr(t.slotLabel, { n: idx + 1 })) + '" aria-pressed="' + (idx === state.selectedItemIndex) + '">' + rendered.html + '</button>';
    }).join('');
  }

  function renderEditor() {
    const t = T();
    if (!state.data || !state.draftSettings) {
      elEditor.innerHTML = '<div class="card"><span class="muted">' + esc(t.loading) + '</span></div>';
      return;
    }
    const { profiles, activeProfileId, activeProfileMatched } = state.data;
    const activeProfile = profiles.find((p) => p.id === activeProfileId) || null;
    const isCustom = activeProfile && !activeProfile.builtin;

    const chipsHtml = profiles.map((p) => {
      const active = p.id === activeProfileId ? ' active' : '';
      const tag = p.builtin ? t.tagBuiltin : t.tagCustom;
      return '<button class="profile-chip' + active + '" data-action="switch-profile" data-id="' + esc(p.id) + '" title="' + esc(p.description || p.name) + '">' +
        '<span>' + esc(p.name) + '</span><span class="tag">' + esc(tag) + '</span>' +
      '</button>';
    }).join('');

    let profileFormHtml = '';
    if (state.profileFormMode === 'new' || state.profileFormMode === 'rename') {
      const label = state.profileFormMode === 'new' ? t.newProfilePlaceholder : t.renameProfilePlaceholder;
      const btnText = state.profileFormMode === 'new' ? t.saveBtn : t.renameBtn;
      profileFormHtml =
        '<div class="inline-form">' +
          '<input type="text" id="profile-name-input" placeholder="' + esc(label) + '" value="' + esc(state.profileNameInput) + '">' +
          '<button class="btn btn-xs" data-action="confirm-profile-form">' + esc(btnText) + '</button>' +
          '<button class="btn btn-secondary btn-xs" data-action="cancel-profile-form">' + esc(t.cancelBtn) + '</button>' +
        '</div>';
    } else if (state.profileFormMode === 'confirmDelete' && isCustom) {
      profileFormHtml =
        '<div class="inline-form">' +
          '<span class="muted" style="flex:1">' + esc(fmtStr(t.deleteConfirm, { name: activeProfile.name })) + '</span>' +
          '<button class="btn btn-danger btn-xs" data-action="confirm-delete-profile">' + esc(t.deleteProfile) + '</button>' +
          '<button class="btn btn-secondary btn-xs" data-action="cancel-profile-form">' + esc(t.cancelBtn) + '</button>' +
        '</div>';
    }

    const profileSectionHtml =
      '<div class="card">' +
        '<div class="card-head">' +
          '<span class="card-title"><span class="title-main"><span>' + esc(t.profileMgmtTitle) + '</span></span>' +
            (activeProfile ? '<span class="badge badge-active" title="' + esc(activeProfile.name) + '">' + esc(activeProfile.name) + '</span>' : '<span class="badge">' + esc(t.directConfig) + '</span>') +
            ((state.dirty || (activeProfile && !activeProfileMatched)) ? '<span class="badge badge-warn">' + esc(t.modifiedBadge) + '</span>' : '') +
          '</span>' +
        '</div>' +
        '<div class="profile-list">' + chipsHtml + '</div>' +
        '<div class="btn-row">' +
          (isCustom ? '<button class="btn btn-xs" data-action="overwrite-profile">' + esc(t.saveCurrentProfile) + '</button>' : '') +
          '<button class="btn btn-secondary btn-xs" data-action="open-new-profile">' + esc(t.saveAsNewProfile) + '</button>' +
          (isCustom ? '<button class="btn btn-secondary btn-xs" data-action="open-rename-profile">' + esc(t.renameProfile) + '</button>' : '') +
          (isCustom ? '<button class="btn btn-danger btn-xs" data-action="open-delete-profile">' + esc(t.deleteProfile) + '</button>' : '') +
        '</div>' +
        profileFormHtml +
      '</div>';

    const previewSectionHtml =
      '<div class="card">' +
        '<div class="card-head wrap">' +
          '<span class="card-title">' + esc(t.previewTitle) + '</span>' +
          '<span class="muted">' + esc(t.previewHint) + '</span>' +
        '</div>' +
        '<div id="live-preview-shell" class="preview-shell"></div>' +
      '</div>';

    const winOpts = t.winOptions || { '5h': '5h', weekly: 'weekly', daily: 'daily' };
    const tokenInserterHtml =
      '<div class="token-box">' +
        '<div class="card-head">' +
          '<span class="muted" id="token-box-label">' + esc(fmtStr(t.tokenBoxTitle, { n: state.selectedItemIndex + 1 })) + '</span>' +
        '</div>' +
        '<div class="token-selectors">' +
          '<select class="field-select" id="token-provider" aria-label="' + esc(t.tokenProviderAria) + '">' +
            ['claude', 'codex', 'gemini', 'agy3p'].map((id) =>
              '<option value="' + id + '"' + (state.tokenProvider === id ? ' selected' : '') + '>' +
              ({ claude: 'Claude (claude)', codex: 'GPT (codex)', gemini: 'Gemini (gemini)', agy3p: 'AGY 3P (agy3p)' }[id]) +
              '</option>'
            ).join('') +
          '</select>' +
          '<select class="field-select" id="token-window" aria-label="' + esc(t.tokenWindowAria) + '">' +
            ['5h', 'weekly', 'daily'].map((w) =>
              '<option value="' + w + '"' + (state.tokenWindow === w ? ' selected' : '') + '>' + esc(winOpts[w] || w) + '</option>'
            ).join('') +
          '</select>' +
        '</div>' +
        '<div class="chip-row">' +
          (t.tokenFields || []).map(([f, lbl]) =>
            '<button class="chip" data-action="insert-token" data-field="' + f + '">' + esc(lbl) + '</button>'
          ).join('') +
        '</div>' +
        '<div class="chip-row">' +
          (t.iconChips || []).map(([id, lbl]) =>
            '<button class="chip" data-action="insert-raw" data-raw="$(aiusage-' + id + ') ">' + agentIconSvg(id, 12) + ' ' + esc(lbl) + '</button>'
          ).join('') +
        '</div>' +
      '</div>';

    const itemsHtml = state.draftItems.map((item, idx) => {
      const sel = idx === state.selectedItemIndex ? ' selected' : '';
      const parsed = parseItemBuilder(item.text);
      const isRaw = !!state.rawModes[idx] || !parsed;
      const colorVal = /^#[0-9a-fA-F]{6}$/.test(item.color || '') ? item.color : '#4f9cf9';
      const swatchesHtml = SWATCHES.map((hex) =>
        '<button class="swatch" style="background:' + hex + '" data-action="set-swatch" data-index="' + idx + '" data-color="' + hex + '" title="' + hex + '" aria-label="' + esc(fmtStr(t.swatchAria, { hex })) + '"></button>'
      ).join('');
      const iconPreview = parsed ? agentIconSvg(parsed.provider, 13) : '';
      const modeToggleBtn =
        '<button class="mini-btn' + (isRaw ? ' active' : '') + '" data-action="toggle-item-mode" data-index="' + idx + '">' +
          esc(isRaw ? (parsed ? t.modeBuilder : t.modeRaw) : t.modeRaw) +
        '</button>';

      let bodyHtml = '';
      if (!isRaw && parsed) {
        bodyHtml =
          '<div class="builder-grid-2">' +
            '<div class="field"><label>' + esc(t.fieldProvider) + '</label>' +
              '<select class="field-select" data-b-idx="' + idx + '" data-b-field="provider">' +
                ['claude', 'codex', 'gemini', 'agy3p'].map((id) =>
                  '<option value="' + id + '"' + (parsed.provider === id ? ' selected' : '') + '>' +
                  ({ claude: 'Claude', codex: 'GPT (Codex)', gemini: 'Gemini', agy3p: 'AGY 3P' }[id]) +
                  '</option>'
                ).join('') +
              '</select>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.fieldWindow) + '</label>' +
              '<select class="field-select" data-b-idx="' + idx + '" data-b-field="window">' +
                ['5h', 'weekly', 'daily'].map((w) =>
                  '<option value="' + w + '"' + (parsed.window === w ? ' selected' : '') + '>' + esc(winOpts[w] || w) + '</option>'
                ).join('') +
              '</select>' +
            '</div>' +
          '</div>' +
          '<div class="builder-label-row">' +
            '<button class="toggle-pill' + (parsed.icon ? ' on' : '') + '" data-action="toggle-b-icon" data-index="' + idx + '">' +
              agentIconSvg(parsed.provider, 12, parsed.icon ? undefined : 'currentColor') + ' ' + esc(t.fieldIcon) +
            '</button>' +
            '<div class="field"><label>' + esc(t.fieldLabel) + '</label>' +
              '<input type="text" data-b-idx="' + idx + '" data-b-field="label" value="' + esc(parsed.label) + '" placeholder="' + esc(t.fieldLabelPlaceholder) + '">' +
            '</div>' +
          '</div>' +
          '<div class="builder-grid-3">' +
            '<div class="field"><label>' + esc(t.fieldBar) + '</label>' +
              '<select class="field-select" data-b-idx="' + idx + '" data-b-field="bar">' +
                '<option value="leftPill"' + (parsed.bar === 'leftPill' ? ' selected' : '') + '>' + esc(t.optBarLeftPill) + '</option>' +
                '<option value="pill"' + (parsed.bar === 'pill' ? ' selected' : '') + '>' + esc(t.optBarUsedPill) + '</option>' +
                '<option value="leftRing"' + (parsed.bar === 'leftRing' ? ' selected' : '') + '>' + esc(t.optBarLeftRing) + '</option>' +
                '<option value="ring"' + (parsed.bar === 'ring' ? ' selected' : '') + '>' + esc(t.optBarUsedRing) + '</option>' +
                '<option value="leftBar"' + (parsed.bar === 'leftBar' ? ' selected' : '') + '>' + esc(t.optBarLeftText) + '</option>' +
                '<option value="bar"' + (parsed.bar === 'bar' ? ' selected' : '') + '>' + esc(t.optBarUsedText) + '</option>' +
                '<option value="none"' + (parsed.bar === 'none' ? ' selected' : '') + '>' + esc(t.optNone) + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.fieldPct) + '</label>' +
              '<select class="field-select" data-b-idx="' + idx + '" data-b-field="pct">' +
                '<option value="left"' + (parsed.pct === 'left' ? ' selected' : '') + '>' + esc(t.optPctLeft) + '</option>' +
                '<option value="used"' + (parsed.pct === 'used' ? ' selected' : '') + '>' + esc(t.optPctUsed) + '</option>' +
                '<option value="none"' + (parsed.pct === 'none' ? ' selected' : '') + '>' + esc(t.optNone) + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.fieldReset) + '</label>' +
              '<select class="field-select" data-b-idx="' + idx + '" data-b-field="reset">' +
                '<option value="resetAt"' + (parsed.reset === 'resetAt' ? ' selected' : '') + '>' + esc(t.optResetAt) + '</option>' +
                '<option value="reset"' + (parsed.reset === 'reset' ? ' selected' : '') + '>' + esc(t.optResetRel) + '</option>' +
                '<option value="none"' + (parsed.reset === 'none' ? ' selected' : '') + '>' + esc(t.optNone) + '</option>' +
              '</select>' +
            '</div>' +
          '</div>';
      } else {
        bodyHtml =
          '<textarea class="raw-textarea" rows="2" data-item-text="' + idx + '" aria-label="' + esc(fmtStr(t.slotLabel, { n: idx + 1 })) + '" placeholder="' + esc(t.placeholderItem) + '">' + esc(item.text) + '</textarea>';
      }

      return '<div class="item-card' + sel + '" data-item-card="' + idx + '">' +
        '<div class="item-head">' +
          '<span class="card-title"><span class="title-main">' + iconPreview + '<span>' + esc(fmtStr(t.slotLabel, { n: idx + 1 })) + '</span></span></span>' +
          '<div class="item-actions">' +
            modeToggleBtn +
            '<button class="mini-btn" data-action="move-up" data-index="' + idx + '"' + (idx === 0 ? ' disabled' : '') + ' title="' + esc(t.moveUpAria) + '" aria-label="' + esc(t.moveUpAria) + '">↑</button>' +
            '<button class="mini-btn" data-action="move-down" data-index="' + idx + '"' + (idx === state.draftItems.length - 1 ? ' disabled' : '') + ' title="' + esc(t.moveDownAria) + '" aria-label="' + esc(t.moveDownAria) + '">↓</button>' +
            '<button class="mini-btn" data-action="dup-item" data-index="' + idx + '">' + esc(t.dupBtn) + '</button>' +
            '<button class="mini-btn del" data-action="del-item" data-index="' + idx + '" title="' + esc(t.deleteItemAria) + '" aria-label="' + esc(t.deleteItemAria) + '">✕</button>' +
          '</div>' +
        '</div>' +
        bodyHtml +
        '<div class="color-row">' +
          '<input type="color" data-item-picker="' + idx + '" value="' + esc(colorVal) + '" aria-label="' + esc(t.itemColorAria) + '">' +
          '<input type="text" class="color-hex" data-item-color="' + idx + '" value="' + esc(item.color || '') + '" placeholder="' + esc(t.colorDefault) + '" aria-label="' + esc(t.itemColorAria) + '">' +
          swatchesHtml +
          (item.color ? '<button class="mini-btn color-reset" data-action="clear-color" data-index="' + idx + '">' + esc(t.resetColor) + '</button>' : '') +
        '</div>' +
      '</div>';
    }).join('');

    const anyRaw = state.draftItems.some((it, i) => !!state.rawModes[i] || !parseItemBuilder(it.text));
    const tokenSectionHtml = anyRaw
      ? tokenInserterHtml
      : '<details data-details-id="tokens"' + (state.detailsOpen.tokens ? ' open' : '') + '><summary><span class="muted">' + esc(fmtStr(t.tokenBoxTitle, { n: state.selectedItemIndex + 1 })) + '</span><span class="muted">▾</span></summary><div style="margin-top:6px">' + tokenInserterHtml + '</div></details>';

    const itemsSectionHtml =
      '<div class="card">' +
        '<div class="card-head wrap">' +
          '<span class="card-title">' + esc(fmtStr(t.itemsTitle, { n: state.draftItems.length })) + '</span>' +
          '<div class="item-actions">' +
            '<button class="mini-btn" data-action="invert-bars" title="' + esc(t.invertBarsTitle) + '">' + esc(t.invertBars) + '</button>' +
            '<button class="btn btn-xs" data-action="add-item" data-preset="codex5hLeft">' + esc(t.addItem) + '</button>' +
          '</div>' +
        '</div>' +
        (itemsHtml || '<div class="hint-box"><span>' + esc(t.itemsEmpty) + '</span></div>') +
        '<div class="chip-row">' +
          '<button class="chip" data-action="add-item" data-preset="claudeWLeft">+ Claude(W)</button>' +
          '<button class="chip" data-action="add-item" data-preset="codex5hLeft">+ GPT(5h)</button>' +
          '<button class="chip" data-action="add-item" data-preset="gemini5hLeft">+ Gemini(5h)</button>' +
          '<button class="chip" data-action="add-item" data-preset="agy3p5h">+ 3P(5h)</button>' +
          '<button class="chip" data-action="add-item" data-preset="empty">' + esc(t.addRawItem) + '</button>' +
        '</div>' +
        tokenSectionHtml +
      '</div>';

    const s = state.draftSettings;
    const settingsSectionHtml =
      '<div class="card">' +
        '<details data-details-id="settings"' + (state.detailsOpen.settings ? ' open' : '') + '>' +
          '<summary><span>' + esc(t.settingsTitle) + '</span><span class="muted">▾</span></summary>' +
          '<div class="settings-grid" style="margin-top:8px">' +
            '<div class="field"><label>' + esc(t.settingAlignment) + '</label>' +
              '<select class="field-select" data-setting="alignment">' +
                '<option value="left"' + (s.alignment === 'left' ? ' selected' : '') + '>' + esc(t.optLeft) + '</option>' +
                '<option value="right"' + (s.alignment === 'right' ? ' selected' : '') + '>' + esc(t.optRight) + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingPriority) + '</label>' +
              '<input type="number" data-setting="priority" value="' + esc(s.priority) + '">' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingHighlight) + '</label>' +
              '<select class="field-select" data-setting="highlight">' +
                '<option value="background"' + (s.highlight === 'background' ? ' selected' : '') + '>' + esc(t.optBg) + '</option>' +
                '<option value="text"' + (s.highlight === 'text' ? ' selected' : '') + '>' + esc(t.optText) + '</option>' +
                '<option value="off"' + (s.highlight === 'off' ? ' selected' : '') + '>' + esc(t.optOff) + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingTooltip) + '</label>' +
              '<select class="field-select" data-setting="tooltip">' +
                '<option value="bars"' + (s.tooltip === 'bars' ? ' selected' : '') + '>' + esc(t.optBars) + '</option>' +
                '<option value="rings"' + (s.tooltip === 'rings' ? ' selected' : '') + '>' + esc(t.optRings) + '</option>' +
                '<option value="table"' + (s.tooltip === 'table' ? ' selected' : '') + '>' + esc(t.optTable) + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="field field-full"><label>' + esc(t.settingBarMode) + '</label>' +
              '<select class="field-select" data-setting="barMode">' +
                '<option value="used"' + (s.barMode !== 'left' ? ' selected' : '') + '>' + esc(t.optBarUsed) + '</option>' +
                '<option value="left"' + (s.barMode === 'left' ? ' selected' : '') + '>' + esc(t.optBarLeft) + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingWarnAt) + '</label>' +
              '<input type="number" min="0" max="100" data-setting="warnAt" value="' + esc(s.warnAt) + '">' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingDangerAt) + '</label>' +
              '<input type="number" min="0" max="100" data-setting="dangerAt" value="' + esc(s.dangerAt) + '">' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingRefresh) + '</label>' +
              '<input type="number" min="15" max="3600" data-setting="refreshSeconds" value="' + esc(s.refreshSeconds) + '">' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingClick) + '</label>' +
              '<select class="field-select" data-setting="clickAction">' +
                '<option value="refresh"' + (s.clickAction === 'refresh' ? ' selected' : '') + '>' + esc(t.optClickRefresh) + '</option>' +
                '<option value="openPanel"' + (s.clickAction === 'openPanel' ? ' selected' : '') + '>' + esc(t.optClickPanel) + '</option>' +
                '<option value="switchProfile"' + (s.clickAction === 'switchProfile' ? ' selected' : '') + '>' + esc(t.optClickProfile) + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingColor5h) + '</label>' +
              '<div class="color-row"><input type="color" data-barcolor="5h" value="' + esc(s.barColors['5h'] || '#4f9cf9') + '"><span class="muted">' + esc(s.barColors['5h'] || '#4f9cf9') + '</span></div>' +
            '</div>' +
            '<div class="field"><label>' + esc(t.settingColorWeekly) + '</label>' +
              '<div class="color-row"><input type="color" data-barcolor="weekly" value="' + esc(s.barColors.weekly || '#d98e1f') + '"><span class="muted">' + esc(s.barColors.weekly || '#d98e1f') + '</span></div>' +
            '</div>' +
          '</div>' +
        '</details>' +
      '</div>';

    elEditor.innerHTML = profileSectionHtml + previewSectionHtml + itemsSectionHtml + settingsSectionHtml;
    renderPreviewOnly();
    updateFooter();
  }

  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
      btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
    });
    elDetails.classList.toggle('hidden', tab !== 'details');
    elEditor.classList.toggle('hidden', tab !== 'editor');
    if (tab === 'details') renderDetails();
    else renderEditor();
    updateFooter();
  }

  function addPresetItem(preset) {
    const map = {
      empty: { text: '', color: '#4f9cf9' },
      claudeWLeft: { text: '$(aiusage-claude) Claude {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})', color: '#d98e1f' },
      codex5hLeft: { text: '$(aiusage-codex) GPT {codex.5h.leftPill} {codex.5h.left}%({codex.5h.resetAt})', color: '#10b981' },
      gemini5hLeft: { text: '$(aiusage-gemini) Gemini {gemini.5h.leftPill} {gemini.5h.left}%({gemini.5h.resetAt})', color: '#a78bfa' },
      agy3p5h: { text: '$(aiusage-agy3p) 3P {agy3p.5h.leftPill} {agy3p.5h.left}%({agy3p.5h.resetAt})', color: '#38bdf8' },
    };
    state.draftItems.push({ ...(map[preset] || map.empty) });
    state.selectedItemIndex = state.draftItems.length - 1;
    if (preset === 'empty') state.rawModes[state.selectedItemIndex] = true;
    touchDraft();
    renderEditor();
    const inp = elEditor.querySelector('[data-item-text="' + state.selectedItemIndex + '"]') ||
      elEditor.querySelector('[data-b-idx="' + state.selectedItemIndex + '"][data-b-field="label"]');
    if (inp) inp.focus();
  }

  function updateBuilderField(idx, field, val) {
    const cur = parseItemBuilder(state.draftItems[idx].text) || {
      provider: 'claude',
      window: '5h',
      icon: true,
      label: '',
      bar: 'leftPill',
      pct: 'left',
      reset: 'resetAt',
    };
    if (field === 'provider') {
      const oldDef = DEFAULT_LABELS[cur.provider];
      if (cur.label === oldDef) cur.label = DEFAULT_LABELS[val] || '';
      if (!state.draftItems[idx].color || state.draftItems[idx].color === AGENT_BRAND_COLOR[cur.provider]) {
        state.draftItems[idx].color = AGENT_BRAND_COLOR[val] || state.draftItems[idx].color;
      }
    }
    cur[field] = val;
    state.draftItems[idx].text = buildItemText(cur);
    state.selectedItemIndex = idx;
    touchDraft();
    if (field === 'label') {
      updateFooter();
      renderPreviewOnly();
    } else {
      renderEditor();
    }
  }

  function insertTextAtSelected(snippet) {
    if (!state.draftItems.length) {
      state.draftItems.push({ text: '', color: '#4f9cf9' });
      state.selectedItemIndex = 0;
      renderEditor();
    }
    const idx = Math.max(0, Math.min(state.draftItems.length - 1, state.selectedItemIndex));
    const inp = elEditor.querySelector('[data-item-text="' + idx + '"]');
    const cur = state.draftItems[idx].text || '';
    if (inp && typeof inp.selectionStart === 'number') {
      const start = inp.selectionStart;
      const end = inp.selectionEnd;
      const next = cur.slice(0, start) + snippet + cur.slice(end);
      state.draftItems[idx].text = next;
      inp.value = next;
      inp.focus();
      inp.setSelectionRange(start + snippet.length, start + snippet.length);
    } else {
      state.draftItems[idx].text = cur ? cur + ' ' + snippet : snippet;
      if (inp) inp.value = state.draftItems[idx].text;
    }
    markDirty();
  }

  function insertTokenAtSelected(field) {
    insertTextAtSelected('{' + state.tokenProvider + '.' + state.tokenWindow + '.' + field + '}');
  }

  document.querySelector('.tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (btn) setTab(btn.dataset.tab);
  });

  elRefreshBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'refreshAll' });
  });

  document.getElementById('btn-revert').addEventListener('click', () => {
    syncDraftFromData(true);
    renderEditor();
    showToast(T().toastReverted);
  });

  document.getElementById('btn-apply').addEventListener('click', () => {
    const applyBtn = document.getElementById('btn-apply');
    applyBtn.disabled = true;
    request({
      type: 'applyConfig',
      items: state.draftItems,
      settings: state.draftSettings,
    }, {
      success: T().toastApplied,
      onDone: savedHandler(() => {
        applyBtn.disabled = false;
      }),
    });
  });

  elDetails.addEventListener('change', (e) => {
    if (e.target.id === 'quick-profile-select' && e.target.value) {
      requestProfileSwitch(e.target.value, () => renderDetails());
    }
  });

  elDetails.addEventListener('focusout', (e) => {
    // 포커스가 옮겨 간 뒤에 그려야 새로 누른 버튼의 클릭을 잃지 않는다.
    if (e.target.id !== 'quick-profile-select' || !state.selectStale) return;
    setTimeout(() => {
      if (state.tab !== 'details' || !state.selectStale || document.activeElement === e.target) return;
      const f = captureFocus();
      renderDetails();
      restoreFocus(f);
    }, 300);
  });

  elDetails.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'goto-editor') setTab('editor');
    else if (action === 'toggle-bar-mode') {
      const next = state.data && state.data.settings.barMode === 'left' ? 'used' : 'left';
      // 저장하지 않은 초안에도 바로 반영해, 나중에 초안을 적용할 때 막대 기준이 되돌아가지 않게 한다.
      const prevMode = state.draftSettings && state.draftSettings.barMode;
      if (state.draftSettings) state.draftSettings.barMode = next;
      request({ type: 'setBarMode', barMode: next }, {
        success: next === 'left' ? T().toastModeLeft : T().toastModeUsed,
        onDone: (ok) => {
          if (!ok && state.draftSettings && state.draftSettings.barMode === next) state.draftSettings.barMode = prevMode;
        },
      });
    } else if (action === 'setup-claude') {
      // 결과(성공/실패)는 확장 호스트가 알림으로 알려 준다.
      btn.disabled = true;
      request({ type: 'setupClaude' }, { onDone: () => { btn.disabled = false; } });
    } else if (action === 'refresh-source') {
      request({ type: 'refreshSource', source: btn.dataset.source });
    } else if (action === 'quick-add-provider') {
      request({ type: 'quickAddProvider', providerId: btn.dataset.provider }, {
        success: T().toastAdded,
        onDone: (ok, msg) => { if (ok) addToDraft(msg.added); },
      });
    }
  });

  elEditor.addEventListener('click', (e) => {
    const t = T();
    const card = e.target.closest('[data-item-card]');
    if (card && !e.target.closest('[data-action]')) {
      const idx = Number(card.dataset.itemCard);
      if (idx !== state.selectedItemIndex) {
        state.selectedItemIndex = idx;
        elEditor.querySelectorAll('[data-item-card]').forEach((c) => {
          c.classList.toggle('selected', Number(c.dataset.itemCard) === idx);
        });
        const lbl = document.getElementById('token-box-label');
        if (lbl) lbl.textContent = fmtStr(t.tokenBoxTitle, { n: idx + 1 });
        renderPreviewOnly();
      }
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const idx = Number(btn.dataset.index);

    if (action === 'select-item') {
      state.selectedItemIndex = idx;
      renderEditor();
      const cardEl = elEditor.querySelector('[data-item-card="' + idx + '"]');
      if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (action === 'toggle-item-mode') {
      const parsed = parseItemBuilder(state.draftItems[idx].text);
      if (state.rawModes[idx]) {
        if (parsed) delete state.rawModes[idx];
      } else {
        state.rawModes[idx] = true;
      }
      state.selectedItemIndex = idx;
      renderEditor();
    } else if (action === 'toggle-b-icon') {
      const parsed = parseItemBuilder(state.draftItems[idx].text);
      if (parsed) updateBuilderField(idx, 'icon', !parsed.icon);
    } else if (action === 'switch-profile') {
      requestProfileSwitch(btn.dataset.id);
    } else if (action === 'overwrite-profile') {
      const active = (state.data.profiles || []).find((p) => p.id === state.data.activeProfileId);
      if (!active || active.builtin) return;
      request({
        type: 'saveProfile',
        profileId: active.id,
        name: active.name,
        items: state.draftItems,
        settings: state.draftSettings,
      }, { success: fmtStr(t.toastSaved, { name: active.name }), onDone: savedHandler() });
    } else if (action === 'open-new-profile') {
      state.profileFormMode = 'new';
      state.profileNameInput = '';
      renderEditor();
      const inp = document.getElementById('profile-name-input');
      if (inp) inp.focus();
    } else if (action === 'open-rename-profile') {
      const active = (state.data.profiles || []).find((p) => p.id === state.data.activeProfileId);
      if (!active || active.builtin) return;
      state.profileFormMode = 'rename';
      state.profileNameInput = active.name;
      renderEditor();
      const inp = document.getElementById('profile-name-input');
      if (inp) { inp.focus(); inp.select(); }
    } else if (action === 'open-delete-profile') {
      state.profileFormMode = 'confirmDelete';
      renderEditor();
    } else if (action === 'cancel-profile-form') {
      state.profileFormMode = null;
      renderEditor();
    } else if (action === 'confirm-profile-form') {
      const inp = document.getElementById('profile-name-input');
      const name = inp ? inp.value.trim() : '';
      if (!name) { showToast(t.toastEnterName); return; }
      if (state.profileFormMode === 'new') {
        state.profileFormMode = null;
        request({
          type: 'saveProfile',
          profileId: '',
          name,
          items: state.draftItems,
          settings: state.draftSettings,
        }, { success: fmtStr(t.toastSaved, { name }), onDone: savedHandler() });
        renderEditor();
      } else if (state.profileFormMode === 'rename') {
        state.profileFormMode = null;
        request({
          type: 'renameProfile',
          profileId: state.data.activeProfileId,
          name,
        }, { success: t.toastRenamed });
        renderEditor();
      }
    } else if (action === 'confirm-delete-profile') {
      const id = state.data.activeProfileId;
      state.profileFormMode = null;
      request({ type: 'deleteProfile', profileId: id }, { success: t.toastDeleted });
      renderEditor();
    } else if (action === 'add-item') {
      addPresetItem(btn.dataset.preset);
    } else if (action === 'invert-bars') {
      const swapMap = { pill: 'leftPill', leftPill: 'pill', ring: 'leftRing', leftRing: 'ring', bar: 'leftBar', leftBar: 'bar', used: 'left', left: 'used' };
      state.draftItems = state.draftItems.map((it) => ({
        ...it,
        text: String(it.text || '').replace(TOKEN_RE, (full, p, w, f) =>
          swapMap[f] ? '{' + p + '.' + w + '.' + swapMap[f] + '}' : full
        ),
      }));
      if (state.draftSettings) {
        state.draftSettings.barMode = state.draftSettings.barMode === 'left' ? 'used' : 'left';
      }
      touchDraft();
      renderEditor();
      showToast(t.toastInverted);
    } else if (action === 'insert-token') {
      const wasBuilder = !state.rawModes[state.selectedItemIndex];
      state.rawModes[state.selectedItemIndex] = true;
      insertTokenAtSelected(btn.dataset.field);
      if (wasBuilder) renderEditor();
    } else if (action === 'insert-raw') {
      const wasBuilder = !state.rawModes[state.selectedItemIndex];
      state.rawModes[state.selectedItemIndex] = true;
      insertTextAtSelected(btn.dataset.raw || '');
      if (wasBuilder) renderEditor();
    } else if (action === 'move-up' && idx > 0) {
      const tmp = state.draftItems[idx - 1];
      state.draftItems[idx - 1] = state.draftItems[idx];
      state.draftItems[idx] = tmp;
      const rm = state.rawModes[idx - 1];
      state.rawModes[idx - 1] = state.rawModes[idx];
      state.rawModes[idx] = rm;
      state.selectedItemIndex = idx - 1;
      touchDraft();
      renderEditor();
    } else if (action === 'move-down' && idx < state.draftItems.length - 1) {
      const tmp = state.draftItems[idx + 1];
      state.draftItems[idx + 1] = state.draftItems[idx];
      state.draftItems[idx] = tmp;
      const rm = state.rawModes[idx + 1];
      state.rawModes[idx + 1] = state.rawModes[idx];
      state.rawModes[idx] = rm;
      state.selectedItemIndex = idx + 1;
      touchDraft();
      renderEditor();
    } else if (action === 'dup-item') {
      state.draftItems.splice(idx + 1, 0, { ...state.draftItems[idx] });
      state.rawModes = {};
      state.selectedItemIndex = idx + 1;
      touchDraft();
      renderEditor();
    } else if (action === 'del-item') {
      state.draftItems.splice(idx, 1);
      state.rawModes = {};
      state.selectedItemIndex = Math.max(0, Math.min(state.selectedItemIndex, state.draftItems.length - 1));
      touchDraft();
      renderEditor();
    } else if (action === 'set-swatch') {
      state.draftItems[idx].color = btn.dataset.color;
      touchDraft();
      renderEditor();
    } else if (action === 'clear-color') {
      state.draftItems[idx].color = '';
      touchDraft();
      renderEditor();
    }
  });

  elEditor.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.bField !== undefined) {
      const idx = Number(t.dataset.bIdx);
      if (t.dataset.bField === 'label') updateBuilderField(idx, 'label', t.value);
    } else if (t.dataset.itemText !== undefined) {
      const idx = Number(t.dataset.itemText);
      state.draftItems[idx].text = t.value;
      state.selectedItemIndex = idx;
      markDirty();
    } else if (t.dataset.itemColor !== undefined) {
      const idx = Number(t.dataset.itemColor);
      state.draftItems[idx].color = t.value.trim();
      const picker = elEditor.querySelector('[data-item-picker="' + idx + '"]');
      if (picker && /^#[0-9a-fA-F]{6}$/.test(t.value.trim())) picker.value = t.value.trim();
      markDirty();
    } else if (t.dataset.itemPicker !== undefined) {
      const idx = Number(t.dataset.itemPicker);
      state.draftItems[idx].color = t.value;
      const hex = elEditor.querySelector('[data-item-color="' + idx + '"]');
      if (hex) hex.value = t.value;
      markDirty();
    } else if (t.dataset.setting !== undefined) {
      const key = t.dataset.setting;
      if (NUMBER_SETTINGS.includes(key)) {
        // 지우는 중이거나 "-" 만 친 상태를 0 으로 저장하지 않는다. 이전 값을 그대로 둔다.
        if (String(t.value ?? '').trim() === '' || !Number.isFinite(Number(t.value))) return;
        state.draftSettings[key] = Number(t.value);
      } else {
        state.draftSettings[key] = t.value;
      }
      markDirty();
    } else if (t.dataset.barcolor !== undefined) {
      state.draftSettings.barColors[t.dataset.barcolor] = t.value;
      if (t.nextElementSibling) t.nextElementSibling.textContent = t.value;
      markDirty();
    } else if (t.id === 'profile-name-input') {
      state.profileNameInput = t.value;
    }
  });

  // 숫자 칸에 들어올 때의 유효값. 입력 중간값(70 → 7 → 빈 칸)이 남지 않게 한다.
  let numberFocus = null;
  elEditor.addEventListener('focusin', (e) => {
    const key = e.target.dataset && e.target.dataset.setting;
    numberFocus = NUMBER_SETTINGS.includes(key) ? { key, value: state.draftSettings[key] } : null;
  });

  elEditor.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.bField !== undefined && t.dataset.bField !== 'label') {
      updateBuilderField(Number(t.dataset.bIdx), t.dataset.bField, t.value);
    } else if (t.id === 'token-provider') state.tokenProvider = t.value;
    else if (t.id === 'token-window') state.tokenWindow = t.value;
    else if (NUMBER_SETTINGS.includes(t.dataset.setting) && String(t.value ?? '').trim() === '') {
      const key = t.dataset.setting;
      // 비운 채 떠나면 들어올 때의 값으로 되돌린다.
      if (numberFocus && numberFocus.key === key && state.draftSettings[key] !== numberFocus.value) {
        state.draftSettings[key] = numberFocus.value;
        markDirty();
      }
      t.value = state.draftSettings[key];
    }
  });

  // <details> 열림 상태를 기억해 다시 그려도 유지한다(toggle 은 버블링되지 않아 capture 로 듣는다).
  elEditor.addEventListener('toggle', (e) => {
    const d = e.target;
    if (d && d.dataset && d.dataset.detailsId) state.detailsOpen[d.dataset.detailsId] = d.open;
  }, true);

  elEditor.addEventListener('keydown', (e) => {
    if (e.target.id === 'profile-name-input' && e.key === 'Enter') {
      const btn = elEditor.querySelector('[data-action="confirm-profile-form"]');
      if (btn) btn.click();
    }
  });

  const FOCUS_ATTRS = ['data-item-text', 'data-b-idx', 'data-b-field', 'data-item-color', 'data-item-picker', 'data-setting', 'data-barcolor', 'data-action', 'data-index', 'data-id', 'data-preset', 'data-field', 'data-source', 'data-provider'];

  // 다시 그리기 전에 포커스된 요소를 찾을 수 있는 선택자와 커서 위치를 기억한다.
  function captureFocus() {
    const el = document.activeElement;
    if (!el || el === document.body || !(elEditor.contains(el) || elDetails.contains(el))) return null;
    let sel = el.id ? '#' + CSS.escape(el.id) : '';
    for (const a of FOCUS_ATTRS) {
      if (el.hasAttribute(a)) sel += '[' + a + '="' + CSS.escape(el.getAttribute(a)) + '"]';
    }
    if (!sel) return null;
    let start = null;
    let end = null;
    try {
      start = el.selectionStart;
      end = el.selectionEnd;
    } catch (err) {
      // 선택 범위가 없는 입력 종류
    }
    return { sel, start, end };
  }

  function restoreFocus(f) {
    if (!f) return;
    const el = document.querySelector(f.sel);
    if (!el || typeof el.focus !== 'function') return;
    el.focus();
    if (typeof f.start === 'number' && typeof el.setSelectionRange === 'function') {
      try {
        el.setSelectionRange(f.start, f.end);
      } catch (err) {
        // 무시
      }
    }
  }

  const isEditable = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'ack') {
      handleAck(msg);
      return;
    }
    if (msg.type !== 'state') return;
    state.data = msg.payload;
    applyStaticChrome();
    elRefreshBtn.disabled = !!state.data.refreshing;
    elRefreshIcon.className = state.data.refreshing ? 'spin' : '';
    syncDraftFromData(false);
    const focused = document.activeElement;
    if (state.tab === 'details') {
      // 프로필 선택 상자를 쓰는 중이면 그 상자만 두고 나머지는 갱신한다.
      if (isEditable(focused) && elDetails.contains(focused)) {
        renderDetails(true);
      } else {
        const f = captureFocus();
        renderDetails();
        restoreFocus(f);
      }
    } else if (state.dirty || (isEditable(focused) && elEditor.contains(focused))) {
      // 편집 중이거나 입력란에 포커스가 있으면 미리보기만 바꾼다.
      renderPreviewOnly();
    } else {
      const f = captureFocus();
      renderEditor();
      restoreFocus(f);
    }
    updateFooter();
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
}

// 메시지 처리 결과를 { ok, error?, cancelled? } 로 맞춘다.
function normalizeResult(result) {
  if (result === undefined || result === null || result === true) return { ok: true };
  if (result === false) return { ok: false, error: 'failed' };
  if (typeof result === 'object') {
    const out = { ok: Boolean(result.ok) };
    if (result.error) out.error = String(result.error);
    if (result.cancelled) out.cancelled = true;
    if (Array.isArray(result.added)) out.added = result.added;
    return out;
  }
  return { ok: true };
}

class UsagePanelProvider {
  constructor(handlers) {
    this._handlers = handlers;
    this._view = null;
  }

  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    const nonce = getNonce();
    const i18nInfo = typeof this._handlers.getI18n === 'function' ? this._handlers.getI18n() : null;
    webviewView.webview.html = buildPanelHtml(webviewView.webview, nonce, i18nInfo);

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg.type !== 'string') return;
      let result;
      try {
        result = await this._handlers.onMessage(msg);
      } catch (e) {
        // 개별 메시지 실패가 뷰를 깨뜨리지 않도록 하고, 실제 오류를 웹뷰에 돌려준다.
        result = { ok: false, error: String((e && e.message) || e) };
      }
      if (msg.requestId !== undefined) this._post({ type: 'ack', requestId: msg.requestId, ...normalizeResult(result) });
    });

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) this.postState();
    });

    webviewView.onDidDispose(() => {
      if (this._view === webviewView) this._view = null;
    });

    this.postState();
  }

  _post(msg) {
    if (!this._view) return;
    try {
      const r = this._view.webview.postMessage(msg);
      if (r && typeof r.then === 'function') r.then(undefined, () => {});
    } catch {
      // 뷰가 닫히는 중
    }
  }

  // 보이지 않는 뷰에는 보내지 않는다(다시 보이면 onDidChangeVisibility 에서 보낸다).
  postState(force) {
    if (!this._view || (!force && !this._view.visible)) return;
    this._post({ type: 'state', payload: this._handlers.getState() });
  }

  get visible() {
    return !!(this._view && this._view.visible);
  }
}

module.exports = { VIEW_ID, UsagePanelProvider, buildPanelHtml, normalizeResult };
