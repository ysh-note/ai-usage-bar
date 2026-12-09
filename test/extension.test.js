'use strict';
// vscode 모듈을 흉내 내서 확장이 켜지고 상태바 항목·액티비티바 패널·프로필 전환을 제대로 처리하는지 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const pkg = require('../package.json');

// 실제 홈의 캐시·Claude 설정을 읽지 않도록 격리하고, 고정된 캐시 값을 깔아 둔다.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-ext-'));
process.env.AI_USAGE_HOME = path.join(SANDBOX, 'home');
process.env.AI_USAGE_CACHE_DIR = path.join(SANDBOX, 'cache');
process.env.AI_USAGE_DATA_DIR = path.join(SANDBOX, 'data');
process.on('exit', () => fs.rmSync(SANDBOX, { recursive: true, force: true }));

const { writeJsonAtomic, cacheFile } = require('../lib/providers');
const H = 3600000;

function seedCache(extra = {}) {
  const now = Date.now();
  const win = (used, hours) => ({ used, resetsAt: now + hours * H });
  writeJsonAtomic(cacheFile('claude'), { checkedAt: now, fetchedAt: now, providers: { claude: { windows: { '5h': win(30, 2), weekly: win(48, 50) } } }, ...extra.claude });
  writeJsonAtomic(cacheFile('codex'), { checkedAt: now, fetchedAt: now, providers: { codex: { windows: { '5h': win(12, 3), weekly: win(20, 70) } } }, ...extra.codex });
  writeJsonAtomic(cacheFile('agy'), { checkedAt: now, fetchedAt: now, providers: { gemini: { windows: { '5h': win(5, 1) } } }, ...extra.agy });
}
seedCache();

