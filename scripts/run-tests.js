#!/usr/bin/env node
'use strict';
// `node --test test/*.test.js` 는 Windows(cmd.exe 는 glob 을 펼치지 않음)와 Node 20(인자 glob 미지원)에서
// 깨지므로, 파일 목록을 직접 만들어 넘긴다. 추가 인자는 node --test 에 그대로 전달된다.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = path.join(__dirname, '..', 'test');
const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join(dir, f));
if (!files.length) {
  console.error(`no *.test.js files in ${dir}`);
  process.exit(1);
}
const res = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
if (res.error) throw res.error;
process.exit(res.status === null ? 1 : res.status);
