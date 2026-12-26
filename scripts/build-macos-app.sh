#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE_NODE=false
MAKE_ZIP=false
APP_VERSION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bundle-node)
      BUNDLE_NODE=true
      shift
      ;;
    --zip)
      MAKE_ZIP=true
      shift
      ;;
    --version)
      APP_VERSION="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

cd "$REPO_ROOT"
if [[ -z "$APP_VERSION" ]]; then
  APP_VERSION="$(node -p 'require("./package.json").version')"
fi
PROD_DEPS_SHA256="$(node --input-type=module -e 'import fs from "node:fs"; import { computeProdDepsSha256 } from "./scripts/desktop-update-sign.mjs"; console.log(computeProdDepsSha256(JSON.parse(fs.readFileSync("package.json", "utf8"))));')"
UPDATE_FEED_URL="${FORGEFLOW_UPDATE_FEED_URL:-https://github.com/briefness/forgeflow/releases/latest/download/update-manifest.json}"
UPDATE_PUBKEY="${FORGEFLOW_UPDATE_PUBKEY:-}"

echo "[forgeflow-mac] 1/5 Building Web console & Node engine (v${APP_VERSION})..."
pnpm build:web
pnpm build:server

echo "[forgeflow-mac] 2/5 Building native Swift macOS shell (Release)..."
swift build -c release --package-path "$REPO_ROOT/macos/ForgeFlowDesktop"

FINAL_APP_DIR="$REPO_ROOT/dist/macos/ForgeFlow.app"
APP_DIR="$REPO_ROOT/dist/macos/.ForgeFlow.app.staging.$$"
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
cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleLocalizations</key>
  <array>
    <string>en</string>
    <string>zh_CN</string>
  </array>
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
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
  <key>ForgeFlowShellVersion</key>
  <string>${APP_VERSION}</string>
  <key>ForgeFlowEngineVersion</key>
  <string>${APP_VERSION}</string>
  <key>ForgeFlowProdDepsSha256</key>
  <string>${PROD_DEPS_SHA256}</string>
  <key>ForgeFlowUpdateFeedURL</key>
  <string>${UPDATE_FEED_URL}</string>
  <key>ForgeFlowUpdatePublicKey</key>
  <string>${UPDATE_PUBKEY}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSMultipleInstancesProhibited</key>
  <true/>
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

# Live-safe atomic swap: preserve the running sidecar's live directory inode if ForgeFlow.app is currently open,
# and hot-sync dist/web into it so refreshing the window immediately loads updated Web assets without interruption.
if [[ -d "$FINAL_APP_DIR" ]]; then
  if [[ -d "$FINAL_APP_DIR/Contents/Resources/engine/dist/web" ]]; then
    rm -rf "$FINAL_APP_DIR/Contents/Resources/engine/dist/web"
    cp -R "$REPO_ROOT/dist/web" "$FINAL_APP_DIR/Contents/Resources/engine/dist/web"
  fi
  PREV_DIR="$REPO_ROOT/dist/macos/.ForgeFlow.app.prev"
  if [[ -d "$PREV_DIR" ]] && ! lsof +D "$PREV_DIR" >/dev/null 2>&1; then
    rm -rf "$PREV_DIR"
  elif [[ -d "$PREV_DIR" ]]; then
    mv "$PREV_DIR" "$REPO_ROOT/dist/macos/.ForgeFlow.app.prev.$(date +%s)"
  fi
  mv "$FINAL_APP_DIR" "$PREV_DIR"
fi
mv "$APP_DIR" "$FINAL_APP_DIR"
APP_DIR="$FINAL_APP_DIR"

if [[ "$MAKE_ZIP" == "true" ]]; then
  ZIP_PATH="$REPO_ROOT/dist/macos/ForgeFlow-v${APP_VERSION}-macos-arm64.zip"
  rm -f "$ZIP_PATH"
  echo "[forgeflow-mac] Creating release archive -> $ZIP_PATH"
  ditto -c -k --sequesterRsrc --keepParent "$APP_DIR" "$ZIP_PATH"
fi

echo "[forgeflow-mac] ✅ Standalone bundle ready: $APP_DIR (v${APP_VERSION})"
du -sh "$APP_DIR"
echo "[forgeflow-mac] Launch with: open \"$APP_DIR\""