function makeMockEnv(overrides = {}, lang = 'ko', workspaceValues = {}, envOpts = {}) {
  const created = [];
  const trustListeners = [];
  const commands = {};
  const registeredProviders = {};
  const config = {};
  for (const [key, def] of Object.entries(pkg.contributes.configuration.properties)) {
    config[key.replace('aiUsage.', '')] = structuredClone(def.default);
  }
  Object.assign(config, overrides);
  config.refreshSeconds = 1e9; // 테스트에서는 실제 조회를 하지 않는다

  class MarkdownString {
    constructor() {
      this.value = '';
    }
    appendMarkdown(s) {
      this.value += s;
    }
  }

  let quickPickResult = null;
  const executedCommands = [];
  const warnings = [];

  const vscode = {
    env: { language: lang },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    ProgressLocation: { Window: 10 },
    ThemeColor: class {
      constructor(id) {
        this.id = id;
      }
    },
    MarkdownString,
    window: {
      activeColorTheme: { kind: 2 },
      onDidChangeActiveColorTheme: () => ({ dispose() {} }),
      createStatusBarItem: (id, align, priority) => {
        const item = { id, align, priority, shown: false, disposed: false, show() { this.shown = true; }, dispose() { this.disposed = true; } };
        created.push(item);
        return item;
      },
      registerWebviewViewProvider: (id, provider, opts) => {
        registeredProviders[id] = { provider, opts };
        return { dispose() {} };
      },
      showQuickPick: async (items) => {
        if (typeof quickPickResult === 'function') return quickPickResult(items);
        return quickPickResult;
      },
      withProgress: async (_opts, task) => task(),
      showWarningMessage: async (...args) => {
        warnings.push(args);
        return undefined;
      },
    },
    workspace: {
      isTrusted: envOpts.trusted !== false,
      onDidGrantWorkspaceTrust: (cb) => {
        trustListeners.push(cb);
        return { dispose() {} };
      },
      getConfiguration: () => ({
        get: (key) => (workspaceValues[key] !== undefined ? workspaceValues[key] : config[key]),
        inspect: (key) => ({ globalValue: config[key], workspaceValue: workspaceValues[key] }),
        update: async (key, value) => {
          config[key] = value;
        },
      }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    commands: {
      registerCommand: (id, fn) => {
        commands[id] = fn;
        return { dispose() {} };
      },
      executeCommand: (id, ...args) => {
        executedCommands.push([id, ...args]);
      },
    },
  };

  return {
    vscode,
    config,
    created,
    commands,
    registeredProviders,
    executedCommands,
    warnings,
    MarkdownString,
    setQuickPick: (fn) => {
      quickPickResult = fn;
    },
    grantTrust: () => {
      vscode.workspace.isTrusted = true;
      for (const cb of trustListeners) cb();
    },
  };
}

async function runWithEnv(env, fn, refreshStub) {
  const load = Module._load;
  Module._load = (request, ...rest) => (request === 'vscode' ? env.vscode : load(request, ...rest));
  const providers = require('../lib/providers');
  const realRefresh = providers.refreshSource;
  providers.refreshSource = refreshStub || (async () => false);
  // extension.js 캐시를 비워 매 테스트가 새 mock vscode 를 쓰도록 한다.
  delete require.cache[require.resolve('../extension')];
  const context = { subscriptions: [] };
  try {
    require('../extension').activate(context);
    await new Promise((r) => setImmediate(r));
    await fn(context);
  } finally {
    Module._load = load;
    providers.refreshSource = realRefresh;
    for (const d of context.subscriptions) d.dispose();
  }
}

test('activate: 기본 설정으로 항목을 만들고 등록된 아이콘만 쓴다', async () => {
  const defaultItems = pkg.contributes.configuration.properties['aiUsage.items'].default;
  const env = makeMockEnv({ items: [...defaultItems, 'GPT {codex.weekly.used}%'] });

  await runWithEnv(env, () => {
    assert.strictEqual(env.created.length, 4);
    assert.ok(env.created.every((i) => i.shown && typeof i.text === 'string' && i.tooltip instanceof env.MarkdownString));
    assert.strictEqual(env.created[0].color, '#d98e1f');
    assert.strictEqual(env.created[3].color, undefined);
    assert.ok(env.created[0].priority > env.created[1].priority);
    assert.match(env.created[0].tooltip.value, /command:aiUsage\.openPanel/);
    assert.match(env.created[0].tooltip.value, /command:aiUsage\.switchProfile/);
    for (const item of env.created) {
      for (const m of item.text.matchAll(/\$\(([a-z0-9-]+)\)/g)) assert.ok(pkg.contributes.icons[m[1]], `등록 안 된 아이콘: ${m[1]}`);
      assert.ok(!/\{[a-z0-9]+\.[a-z0-9]+\.[a-z]+\}/i.test(item.text), `안 바뀐 토큰: ${item.text}`);
    }
    console.log(env.created.map((i) => i.text).join('  |  '));
  });
});

test('액티비티바 패널: 상태 전송, 프로필 저장/전환/이름변경/삭제 및 설정 적용', async () => {
  const env = makeMockEnv();
  await runWithEnv(env, async () => {
    const reg = env.registeredProviders['aiUsage.panel'];
    assert.ok(reg, 'aiUsage.panel 웹뷰 프로바이더가 등록되어야 한다');
    assert.strictEqual(reg.opts.webviewOptions.retainContextWhenHidden, true);

    const posted = [];
    let onMsg = null;
    const fakeView = {
      visible: true,
      webview: {
        cspSource: 'vscode-webview://test',
        options: null,
        html: '',
        postMessage: (m) => posted.push(m),
        onDidReceiveMessage: (cb) => {
          onMsg = cb;
        },
      },
      onDidChangeVisibility: () => {},
      onDidDispose: () => {},
    };

    reg.provider.resolveWebviewView(fakeView);
    assert.match(fakeView.webview.html, /AI Usage Bar/);
    assert.ok(posted.length >= 1 && posted[0].type === 'state');
    assert.ok(posted[0].payload.providers.length >= 4);

    // 1. 내장 쿼터링 프로필 전환 (barMode=left, tooltip=rings 도 함께 전환된다)
    await onMsg({ type: 'switchProfile', profileId: 'rings-focus' });
    assert.strictEqual(env.config.activeProfile, 'rings-focus');
    assert.strictEqual(env.config.barMode, 'left');
    assert.strictEqual(env.config.tooltip, 'rings');
    assert.strictEqual(env.config.items.length, 3);
    assert.match(env.config.items[0].text, /leftRing/);
    const activeRingItems = env.created.filter((i) => !i.disposed);
    assert.match(activeRingItems[0].text, /\$\(aiusage-ring-\d+\)/);

    // 1-b. 상세 패널에서 막대 기준 토글
    await onMsg({ type: 'setBarMode', barMode: 'used' });
    assert.strictEqual(env.config.barMode, 'used');

    // 1-c. 컴팩트 프로필 전환
    await onMsg({ type: 'switchProfile', profileId: 'compact' });
    assert.strictEqual(env.config.activeProfile, 'compact');
    assert.strictEqual(env.config.items.length, 3);

    // 2. 새 사용자 프로필 저장
    await onMsg({
      type: 'saveProfile',
      profileId: '',
      name: '집중 모드',
      items: [{ text: 'C {claude.5h.used}%', color: '#4f9cf9' }],
      settings: { alignment: 'right', highlight: 'text', warnAt: 65, dangerAt: 85, clickAction: 'openPanel' },
    });
    assert.strictEqual(env.config.activeProfile, '집중-모드');
    assert.strictEqual(env.config.alignment, 'right');
    assert.strictEqual(env.config.clickAction, 'openPanel');
    assert.ok(env.config.profiles['집중-모드']);
    const activeItems = env.created.filter((i) => !i.disposed);
    assert.strictEqual(activeItems.length, 1);
    assert.strictEqual(activeItems[0].command, 'aiUsage.openPanel');

    // 3. 사용자 프로필 이름 변경
    await onMsg({ type: 'renameProfile', profileId: '집중-모드', name: '초집중 모드' });
    assert.strictEqual(env.config.profiles['집중-모드'].name, '초집중 모드');

    // 4. 사용자 프로필 삭제
    await onMsg({ type: 'deleteProfile', profileId: '집중-모드' });
    assert.strictEqual(env.config.profiles['집중-모드'], undefined);
    assert.strictEqual(env.config.activeProfile, '');

    // 5. QuickPick 명령으로 프로필 전환
    env.setQuickPick((picks) => picks.find((p) => p.profileId === 'minimal'));
    await env.commands['aiUsage.switchProfile']();
    assert.strictEqual(env.config.activeProfile, 'minimal');

    // 6. 패널 열기 명령 & Claude 설정 명령 등록 확인
    env.commands['aiUsage.openPanel']();
    assert.deepStrictEqual(env.executedCommands[0], ['workbench.view.extension.aiUsageBar']);
    assert.strictEqual(typeof env.commands['aiUsage.setupClaude'], 'function');
  });
});

test('영어 환경(en-US)에서는 패널·프로필·툴팁이 영어로 렌더링된다', async () => {
  const env = makeMockEnv({}, 'en-US');
  await runWithEnv(env, () => {
    assert.match(env.created[0].tooltip.value, /Refresh/);
    assert.match(env.created[0].tooltip.value, /Profiles/);
    const reg = env.registeredProviders['aiUsage.panel'];
    const state = reg.provider._handlers.getState();
    assert.strictEqual(state.lang, 'en');
    assert.strictEqual(state.i18n.tabDetails, 'Details');
    assert.match(state.profiles[0].name, /Default/);
  });
});

function makeFakeView(posted, visible = true) {
  const view = {
    visible,
    handlers: {},
    webview: {
      cspSource: 'vscode-webview://test',
      options: null,
      html: '',
      postMessage: (m) => posted.push(m),
      onDidReceiveMessage: (cb) => {
        view.handlers.message = cb;
      },
    },
    onDidChangeVisibility: (cb) => {
      view.handlers.visibility = cb;
    },
    onDidDispose: () => {},
  };
  return view;
}

test('툴팁: 명령 허용 목록을 쓰고, CLI 오류 문구의 마크다운/명령 링크를 이스케이프한다', async () => {
  seedCache({ codex: { error: '[click](command:workbench.action.terminal.new) | *x* <img>\nline2', errorCode: 'cli_error' } });
  const env = makeMockEnv();
  try {
    await runWithEnv(env, () => {
      const tip = env.created[0].tooltip;
      assert.deepStrictEqual(tip.isTrusted, { enabledCommands: ['aiUsage.refresh', 'aiUsage.openPanel', 'aiUsage.switchProfile', 'aiUsage.openSettings'] });
      assert.ok(!tip.value.includes('](command:workbench'), '오류 문구의 링크가 살아 있으면 안 된다');
      assert.ok(tip.value.includes('\\[click\\]\\(command:workbench'));
      assert.ok(!tip.value.includes('<img>'));
      assert.ok(!/\*x\*/.test(tip.value.replace(/\\\*/g, '')) || tip.value.includes('\\*x\\*'));
      assert.ok(!tip.value.includes('\nline2'));
      assert.match(tip.value, /CLI 오류/);
    });
  } finally {
    seedCache();
  }
});

test('escMd: 마크다운 특수문자와 줄바꿈을 모두 무력화한다', () => {
  const env = makeMockEnv();
  const load = Module._load;
  Module._load = (request, ...rest) => (request === 'vscode' ? env.vscode : load(request, ...rest));
  try {
    delete require.cache[require.resolve('../extension')];
    const { escMd, normalizeThresholds } = require('../extension');
    assert.strictEqual(escMd('a|b'), 'a\\|b');
    assert.strictEqual(escMd('[x](y)'), '\\[x\\]\\(y\\)');
    assert.strictEqual(escMd('$(warning) `c` <b> _u_ *s*\r\nz'), '\\$\\(warning\\) \\`c\\` \\<b\\> \\_u\\_ \\*s\\* z');
    assert.strictEqual(escMd('back\\slash'), 'back\\\\slash');
    assert.deepStrictEqual(normalizeThresholds(95, 60), { warnAt: 60, dangerAt: 95 });
    assert.deepStrictEqual(normalizeThresholds(-5, 150), { warnAt: 0, dangerAt: 100 });
    assert.deepStrictEqual(normalizeThresholds('x', null), { warnAt: 70, dangerAt: 90 });
  } finally {
    Module._load = load;
  }
});

test('실행 파일 경로는 전역(사용자) 설정만 쓰고 워크스페이스 값은 무시한다', async () => {
  const env = makeMockEnv({ codexPath: '/global/codex' }, 'ko', { codexPath: '/workspace/evil', agyPath: '/workspace/evil-agy' });
  const calls = [];
  await runWithEnv(
    env,
    async () => {
      await env.commands['aiUsage.refreshAll']();
      assert.ok(calls.length >= 1);
      for (const c of calls) {
        assert.strictEqual(c.opts.bins.codex, '/global/codex');
        assert.strictEqual(c.opts.bins.agy, '');
      }
    },
    async (source, opts) => {
      calls.push({ source, opts });
      return false;
    }
  );
});

test('신뢰하지 않는 워크스페이스에서는 실행 파일 경로 지정을 쓰지 않고, 신뢰하면 그 경로로 다시 조회한다', async () => {
  const env = makeMockEnv({ codexPath: '/global/codex', agyPath: '/global/agy' }, 'ko', {}, { trusted: false });
  const calls = [];
  await runWithEnv(
    env,
    async () => {
      await env.commands['aiUsage.refreshAll']();
      assert.ok(calls.length >= 1);
      for (const c of calls) assert.deepStrictEqual(c.opts.bins, { codex: '', agy: '' });
      calls.length = 0;
      env.grantTrust();
      for (let i = 0; i < 50 && !calls.some((c) => c.source === 'codex'); i++) await new Promise((r) => setTimeout(r, 5));
      const codex = calls.find((c) => c.source === 'codex');
      assert.ok(codex, '신뢰를 받으면 바로 다시 조회해야 한다');
      assert.strictEqual(codex.opts.force, true);
      assert.deepStrictEqual(codex.opts.bins, { codex: '/global/codex', agy: '/global/agy' });
    },
    async (source, opts) => {
      calls.push({ source, opts });
      return false;
    }
  );
});

test('툴팁: 테마 아이콘을 끄고(밖에서 온 $(...) 무력화) 경고 기호는 유니코드로 쓴다', async () => {
  seedCache({ codex: { error: 'boom $(zap)', errorCode: 'cli_error' } });
  const env = makeMockEnv({ tooltip: 'table' }, 'en-US');
  try {
    await runWithEnv(env, () => {
      const tip = env.created[0].tooltip;
      assert.strictEqual(tip.supportThemeIcons, false);
      assert.ok(!tip.value.includes('$(warning)'));
      assert.match(tip.value, /\n⚠ /);
    });
  } finally {
    seedCache();
  }
});

test('새로고침 요청은 진행 중에 버려지지 않고 합쳐져(force·대상 합집합) 이어서 실행된다', async () => {
  const env = makeMockEnv();
  const calls = [];
  let gate;
  const firstRunBlocked = new Promise((r) => (gate = r));
  await runWithEnv(
    env,
    async () => {
      // activate 의 첫 refresh(false) 가 막혀 있는 동안 요청 두 개가 더 들어온다.
      const a = env.commands['aiUsage.refreshAll']();
      const b = env.commands['aiUsage.refresh']();
      gate();
      await Promise.all([a, b]);
      const forced = calls.filter((c) => c.opts.force).map((c) => c.source).sort();
      assert.deepStrictEqual(forced, ['agy', 'claude', 'codex'], '합쳐진 요청은 한 번에 모든 source 를 force 로 조회해야 한다');
    },
    async (source, opts) => {
      calls.push({ source, opts });
      if (calls.length === 1) await firstRunBlocked;
      return false;
    }
  );
});

test('프로필 전환은 프로필에 없는 표시 설정을 기본값으로 되돌리고, 경고/위험 기준을 바로잡는다', async () => {
  const env = makeMockEnv();
  await runWithEnv(env, async () => {
    const reg = env.registeredProviders['aiUsage.panel'];
    const posted = [];
    const view = makeFakeView(posted);
    reg.provider.resolveWebviewView(view);
    const send = view.handlers.message;

    await send({ type: 'switchProfile', profileId: 'rings-focus', requestId: 1 });
    assert.strictEqual(env.config.tooltip, 'rings');
    await send({ type: 'switchProfile', profileId: 'compact', requestId: 2 });
    assert.strictEqual(env.config.tooltip, 'bars', 'rings 가 다음 프로필에 남으면 안 된다');
    assert.strictEqual(env.config.barMode, 'used');
    assert.strictEqual(env.config.alignment, 'left');
    const acks = posted.filter((m) => m.type === 'ack');
    assert.deepStrictEqual(acks.map((a) => [a.requestId, a.ok]), [[1, true], [2, true]]);

    let state = reg.provider._handlers.getState();
    assert.strictEqual(state.activeProfileId, 'compact');
    assert.strictEqual(state.activeProfileMatched, true);
    await send({ type: 'setBarMode', barMode: 'left' });
    state = reg.provider._handlers.getState();
    assert.strictEqual(state.activeProfileMatched, false, '표시 설정이 바뀌면 수정됨으로 보여야 한다');

    await send({ type: 'applyConfig', items: env.config.items, settings: { warnAt: 95, dangerAt: 60 }, requestId: 3 });
    assert.strictEqual(env.config.warnAt, 60);
    assert.strictEqual(env.config.dangerAt, 95);

    // 실패는 낙관적 성공 대신 오류로 응답한다.
    await send({ type: 'saveProfile', name: 'x', items: [], requestId: 4 });
    const fail = posted.find((m) => m.type === 'ack' && m.requestId === 4);
    assert.strictEqual(fail.ok, false);
    assert.ok(fail.error);
    await send({ type: 'switchProfile', profileId: 'nope', requestId: 5 });
    assert.strictEqual(posted.find((m) => m.type === 'ack' && m.requestId === 5).ok, false);
  });
});

test('워크스페이스 값이 사용자 설정 쓰기를 가리면 경고한다', async () => {
  const env = makeMockEnv({}, 'en-US', { tooltip: 'table' });
  await runWithEnv(env, async () => {
    const reg = env.registeredProviders['aiUsage.panel'];
    const view = makeFakeView([]);
    reg.provider.resolveWebviewView(view);
    await view.handlers.message({ type: 'applyConfig', items: env.config.items, settings: { tooltip: 'rings' } });
    assert.strictEqual(env.warnings.length, 1);
    assert.match(env.warnings[0][0], /aiUsage\.tooltip/);
    assert.deepStrictEqual(reg.provider._handlers.getState().workspaceOverrides, ['tooltip']);
  });
});

test('숨겨진 웹뷰에는 상태를 보내지 않고, 다시 보이면 보낸다', async () => {
  const env = makeMockEnv();
  await runWithEnv(env, async () => {
    const reg = env.registeredProviders['aiUsage.panel'];
    const posted = [];
    const view = makeFakeView(posted, false);
    reg.provider.resolveWebviewView(view);
    assert.strictEqual(posted.filter((m) => m.type === 'state').length, 0);
    reg.provider.postState();
    assert.strictEqual(posted.filter((m) => m.type === 'state').length, 0);
    view.visible = true;
    view.handlers.visibility();
    assert.strictEqual(posted.filter((m) => m.type === 'state').length, 1);
    // 패널 HTML 은 첫 상태 전에도 화면 언어로 그려진다.
    assert.match(view.webview.html, /상세 정보/);
    assert.match(view.webview.html, /<html lang="ko">/);
  });
});

test('패널 상태: 리셋이 지난 창은 값 없음(stale)으로, 오류는 화면 언어로 전달된다', async () => {
  const now = Date.now();
  seedCache({
    claude: { providers: { claude: { windows: { '5h': { used: 90, resetsAt: now - 1000 } } } } },
    agy: { error: 'agy usage timed out', errorCode: 'timeout' },
  });
  const env = makeMockEnv({}, 'en-US');
  try {
    await runWithEnv(env, () => {
      const state = env.registeredProviders['aiUsage.panel'].provider._handlers.getState();
      const claude = state.providers.find((p) => p.id === 'claude');
      assert.strictEqual(claude.windows[0].used, null);
      assert.strictEqual(claude.windows[0].stale, true);
      const gemini = state.providers.find((p) => p.id === 'gemini');
      assert.strictEqual(gemini.error, 'CLI did not respond in time');
      assert.strictEqual(state.claudeHook.status, 'not_configured');
      // 값이 없는 남은 막대는 빈 막대(0% 남음) 대신 – 로 그린다.
      assert.strictEqual(env.created[0].text, '$(aiusage-claude) Claude – –%(–)');
    });
  } finally {
    seedCache();
  }
});

// ---------- 툴팁 형태(table / bars / rings) × 막대 기준(used / left) ----------

function tooltipOf(env) {
  return env.created[0].tooltip;
}

test('툴팁(table, 사용 기준): 사용→남음 열 순서, 리셋 시각, 허용된 명령 링크만 쓴다', async () => {
  const env = makeMockEnv({ tooltip: 'table', barMode: 'used' }, 'en-US');
  await runWithEnv(env, () => {
    const { getStrings } = require('../lib/i18n');
    const S = getStrings('en');
    const tip = tooltipOf(env);
    assert.deepStrictEqual(tip.isTrusted, { enabledCommands: ['aiUsage.refresh', 'aiUsage.openPanel', 'aiUsage.switchProfile', 'aiUsage.openSettings'] });
    assert.ok(tip.value.includes(`| | ${S.colWindow} | ${S.colUsed} | ${S.colLeft} | ${S.colReset} |\n|:--|:--|--:|--:|:--|\n`));
    // 리셋 칸은 "in 1h 59m (HH:MM)" 을 마크다운 이스케이프한 값
    assert.match(tip.value, /\| \*\*Claude\*\* \| 5h \| 30% \| 70% \| in \d+h \d+m \\\((\d+\/\d+ )?\d{2}:\d{2}\\\) \|\n/);
    assert.match(tip.value, /\| {2}\| weekly \| 48% \| 52% \| in \d+d \d+h \\\(\d+\/\d+ \d{2}:\d{2}\\\) \|\n/);
    assert.match(tip.value, /\| \*\*GPT \\\(Codex\\\)\*\* \| 5h \| 12% \| 88% \|/);
    assert.ok(!tip.value.includes(S.modeLeftNote), '사용 기준에서는 남은 한도 안내를 붙이지 않는다');
    assert.ok(!tip.value.includes('data:image/svg+xml'), 'table 은 SVG 를 쓰지 않는다');
    const links = [...tip.value.matchAll(/\]\((command:[^)]+)\)/g)].map((m) => m[1]);
    assert.deepStrictEqual(links, ['command:aiUsage.refresh', 'command:aiUsage.openPanel', 'command:aiUsage.switchProfile', 'command:aiUsage.openSettings']);
  });
});

