'use strict';
// 세 도구의 사용량을 읽어 ~/.cache/ai-usage-bar/*.json 에 같은 모양으로 저장한다.
// vscode 모듈에 의존하지 않으므로 터미널(bin/ai-usage.js)에서도 그대로 쓸 수 있다.
//
//   claude.json  Claude Code 상태줄 스크립트(bin/claude-statusline.js)가 쓴다
//   codex.json   `codex app-server` 의 account/rateLimits/read 결과
//   agy.json     `agy usage --json` 결과 (gemini, agy3p 두 묶음)
//
// 파일 모양: { checkedAt, fetchedAt, error, providers: { <id>: { windows: { <구간>: { used, resetsAt } } } } }
//   used = 사용률(0~100), resetsAt = 리셋 시각(ms) 또는 null

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const CACHE_DIR = path.join(os.homedir(), '.cache', 'ai-usage-bar');
const SOURCES = ['claude', 'codex', 'agy'];
const IS_WIN = process.platform === 'win32';
const NULL_DEVICE = IS_WIN ? 'NUL' : '/dev/null';
let tmpSeq = 0;

function cacheFile(source) {
  return path.join(CACHE_DIR, `${source}.json`);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
  fs.renameSync(tmp, file);
}

// 분 단위 창 길이를 템플릿에서 쓰는 이름으로 바꾼다.
function windowName(mins) {
  if (mins === 300) return '5h';
  if (mins === 1440) return 'daily';
  if (mins === 10080) return 'weekly';
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

// 어느 provider 가 어느 수집 경로(source)에서 오는지.
function sourceOf(provider) {
  if (provider === 'claude') return 'claude';
  if (provider === 'codex') return 'codex';
  return 'agy';
}

// VS Code 를 Dock 에서 띄우면 PATH 가 짧을 수 있어 흔한 설치 위치를 같이 뒤진다.
function resolveBin(name, override) {
  if (override) {
    const p = override.replace(/^~(?=[\\/])/, os.homedir());
    try {
      fs.accessSync(p, IS_WIN ? fs.constants.F_OK : fs.constants.X_OK);
      return p;
    } catch {
      return p;
    }
  }
  const home = os.homedir();
  const dirs = [
    ...(process.env.PATH || '').split(path.delimiter),
    ...(IS_WIN
      ? [
          process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
          process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
          path.join(home, '.local', 'bin'),
          path.join(home, '.gemini', 'bin'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.npm-global'),
        ]
      : [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          path.join(home, '.local', 'bin'),
          path.join(home, '.gemini', 'bin'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.npm-global', 'bin'),
        ]),
  ];
  const exts = IS_WIN
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .filter(Boolean)
        .concat([''])
    : [''];
  const accessMode = IS_WIN ? fs.constants.F_OK : fs.constants.X_OK;
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext);
      try {
        fs.accessSync(candidate, accessMode);
        return candidate;
      } catch {
        // 다음 후보
      }
    }
  }
  return null;
}

function needsWinShell(bin) {
  return IS_WIN && /\.(cmd|bat)$/i.test(bin);
}

// ---------- Codex ----------

function parseCodex(result) {
  const snap = (result && result.rateLimits) || {};
  const windows = {};
  for (const key of ['primary', 'secondary']) {
    const w = snap[key];
    if (!w || typeof w.usedPercent !== 'number') continue;
    const name = typeof w.windowDurationMins === 'number' ? windowName(w.windowDurationMins) : key;
    windows[name] = { used: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null };
  }
  return { codex: { windows, plan: snap.planType || null } };
}

// Codex 확장이 쓰는 것과 같은 app-server 프로토콜로 한도만 한 번 묻고 끝낸다.
function fetchCodex(bin, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      cwd: os.tmpdir(),
      shell: needsWinShell(bin),
    });
    let buf = '';
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // 이미 종료됨
      }
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('codex app-server 응답 시간 초과')), timeoutMs);
    const send = (msg) => {
      try {
        child.stdin.write(JSON.stringify(msg) + '\n');
      } catch {
        // 종료 중이면 exit 핸들러가 처리한다
      }
    };
    child.on('error', (e) => finish(e));
    child.on('exit', (code) => finish(new Error(`codex app-server 가 응답 전에 종료됨 (code ${code})`)));
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 0) {
          if (msg.error) return finish(new Error(msg.error.message || 'initialize 실패'));
          send({ method: 'initialized' });
          send({ id: 1, method: 'account/rateLimits/read' });
        } else if (msg.id === 1) {
          if (msg.error) return finish(new Error(msg.error.message || '한도 조회 실패'));
          return finish(null, parseCodex(msg.result));
        }
      }
    });
    send({
      id: 0,
      method: 'initialize',
      params: { clientInfo: { name: 'ai-usage-bar', title: 'AI Usage Bar', version: '1.0.0' } },
    });
  });
}

// ---------- Antigravity (agy) ----------

function parseAgy(json) {
  if (!json || json.status !== 'SUCCESS') {
    throw new Error(`agy usage 실패: ${(json && (json.response || json.status)) || '빈 응답'}`.trim());
  }
  const groups = (json.command && json.command.data && json.command.data.groups) || [];
  const providers = {};
  for (const group of groups) {
    for (const bucket of group.buckets || []) {
      // 버킷 id 는 "gemini-weekly", "3p-5h" 꼴이다.
      const prefix = String(bucket.id || '').split('-')[0];
      const id = prefix === 'gemini' ? 'gemini' : prefix === '3p' ? 'agy3p' : `agy${prefix}`;
      if (typeof bucket.remaining_fraction !== 'number' || !bucket.window) continue;
      const reset = Date.parse(bucket.reset_time);
      // 아직 안 쓴 창은 리셋 시각이 1970년으로 온다.
      const resetsAt = Number.isFinite(reset) && reset > Date.UTC(2000, 0, 1) ? reset : null;
      providers[id] = providers[id] || { windows: {}, group: group.name || null };
      providers[id].windows[bucket.window] = { used: (1 - bucket.remaining_fraction) * 100, resetsAt };
    }
  }
  return providers;
}

