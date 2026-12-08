'use strict';
// Claude Code statusLine 훅을 확장 업데이트에도 깨지지 않는 고정 경로(~/.cache/ai-usage-bar/hook)에 설치하고
// ~/.claude/settings.json 에 안전하게 연결한다.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { CACHE_DIR, resolveBin, writeJsonAtomic } = require('./providers');

function defaultPaths(home = os.homedir()) {
  const hookDir = path.join(CACHE_DIR, 'hook');
  return {
    settingsFile: path.join(home, '.claude', 'settings.json'),
    backupFile: path.join(home, '.claude', 'settings.json.ai-usage-bar.bak'),
    hookDir,
    hookScript: path.join(hookDir, 'bin', 'claude-statusline.js'),
  };
}

function quoteIfNeeded(p) {
  return /\s/.test(p) ? `"${p}"` : p;
}

function isOurStatusLineCommand(cmd) {
  if (typeof cmd !== 'string') return false;
  return /claude-statusline\.js\b/i.test(cmd);
}

function getClaudeHookStatus(opts = {}) {
  const paths = { ...defaultPaths(opts.home), ...opts };
  if (!fs.existsSync(paths.settingsFile)) {
    return { status: 'not_configured', command: null, settingsFile: paths.settingsFile, hookScript: paths.hookScript };
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(paths.settingsFile, 'utf8'));
  } catch {
    return { status: 'invalid_json', command: null, settingsFile: paths.settingsFile, hookScript: paths.hookScript };
  }
  const sl = data && data.statusLine;
  const cmd = typeof sl === 'string' ? sl : sl && typeof sl.command === 'string' ? sl.command : null;
  if (!cmd) {
    return { status: 'not_configured', command: null, settingsFile: paths.settingsFile, hookScript: paths.hookScript };
  }
  if (isOurStatusLineCommand(cmd)) {
    return { status: 'connected', command: cmd, settingsFile: paths.settingsFile, hookScript: paths.hookScript };
  }
  return { status: 'other', command: cmd, settingsFile: paths.settingsFile, hookScript: paths.hookScript };
}

function copyHookFiles(extensionRoot, hookDir) {
  const files = [
    ['bin', 'claude-statusline.js'],
    ['lib', 'providers.js'],
    ['lib', 'format.js'],
  ];
  for (const [sub, file] of files) {
    const src = path.join(extensionRoot, sub, file);
    const dst = path.join(hookDir, sub, file);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(path.join(hookDir, 'bin', 'claude-statusline.js'), 0o755);
    } catch {
      // ignore chmod errors
    }
  }
}

function installClaudeHook(extensionRoot, opts = {}) {
  const paths = { ...defaultPaths(opts.home), ...opts };
  const current = getClaudeHookStatus(paths);
  if (current.status === 'invalid_json') {
    return { ok: false, reason: 'invalid_json', settingsFile: paths.settingsFile };
  }
  if (current.status === 'other' && !opts.overwrite) {
    return { ok: false, reason: 'has_other', existingCommand: current.command, settingsFile: paths.settingsFile };
  }

  copyHookFiles(extensionRoot, paths.hookDir);

  let data = {};
  if (fs.existsSync(paths.settingsFile)) {
    const raw = fs.readFileSync(paths.settingsFile, 'utf8');
    data = JSON.parse(raw);
    if (current.status === 'other') {
      fs.writeFileSync(paths.backupFile, raw);
    }
  }

  const nodeBin = opts.nodeBin || resolveBin('node') || 'node';
  const command = `${quoteIfNeeded(nodeBin)} ${quoteIfNeeded(paths.hookScript)}`;
  data.statusLine = { type: 'command', command };
  writeJsonAtomic(paths.settingsFile, data);

  return {
    ok: true,
    command,
    hookScript: paths.hookScript,
    settingsFile: paths.settingsFile,
    backedUp: current.status === 'other' ? paths.backupFile : null,
  };
}

module.exports = {
  defaultPaths,
  getClaudeHookStatus,
  installClaudeHook,
  isOurStatusLineCommand,
};
