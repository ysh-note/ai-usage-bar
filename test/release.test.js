'use strict';
// 릴리스 일관성: 버전이 모든 매니페스트에서 같고, .vsix 메타데이터는 package.json 에서만 오며,
// CI 워크플로가 최소 권한·고정 버전·자산 확인을 지키는지 확인한다. 파일을 쓰지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// Windows 체크아웃(core.autocrlf)에서도 정규식 검사가 같게 동작하도록 줄바꿈을 \n 으로 맞춘다.
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const pkg = JSON.parse(read('package.json'));

// [package] 표의 version = "..." (다른 표의 version 은 무시)
function cargoTomlVersion(toml) {
  let section = '';
  for (const line of toml.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      section = header[1].trim();
      continue;
    }
    const m = /^\s*version\s*=\s*"([^"]+)"/.exec(line);
    if (m && section === 'package') return m[1];
  }
  return null;
}

function cargoLockVersion(lock, name) {
  for (const block of lock.split(/\r?\n(?=\[\[package\]\])/)) {
    const n = /^name = "([^"]+)"$/m.exec(block);
    const v = /^version = "([^"]+)"$/m.exec(block);
    if (n && n[1] === name) return v && v[1];
  }
  return null;
}

test('버전 일치: package.json · tauri.conf.json · Cargo.toml · Cargo.lock(quotarings-desktop)', () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const tauri = JSON.parse(read('desktop-tauri', 'src-tauri', 'tauri.conf.json'));
  const toml = read('desktop-tauri', 'src-tauri', 'Cargo.toml');
  const lock = read('desktop-tauri', 'src-tauri', 'Cargo.lock');
  assert.strictEqual(/^name = "([^"]+)"/m.exec(toml)[1], 'quotarings-desktop');
  assert.deepStrictEqual(
    {
      'tauri.conf.json': tauri.version,
      'Cargo.toml': cargoTomlVersion(toml),
      'Cargo.lock': cargoLockVersion(lock, 'quotarings-desktop'),
    },
    { 'tauri.conf.json': pkg.version, 'Cargo.toml': pkg.version, 'Cargo.lock': pkg.version }
  );
});

