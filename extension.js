'use strict';
const fs = require('fs');
const vscode = require('vscode');
const { CACHE_DIR, SOURCES, sourceOf, refreshSource, loadAll } = require('./lib/providers');
const { render, tokensIn, fmtRel, fmtAgo, fmtAt } = require('./lib/format');
const { usageSvg, usageRingsSvg } = require('./lib/svg');
const {
  normalizeItems,
  serializeItems,
  slugifyProfileId,
  listProfiles,
  resolveActiveProfile,
  isBuiltinId,
} = require('./lib/profiles');
const { getClaudeHookStatus, installClaudeHook } = require('./lib/claude-setup');
const { detectLang, getStrings, fmt } = require('./lib/i18n');
const { VIEW_ID, UsagePanelProvider } = require('./lib/panel');
const pkg = require('./package.json');

const PROVIDER_ORDER = ['claude', 'codex', 'gemini', 'agy3p'];
const SOURCE_LABELS = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
const CLI_NAMES = { codex: 'codex', agy: 'agy' };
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

const byOrder = (order) => (a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99);

function numOr(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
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

  const cfg = () => vscode.workspace.getConfiguration('aiUsage');
  const globalTarget = () => (vscode.ConfigurationTarget ? vscode.ConfigurationTarget.Global : true);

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

  function readSpecs() {
    return normalizeItems(cfg().get('items'));
  }

  function readCustomProfiles() {
    const raw = cfg().get('profiles');
    return raw && typeof raw === 'object' ? { ...raw } : {};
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
      warnAt: numOr(c.get('warnAt'), 70),
      dangerAt: numOr(c.get('dangerAt'), 90),
      tooltip: ['bars', 'rings', 'table'].includes(c.get('tooltip')) ? c.get('tooltip') : 'bars',
      barMode: c.get('barMode') === 'left' ? 'left' : 'used',
      barColors,
      refreshSeconds: Math.max(15, numOr(c.get('refreshSeconds'), 60)),
      clickAction: CLICK_COMMANDS[c.get('clickAction')] ? c.get('clickAction') : 'refresh',
    };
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
        .map((name) => ({ name, used: wins[name].used, resetsAt: wins[name].resetsAt }));
      return { id, label: LABELS[id] || id, rows };
    });
  }

  function tooltip(state, now) {
    const c = cfg();
    const needed = neededSources();
    const groups = tooltipGroups(state);
    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.supportThemeIcons = true;

    const isLeftMode = c.get('barMode') === 'left';

    if (!groups.length) {
      md.appendMarkdown(`${S.noDataYet}\n`);
    } else if (c.get('tooltip') === 'table') {
      if (isLeftMode) {
        md.appendMarkdown(`| | ${S.colWindow} | ${S.colLeft} | ${S.colUsed} | ${S.colReset} |\n|:--|:--|--:|--:|:--|\n`);
        for (const group of groups) {
          group.rows.forEach((row, i) => {
            const used = Math.round(row.used);
            const reset = row.resetsAt ? `${fmt(S.inRel, { rel: fmtRel(row.resetsAt - now) })} (${fmtAt(row.resetsAt, now)})` : '–';
            md.appendMarkdown(`| ${i === 0 ? `**${group.label}**` : ''} | ${row.name} | ${Math.max(0, 100 - used)}% | ${used}% | ${reset} |\n`);
          });
        }
      } else {
        md.appendMarkdown(`| | ${S.colWindow} | ${S.colUsed} | ${S.colLeft} | ${S.colReset} |\n|:--|:--|--:|--:|:--|\n`);
        for (const group of groups) {
          group.rows.forEach((row, i) => {
            const used = Math.round(row.used);
            const reset = row.resetsAt ? `${fmt(S.inRel, { rel: fmtRel(row.resetsAt - now) })} (${fmtAt(row.resetsAt, now)})` : '–';
            md.appendMarkdown(`| ${i === 0 ? `**${group.label}**` : ''} | ${row.name} | ${used}% | ${Math.max(0, 100 - used)}% | ${reset} |\n`);
          });
        }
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
          rows: group.rows.map((row) => ({
            name: row.name,
            used: isLeftMode ? Math.max(0, 100 - row.used) : row.used,
            color: typeof colors[row.name] === 'string' ? colors[row.name] : DEFAULT_BAR_COLOR,
            reset: row.resetsAt ? fmt(S.inRel, { rel: fmtRel(row.resetsAt - now) }) : '',
          })),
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
    if (ages.length) md.appendMarkdown(`\n${S.updated}: ${ages.join(' · ')}${isLeftMode ? ` · ${S.modeLeftNote}` : ''}\n`);

    const resolved = resolveActiveProfile(c.get('activeProfile') || '', specs, readCustomProfiles(), lang);
    if (resolved.profile) {
      md.appendMarkdown(`\n${S.profileLabel}: **${resolved.profile.name}**${resolved.matched ? '' : ` *(${S.modified})*`}\n`);
    }

    for (const s of needed) {
      if (state.sources[s].error) md.appendMarkdown(`\n$(warning) ${SOURCE_LABELS[s]}: ${state.sources[s].error}\n`);
    }
    if (needed.includes('claude') && !state.sources.claude.fetchedAt) {
      md.appendMarkdown(`\n${S.claudeHintTooltip}\n`);
    }
    md.appendMarkdown(
      `\n[${S.linkRefresh}](command:aiUsage.refresh) · [${S.linkPanel}](command:aiUsage.openPanel) · [${S.linkProfiles}](command:aiUsage.switchProfile) · [${S.linkSettings}](command:aiUsage.openSettings)`
    );
    return md;
  }

  function buildPanelState() {
    const now = Date.now();
    const state = loadAll(now);
    const settings = readSettingsSnapshot();
    const customMap = readCustomProfiles();
    const profiles = listProfiles(customMap, lang);
    const resolved = resolveActiveProfile(cfg().get('activeProfile') || '', settings.items, customMap, lang);
    const usedIds = usedProviderIds();
    const claudeHook = getClaudeHookStatus();

    const allIds = Array.from(new Set([...PROVIDER_ORDER, ...Object.keys(state.providers)])).sort(byOrder(PROVIDER_ORDER));
    let maxUsed = null;
    let maxProviderLabel = '';
    let nextResetMs = null;
    let nextResetProvider = '';

    const providers = allIds.map((id) => {
      const p = state.providers[id] || null;
      const src = (p && p.source) || sourceOf(id);
      const srcInfo = state.sources[src] || { fetchedAt: null, error: null, notInstalled: false };
      const winsObj = (p && p.windows) || {};
      const windows = Object.keys(winsObj)
        .sort(byOrder(WINDOW_ORDER))
        .map((name) => {
          const w = winsObj[name];
          const used = typeof w.used === 'number' ? w.used : 0;
          const level = used >= settings.dangerAt ? 2 : used >= settings.warnAt ? 1 : 0;
          if (maxUsed === null || used > maxUsed) {
            maxUsed = used;
            maxProviderLabel = `${LABELS[id] || id} (${name})`;
          }
          if (w.resetsAt && w.resetsAt > now) {
            const delta = w.resetsAt - now;
            if (nextResetMs === null || delta < nextResetMs) {
              nextResetMs = delta;
              nextResetProvider = `${LABELS[id] || id} (${name})`;
            }
          }
          return {
            name,
            label: WINDOW_LABELS[name] || name,
            used,
            left: Math.max(0, 100 - used),
            resetsAt: w.resetsAt || null,
            resetRel: w.resetsAt ? fmtRel(w.resetsAt - now) : '',
            resetAt: w.resetsAt ? fmtAt(w.resetsAt, now) : '',
            color: typeof settings.barColors[name] === 'string' ? settings.barColors[name] : DEFAULT_BAR_COLOR,
            level,
          };
        });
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
        fetchedAt: srcInfo.fetchedAt,
        fetchedAgo: srcInfo.fetchedAt ? fmtAgo(now - srcInfo.fetchedAt, lang) : srcInfo.notInstalled ? S.notInstalledShort : S.noRecord,
        error: srcInfo.error || null,
        windows,
      };
    });

    return {
      lang,
      i18n: S.panel,
      now,
      refreshing,
      claudeHook,
      providers,
      rawProviders: state.providers,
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
    const warnAt = numOr(c.get('warnAt'), 70);
    const dangerAt = numOr(c.get('dangerAt'), 90);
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

  async function refresh(force, targetSources) {
    if (refreshing) return;
    refreshing = true;
    if (panelProvider) panelProvider.postState();
    const run = async () => {
      const c = cfg();
      const opts = {
        force,
        refreshMs: Math.max(15, numOr(c.get('refreshSeconds'), 60)) * 1000,
        bins: { codex: c.get('codexPath') || '', agy: c.get('agyPath') || '' },
      };
      const sources = Array.isArray(targetSources) ? targetSources : neededSources();
      await Promise.all(sources.map((s) => refreshSource(s, opts).catch(() => false)));
    };
    try {
      if (force && typeof vscode.window.withProgress === 'function' && vscode.ProgressLocation) {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Window, title: S.refreshingProgress },
          run
        );
      } else {
        await run();
      }
    } finally {
      refreshing = false;
      paint();
    }
  }

  async function runSetupClaude() {
    let res = installClaudeHook(extensionRoot);
    if (!res.ok && res.reason === 'has_other') {
      if (typeof vscode.window.showWarningMessage === 'function') {
        const choice = await vscode.window.showWarningMessage(
          fmt(S.claudeSetupConfirmOther, { cmd: res.existingCommand }),
          { modal: true },
          S.claudeSetupReplaceBtn
        );
        if (choice !== S.claudeSetupReplaceBtn) return false;
        res = installClaudeHook(extensionRoot, { overwrite: true });
      } else {
        return false;
      }
    }
    if (!res.ok) {
      if (typeof vscode.window.showErrorMessage === 'function') {
        vscode.window.showErrorMessage(S.claudeSetupInvalidJson);
      }
      return false;
    }
    if (typeof vscode.window.showInformationMessage === 'function') {
      vscode.window.showInformationMessage(
        res.backedUp ? fmt(S.claudeSetupBackedUp, { file: res.backedUp }) : S.claudeSetupDone
      );
    }
    paint();
    return true;
  }

  async function applySettingsPatch(itemsList, settingsPatch) {
    const c = cfg();
    const target = globalTarget();
    if (Array.isArray(itemsList)) {
      await c.update('items', serializeItems(itemsList), target);
    }
    if (settingsPatch && typeof settingsPatch === 'object') {
      const allowed = ['alignment', 'priority', 'highlight', 'warnAt', 'dangerAt', 'tooltip', 'barMode', 'barColors', 'refreshSeconds', 'clickAction'];
      for (const key of allowed) {
        if (settingsPatch[key] !== undefined) {
          let val = settingsPatch[key];
          if (key === 'refreshSeconds') val = Math.max(15, numOr(val, 60));
          if (key === 'priority') val = numOr(val, -100);
          if (key === 'warnAt') val = Math.max(0, Math.min(100, numOr(val, 70)));
          if (key === 'dangerAt') val = Math.max(0, Math.min(100, numOr(val, 90)));
          await c.update(key, val, target);
        }
      }
    }
  }

  async function switchProfile(profileId) {
    const customMap = readCustomProfiles();
    const profiles = listProfiles(customMap, lang);
    const targetProfile = profiles.find((p) => p.id === profileId);
    if (!targetProfile) return false;
    const c = cfg();
    const target = globalTarget();
    await c.update('activeProfile', targetProfile.id, target);
    const optionalSettings = {};
    for (const key of ['alignment', 'highlight', 'warnAt', 'dangerAt', 'tooltip', 'barMode']) {
      if (targetProfile[key] !== undefined) optionalSettings[key] = targetProfile[key];
    }
    await applySettingsPatch(targetProfile.items, optionalSettings);
    rebuildItems();
    refresh(false);
    return true;
  }

  async function saveCustomProfile({ profileId, name, items: draftItems, settings }) {
    const cleanItems = serializeItems(draftItems);
    if (!cleanItems.length) return false;
    const customMap = readCustomProfiles();
    let id = profileId && !isBuiltinId(profileId) && customMap[profileId]
      ? profileId
      : slugifyProfileId(name, new Set(Object.keys(customMap)));
    const entry = {
      name: String(name || id).trim() || id,
      items: cleanItems,
    };
    if (settings && typeof settings === 'object') {
      if (settings.alignment === 'left' || settings.alignment === 'right') entry.alignment = settings.alignment;
      if (['background', 'text', 'off'].includes(settings.highlight)) entry.highlight = settings.highlight;
      if (Number.isFinite(Number(settings.warnAt))) entry.warnAt = Number(settings.warnAt);
      if (Number.isFinite(Number(settings.dangerAt))) entry.dangerAt = Number(settings.dangerAt);
      if (['bars', 'rings', 'table'].includes(settings.tooltip)) entry.tooltip = settings.tooltip;
      if (settings.barMode === 'used' || settings.barMode === 'left') entry.barMode = settings.barMode;
    }
    customMap[id] = entry;
    const c = cfg();
    const target = globalTarget();
    await c.update('profiles', customMap, target);
    await c.update('activeProfile', id, target);
    await applySettingsPatch(cleanItems, settings);
    rebuildItems();
    return true;
  }

  async function renameCustomProfile(profileId, newName) {
    const clean = String(newName || '').trim();
    if (!clean || !profileId || isBuiltinId(profileId)) return false;
    const customMap = readCustomProfiles();
    if (!customMap[profileId]) return false;
    customMap[profileId] = { ...customMap[profileId], name: clean };
    await cfg().update('profiles', customMap, globalTarget());
    paint();
    return true;
  }

  async function deleteCustomProfile(profileId) {
    if (!profileId || isBuiltinId(profileId)) return false;
    const customMap = readCustomProfiles();
    if (!customMap[profileId]) return false;
    delete customMap[profileId];
    const c = cfg();
    const target = globalTarget();
    await c.update('profiles', customMap, target);
    if (c.get('activeProfile') === profileId) {
      await c.update('activeProfile', '', target);
    }
    paint();
    return true;
  }

  async function openProfileQuickPick() {
    if (typeof vscode.window.showQuickPick !== 'function') return;
    const customMap = readCustomProfiles();
    const profiles = listProfiles(customMap, lang);
    const resolved = resolveActiveProfile(cfg().get('activeProfile') || '', specs, customMap, lang);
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
    onMessage: async (msg) => {
      switch (msg.type) {
        case 'ready':
          panelProvider.postState();
          break;
        case 'refreshAll':
          await refresh(true, SOURCES);
          break;
        case 'refreshSource':
          if (SOURCES.includes(msg.source)) await refresh(true, [msg.source]);
          break;
        case 'switchProfile':
          await switchProfile(msg.profileId);
          break;
        case 'saveProfile':
          await saveCustomProfile(msg);
          break;
        case 'renameProfile':
          await renameCustomProfile(msg.profileId, msg.name);
          break;
        case 'deleteProfile':
          await deleteCustomProfile(msg.profileId);
          break;
        case 'applyConfig':
          await applySettingsPatch(msg.items, msg.settings);
          rebuildItems();
          refresh(false);
          break;
        case 'setBarMode':
          if (msg.barMode === 'used' || msg.barMode === 'left') {
            await applySettingsPatch(null, { barMode: msg.barMode });
            paint();
          }
          break;
        case 'setupClaude':
          await runSetupClaude();
          break;
        case 'quickAddProvider': {
          const table = cfg().get('barMode') === 'left' ? QUICK_ADD_ITEMS_LEFT : QUICK_ADD_ITEMS_USED;
          const add = table[msg.providerId];
          if (!add) break;
          const next = [...readSpecs(), ...add];
          await applySettingsPatch(next, null);
          rebuildItems();
          refresh(true, [sourceOf(msg.providerId)]);
          break;
        }
        case 'openSettings':
          vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extensionId}`);
          break;
      }
    },
  });

  let watchTimer = null;
  let watcher = null;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    watcher = fs.watch(CACHE_DIR, () => {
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
      rebuildItems();
      refresh(false);
    }),
    vscode.window.onDidChangeActiveColorTheme(() => paint()),
    {
      dispose() {
        clearInterval(tick);
        clearTimeout(watchTimer);
        if (watcher) watcher.close();
        for (const item of items) item.dispose();
      },
    }
  );

  rebuildItems();
  refresh(false);
}

function deactivate() {}

module.exports = { activate, deactivate };
