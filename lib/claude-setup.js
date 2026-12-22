'use strict';
// Claude Code statusLine 훅을 확장 업데이트에도 깨지지 않는 영구 사용자 데이터 폴더에 설치하고
// ~/.claude/settings.json 에 안전하게 연결한다.
//
//   POSIX   : $XDG_DATA_HOME/ai-usage-bar/hook  (기본 ~/.local/share/ai-usage-bar/hook)
//   Windows : %LOCALAPPDATA%\ai-usage-bar\hook
//   테스트   : AI_USAGE_DATA_DIR(폴더 직접 지정) 또는 AI_USAGE_HOME(홈 바꾸기)
//
// Claude 설정 폴더는 Claude Code 와 같이 CLAUDE_CONFIG_DIR 이 있으면 그 폴더, 없으면 ~/.claude 다.
//
// 예전 버전은 ~/.cache/ai-usage-bar/hook 에 설치했다. 그 경로를 가리키는 설정은 "우리 훅(예전 위치)"으로
// 알아보고 새 위치로 옮긴다.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { cacheDir, claudeConfigDir, resolveBin, writeJsonAtomic, acquireLockSync } = require('./providers');

// bin/claude-statusline.js 의 "@ai-usage-bar-hook-version N" 과 같아야 한다(테스트로 검사).
const HOOK_VERSION = 3;
const HOOK_MARKER_RE = /@ai-usage-bar-hook-version\s+(\d+)/;
const HOOK_FILES = [
  ['bin', 'claude-statusline.js'],
  ['lib', 'providers.js'],
  ['lib', 'format.js'],
  ['lib', 'i18n.js'],
];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function dataDir(env = process.env, platform = process.platform) {
  if (env.AI_USAGE_DATA_DIR) return env.AI_USAGE_DATA_DIR;
  const home = env.AI_USAGE_HOME || os.homedir();
  if (platform === 'win32') {
    const base = (!env.AI_USAGE_HOME && env.LOCALAPPDATA) || path.join(home, 'AppData', 'Local');
    return path.join(base, 'ai-usage-bar');
  }
  const xdg = !env.AI_USAGE_HOME && env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : null;
  return path.join(xdg || path.join(home, '.local', 'share'), 'ai-usage-bar');
}

// home 을 직접 주면 그 아래 .claude 를, 아니면 환경(AI_USAGE_HOME > CLAUDE_CONFIG_DIR > 홈)을 따른다.
function defaultPaths(home) {
  const hookDir = path.join(dataDir(), 'hook');
  const legacyRoot = cacheDir();
  const configDir = home ? path.join(home, '.claude') : claudeConfigDir();
  return {
    settingsFile: path.join(configDir, 'settings.json'),
    backupFile: path.join(configDir, 'settings.json.ai-usage-bar.bak'),
    // settings.json 읽기-고치기-쓰기를 VS Code 창·데스크톱 앱 사이에서 한 번에 하나만 하게 한다.
    settingsLock: path.join(path.dirname(hookDir), 'claude-settings.lock'),
    hookDir,
    hookScript: path.join(hookDir, 'bin', 'claude-statusline.js'),
    legacyHookScripts: [
      path.join(legacyRoot, 'hook', 'bin', 'claude-statusline.js'),
      path.join(legacyRoot, 'claude-statusline.js'),
    ],
  };
}

function resolvePaths(opts = {}) {
  const base = defaultPaths(opts.home);
  const paths = { ...base, ...opts };
  // hookDir 만 바꿨으면 hookScript 도 따라간다.
  if (opts.hookDir && !opts.hookScript) paths.hookScript = path.join(opts.hookDir, 'bin', 'claude-statusline.js');
  if (opts.hookDir && !opts.settingsLock) paths.settingsLock = path.join(path.dirname(opts.hookDir), 'claude-settings.lock');
  if (!Array.isArray(paths.legacyHookScripts)) paths.legacyHookScripts = base.legacyHookScripts;
  return paths;
}

// ---------- 셸 인용 ----------

