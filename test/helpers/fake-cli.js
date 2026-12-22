'use strict';
// 테스트용 가짜 CLI. 주어진 JS 본문을 실제 node 프로세스로 실행하는 실행 파일을 만든다.
//   POSIX  : <dir>/<name>        (#!node 셰뱅, 0755)
//   Windows: <dir>/<name>.cmd    (node "<dir>\<name>.js" %* 를 부르는 배치 파일)
// Windows 에서는 lib/providers.js 의 .cmd 경로(cmd.exe /d /s /c, 이중 캐럿 이스케이프, taskkill)를
// 그대로 거치므로 PATHEXT·인용·NUL 분기를 실제로 검증한다.
const fs = require('node:fs');
const path = require('node:path');

const IS_WIN = process.platform === 'win32';

// 가짜 claude 는 `--version` 에 답하고 본문을 실행하지 않는다. version: null 이면 답하지 않는다.
function makeFakeCli(dir, name, body, { version = '2.1.354' } = {}) {
  if (name === 'claude' && version) {
    body = `if (process.argv.length === 3 && process.argv[2] === '--version') { require('fs').writeSync(1, ${JSON.stringify(`${version} (Claude Code)\n`)}); process.exit(0); }\n${body}`;
  }
  fs.mkdirSync(dir, { recursive: true });
  if (IS_WIN) {
    const js = path.join(dir, `${name}.js`);
    fs.writeFileSync(js, `${body}\n`);
    const cmd = path.join(dir, `${name}.cmd`);
    fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "%~dp0${name}.js" %*\r\n`);
    return cmd;
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
}

module.exports = { makeFakeCli, IS_WIN };
