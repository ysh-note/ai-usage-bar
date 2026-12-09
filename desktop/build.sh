#!/bin/sh
# QuotaRings macOS 플로팅 미니 위젯 앱(QuotaRings.app)을 Xcode 프로젝트 없이 빌드한다.
set -eu
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"

command -v node >/dev/null 2>&1 || { echo "node 가 필요합니다(버전 읽기·아이콘 렌더링)." >&2; exit 1; }
VERSION=$(node -p "require(process.argv[1]).version" "$ROOT/package.json")
case "$VERSION" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "package.json 버전을 읽지 못함: $VERSION" >&2; exit 1 ;;
esac
OUT_DIR="$PWD/build"
APP="$OUT_DIR/QuotaRings.app"
CONTENTS="$APP/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
HELPER="$RESOURCES/helper"

rm -rf "$APP"
mkdir -p "$MACOS" "$HELPER/bin" "$HELPER/lib"

# 1. AppIcon.icns: 16 ~ 512@2x(1024px) 모든 크기를 원본 도형에서 직접 렌더링한다
#    (256px PNG 를 512px 자리에 복사하지 않음).
TMP_ICON="$(mktemp -d)"
trap 'rm -rf "$TMP_ICON"' EXIT
ICONSET="$TMP_ICON/AppIcon.iconset"
node "$ROOT/scripts/build-icon.js" --iconset "$ICONSET" >/dev/null
for f in "$ICONSET"/icon_*.png; do
  name=$(basename "$f" .png)            # icon_256x256@2x
  base=${name#icon_}; base=${base%%x*}  # 256
  want=$base
  case "$name" in *@2x) want=$((base * 2)) ;; esac
  got=$(sips -g pixelWidth "$f" | awk '/pixelWidth/ {print $2}')
  if [ "$got" != "$want" ]; then
    echo "아이콘 크기 오류: $name = ${got}px (기대 ${want}px)" >&2
    exit 1
  fi
done
iconutil -c icns "$ICONSET" -o "$RESOURCES/AppIcon.icns"

# 2. 독립 실행용 헬퍼(캐시 갱신 + Claude Code 훅 설치). bin/*.js 가 require('../lib/...') 로
#    찾으므로 helper/bin, helper/lib 구조를 그대로 유지한다.
cp "$ROOT/bin/ai-usage.js" "$ROOT/bin/claude-statusline.js" "$HELPER/bin/"
cp "$ROOT/lib/providers.js" "$ROOT/lib/format.js" "$ROOT/lib/i18n.js" "$ROOT/lib/claude-setup.js" "$HELPER/lib/"
chmod 755 "$HELPER/bin/"*.js
# lib/providers.js 가 codex app-server 에 알리는 클라이언트 버전을 읽는 곳(require('../package.json')).
node -e 'const p = require(process.argv[1]); process.stdout.write(JSON.stringify({ name: p.name, version: p.version, private: true }, null, 2) + "\n")' \
  "$ROOT/package.json" > "$HELPER/package.json"
# 번들 안에서 모듈이 빠짐없이 로드되는지 확인한다.
node -e '
  const path = require("path");
  const root = process.argv[1];
  for (const m of ["providers", "format", "i18n", "claude-setup"]) require(path.join(root, "lib", m));
  const setup = require(path.join(root, "lib", "claude-setup"));
  for (const [sub, file] of setup.HOOK_FILES) require("fs").accessSync(path.join(root, sub, file));
  const want = require(path.join(root, "package.json")).version;
  const got = require(path.join(root, "lib", "providers")).clientVersion();
  if (got !== want) throw new Error("helper clientVersion " + got + " != " + want);
' "$HELPER"

# 3. Info.plist
cat > "$CONTENTS/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>QuotaRings</string>
  <key>CFBundleDisplayName</key>
  <string>QuotaRings</string>
  <key>CFBundleIdentifier</key>
  <string>dev.ys.quotarings.desktop</string>
  <key>CFBundleVersion</key>
  <string>$VERSION</string>
  <key>CFBundleShortVersionString</key>
  <string>$VERSION</string>
  <key>CFBundleExecutable</key>
  <string>QuotaRings</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

# 4. Swift 컴파일
echo "Swift 컴파일 중..."
swiftc -O -swift-version 5 \
  -framework AppKit -framework SwiftUI \
  "$PWD/QuotaRingsApp.swift" \
  -o "$MACOS/QuotaRings"

# 5. 로컬 실행용 애드혹 서명
codesign --force --deep -s - "$APP" 2>/dev/null || true

SIZE=$(du -sh "$APP" | awk '{print $1}')
echo "완료: $APP ($SIZE)"
