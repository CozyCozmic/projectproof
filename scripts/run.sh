#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

command -v dotnet >/dev/null 2>&1 || { echo "Error: .NET SDK (net10.0) is not installed or not in PATH." >&2; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "Error: Node.js / npm is not installed or not in PATH." >&2; exit 1; }

# --- 1. .NET locked restore check ---
DOTNET_HASH_CACHE="$REPO_ROOT/obj/.restore.lock.hash"
DOTNET_ASSETS="$REPO_ROOT/obj/project.assets.json"
CURRENT_DOTNET_HASH="$(cat "$REPO_ROOT/packages.lock.json" "$REPO_ROOT"/*.csproj 2>/dev/null | sha256sum | awk '{print $1}')"

if [[ ! -f "$DOTNET_ASSETS" || ! -f "$DOTNET_HASH_CACHE" || "$(tr -d '[:space:]' < "$DOTNET_HASH_CACHE")" != "$CURRENT_DOTNET_HASH" ]]; then
  echo "==> Restoring locked .NET packages..."
  dotnet restore --locked-mode
  mkdir -p "$(dirname "$DOTNET_HASH_CACHE")"
  printf '%s' "$CURRENT_DOTNET_HASH" > "$DOTNET_HASH_CACHE"
else
  echo "==> .NET packages already match lockfile; skipping restore."
fi

# --- 2. Angular locked ci check ---
CLIENT_DIR="$REPO_ROOT/ClientApp"
NPM_LOCK="$CLIENT_DIR/package-lock.json"
NODE_MODULES="$CLIENT_DIR/node_modules"
NPM_HASH_CACHE="$NODE_MODULES/.package-lock.hash"
CURRENT_NPM_HASH="$(sha256sum "$NPM_LOCK" | awk '{print $1}')"

if [[ ! -d "$NODE_MODULES" || ! -f "$NPM_HASH_CACHE" || "$(tr -d '[:space:]' < "$NPM_HASH_CACHE")" != "$CURRENT_NPM_HASH" ]]; then
  echo "==> Installing locked Angular packages..."
  npm --prefix ClientApp ci
  mkdir -p "$NODE_MODULES"
  printf '%s' "$CURRENT_NPM_HASH" > "$NPM_HASH_CACHE"
else
  echo "==> Angular packages already match package-lock.json; skipping npm ci."
fi

# --- 3. Build Angular production bundle into wwwroot ---
echo "==> Building Angular bundle into wwwroot..."
npm --prefix ClientApp run build

DIST_DIR="$CLIENT_DIR/dist/ClientApp/browser"
if [[ ! -f "$DIST_DIR/index.html" ]]; then
  DIST_DIR="$CLIENT_DIR/dist/ClientApp"
fi
if [[ ! -f "$DIST_DIR/index.html" ]]; then
  echo "Error: Expected Angular build output index.html was not found." >&2
  exit 1
fi

WWW_ROOT="$REPO_ROOT/wwwroot"
mkdir -p "$WWW_ROOT"
find "$WWW_ROOT" -mindepth 1 ! -name 'favicon.ico' -delete
cp -R "$DIST_DIR/." "$WWW_ROOT/"

# --- 4. Start Proof Desk (.NET 10) on single port ---
echo "==> Starting Proof Desk (.NET 10)..."
dotnet run --no-restore