function fetchAgy(bin, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    // --log-file /dev/null: 안 주면 호출할 때마다 ~/.gemini/antigravity-cli/log 에 파일이 하나씩 쌓인다.
    execFile(
      bin,
      ['--log-file', NULL_DEVICE, 'usage', '--json'],
      { timeout: timeoutMs, cwd: os.tmpdir(), maxBuffer: 4 * 1024 * 1024, shell: needsWinShell(bin) },
      (err, stdout) => {
        if (err && !stdout) return reject(new Error(err.killed ? 'agy usage 응답 시간 초과' : err.message));
        try {
          resolve(parseAgy(JSON.parse(stdout)));
        } catch (e) {
          reject(e);
        }
      }
    );
  });
}

// ---------- Claude ----------

// 상태줄 JSON 의 rate_limits 를 기존 파일에 합친다.
// 세션이 여러 개면 오래 쉬던 세션이 옛 값을 다시 쓸 수 있으므로,
// 같은 창(리셋 시각이 같음)이면 큰 값을, 다른 창이면 리셋이 더 늦은 쪽을 남긴다.
function mergeClaude(prev, rateLimits, now) {
  const map = { five_hour: '5h', seven_day: 'weekly' };
  const base = (prev && prev.providers && prev.providers.claude && prev.providers.claude.windows) || {};
  const windows = { ...base };
  let changed = false;
  for (const [key, name] of Object.entries(map)) {
    const w = rateLimits && rateLimits[key];
    if (!w || typeof w.used_percentage !== 'number') continue;
    const incoming = { used: w.used_percentage, resetsAt: w.resets_at ? w.resets_at * 1000 : null };
    const old = windows[name];
    let pick = incoming;
    if (old && old.resetsAt && incoming.resetsAt) {
      if (Math.abs(old.resetsAt - incoming.resetsAt) < 60000) {
        pick = old.used > incoming.used ? old : incoming;
      } else if (old.resetsAt > incoming.resetsAt) {
        pick = old;
      }
    }
    if (!old || old.used !== pick.used || old.resetsAt !== pick.resetsAt) changed = true;
    windows[name] = pick;
  }
  if (!changed) return null;
  return { checkedAt: now, fetchedAt: now, error: null, providers: { claude: { windows } } };
}

// ---------- 갱신과 읽기 ----------

// 주기가 된 source 만 새로 조회해 캐시 파일을 갱신한다.
// 조회 전에 checkedAt 을 먼저 찍어 두므로 VS Code 창이 여러 개여도 한 창만 조회한다.
async function refreshSource(source, opts = {}) {
  if (source === 'claude') return false; // 상태줄 스크립트가 쓴다
  const file = cacheFile(source);
  const prev = readJson(file) || {};
  const now = Date.now();
  if (!opts.force && prev.checkedAt && now - prev.checkedAt < (opts.refreshMs || 60000)) return false;
  writeJsonAtomic(file, { ...prev, checkedAt: now });

  const binName = source === 'codex' ? 'codex' : 'agy';
  let next;
  const bin = resolveBin(binName, opts.bins && opts.bins[source]);
  if (!bin) {
    // CLI 가 설치되지 않은 경우 빨간 오류 대신 부드러운 미설치 상태로 기록한다.
    next = { ...prev, checkedAt: Date.now(), error: null, notInstalled: true };
    writeJsonAtomic(file, next);
    return true;
  }
  try {
    const providers = source === 'codex' ? await fetchCodex(bin) : await fetchAgy(bin);
    next = { checkedAt: Date.now(), fetchedAt: Date.now(), error: null, notInstalled: false, providers };
  } catch (e) {
    // 실패하면 마지막으로 성공한 값은 그대로 두고 오류만 적는다.
    next = { ...prev, checkedAt: Date.now(), error: String((e && e.message) || e), notInstalled: false };
  }
  writeJsonAtomic(file, next);
  return true;
}

// 캐시 파일 셋을 읽어 { providers, sources } 로 돌려준다.
// 리셋 시각이 이미 지난 창은 한도가 새로 찬 것이므로 0% 로 본다.
function loadAll(now = Date.now()) {
  const providers = {};
  const sources = {};
  for (const source of SOURCES) {
    const data = readJson(cacheFile(source));
    sources[source] = {
      fetchedAt: (data && data.fetchedAt) || null,
      error: (data && data.error) || null,
      notInstalled: Boolean(data && data.notInstalled),
    };
    for (const [id, p] of Object.entries((data && data.providers) || {})) {
      const windows = {};
      for (const [name, w] of Object.entries(p.windows || {})) {
        windows[name] = w.resetsAt && w.resetsAt <= now ? { used: 0, resetsAt: null } : { used: w.used, resetsAt: w.resetsAt };
      }
      providers[id] = { ...p, windows, source };
    }
  }
  return { providers, sources };
}

module.exports = {
  CACHE_DIR,
  SOURCES,
  cacheFile,
  readJson,
  writeJsonAtomic,
  windowName,
  sourceOf,
  resolveBin,
  parseCodex,
  parseAgy,
  mergeClaude,
  refreshSource,
  loadAll,
};
