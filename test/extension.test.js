'use strict';
// vscode 모듈을 흉내 내서 확장이 켜지고 상태바 항목·액티비티바 패널·프로필 전환을 제대로 처리하는지 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const pkg = require('../package.json');

function makeMockEnv(overrides = {}, lang = 'ko') {
  const created = [];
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
    },
    workspace: {
      getConfiguration: () => ({
        get: (key) => config[key],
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
    MarkdownString,
    setQuickPick: (fn) => {
      quickPickResult = fn;
    },
  };
}

async function runWithEnv(env, fn) {
  const load = Module._load;
  Module._load = (request, ...rest) => (request === 'vscode' ? env.vscode : load(request, ...rest));
  const providers = require('../lib/providers');
  const realRefresh = providers.refreshSource;
  providers.refreshSource = async () => false;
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
