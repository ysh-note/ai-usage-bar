#!/bin/sh
# 외부 도구(vsce) 없이 ai-usage-bar.vsix 를 만든다. (CI 릴리스는 고정 버전 @vscode/vsce 를 쓴다.)
# 이름·버전·설명·태그·분류와 넣을 파일 목록은 모두 scripts/vsix-manifest.js 가 package.json 에서 읽는다.
#   VSIX_OUT=경로  출력 파일을 바꾼다(기본: 저장소 루트의 ai-usage-bar.vsix)
set -eu
cd "$(dirname "$0")/.."

command -v node >/dev/null 2>&1 || { echo "node 가 필요합니다" >&2; exit 1; }
command -v zip >/dev/null 2>&1 || { echo "zip 이 필요합니다" >&2; exit 1; }

out="${VSIX_OUT:-$PWD/ai-usage-bar.vsix}"
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
version=$(node scripts/vsix-manifest.js --version)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/extension"
for f in $(node scripts/vsix-manifest.js --files); do
  cp -R "$f" "$stage/extension/"
done

cat > "$stage/[Content_Types].xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".md" ContentType="text/markdown"/><Default Extension=".ttf" ContentType="application/x-font-ttf"/><Default Extension=".svg" ContentType="image/svg+xml"/><Default Extension=".png" ContentType="image/png"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>
XML

node scripts/vsix-manifest.js --manifest > "$stage/extension.vsixmanifest"

rm -f "$out"
(cd "$stage" && zip -q -r -X "$out" '[Content_Types].xml' extension.vsixmanifest extension)
echo "만듦: $out (v$version)"