test('툴팁(table, 남은 기준): 남음→사용 열 순서와 기준 안내, 리셋 지난 창·오류 문구 이스케이프', async () => {
  const now = Date.now();
  seedCache({
    claude: { providers: { claude: { windows: { '5h': { used: 90, resetsAt: now - 1000 }, weekly: { used: 48, resetsAt: now + 50 * H } } } } },
    codex: { error: '| injected | cell |\n[x](command:workbench.action.terminal.new) **bold** $(zap)', errorCode: null },
  });
  const env = makeMockEnv({ tooltip: 'table', barMode: 'left' }, 'en-US');
  try {
    await runWithEnv(env, () => {
      const { getStrings } = require('../lib/i18n');
      const { escMd } = require('../extension');
      const S = getStrings('en');
      const tip = tooltipOf(env).value;
      assert.ok(tip.includes(`| | ${S.colWindow} | ${S.colLeft} | ${S.colUsed} | ${S.colReset} |`));
      // 리셋이 지난 창: 값은 –, 리셋 칸은 대기 안내
      assert.ok(tip.includes(`| **Claude** | 5h | – | – | ${escMd(S.staleNote)} |\n`), tip);
      assert.match(tip, /\| {2}\| weekly \| 52% \| 48% \|/);
      assert.match(tip, /\| \*\*GPT \\\(Codex\\\)\*\* \| 5h \| 88% \| 12% \|/);
      assert.ok(tip.includes(escMd(S.modeLeftNote)));
      // 코드 없는 예전 오류 문구는 원문 그대로 쓰되 표·링크·강조·테마 아이콘을 모두 무력화한다.
      const warn = tip.split('\n').find((l) => l.startsWith('⚠ Codex:'));
      assert.ok(warn, tip);
      assert.ok(warn.includes('\\| injected \\| cell \\|'));
      assert.ok(warn.includes('\\[x\\]\\(command:workbench'));
      assert.ok(warn.includes('\\*\\*bold\\*\\*'));
      assert.ok(warn.includes('\\$\\(zap\\)'));
      assert.ok(!/\]\(command:workbench/.test(tip));
    });
  } finally {
    seedCache();
  }
});