test('버전 하드코딩 없음: codex clientInfo 는 package.json / CARGO_PKG_VERSION 에서 읽는다', () => {
  const { clientVersion } = require('../lib/providers');
  assert.strictEqual(clientVersion(), pkg.version);
  assert.match(read('lib', 'providers.js'), /clientInfo: \{[^}]*version: clientVersion\(\)/);
  assert.match(read('desktop-tauri', 'src-tauri', 'src', 'providers.rs'), /"clientInfo":\s*\{[^}]*"version":\s*env!\("CARGO_PKG_VERSION"\)/);
  // 실행 코드에 x.y.z 버전 문자열을 직접 적지 않는다(대체값 0.0.0 만 허용).
  const sources = [
    ['lib', 'providers.js'],
    ['lib', 'claude-setup.js'],
    ['extension.js'],
    ['bin', 'ai-usage.js'],
    ['bin', 'claude-statusline.js'],
    ['desktop-tauri', 'src-tauri', 'src', 'lib.rs'],
    ['desktop-tauri', 'src-tauri', 'src', 'providers.rs'],
    ['desktop-tauri', 'src-tauri', 'src', 'claude_setup.rs'],
    ['desktop-tauri', 'ui', 'app.js'],
  ];
  for (const parts of sources) {
    const literals = (read(...parts).match(/["'`]\d+\.\d+\.\d+["'`]/g) || []).filter((v) => !/0\.0\.0/.test(v));
    assert.deepStrictEqual(literals, [], parts.join('/'));
  }
});

test('CHANGELOG 에 현재 버전 항목이 있다', () => {
  assert.match(read('CHANGELOG.md'), new RegExp(`^## ${pkg.version.replace(/\./g, '\\.')}\\b`, 'm'));
});

test('package.sh 매니페스트는 package.json(+NLS) 에서만 만들어진다', () => {
  const { readMeta, buildManifest, PACKAGE_FILES, xmlEsc } = require('../scripts/vsix-manifest');
  const nls = JSON.parse(read('package.nls.json'));
  const meta = readMeta();
  const xml = buildManifest(meta);
  assert.ok(xml.includes(`<Identity Language="en-US" Id="${pkg.name}" Version="${pkg.version}" Publisher="${pkg.publisher}"/>`));
  assert.ok(xml.includes(`<DisplayName>${xmlEsc(nls.displayName)}</DisplayName>`));
  assert.ok(xml.includes(`<Description xml:space="preserve">${xmlEsc(nls.description)}</Description>`));
  assert.ok(xml.includes(`<Tags>${xmlEsc(pkg.keywords.join(','))}</Tags>`));
  assert.ok(xml.includes(`<Categories>${pkg.categories.join(',')}</Categories>`));
  assert.ok(xml.includes(`Microsoft.VisualStudio.Code.Engine" Value="${pkg.engines.vscode}"`));
  assert.ok(xml.includes(`Microsoft.VisualStudio.Code.ExtensionKind" Value="${pkg.extensionKind.join(',')}"`));
  assert.ok(xml.includes('Microsoft.VisualStudio.Code.LocalizedLanguages" Value="en,ko"'));
  assert.ok(xml.includes(`<Icon>extension/${pkg.icon}</Icon>`));
  // XML 특수문자 이스케이프
  assert.ok(buildManifest({ ...meta, displayName: 'A & <B> "C"' }).includes('<DisplayName>A &amp; &lt;B&gt; &quot;C&quot;</DisplayName>'));

  const script = read('scripts', 'package.sh');
  assert.ok(script.includes('node scripts/vsix-manifest.js --manifest'));
  assert.ok(script.includes('node scripts/vsix-manifest.js --files'));
  assert.ok(!/Version="\d/.test(script) && !/<DisplayName>/.test(script), 'package.sh 에 메타데이터를 따로 적지 않는다');

  // package.sh 가 넣는 최상위 항목 = .vscodeignore 로 빠지지 않는 최상위 항목 (vsce 결과와 같은 구성)
  for (const f of PACKAGE_FILES) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} 가 있어야 한다`);
  const ignore = read('.vscodeignore')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const ignored = (name) =>
    ignore.some((pat) => {
      const base = pat.replace(/\/\*\*$/, '');
      if (base.startsWith('*.')) return name.endsWith(base.slice(1));
      return base === name;
    });
  const tracked = ['package.json', 'package.nls.json', 'package.nls.ko.json', 'extension.js', 'README.md', 'README.ko.md', 'CHANGELOG.md', 'LICENSE', 'lib', 'bin', 'assets', 'test', 'scripts', 'docs', 'desktop', 'desktop-tauri', '.github'];
  const shipped = tracked.filter((n) => !ignored(n)).sort();
  assert.deepStrictEqual([...PACKAGE_FILES].sort(), shipped);
});

test('npm test 는 Windows·Node 20 에서도 동작하는 실행기를 쓴다', () => {
  assert.strictEqual(pkg.scripts.test, 'node scripts/run-tests.js');
  assert.ok(!/\*/.test(pkg.scripts.test), 'cmd.exe 는 glob 을 펼치지 않는다');
});

test('release.yml: 최소 권한, 고정된 액션·도구 버전, 자산 확인 후 draft → 게시', () => {
  const wf = read('.github', 'workflows', 'release.yml');
  // 최상위는 읽기 전용, 쓰기 권한은 publish 한 곳에만
  assert.match(wf, /^permissions:\n {2}contents: read$/m);
  const writes = wf.match(/contents: write/g) || [];
  assert.strictEqual(writes.length, 1);
  const publishStart = wf.indexOf('\n  publish:\n');
  const marketStart = wf.indexOf('\n  publish-marketplace:\n');
  assert.ok(publishStart > 0 && marketStart > publishStart);
  const publish = wf.slice(publishStart, marketStart);
  const market = wf.slice(marketStart);
  assert.ok(publish.includes('contents: write'));
  assert.ok(!market.includes('contents: write'));
  // 수동 실행(workflow_dispatch)을 태그에서 돌려도 게시되지 않게 push 이벤트까지 요구한다.
  assert.match(publish, /if: github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(publish, /needs: \[test-js, test-rust, build-swift, build-vsix, build-desktop\]/);
  assert.match(market, /if: github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(market, /needs: \[publish\]/);
  assert.match(market, /--skip-duplicate/);

  // 모든 액션은 커밋 SHA 로 고정
  const uses = [...wf.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 10);
  for (const u of uses) assert.match(u, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, u);

  // 도구 버전 고정 (범위·latest 금지)
  assert.match(wf, /RUST_TOOLCHAIN: '\d+\.\d+\.\d+'/);
  assert.match(wf, /VSCE_VERSION: '\d+\.\d+\.\d+'/);
  assert.match(wf, /OVSX_VERSION: '\d+\.\d+\.\d+'/);
  const tauriCli = /TAURI_CLI_VERSION: '(\d+\.\d+\.\d+)'/.exec(wf);
  assert.ok(tauriCli);
  // tauri CLI 버전은 Cargo.lock 의 tauri 크레이트와 같아야 한다.
  assert.strictEqual(tauriCli[1], cargoLockVersion(read('desktop-tauri', 'src-tauri', 'Cargo.lock'), 'tauri'));
  assert.ok(!/@latest|@stable|@main\b|@master\b/.test(wf.replace(/#.*$/gm, '')));
  assert.ok(wf.includes('cargo test --locked') && wf.includes('cargo check --locked'));
  assert.ok(wf.includes('-- --locked'), 'tauri build 도 Cargo.lock 을 지켜야 한다');

  // 테스트 게이트: JS·Rust 모두 세 OS 매트릭스
  for (const job of ['test-js', 'test-rust']) {
    const start = wf.indexOf(`\n  ${job}:`);
    assert.ok(start > 0, job);
    const next = /\n {2}[a-z][\w-]*:\n/g;
    next.lastIndex = start + 1;
    const m = next.exec(wf);
    const body = wf.slice(start, m ? m.index : undefined);
    assert.match(body, /os: \[ubuntu-latest, macos-latest, windows-latest\]/, job);
  }
  assert.ok(wf.includes('bash desktop/build.sh'));

  // 모든 자산 확인 → draft 생성 → 업로드 → 게시 순서
  for (const pat of ["'*.vsix'", "'*.dmg'", "'*-setup.exe'", "'*.msi'", "'*.deb'", "'*.AppImage'"]) assert.ok(publish.includes(pat), pat);
  const order = ['Verify every expected asset exists', 'gh release create', 'gh release upload', 'gh release edit "$TAG" --draft=false'].map((s) => publish.indexOf(s));
  assert.ok(order.every((i) => i > 0), JSON.stringify(order));
  assert.deepStrictEqual([...order].sort((a, b) => a - b), order);
  assert.match(publish, /gh release create "\$TAG" --draft/);
});

test('README: 내장 프리셋 수가 lib/profiles.js 와 같다', () => {
  const { BUILTIN_PROFILES } = require('../lib/profiles');
  const n = BUILTIN_PROFILES.length;
  const en = [...read('README.md').matchAll(/(\d+) built-in presets/g)].map((m) => Number(m[1]));
  const ko = [...read('README.ko.md').matchAll(/내장 프리셋 (\d+)종/g)].map((m) => Number(m[1]));
  assert.ok(en.length && ko.length, '두 README 모두 프리셋 수를 적어야 한다');
  for (const count of [...en, ...ko]) assert.strictEqual(count, n);
});
