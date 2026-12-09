#!/usr/bin/env node
'use strict';
// scripts/package.sh 가 쓰는 .vsix 메타데이터를 package.json(+ package.nls*.json)에서 만든다.
// 이름·버전·설명·태그·분류를 여기 말고 다른 곳에 따로 적지 않으므로 vsce 로 만든 패키지와 어긋나지 않는다.
//
//   node scripts/vsix-manifest.js --files      패키지에 넣을 최상위 파일·폴더 (한 줄에 하나)
//   node scripts/vsix-manifest.js --manifest   extension.vsixmanifest XML
//   node scripts/vsix-manifest.js --version    package.json 버전

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// .vscodeignore 로 빠지지 않는 최상위 항목과 같아야 한다(test/hardening.test.js 가 확인).
const PACKAGE_FILES = [
  'package.json',
  'package.nls.json',
  'package.nls.ko.json',
  'extension.js',
  'README.md',
  'README.ko.md',
  'CHANGELOG.md',
  'LICENSE',
  'lib',
  'bin',
  'assets',
];

function xmlEsc(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
}

// "%key%" 꼴이면 기본(영어) NLS 값으로 바꾼다.
function localize(value, nls) {
  const m = /^%(.+)%$/.exec(String(value || ''));
  return m && typeof nls[m[1]] === 'string' ? nls[m[1]] : String(value || '');
}

function localizedLanguages(root) {
  const langs = fs
    .readdirSync(root)
    .map((f) => /^package\.nls\.([A-Za-z-]+)\.json$/.exec(f))
    .filter(Boolean)
    .map((m) => m[1])
    .sort();
  return ['en', ...langs.filter((l) => l !== 'en')];
}

function readMeta(root = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const nls = JSON.parse(fs.readFileSync(path.join(root, 'package.nls.json'), 'utf8'));
  for (const key of ['name', 'version', 'publisher']) {
    if (typeof pkg[key] !== 'string' || !pkg[key]) throw new Error(`package.json: missing "${key}"`);
  }
  if (!pkg.engines || typeof pkg.engines.vscode !== 'string') throw new Error('package.json: missing "engines.vscode"');
  const kind = Array.isArray(pkg.extensionKind) ? pkg.extensionKind : pkg.extensionKind ? [pkg.extensionKind] : ['workspace'];
  return {
    name: pkg.name,
    version: pkg.version,
    publisher: pkg.publisher,
    engine: pkg.engines.vscode,
    displayName: localize(pkg.displayName || pkg.name, nls),
    description: localize(pkg.description || '', nls),
    tags: Array.isArray(pkg.keywords) ? pkg.keywords : [],
    categories: Array.isArray(pkg.categories) ? pkg.categories : [],
    extensionKind: kind,
    bannerColor: (pkg.galleryBanner && pkg.galleryBanner.color) || '',
    bannerTheme: (pkg.galleryBanner && pkg.galleryBanner.theme) || '',
    icon: pkg.icon || '',
    license: pkg.license || '',
    languages: localizedLanguages(root),
  };
}

function buildManifest(meta) {
  const prop = (id, value) => `      <Property Id="${id}" Value="${xmlEsc(value)}" />`;
  const props = [
    prop('Microsoft.VisualStudio.Code.Engine', meta.engine),
    prop('Microsoft.VisualStudio.Code.ExtensionDependencies', ''),
    prop('Microsoft.VisualStudio.Code.ExtensionPack', ''),
    prop('Microsoft.VisualStudio.Code.ExtensionKind', meta.extensionKind.join(',')),
    prop('Microsoft.VisualStudio.Code.LocalizedLanguages', meta.languages.join(',')),
  ];
  if (meta.bannerColor) props.push(prop('Microsoft.VisualStudio.Services.Branding.Color', meta.bannerColor));
  if (meta.bannerTheme) props.push(prop('Microsoft.VisualStudio.Services.Branding.Theme', meta.bannerTheme));
  const assets = [
    '<Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />',
    '<Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />',
    '<Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true" />',
    '<Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true" />',
  ];
  if (meta.icon) assets.push(`<Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/${xmlEsc(meta.icon)}" Addressable="true" />`);
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">',
    '  <Metadata>',
    `    <Identity Language="en-US" Id="${xmlEsc(meta.name)}" Version="${xmlEsc(meta.version)}" Publisher="${xmlEsc(meta.publisher)}"/>`,
    `    <DisplayName>${xmlEsc(meta.displayName)}</DisplayName>`,
    `    <Description xml:space="preserve">${xmlEsc(meta.description)}</Description>`,
    `    <Tags>${xmlEsc(meta.tags.join(','))}</Tags>`,
    `    <Categories>${xmlEsc(meta.categories.join(','))}</Categories>`,
    '    <GalleryFlags>Public</GalleryFlags>',
    '    <Properties>',
    ...props,
    '    </Properties>',
    '    <License>extension/LICENSE</License>',
    meta.icon ? `    <Icon>extension/${xmlEsc(meta.icon)}</Icon>` : null,
    '  </Metadata>',
    '  <Installation>',
    '    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>',
    '  </Installation>',
    '  <Dependencies/>',
    '  <Assets>',
    ...assets.map((a) => `    ${a}`),
    '  </Assets>',
    '</PackageManifest>',
    '',
  ]
    .filter((l) => l !== null)
    .join('\n');
}

module.exports = { PACKAGE_FILES, readMeta, buildManifest, xmlEsc, localize };

if (require.main === module) {
  const arg = process.argv[2];
  if (arg === '--files') process.stdout.write(PACKAGE_FILES.join('\n') + '\n');
  else if (arg === '--manifest') process.stdout.write(buildManifest(readMeta()));
  else if (arg === '--version') process.stdout.write(readMeta().version + '\n');
  else {
    process.stderr.write('usage: vsix-manifest.js --files | --manifest | --version\n');
    process.exit(2);
  }
}