// POSIX sh: 안전한 글자만 있으면 그대로, 아니면 작은따옴표로 감싸고 ' 는 '\'' 로.
function quotePosix(arg) {
  const s = String(arg);
  if (s && /^[A-Za-z0-9_\-./:@%+=,]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// Windows: Claude Code 는 명령을 Git Bash(또는 cmd)로 실행한다. Git Bash 는 따옴표 밖의 \ 를 이스케이프로
// 먹어 버리므로(C:\Users → C:Users) 경로 구분자를 / 로 바꾼다. Node·PowerShell·cmd 모두 / 경로를 받는다.
// 공백 등이 있으면 큰따옴표로 감싸고, 어느 셸에서든 해석될 수 있는 글자("%$`!)가 든 경로는 거부한다.
function quoteWindows(arg) {
  const s = String(arg).replace(/\\/g, '/');
  // eslint-disable-next-line no-control-regex
  if (/["%$`!\u0000-\u001f]/.test(s)) throw new Error(`path contains characters that cannot be safely quoted: ${s}`);
  return /^[A-Za-z0-9_\-.:/]+$/.test(s) ? s : `"${s}"`;
}

function quoteShellArg(arg, platform = process.platform) {
  return platform === 'win32' ? quoteWindows(arg) : quotePosix(arg);
}

function buildHookCommand(nodeBin, hookScript, platform = process.platform) {
  return `${quoteShellArg(nodeBin, platform)} ${quoteShellArg(hookScript, platform)}`;
}

// statusLine 명령을 단어로 나눈다(우리가 만든 명령인지 알아보는 용도라 단순한 규칙만 지원).
function splitCommand(cmd, platform = process.platform) {
  const out = [];
  let cur = '';
  let has = false;
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && platform !== 'win32' && i + 1 < cmd.length && '"\\$`'.includes(cmd[i + 1])) cur += cmd[++i];
      else cur += c;
    } else if (/\s/.test(c)) {
      if (has) out.push(cur);
      cur = '';
      has = false;
    } else if (c === '"' || (c === "'" && platform !== 'win32')) {
      quote = c;
      has = true;
    } else if (c === '\\' && platform !== 'win32' && i + 1 < cmd.length) {
      cur += cmd[++i];
      has = true;
    } else if (/[;&|<>`$()]/.test(c)) {
      return null; // 셸 연산자가 섞인 명령은 우리 것이 아니다
    } else {
      cur += c;
      has = true;
    }
  }
  if (quote) return null;
  if (has) out.push(cur);
  return out;
}

function samePath(a, b, platform = process.platform) {
  const norm = (p) => {
    const r = platform === 'win32' ? path.win32.resolve(p) : path.resolve(p);
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  if (norm(a) === norm(b)) return true;
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

// 명령이 "node <우리 훅 경로>" 이면 { kind: 'current' | 'legacy', script, node, needsRewrite } 를, 아니면 null.
// 이름만 같은 사용자 스크립트(…/claude-statusline.js)는 우리 것으로 보지 않는다.
//   needsRewrite: Windows 에서 예전 형식(\ 구분자)으로 쓴 명령. Git Bash 가 \ 를 먹으므로 / 형식으로 다시 써야 한다.
function classifyHookCommand(cmd, paths, platform = process.platform) {
  if (typeof cmd !== 'string') return null;
  const words = splitCommand(cmd.trim(), platform);
  if (!words || words.length !== 2) return null;
  const nodeName = path.basename(words[0].replace(/\\/g, '/')).toLowerCase();
  if (nodeName !== 'node' && nodeName !== 'node.exe') return null;
  const script = words[1];
  const needsRewrite = platform === 'win32' && cmd.includes('\\');
  const found = (kind, p) => ({ kind, script: p, node: words[0], needsRewrite });
  if (samePath(script, paths.hookScript, platform)) return found('current', paths.hookScript);
  for (const legacy of paths.legacyHookScripts || []) {
    if (samePath(script, legacy, platform)) return found('legacy', legacy);
  }
  return null;
}

// 명령의 node 가 절대 경로인데 그 파일이 없으면(nvm 버전 정리, Node 재설치 등) true. "node" 처럼 PATH 로 찾는 이름은 false.
function nodeBinMissing(nodeBin, platform = process.platform) {
  const abs = platform === 'win32' ? path.win32.isAbsolute(nodeBin) : path.posix.isAbsolute(nodeBin);
  if (!abs) return false;
  try {
    return !fs.statSync(nodeBin).isFile();
  } catch {
    return true;
  }
}

// "node" 처럼 이름만 적힌 명령인데 그 이름의 실행 파일을 어디에서도 찾을 수 없으면 true.
function bareNodeMissing(nodeBin, platform = process.platform) {
  if (platform !== process.platform || /[\\/]/.test(nodeBin)) return false;
  return !resolveBin(nodeBin);
}

// 훅이 실제로 돌려면 진입 스크립트가 require 하는 파일까지 모두 있어야 한다.
function hookFilesMissing(hookDir) {
  return HOOK_FILES.some(([sub, file]) => !fs.existsSync(path.join(hookDir, sub, file)));
}

function isOurStatusLineCommand(cmd, opts = {}) {
  return classifyHookCommand(cmd, resolvePaths(opts)) !== null;
}

function readHookVersion(script) {
  try {
    const fd = fs.openSync(script, 'r');
    try {
      const buf = Buffer.alloc(512);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const m = HOOK_MARKER_RE.exec(buf.toString('utf8', 0, n));
      return m ? Number(m[1]) : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

function readSettings(settingsFile) {
  if (!fs.existsSync(settingsFile)) return { exists: false, data: null };
  let raw;
  try {
    raw = fs.readFileSync(settingsFile, 'utf8');
  } catch (e) {
    return { exists: true, error: 'unreadable', message: String((e && e.message) || e) };
  }
  if (!raw.trim()) return { exists: true, data: {}, raw };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { exists: true, error: 'invalid_json' };
  }
  if (!isObj(data)) return { exists: true, error: 'invalid_shape' };
  return { exists: true, data, raw };
}

// status:
//   not_configured  statusLine 없음
//   invalid_json    settings.json 을 읽을 수 없음
//   invalid_shape   settings.json 이 JSON 객체가 아님(null, 배열, 숫자…)
//   other           다른 사람의 statusLine
//   missing         우리 훅 경로를 가리키지만 스크립트 파일이 없음
//   outdated        우리 훅이지만 예전 위치(legacy)·예전 버전이거나, 딸린 파일이 빠졌거나(filesMissing), 명령을 다시 써야 함
//                   (needsRewrite: Windows 의 예전 \ 형식, nodeMissing: 명령의 node 를 찾을 수 없음)
//   connected       우리 훅, 현재 위치, 현재 버전 이상, 훅 파일 모두 있음(더 새 앱이 설치한 훅도 연결됨이다)
function statusLineCommandOf(data) {
  const sl = data.statusLine;
  const cmd = typeof sl === 'string' ? sl : isObj(sl) && typeof sl.command === 'string' ? sl.command : null;
  return cmd && cmd.trim() ? cmd : null;
}

// 이미 읽은 settings(readSettings 결과)를 분류한다. 설치 트랜잭션 안에서 다시 읽은 값에도 같은 규칙을 쓴다.
function classifySettings(s, paths, platform) {
  const base = {
    command: null,
    settingsFile: paths.settingsFile,
    hookScript: paths.hookScript,
    legacy: false,
    installedVersion: null,
    needsRewrite: false,
    nodeMissing: false,
    filesMissing: false,
  };
  if (s.error === 'invalid_json' || s.error === 'unreadable') return { ...base, status: 'invalid_json' };
  if (s.error === 'invalid_shape') return { ...base, status: 'invalid_shape' };
  if (!s.exists) return { ...base, status: 'not_configured' };
  const cmd = statusLineCommandOf(s.data);
  if (!cmd) return { ...base, status: 'not_configured' };
  const kind = classifyHookCommand(cmd, paths, platform);
  if (!kind) return { ...base, status: 'other', command: cmd };
  const legacy = kind.kind === 'legacy';
  const needsRewrite = kind.needsRewrite;
  const nodeMissing = nodeBinMissing(kind.node, platform) || bareNodeMissing(kind.node, platform);
  if (!fs.existsSync(kind.script)) return { ...base, status: 'missing', command: cmd, legacy, needsRewrite, nodeMissing };
  const installedVersion = readHookVersion(kind.script);
  const filesMissing = !legacy && hookFilesMissing(path.dirname(path.dirname(kind.script)));
  const old = installedVersion === null || installedVersion < HOOK_VERSION;
  const status = legacy || needsRewrite || nodeMissing || filesMissing || old ? 'outdated' : 'connected';
  return { ...base, status, command: cmd, legacy, installedVersion, needsRewrite, nodeMissing, filesMissing };
}

function getClaudeHookStatus(opts = {}) {
  const paths = resolvePaths(opts);
  return classifySettings(readSettings(paths.settingsFile), paths, opts.platform || process.platform);
}

// ---------- 설치 ----------

function copyHookFiles(extensionRoot, hookDir) {
  for (const [sub, file] of HOOK_FILES) {
    const src = path.join(extensionRoot, sub, file);
    const dst = path.join(hookDir, sub, file);
    const mode = sub === 'bin' ? 0o755 : 0o644;
    writeJsonAtomic(dst, fs.readFileSync(src, 'utf8'), { mode });
  }
}

// 더 새 앱이 설치한 온전한 훅이 이미 있으면 true. 이때는 우리 파일로 덮어써 버전을 되돌리지 않는다.
function hasNewerHook(paths) {
  const v = readHookVersion(paths.hookScript);
  return v !== null && v > HOOK_VERSION && !hookFilesMissing(paths.hookDir);
}

// 설치된 훅 파일이 확장에 든 것과 다른지.
function hookFilesDiffer(extensionRoot, hookDir) {
  for (const [sub, file] of HOOK_FILES) {
    try {
      const a = fs.readFileSync(path.join(extensionRoot, sub, file));
      const b = fs.readFileSync(path.join(hookDir, sub, file));
      if (!a.equals(b)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

// settings.json 을 고친다. 심볼릭 링크면 실제 파일 자리에 쓰고(링크는 그대로), 기존 권한을 유지한다.
function writeSettings(settingsFile, data) {
  let target = settingsFile;
  let mode;
  if (fs.existsSync(settingsFile)) {
    target = fs.realpathSync(settingsFile);
    try {
      mode = fs.statSync(target).mode & 0o777;
    } catch {
      mode = undefined;
    }
  }
  writeJsonAtomic(target, JSON.stringify(data, null, 2) + '\n', mode === undefined ? {} : { mode });
  return target;
}

// opts.overwrite: 다른 statusLine 을 바꿔도 됨(사용자 승인). opts.expectedCommand: 사용자가 승인한 그 명령.
//   승인한 뒤 settings.json 이 다른 명령으로 바뀌었으면 그 명령은 승인받지 않았으므로 has_other 로 다시 묻는다.
function installClaudeHook(extensionRoot, opts = {}) {
  const paths = resolvePaths(opts);
  const platform = opts.platform || process.platform;
  const current = getClaudeHookStatus({ ...paths, platform });
  if (current.status === 'invalid_json' || current.status === 'invalid_shape') {
    return { ok: false, reason: current.status, settingsFile: paths.settingsFile };
  }
  const approved = typeof opts.expectedCommand === 'string' ? opts.expectedCommand : current.command;
  const hasOther = (st) => ({ ok: false, reason: 'has_other', existingCommand: st.command, settingsFile: paths.settingsFile });
  if (current.status === 'other' && (!opts.overwrite || current.command !== approved)) return hasOther(current);

  const nodeBin = opts.nodeBin || resolveBin('node') || 'node';
  let command;
  try {
    command = buildHookCommand(nodeBin, paths.hookScript, platform);
  } catch (e) {
    return { ok: false, reason: 'unsafe_path', message: String((e && e.message) || e), settingsFile: paths.settingsFile };
  }

  let release = null;
  try {
    // 훅 파일 복사도 잠금 안에서 한다(두 앱이 동시에 설치해 서로 다른 버전의 파일이 섞이지 않게).
    release = acquireLockSync(paths.settingsLock, { timeoutMs: opts.lockTimeoutMs === undefined ? 3000 : opts.lockTimeoutMs });
    if (!release) {
      return { ok: false, reason: 'write_failed', message: `settings are locked by another process: ${paths.settingsLock}`, settingsFile: paths.settingsFile };
    }
    // 판단 이후 파일이 바뀌었을 수 있으므로 잠금 안에서 다시 읽고 다시 분류한다.
    const s = readSettings(paths.settingsFile);
    const fresh = classifySettings(s, paths, platform);
    if (fresh.status === 'invalid_json' || fresh.status === 'invalid_shape') return { ok: false, reason: fresh.status, settingsFile: paths.settingsFile };
    // 승인받지 않은 다른 statusLine(새로 생겼거나 승인 후 바뀐 것)은 백업 없이 덮어쓰지 않는다.
    if (fresh.status === 'other' && (!opts.overwrite || fresh.command !== approved)) return hasOther(fresh);
    if (!hasNewerHook(paths)) copyHookFiles(extensionRoot, paths.hookDir);

    const data = s.data || {};
    let backedUp = null;
    if (fresh.status === 'other' && s.exists) {
      writeJsonAtomic(paths.backupFile, s.raw, { mode: 0o600 });
      backedUp = paths.backupFile;
    }
    const prevSl = data.statusLine;
    const keepExtras = isObj(prevSl) && fresh.status !== 'other' ? prevSl : {};
    data.statusLine = { ...keepExtras, type: 'command', command };
    writeSettings(paths.settingsFile, data);

    return { ok: true, command, hookScript: paths.hookScript, settingsFile: paths.settingsFile, backedUp };
  } catch (e) {
    return { ok: false, reason: 'write_failed', message: String((e && e.message) || e), settingsFile: paths.settingsFile };
  } finally {
    if (release) release();
  }
}

// 확장이 켜질 때 부른다. 이미 우리 훅이 연결되어 있으면 묻지 않고 최신으로 맞춘다.
//   - 현재 위치인데 파일 내용/버전이 다름 → 파일만 다시 복사
//   - 예전 위치(~/.cache/ai-usage-bar/…), Windows 의 예전 \ 형식 명령, 사라진 node 경로
//     → 새 위치에 설치하고 명령을 다시 쓴다
//   스크립트가 아예 사라진 경우(missing)는 사용자가 지웠을 수 있으므로 패널의 "훅 업데이트" 버튼에 맡긴다.
//   더 새 앱이 설치한 훅은 건드리지 않는다.
function ensureClaudeHookCurrent(extensionRoot, opts = {}) {
  const paths = resolvePaths(opts);
  const statusOpts = { ...paths, platform: opts.platform };
  const status = getClaudeHookStatus(statusOpts);
  if (status.status === 'outdated' && (status.legacy || status.needsRewrite || status.nodeMissing)) {
    // node 를 아예 찾을 수 없으면 다시 써도 나아지지 않는다. 켤 때마다 settings.json 을 고쳐 쓰지 않게 멈춘다.
    if (status.nodeMissing && !status.legacy && !status.needsRewrite && !opts.nodeBin && !resolveBin('node')) return { updated: false, status };
    const res = installClaudeHook(extensionRoot, opts);
    return { updated: res.ok, result: res, status: getClaudeHookStatus(statusOpts) };
  }
  const differs = () => !hasNewerHook(paths) && hookFilesDiffer(extensionRoot, paths.hookDir);
  if (status.status === 'outdated' || (status.status === 'connected' && differs())) {
    let release = null;
    try {
      release = acquireLockSync(paths.settingsLock, { timeoutMs: opts.lockTimeoutMs === undefined ? 1000 : opts.lockTimeoutMs });
      if (!release) return { updated: false, error: `settings are locked by another process: ${paths.settingsLock}`, status };
      // 기다리는 사이 다른 앱이 이미 맞춰 놓았을 수 있다.
      const updated = differs();
      if (updated) copyHookFiles(extensionRoot, paths.hookDir);
      return { updated, status: getClaudeHookStatus(statusOpts) };
    } catch (e) {
      return { updated: false, error: String((e && e.message) || e), status };
    } finally {
      if (release) release();
    }
  }
  return { updated: false, status };
}

module.exports = {
  HOOK_VERSION,
  HOOK_FILES,
  dataDir,
  defaultPaths,
  quoteShellArg,
  buildHookCommand,
  splitCommand,
  classifyHookCommand,
  nodeBinMissing,
  getClaudeHookStatus,
  installClaudeHook,
  ensureClaudeHookCurrent,
  hookFilesDiffer,
  isOurStatusLineCommand,
  readHookVersion,
};