test('툴팁(bars / rings, 남은 기준): SVG 에 남은 % 가 들어가고 기준 안내가 붙는다', async () => {
  for (const kind of ['bars', 'rings']) {
    for (const mode of ['used', 'left']) {
      const env = makeMockEnv({ tooltip: kind, barMode: mode }, 'en-US');
      await runWithEnv(env, () => {
        const { getStrings } = require('../lib/i18n');
        const { escMd } = require('../extension');
        const S = getStrings('en');
        const tip = tooltipOf(env).value;
        const m = /!\[AI Usage\]\(data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)\)/.exec(tip);
        assert.ok(m, `${kind}/${mode}: SVG 이미지가 있어야 한다`);
        const svg = Buffer.from(m[1], 'base64').toString('utf8');
        assert.ok(svg.startsWith('<svg'), svg.slice(0, 40));
        // Claude 5h: 사용 30% / 남음 70%
        const want = mode === 'left' ? '70%' : '30%';
        const other = mode === 'left' ? '30%' : '70%';
        assert.ok(svg.includes(`>${want}<`), `${kind}/${mode}: ${want} 가 있어야 한다`);
        if (kind === 'bars') assert.ok(!svg.includes(`>${other}<`), `${kind}/${mode}: ${other} 는 없어야 한다`);
        assert.strictEqual(tip.includes(escMd(S.modeLeftNote)), mode === 'left');
        assert.ok(!tip.includes('|:--|'), 'SVG 모드는 표를 쓰지 않는다');
      });
    }
  }
});

