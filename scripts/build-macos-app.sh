#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE_NODE=false

for arg in "$@"; do
  case "$arg" in
    --bundle-node) BUNDLE_NODE=true ;;
  esac
done

echo "[forgeflow-mac] 1/5 Building Web console & Node engine..."
cd "$REPO_ROOT"
pnpm build:web
pnpm build:server

echo "[forgeflow-mac] 2/5 Building native Swift macOS shell (Release)..."
swift build -c release --package-path "$REPO_ROOT/macos/ForgeFlowDesktop"

APP_DIR="$REPO_ROOT/dist/macos/ForgeFlow.app"
BIN_SRC="$REPO_ROOT/macos/ForgeFlowDesktop/.build/release/ForgeFlowDesktop"
ENGINE_DIR="$APP_DIR/Contents/Resources/engine"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$ENGINE_DIR/dist"

cp "$BIN_SRC" "$APP_DIR/Contents/MacOS/ForgeFlowDesktop"
chmod +x "$APP_DIR/Contents/MacOS/ForgeFlowDesktop"

echo "[forgeflow-mac] 3/5 Generating macOS AppIcon.icns..."
swift "$REPO_ROOT/scripts/generate-macos-icon.swift" "$APP_DIR/Contents/Resources/AppIcon.icns"

echo "[forgeflow-mac] 4/5 Bundling engine, web UI, and production node_modules..."
cp -R "$REPO_ROOT/dist/server" "$ENGINE_DIR/dist/server"
cp -R "$REPO_ROOT/dist/web" "$ENGINE_DIR/dist/web"
cp "$REPO_ROOT/package.json" "$ENGINE_DIR/package.json"
cp "$REPO_ROOT/pnpm-lock.yaml" "$ENGINE_DIR/pnpm-lock.yaml"
(
  cd "$ENGINE_DIR"
  pnpm install --prod --frozen-lockfile --prefer-offline --ignore-scripts
)

if [[ "$BUNDLE_NODE" == "true" ]]; then
  NODE_BIN="$(command -v node || true)"
  if [[ -z "$NODE_BIN" ]]; then
    echo "[forgeflow-mac] ERROR: node binary not found for --bundle-node" >&2
    exit 1
  fi
  echo "[forgeflow-mac] Bundling local Node binary: $NODE_BIN"
  mkdir -p "$APP_DIR/Contents/Resources/node/bin"
  cp "$NODE_BIN" "$APP_DIR/Contents/Resources/node/bin/node"
  chmod +x "$APP_DIR/Contents/Resources/node/bin/node"
fi

echo "[forgeflow-mac] 5/5 Writing Info.plist..."
cat > "$APP_DIR/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>ForgeFlow</string>
  <key>CFBundleExecutable</key>
  <string>ForgeFlowDesktop</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>dev.forgeflow.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>ForgeFlow</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

echo "[forgeflow-mac] ✅ Standalone bundle ready: $APP_DIR"
du -sh "$APP_DIR"
echo "[forgeflow-mac] Launch with: open \"$APP_DIR\""
