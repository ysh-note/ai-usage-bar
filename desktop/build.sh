#!/bin/sh
# QuotaRings macOS 플로팅 미니 위젯 앱(QuotaRings.app)을 Xcode 프로젝트 없이 빌드한다.
set -eu
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"

VERSION=$(node -p "require('$ROOT/package.json').version")
OUT_DIR="$PWD/build"
APP="$OUT_DIR/QuotaRings.app"
CONTENTS="$APP/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"

rm -rf "$APP"
mkdir -p "$MACOS" "$RESOURCES/helper/bin" "$RESOURCES/helper/lib"

# 1. assets/icon.png -> AppIcon.icns 생성
ICONSET="$(mktemp -d)/AppIcon.iconset"
mkdir -p "$ICONSET"
for sz in 16 32 64 128 256; do
  sips -z "$sz" "$sz" "$ROOT/assets/icon.png" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
done
cp "$ICONSET/icon_32x32.png" "$ICONSET/icon_16x16@2x.png"
cp "$ICONSET/icon_64x64.png" "$ICONSET/icon_32x32@2x.png"
cp "$ICONSET/icon_256x256.png" "$ICONSET/icon_128x128@2x.png"
cp "$ROOT/assets/icon.png" "$ICONSET/icon_256x256@2x.png"
iconutil -c icns "$ICONSET" -o "$RESOURCES/AppIcon.icns"
rm -rf "$(dirname "$ICONSET")"

# 2. 독립 실행용 캐시 갱신 헬퍼 복사
cp "$ROOT/bin/ai-usage.js" "$RESOURCES/helper/bin/"
cp "$ROOT/lib/providers.js" "$ROOT/lib/format.js" "$RESOURCES/helper/lib/"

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