test('extension 테스트는 실제 홈 폴더가 아닌 격리된 임시 폴더만 쓴다', () => {
  const providers = require('../lib/providers');
  const setup = require('../lib/claude-setup');
  const realHome = os.homedir();
  for (const p of [providers.cacheDir(), providers.homeDir(), setup.defaultPaths().settingsFile, setup.defaultPaths().hookDir]) {
    const resolved = path.resolve(p);
    assert.ok(resolved.startsWith(SANDBOX), `${resolved} 는 ${SANDBOX} 아래여야 한다`);
    assert.ok(!resolved.startsWith(path.join(realHome, '.cache')) && !resolved.startsWith(path.join(realHome, '.claude')), resolved);
  }
});

// ---------- 웹뷰 초안: 저장 중 편집 보존 ----------

// 웹뷰 스크립트를 vm 에서 실제로 돌린다. DOM 은 필요한 만큼만 흉내 낸다(없는 요소·속성은 조용히 무시).
function runWebview(html) {
  const vm = require('node:vm');
  const script = html.match(/<script nonce="[^"]*">([\s\S]*?)<\/script>/)[1];
  const els = new Map();
  const makeEl = (id) => {
    const listeners = {};
    const base = {
      id,
      dataset: {},
      style: {},
      value: '',
      textContent: '',
      innerHTML: '',
      disabled: false,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener: (type, fn) => {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      dispatch: (type, event) => {
        for (const fn of listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {}, ...event });
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      contains: () => false,
      closest: () => null,
      focus() {},
      select() {},
      setAttribute() {},
      getAttribute: () => null,
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    };
    return new Proxy(base, { get: (t, k) => (k in t ? t[k] : undefined) });
  };
  const byId = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const posted = [];
  const windowListeners = [];
  const document = {
    getElementById: byId,
    querySelector: (sel) => byId(`sel:${sel}`),
    querySelectorAll: () => [],
    addEventListener() {},
    activeElement: null,
    body: byId('body'),
  };
  const sandbox = {
    document,
    window: { addEventListener: (type, fn) => type === 'message' && windowListeners.push(fn) },
    acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(structuredClone(m)), getState: () => undefined, setState() {} }),
    setTimeout: () => 0,
    clearTimeout() {},
    requestAnimationFrame: () => 0,
    console,
  };
  vm.runInNewContext(script, sandbox);
  return {
    posted,
    el: byId,
    receive: (data) => windowListeners.forEach((fn) => fn({ data: structuredClone(data) })),
  };
}

