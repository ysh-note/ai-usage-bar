'use strict';
const fs = require('fs');
const vscode = require('vscode');
const providersLib = require('./lib/providers');
const { SOURCES, sourceOf, loadAll, cacheDir } = providersLib;
const { render, tokensIn, hasValue, fmtRel, fmtAgo, fmtAt } = require('./lib/format');
const { usageSvg, usageRingsSvg } = require('./lib/svg');
const {
  normalizeItems,
  serializeItems,
  slugifyProfileId,
  listProfiles,
  resolveActiveProfile,
  isBuiltinId,
  profileSettings,
  PROFILE_SETTING_KEYS,
  PROFILE_SETTING_DEFAULTS,
} = require('./lib/profiles');
const { getClaudeHookStatus, installClaudeHook, ensureClaudeHookCurrent } = require('./lib/claude-setup');
const { detectLang, getStrings, fmt, errorText } = require('./lib/i18n');
const { VIEW_ID, UsagePanelProvider } = require('./lib/panel');
const pkg = require('./package.json');

const PROVIDER_ORDER = ['claude', 'codex', 'gemini', 'agy3p'];
const SOURCE_LABELS = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
const CLI_NAMES = { claude: 'claude', codex: 'codex', agy: 'agy' };
// Claude 를 자동 조회하지 않을 때, 마지막 갱신이 이보다 오래되면 패널에 알린다.
const CLAUDE_OLD_DATA_MS = 15 * 60000;
const WINDOW_ORDER = ['5h', 'daily', 'weekly'];
const DEFAULT_BAR_COLOR = '#4f9cf9';
const CLICK_COMMANDS = {
  refresh: 'aiUsage.refresh',
  openPanel: 'aiUsage.openPanel',
  switchProfile: 'aiUsage.switchProfile',
};

const QUICK_ADD_ITEMS_USED = {
  claude: [
    { text: 'Claude {claude.5h.pill} {claude.5h.used}%', color: '#4f9cf9' },
    { text: '{claude.weekly.pill} {claude.weekly.used}%', color: '#d98e1f' },
  ],
  codex: [
    { text: 'GPT {codex.5h.pill} {codex.5h.used}%', color: '#4f9cf9' },
    { text: '{codex.weekly.pill} {codex.weekly.used}%', color: '#d98e1f' },
  ],
  gemini: [
    { text: 'Gemini {gemini.5h.pill} {gemini.5h.used}%', color: '#4f9cf9' },
    { text: '{gemini.weekly.pill} {gemini.weekly.used}%', color: '#d98e1f' },
  ],
  agy3p: [
    { text: '3P {agy3p.5h.pill} {agy3p.5h.used}%', color: '#a78bfa' },
    { text: '{agy3p.weekly.pill} {agy3p.weekly.used}%', color: '#d98e1f' },
  ],
};

const QUICK_ADD_ITEMS_LEFT = {
  claude: [{ text: '$(aiusage-claude) Claude {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})', color: '#d98e1f' }],
  codex: [{ text: '$(aiusage-codex) GPT {codex.5h.leftPill} {codex.5h.left}%({codex.5h.resetAt})', color: '#10b981' }],
  gemini: [{ text: '$(aiusage-gemini) Gemini {gemini.5h.leftPill} {gemini.5h.left}%({gemini.5h.resetAt})', color: '#a78bfa' }],
  agy3p: [{ text: '$(aiusage-agy3p) 3P {agy3p.5h.leftPill} {agy3p.5h.left}%({agy3p.5h.resetAt})', color: '#38bdf8' }],
};

// 툴팁 마크다운에서 실행을 허용할 명령(이 밖의 command: 링크는 동작하지 않는다).
const TOOLTIP_COMMANDS = ['aiUsage.refresh', 'aiUsage.openPanel', 'aiUsage.switchProfile', 'aiUsage.openSettings'];
// 사용자 설정에 쓰는 키. 워크스페이스 값이 이 키들을 덮어쓰면 경고한다.
const WRITABLE_KEYS = ['items', 'profiles', 'activeProfile', 'alignment', 'priority', 'highlight', 'warnAt', 'dangerAt', 'tooltip', 'barMode', 'barColors', 'refreshSeconds', 'clickAction'];