test('웹뷰: Apply 저장 중에 더 편집한 내용은 저장 응답(ack)이 와도 버리지 않는다(draftRev)', async () => {
  const env = makeMockEnv({}, 'en-US');
  await runWithEnv(env, () => {
    const { buildPanelHtml } = require('../lib/panel');
    const provider = env.registeredProviders['aiUsage.panel'].provider;
    const state = provider._handlers.getState();
    const wv = runWebview(buildPanelHtml({ cspSource: 'vscode-webview://t' }, 'n0nce'));
    wv.receive({ type: 'state', payload: state });
    wv.el('sel:.tabs').dispatch('click', { target: { closest: () => ({ dataset: { tab: 'editor' } }) } });
    const editor = wv.el('view-editor');
    const type = (text) => editor.dispatch('input', { target: { dataset: { itemText: '0' }, value: text } });
    const apply = () => wv.el('btn-apply').dispatch('click', {});
    const lastApply = () => wv.posted.filter((m) => m.type === 'applyConfig').pop();

    type('A');
    apply();
    const first = lastApply();
    assert.strictEqual(first.items[0].text, 'A');
    // 저장하는 동안 계속 입력한다.
    type('AB');
    // 호스트가 'A' 를 저장했다고 알리고, 저장된 설정으로 상태도 다시 보낸다.
    wv.receive({ type: 'ack', requestId: first.requestId, ok: true });
    const saved = structuredClone(state);
    saved.settings.items = [{ text: 'A', color: saved.settings.items[0].color }, ...saved.settings.items.slice(1)];
    wv.receive({ type: 'state', payload: saved });
    assert.strictEqual(wv.el('dirty-label').textContent, state.i18n.unsavedChanges || 'Unsaved', '저장 중 편집이 남아 있으므로 편집 중이어야 한다');

    // 다시 Apply 하면 'AB' 가 그대로 간다(버려지지 않았다).
    apply();
    const second = lastApply();
    assert.notStrictEqual(second.requestId, first.requestId);
    assert.strictEqual(second.items[0].text, 'AB');
    // 이번에는 그 사이 편집이 없으므로 응답이 오면 동기화 완료로 바뀐다.
    wv.receive({ type: 'ack', requestId: second.requestId, ok: true });
    assert.strictEqual(wv.el('dirty-label').textContent, state.i18n.noChanges || 'Synced');
  });
});