// CLI 오류·프로필 이름처럼 밖에서 온 글자를 마크다운에 넣을 때 쓴다.
// 링크·표·강조·HTML·테마 아이콘($(...))으로 해석될 글자를 모두 이스케이프하고 줄바꿈은 공백으로 바꾼다.
function escMd(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\`*_{}[\]()#+!|<>~$&-]/g, '\\$&');
}

const byOrder = (order) => (a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99);

function numOr(val, fallback) {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

const clampPct = (n) => Math.max(0, Math.min(100, n));

// 경고·위험 기준을 0~100 으로 자르고, 경고가 위험보다 크면 서로 바꾼다.
function normalizeThresholds(warn, danger) {
  let w = clampPct(numOr(warn, 70));
  let d = clampPct(numOr(danger, 90));
  if (w > d) [w, d] = [d, w];
  return { warnAt: w, dangerAt: d };
}

function activate(context) {
  const lang = detectLang(vscode.env && vscode.env.language);
  const S = getStrings(lang);
  const LABELS = S.providerLabels;
  const WINDOW_LABELS = S.windowLabels;
  const extensionRoot = (context && context.extensionPath) || __dirname;
  const extensionId = (context && context.extension && context.extension.id) || `${pkg.publisher}.${pkg.name}`;

  let items = [];
  let specs = []; // [{ text, color }]
  let refreshing = false;
  let panelProvider = null;
  let lastOverrideWarning = '';

  const output = typeof vscode.window.createOutputChannel === 'function' ? vscode.window.createOutputChannel('QuotaRings') : null;
  if (output && context && context.subscriptions) context.subscriptions.push(output);
  function log(msg) {
    const line = `[${new Date().toISOString()}] ${msg}`;
    if (output) output.appendLine(line);
    else console.warn(`[ai-usage-bar] ${msg}`);
  }

  const cfg = () => vscode.workspace.getConfiguration('aiUsage');
  const globalTarget = () => (vscode.ConfigurationTarget ? vscode.ConfigurationTarget.Global : true);

  // 실행 파일 경로는 사용자(전역) 설정 값만 쓴다. 워크스페이스(.vscode/settings.json)가
  // 임의의 실행 파일을 지정해 실행시키지 못하게 하기 위함이다. 신뢰하지 않는 워크스페이스에서는
  // package.json(capabilities.untrustedWorkspaces)에 적은 대로 경로 지정 자체를 끈다.
  function machinePath(key) {
    if (!vscode.workspace || vscode.workspace.isTrusted !== true) return '';
    const c = cfg();
    const info = typeof c.inspect === 'function' ? c.inspect(key) : null;
    const v = info && info.globalValue;
    return typeof v === 'string' ? v.trim() : '';
  }

  // Claude 자동 조회 설정도 사용자(전역) 값만 쓴다. 워크스페이스가 사용자의 끔 설정을 되살리지 못하게 한다.
  function userValue(key) {
    const c = cfg();
    const info = typeof c.inspect === 'function' ? c.inspect(key) : null;
    if (!info) return undefined;
    return info.globalValue !== undefined ? info.globalValue : info.defaultValue;
  }

  const claudePollOn = () => userValue('claudeCliPoll') !== false;

  function thresholds() {
    const c = cfg();
    return normalizeThresholds(c.get('warnAt'), c.get('dangerAt'));
  }

  function usedProviderIds() {
    const set = new Set();
    for (const spec of specs) for (const tok of tokensIn(spec.text)) set.add(tok.provider);
    return set;
  }

  function neededSources() {
    const set = new Set();
    for (const id of usedProviderIds()) set.add(sourceOf(id));
    return SOURCES.filter((s) => set.has(s));
  }

  // 설정만이 아니라 지금 실제로 Claude 를 자동 조회하는지: 하단바 대상이고 CLI 가 있으며 구버전 차단이 아니어야 한다.
  function claudePollActive(state) {
    const src = state.sources.claude;
    return Boolean(claudePollOn() && neededSources().includes('claude') && !src.notInstalled && !src.blocked);
  }

  function readSpecs() {
    return normalizeItems(cfg().get('items'));
  }

  function readCustomProfiles() {
    const raw = cfg().get('profiles');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  }

  // 프로필이 관리하는 표시 설정의 현재 값(프로필 "수정됨" 판별용).
  function currentProfileSettings() {
    const c = cfg();
    const out = {};
    for (const key of PROFILE_SETTING_KEYS) {
      const v = c.get(key);
      out[key] = v === undefined ? PROFILE_SETTING_DEFAULTS[key] : v;
    }
    Object.assign(out, thresholds());
    return out;
  }

  function resolveCurrentProfile(currentItems) {
    return resolveActiveProfile(cfg().get('activeProfile') || '', currentItems, readCustomProfiles(), lang, currentProfileSettings());
  }

  function readSettingsSnapshot() {
    const c = cfg();
    const rawColors = c.get('barColors');
    const barColors = rawColors && typeof rawColors === 'object'
      ? { '5h': '#4f9cf9', weekly: '#d98e1f', ...rawColors }
      : { '5h': '#4f9cf9', weekly: '#d98e1f' };
    return {
      items: readSpecs(),
      alignment: c.get('alignment') === 'right' ? 'right' : 'left',
      priority: numOr(c.get('priority'), -100),
      highlight: ['background', 'text', 'off'].includes(c.get('highlight')) ? c.get('highlight') : 'background',
      ...thresholds(),
      tooltip: ['bars', 'rings', 'table'].includes(c.get('tooltip')) ? c.get('tooltip') : 'bars',
      barMode: c.get('barMode') === 'left' ? 'left' : 'used',
      barColors,
      refreshSeconds: Math.max(15, numOr(c.get('refreshSeconds'), 60)),
      clickAction: CLICK_COMMANDS[c.get('clickAction')] ? c.get('clickAction') : 'refresh',
    };
  }

  // 워크스페이스/폴더 설정이 사용자 설정을 덮어쓰는 키 목록.
  function workspaceOverrides(keys = WRITABLE_KEYS) {
    const c = cfg();
    if (typeof c.inspect !== 'function') return [];
    return keys.filter((key) => {
      const info = c.inspect(key);
      return info && (info.workspaceValue !== undefined || info.workspaceFolderValue !== undefined);
    });
  }

  function warnIfShadowed(keys) {
    const shadowed = workspaceOverrides(keys);
    if (!shadowed.length) return;
    const sig = shadowed.join(',');
    if (sig === lastOverrideWarning) return;
    lastOverrideWarning = sig;
    log(`workspace settings override: ${sig}`);
    if (typeof vscode.window.showWarningMessage !== 'function') return;
    Promise.resolve(
      vscode.window.showWarningMessage(fmt(S.workspaceOverride, { keys: shadowed.map((k) => `aiUsage.${k}`).join(', ') }), S.openWorkspaceSettings)
    ).then((choice) => {
      if (choice === S.openWorkspaceSettings) vscode.commands.executeCommand('workbench.action.openWorkspaceSettings');
    }, () => {});
  }

  function rebuildItems() {
    for (const item of items) item.dispose();
    const c = cfg();
    specs = readSpecs();
    const align = c.get('alignment') === 'right' ? vscode.StatusBarAlignment.Right : vscode.StatusBarAlignment.Left;
    const priority = numOr(c.get('priority'), -100);
    const clickCmd = CLICK_COMMANDS[c.get('clickAction')] || 'aiUsage.refresh';
    items = specs.map((_, i) => {
      const item = vscode.window.createStatusBarItem(`aiUsage.item${i}`, align, priority - i);
      item.name = fmt(S.statusBarName, { n: i + 1 });
      item.command = clickCmd;
      return item;
    });
    paint();
  }

  function tooltipGroups(state) {
    const needed = neededSources();
    const ids = Object.keys(state.providers)
      .filter((id) => needed.includes(state.providers[id].source))
      .sort(byOrder(PROVIDER_ORDER));
    return ids.map((id) => {
      const wins = state.providers[id].windows;
      const rows = Object.keys(wins)
        .sort(byOrder(WINDOW_ORDER))
        .map((name) => {
          const w = wins[name];
          const has = hasValue(w);
          return { name, used: has ? clampPct(w.used) : null, stale: Boolean(w.stale), resetsAt: has ? w.resetsAt : null };
        });
      return { id, label: LABELS[id] || id, rows };
    });
  }

  function tooltip(state, now) {
    const c = cfg();
    const needed = neededSources();
    const groups = tooltipGroups(state);
    const md = new vscode.MarkdownString();
    // 아래 링크의 명령만 허용한다(CLI 오류 문구 등에 섞인 임의의 command: 링크는 막힌다).
    md.isTrusted = { enabledCommands: [...TOOLTIP_COMMANDS] };
    // 밖에서 온 글자가 $(아이콘) 으로 그려지지 않게 테마 아이콘을 끄고, 필요한 기호는 유니코드로 쓴다.
    md.supportThemeIcons = false;

    const isLeftMode = c.get('barMode') === 'left';
    const pctCell = (v) => (v === null ? '–' : `${Math.round(v)}%`);
    const resetCell = (row) => {
      if (row.stale) return escMd(S.staleNote);
      if (!row.resetsAt) return '–';
      return escMd(`${fmt(S.inRel, { rel: fmtRel(row.resetsAt - now) })} (${fmtAt(row.resetsAt, now)})`);
    };

    if (!groups.length) {
      md.appendMarkdown(`${escMd(S.noDataYet)}\n`);
    } else if (c.get('tooltip') === 'table') {
      const cols = isLeftMode ? [S.colLeft, S.colUsed] : [S.colUsed, S.colLeft];
      md.appendMarkdown(`| | ${escMd(S.colWindow)} | ${escMd(cols[0])} | ${escMd(cols[1])} | ${escMd(S.colReset)} |\n|:--|:--|--:|--:|:--|\n`);
      for (const group of groups) {
        group.rows.forEach((row, i) => {
          const used = row.used === null ? null : row.used;
          const left = used === null ? null : 100 - Math.round(used);
          const [a, b] = isLeftMode ? [left, used] : [used, left];
          md.appendMarkdown(`| ${i === 0 ? `**${escMd(group.label)}**` : ''} | ${escMd(row.name)} | ${pctCell(a)} | ${pctCell(b)} | ${resetCell(row)} |\n`);
        });
      }
    } else {
      const colors = c.get('barColors') || {};
      const kind = vscode.window.activeColorTheme.kind;
      const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
      const theme = light
        ? { text: '#3b3b3b', muted: '#6f6f6f', track: 'rgba(128,128,128,0.3)' }
        : { text: '#d4d4d4', muted: '#9a9a9a', track: 'rgba(128,128,128,0.4)' };
      const svgFn = c.get('tooltip') === 'rings' ? usageRingsSvg : usageSvg;
      const svg = svgFn(
        groups.map((group) => ({
          id: group.id,
          label: group.label,
          rows: group.rows.map((row) => {
            const rel = row.resetsAt ? fmtRel(row.resetsAt - now) : '';
            return {
              name: row.name,
              used: row.used === null ? null : isLeftMode ? 100 - row.used : row.used,
              color: typeof colors[row.name] === 'string' ? colors[row.name] : DEFAULT_BAR_COLOR,
              reset: row.stale ? S.staleShort : rel,
              resetLabel: row.stale ? S.staleShort : rel ? fmt(S.inRel, { rel }) : '',
            };
          }),
        })),
        theme
      );
      md.appendMarkdown(`![AI Usage](data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')})\n`);
    }

    const ages = needed.map((s) => {
      const src = state.sources[s];
      if (src.notInstalled && !src.fetchedAt) return `${SOURCE_LABELS[s]} ${S.notInstalledShort}`;
      return `${SOURCE_LABELS[s]} ${src.fetchedAt ? fmtAgo(now - src.fetchedAt, lang) : S.noRecord}`;
    });
    if (ages.length) md.appendMarkdown(`\n${escMd(S.updated)}: ${escMd(ages.join(' · '))}${isLeftMode ? ` · ${escMd(S.modeLeftNote)}` : ''}\n`);

    const resolved = resolveCurrentProfile(specs);
    if (resolved.profile) {
      md.appendMarkdown(`\n${escMd(S.profileLabel)}: **${escMd(resolved.profile.name)}**${resolved.matched ? '' : ` *(${escMd(S.modified)})*`}\n`);
    }

    for (const s of needed) {
      const src = state.sources[s];
      if (src.error || src.errorCode) {
        md.appendMarkdown(`\n⚠ ${escMd(SOURCE_LABELS[s])}: ${escMd(errorText(S, src.errorCode, src.error))}\n`);
      }
    }
    if (needed.includes('claude') && !state.sources.claude.fetchedAt) {
      md.appendMarkdown(`\n${escMd(claudePollActive(state) ? S.claudeHintTooltipPoll : S.claudeHintTooltip)}\n`);
    }
    md.appendMarkdown(
      `\n[${escMd(S.linkRefresh)}](command:aiUsage.refresh) · [${escMd(S.linkPanel)}](command:aiUsage.openPanel) · [${escMd(S.linkProfiles)}](command:aiUsage.switchProfile) · [${escMd(S.linkSettings)}](command:aiUsage.openSettings)`
    );
    return md;
  }

  function buildPanelState() {
    const now = Date.now();
    const state = loadAll(now);
    const settings = readSettingsSnapshot();
    const customMap = readCustomProfiles();
    const profiles = listProfiles(customMap, lang);
    const resolved = resolveCurrentProfile(settings.items);
    const usedIds = usedProviderIds();
    let claudeHook;
    try {
      claudeHook = getClaudeHookStatus();
    } catch (e) {
      claudeHook = { status: 'invalid_json', error: String((e && e.message) || e) };
    }

    const allIds = Array.from(new Set([...PROVIDER_ORDER, ...Object.keys(state.providers)])).sort(byOrder(PROVIDER_ORDER));
    let maxUsed = null;
    let maxProviderLabel = '';
    let nextResetMs = null;
    let nextResetProvider = '';
    const pollActive = claudePollActive(state);

    const providers = allIds.map((id) => {
      const p = state.providers[id] || null;
      const src = (p && p.source) || sourceOf(id);
      const srcInfo = state.sources[src] || { fetchedAt: null, error: null, errorCode: null, notInstalled: false };
      const winsObj = (p && p.windows) || {};
      const windows = Object.keys(winsObj)
        .sort(byOrder(WINDOW_ORDER))
        .map((name) => {
          const w = winsObj[name];
          const has = hasValue(w);
          const used = has ? clampPct(w.used) : null;
          const level = !has ? 0 : used >= settings.dangerAt ? 2 : used >= settings.warnAt ? 1 : 0;
          if (has && (maxUsed === null || used > maxUsed)) {
            maxUsed = used;
            maxProviderLabel = `${LABELS[id] || id} (${name})`;
          }
          const resetsAt = has && w.resetsAt && w.resetsAt > now ? w.resetsAt : null;
          if (resetsAt) {
            const delta = resetsAt - now;
            if (nextResetMs === null || delta < nextResetMs) {
              nextResetMs = delta;
              nextResetProvider = `${LABELS[id] || id} (${name})`;
            }
          }
          return {
            name,
            label: WINDOW_LABELS[name] || name,
            used,
            left: used === null ? null : Math.max(0, 100 - used),
            stale: Boolean(w.stale),
            resetsAt,
            resetRel: resetsAt ? fmtRel(resetsAt - now) : '',
            resetAt: resetsAt ? fmtAt(resetsAt, now) : '',
            color: typeof settings.barColors[name] === 'string' ? settings.barColors[name] : DEFAULT_BAR_COLOR,
            level,
          };
        });
      const hasError = Boolean(srcInfo.error || srcInfo.errorCode);
      return {
        id,
        label: LABELS[id] || id,
        source: src,
        sourceLabel: SOURCE_LABELS[src] || src,
        cliName: CLI_NAMES[src] || src,
        plan: (p && p.plan) || null,
        group: (p && p.group) || null,
        inStatusBar: usedIds.has(id),
        notInstalled: Boolean(srcInfo.notInstalled),
        blocked: Boolean(srcInfo.blocked),
        fetchedAt: srcInfo.fetchedAt,
        fetchedAgo: srcInfo.fetchedAt ? fmtAgo(now - srcInfo.fetchedAt, lang) : srcInfo.notInstalled ? S.notInstalledShort : S.noRecord,
        error: hasError ? errorText(S, srcInfo.errorCode, srcInfo.error) : null,
        errorCode: srcInfo.errorCode || null,
        // 훅 연결 여부와 별개인 "데이터가 오래됨" 표시. 자동 조회를 하지 않을 때만 안내한다.
        dataOld: src === 'claude' && !pollActive && Boolean(srcInfo.fetchedAt) && now - srcInfo.fetchedAt >= CLAUDE_OLD_DATA_MS,
        windows,
      };
    });

    return {
      lang,
      i18n: S.panel,
      now,
      refreshing,
      claudeHook,
      claudeCliPoll: claudePollOn(),
      claudePollActive: pollActive,
      providers,
      rawProviders: state.providers,
      workspaceOverrides: workspaceOverrides(),
      summary: {
        maxUsed,
        maxProviderLabel,
        nextResetRel: nextResetMs !== null ? fmtRel(nextResetMs) : '',
        nextResetProvider,
        activeItemCount: settings.items.length,
        activeSourceCount: neededSources().length,
      },
      profiles,
      activeProfileId: resolved.profile ? resolved.profile.id : '',
      activeProfileMatched: resolved.matched,
      settings,
    };
  }

  function paint() {
    const now = Date.now();
    const state = loadAll(now);
    const c = cfg();
    const { warnAt, dangerAt } = thresholds();
    const highlight = c.get('highlight');
    const tip = tooltip(state, now);
    items.forEach((item, i) => {
      const spec = specs[i];
      const { text, maxUsed } = render(spec.text, state.providers, now, { icons: true });
      const level = maxUsed === null ? 0 : maxUsed >= dangerAt ? 2 : maxUsed >= warnAt ? 1 : 0;
      item.text = text;
      item.tooltip = tip;
      item.backgroundColor = undefined;
      item.color = spec.color || undefined;
      if (level && highlight === 'background') {
        item.backgroundColor = new vscode.ThemeColor(level === 2 ? 'statusBarItem.errorBackground' : 'statusBarItem.warningBackground');
        item.color = undefined;
      } else if (level && highlight === 'text') {
        item.color = new vscode.ThemeColor(level === 2 ? 'errorForeground' : 'editorWarning.foreground');
      }
      item.show();
    });
    if (panelProvider) panelProvider.postState();
  }

  // ---------- 새로고침(요청 합치기) ----------
  // 새로고침 중에 들어온 요청은 버리지 않고 하나로 합쳐(대상 source 는 합집합, force·manual 은 요청한 source 에만) 끝난 뒤 이어서 실행한다.
  let pendingRefresh = null;
  let draining = false;

  function mergeRefreshRequests(a, b) {
    if (!a) return b;
    return {
      needed: a.needed || b.needed,
      forceNeeded: a.forceNeeded || b.forceNeeded,
      manualNeeded: a.manualNeeded || b.manualNeeded,
      extra: new Set([...a.extra, ...b.extra]),
      forceSources: new Set([...a.forceSources, ...b.forceSources]),
      manualSources: new Set([...a.manualSources, ...b.manualSources]),
      waiters: [...a.waiters, ...b.waiters],
    };
  }

  async function runRefresh(req) {
    const c = cfg();
    const opts = {
      refreshMs: Math.max(15, numOr(c.get('refreshSeconds'), 60)) * 1000,
      claudeCliPoll: claudePollOn(),
      claudeRefreshMs: Math.max(120, numOr(userValue('claudeRefreshSeconds'), 300)) * 1000,
      bins: { codex: machinePath('codexPath'), agy: machinePath('agyPath'), claude: machinePath('claudePath') },
    };
    // 사용자가 직접 누르지 않은 강제 조회(워크스페이스 신뢰 등)에서는 Claude 의 조회 간격·대기를 건너뛰지 않는다.
    const needed = req.needed ? neededSources() : [];
    const forced = new Set([...(req.forceNeeded ? needed : []), ...req.forceSources]);
    const manual = new Set([...(req.manualNeeded ? needed : []), ...req.manualSources]);
    const optsFor = (s) => ({ ...opts, force: (s === 'claude' ? manual : forced).has(s) });
    const wanted = new Set([...needed, ...req.extra]);
    const sources = SOURCES.filter((s) => wanted.has(s));
    const run = async () => {
      // 모듈 객체를 통해 부른다(테스트에서 바꿔 끼울 수 있게).
      await Promise.all(
        sources.map((s) =>
          providersLib.refreshSource(s, optsFor(s)).catch((e) => {
            log(`refresh ${s} failed: ${(e && e.message) || e}`);
            return false;
          })
        )
      );
    };
    if (forced.size && typeof vscode.window.withProgress === 'function' && vscode.ProgressLocation) {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: S.refreshingProgress }, run);
    } else {
      await run();
    }
  }

  async function drainRefresh() {
    while (pendingRefresh) {
      const req = pendingRefresh;
      pendingRefresh = null;
      refreshing = true;
      if (panelProvider) panelProvider.postState();
      try {
        await runRefresh(req);
      } catch (e) {
        log(`refresh failed: ${(e && e.message) || e}`);
      }
      refreshing = Boolean(pendingRefresh);
      paint();
      for (const done of req.waiters) done();
    }
  }

  function kickRefresh() {
    if (draining) return;
    draining = true;
    drainRefresh().finally(() => {
      draining = false;
      if (pendingRefresh) kickRefresh();
    });
  }

  function refresh(force, targetSources, { manual = Boolean(force) } = {}) {
    return new Promise((resolve) => {
      const needed = !Array.isArray(targetSources);
      const extra = new Set(needed ? [] : targetSources.filter((s) => SOURCES.includes(s)));
      pendingRefresh = mergeRefreshRequests(pendingRefresh, {
        needed,
        forceNeeded: needed && Boolean(force),
        manualNeeded: needed && Boolean(force) && manual,
        extra,
        forceSources: new Set(force ? extra : []),
        manualSources: new Set(force && manual ? extra : []),
        waiters: [resolve],
      });
      kickRefresh();
    });
  }

  // ---------- Claude 훅 ----------

  async function runSetupClaude() {
    let res = installClaudeHook(extensionRoot);
    // 사용자가 승인한 그 명령만 바꾼다. 묻는 사이 settings.json 이 다른 명령으로 바뀌면 다시 묻는다.
    for (let asked = 0; !res.ok && res.reason === 'has_other' && asked < 3; asked++) {
      if (typeof vscode.window.showWarningMessage !== 'function') return { ok: false, cancelled: true };
      const cmd = String(res.existingCommand || '');
      const choice = await vscode.window.showWarningMessage(
        fmt(S.claudeSetupConfirmOther, { file: res.settingsFile || '~/.claude/settings.json', cmd: cmd.length > 200 ? `${cmd.slice(0, 200)}…` : cmd }),
        { modal: true },
        S.claudeSetupReplaceBtn
      );
      if (choice !== S.claudeSetupReplaceBtn) return { ok: false, cancelled: true };
      res = installClaudeHook(extensionRoot, { overwrite: true, expectedCommand: res.existingCommand });
    }
    if (!res.ok) {
      const file = res.settingsFile || '~/.claude/settings.json';
      const message =
        res.reason === 'invalid_json'
          ? fmt(S.claudeSetupInvalidJson, { file })
          : res.reason === 'invalid_shape'
            ? fmt(S.claudeSetupInvalidShape, { file })
            : fmt(S.claudeSetupFailed, { error: res.message || res.reason || '' });
      log(`claude hook setup failed: ${res.reason} ${res.message || ''}`);
      if (typeof vscode.window.showErrorMessage === 'function') vscode.window.showErrorMessage(message);
      paint();
      return { ok: false, error: message };
    }
    if (typeof vscode.window.showInformationMessage === 'function') {
      vscode.window.showInformationMessage(res.backedUp ? fmt(S.claudeSetupBackedUp, { file: res.backedUp }) : S.claudeSetupDone);
    }
    paint();
    return { ok: true };
  }

  // ---------- 설정 쓰기 ----------

  async function applySettingsPatch(itemsList, settingsPatch) {
    const c = cfg();
    const target = globalTarget();
    const written = [];
    if (Array.isArray(itemsList)) {
      await c.update('items', serializeItems(itemsList), target);
      written.push('items');
    }
    if (settingsPatch && typeof settingsPatch === 'object') {
      const patch = { ...settingsPatch };
      if (patch.warnAt !== undefined || patch.dangerAt !== undefined) {
        const cur = thresholds();
        Object.assign(
          patch,
          normalizeThresholds(patch.warnAt !== undefined ? patch.warnAt : cur.warnAt, patch.dangerAt !== undefined ? patch.dangerAt : cur.dangerAt)
        );
      }
      const allowed = ['alignment', 'priority', 'highlight', 'warnAt', 'dangerAt', 'tooltip', 'barMode', 'barColors', 'refreshSeconds', 'clickAction'];
      for (const key of allowed) {
        if (patch[key] === undefined) continue;
        let val = patch[key];
        if (key === 'refreshSeconds') val = Math.max(15, numOr(val, 60));
        if (key === 'priority') val = numOr(val, -100);
        await c.update(key, val, target);
        written.push(key);
      }
    }
    warnIfShadowed(written);
  }

  async function switchProfile(profileId) {
    const customMap = readCustomProfiles();
    const profiles = listProfiles(customMap, lang);
    const targetProfile = profiles.find((p) => p.id === profileId);
    if (!targetProfile) return { ok: false, error: `unknown profile: ${profileId}` };
    const c = cfg();
    await c.update('activeProfile', targetProfile.id, globalTarget());
    // 프로필에 없는 표시 설정은 기본값으로 되돌린다(이전 프로필 값이 남지 않게).
    await applySettingsPatch(targetProfile.items, profileSettings(targetProfile));
    warnIfShadowed(['activeProfile']);
    rebuildItems();
    refresh(false);
    return { ok: true };
  }

  async function saveCustomProfile({ profileId, name, items: draftItems, settings }) {
    const cleanItems = serializeItems(draftItems);
    if (!cleanItems.length) return { ok: false, error: 'profile has no items' };
    const customMap = readCustomProfiles();
    const id = profileId && !isBuiltinId(profileId) && customMap[profileId]
      ? profileId
      : slugifyProfileId(name, new Set(Object.keys(customMap)));
    const entry = {
      name: String(name || id).trim() || id,
      items: cleanItems,
    };
    if (settings && typeof settings === 'object') {
      if (settings.alignment === 'left' || settings.alignment === 'right') entry.alignment = settings.alignment;
      if (['background', 'text', 'off'].includes(settings.highlight)) entry.highlight = settings.highlight;
      const hasWarn = Number.isFinite(Number(settings.warnAt)) && settings.warnAt !== '' && settings.warnAt !== null;
      const hasDanger = Number.isFinite(Number(settings.dangerAt)) && settings.dangerAt !== '' && settings.dangerAt !== null;
      if (hasWarn || hasDanger) {
        const th = normalizeThresholds(hasWarn ? settings.warnAt : 70, hasDanger ? settings.dangerAt : 90);
        if (hasWarn) entry.warnAt = th.warnAt;
        if (hasDanger) entry.dangerAt = th.dangerAt;
      }
      if (['bars', 'rings', 'table'].includes(settings.tooltip)) entry.tooltip = settings.tooltip;
      if (settings.barMode === 'used' || settings.barMode === 'left') entry.barMode = settings.barMode;
    }
    customMap[id] = entry;
    const c = cfg();
    const target = globalTarget();
    await c.update('profiles', customMap, target);
    await c.update('activeProfile', id, target);
    await applySettingsPatch(cleanItems, settings);
    warnIfShadowed(['profiles', 'activeProfile']);
    rebuildItems();
    return { ok: true, profileId: id };
  }

  async function renameCustomProfile(profileId, newName) {
    const clean = String(newName || '').trim();
    if (!clean || !profileId || isBuiltinId(profileId)) return { ok: false, error: 'invalid profile' };
    const customMap = readCustomProfiles();
    if (!customMap[profileId]) return { ok: false, error: 'invalid profile' };
    customMap[profileId] = { ...customMap[profileId], name: clean };
    await cfg().update('profiles', customMap, globalTarget());
    warnIfShadowed(['profiles']);
    paint();
    return { ok: true };
  }

  async function deleteCustomProfile(profileId) {
    if (!profileId || isBuiltinId(profileId)) return { ok: false, error: 'invalid profile' };
    const customMap = readCustomProfiles();
    if (!customMap[profileId]) return { ok: false, error: 'invalid profile' };
    delete customMap[profileId];
    const c = cfg();
    const target = globalTarget();
    await c.update('profiles', customMap, target);
    if (c.get('activeProfile') === profileId) {
      await c.update('activeProfile', '', target);
    }
    warnIfShadowed(['profiles', 'activeProfile']);
    paint();
    return { ok: true };
  }

  async function openProfileQuickPick() {
    if (typeof vscode.window.showQuickPick !== 'function') return;
    const customMap = readCustomProfiles();
    const profiles = listProfiles(customMap, lang);
    const resolved = resolveCurrentProfile(specs);
    const picks = profiles.map((p) => ({
      label: `${resolved.profile && resolved.profile.id === p.id ? '$(check) ' : ''}${p.name}`,
      description: p.builtin ? S.builtinProfile : S.customProfile,
      detail: p.description || fmt(S.itemCount, { n: p.items.length }),
      profileId: p.id,
    }));
    const picked = await vscode.window.showQuickPick(picks, {
      title: S.quickPickTitle,
      placeHolder: S.quickPickPlaceholder,
    });
    if (picked) await switchProfile(picked.profileId);
  }

  panelProvider = new UsagePanelProvider({
    getState: buildPanelState,
    getI18n: () => ({ lang, strings: S.panel }),
    onMessage: async (msg) => {
      switch (msg.type) {
        case 'ready':
          panelProvider.postState(true);
          return { ok: true };
        case 'refreshAll':
          await refresh(true, SOURCES);
          return { ok: true };
        case 'refreshSource':
          if (!SOURCES.includes(msg.source)) return { ok: false, error: 'unknown source' };
          await refresh(true, [msg.source]);
          return { ok: true };
        case 'switchProfile':
          return switchProfile(msg.profileId);
        case 'saveProfile':
          return saveCustomProfile(msg);
        case 'renameProfile':
          return renameCustomProfile(msg.profileId, msg.name);
        case 'deleteProfile':
          return deleteCustomProfile(msg.profileId);
        case 'applyConfig':
          await applySettingsPatch(msg.items, msg.settings);
          rebuildItems();
          refresh(false);
          return { ok: true };
        case 'setBarMode':
          if (msg.barMode !== 'used' && msg.barMode !== 'left') return { ok: false, error: 'invalid bar mode' };
          await applySettingsPatch(null, { barMode: msg.barMode });
          paint();
          return { ok: true };
        case 'setupClaude':
          return runSetupClaude();
        case 'quickAddProvider': {
          const table = cfg().get('barMode') === 'left' ? QUICK_ADD_ITEMS_LEFT : QUICK_ADD_ITEMS_USED;
          const add = table[msg.providerId];
          if (!add) return { ok: false, error: 'unknown provider' };
          const next = [...readSpecs(), ...add];
          await applySettingsPatch(next, null);
          rebuildItems();
          // 항목 추가는 새로고침 요청이 아니므로 Claude 의 자동 조회 끄기·429 대기를 건너뛰지 않는다.
          refresh(true, [sourceOf(msg.providerId)], { manual: false });
          // 웹뷰가 저장하지 않은 초안에도 같은 항목을 넣을 수 있게 알려 준다.
          return { ok: true, added: normalizeItems(add) };
        }
        case 'openSettings':
          vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extensionId}`);
          return { ok: true };
        default:
          return { ok: false, error: `unknown message: ${msg.type}` };
      }
    },
  });

  // 이미 연결된 Claude 훅이 예전 위치/버전이면 조용히 최신으로 맞춘다.
  try {
    const hook = ensureClaudeHookCurrent(extensionRoot);
    if (hook.updated) log(S.claudeHookUpdated);
    else if (hook.error) log(`Claude Code hook refresh failed: ${hook.error}`);
  } catch (e) {
    log(`Claude Code hook check failed: ${(e && e.message) || e}`);
  }

  let watchTimer = null;
  let watcher = null;
  try {
    const dir = cacheDir();
    fs.mkdirSync(dir, { recursive: true });
    watcher = fs.watch(dir, (_event, filename) => {
      // 임시 파일(.tmp)과 잠금 파일(.lock) 변화는 무시하고 캐시 JSON 만 본다.
      if (filename && !/^[A-Za-z0-9_-]+\.json$/.test(String(filename))) return;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(paint, 200);
    });
    if (typeof watcher.on === 'function') watcher.on('error', () => {});
  } catch {
    // 감시가 안 되면 주기 갱신만으로 동작한다.
  }

  const tick = setInterval(() => refresh(false), 15000);

  if (typeof vscode.window.registerWebviewViewProvider === 'function') {
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(VIEW_ID, panelProvider, {
        webviewOptions: { retainContextWhenHidden: true },
      })
    );
  }

  // 설정 변경은 한꺼번에 여러 키가 바뀌므로 잠깐 모았다가 한 번만 다시 그린다.
  let configTimer = null;
  context.subscriptions.push(
    vscode.commands.registerCommand('aiUsage.refresh', () => refresh(true)),
    vscode.commands.registerCommand('aiUsage.refreshAll', () => refresh(true, SOURCES)),
    vscode.commands.registerCommand('aiUsage.openPanel', () =>
      vscode.commands.executeCommand('workbench.view.extension.aiUsageBar')
    ),
    vscode.commands.registerCommand('aiUsage.switchProfile', openProfileQuickPick),
    vscode.commands.registerCommand('aiUsage.setupClaude', runSetupClaude),
    vscode.commands.registerCommand('aiUsage.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extensionId}`)
    ),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('aiUsage')) return;
      clearTimeout(configTimer);
      configTimer = setTimeout(() => {
        rebuildItems();
        refresh(false);
      }, 150);
    }),
    vscode.window.onDidChangeActiveColorTheme(() => paint()),
    // 워크스페이스를 신뢰하면 그때부터 지정한 실행 파일 경로를 쓸 수 있으므로 바로 다시 조회한다.
    ...(typeof vscode.workspace.onDidGrantWorkspaceTrust === 'function'
      ? [vscode.workspace.onDidGrantWorkspaceTrust(() => refresh(true, undefined, { manual: false }))]
      : []),
    {
      dispose() {
        clearInterval(tick);
        clearTimeout(watchTimer);
        clearTimeout(configTimer);
        if (watcher) watcher.close();
        for (const item of items) item.dispose();
      },
    }
  );

  rebuildItems();
  refresh(false);
}

function deactivate() {}

module.exports = { activate, deactivate, escMd, normalizeThresholds, TOOLTIP_COMMANDS };
