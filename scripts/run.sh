#!/usr/bin/env bash
set -euo pipefail

export PATH="/usr/bin:/bin:${PATH:-}"

SCRIPT_DIR="${BASH_SOURCE[0]%/*}"
if [[ "$SCRIPT_DIR" == "${BASH_SOURCE[0]}" ]]; then
    SCRIPT_DIR="."
fi

REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT" || exit 1

if ! command -v dotnet >/dev/null 2>&1; then
    echo "Error: .NET SDK (net10.0) is not installed or not in PATH." >&2
    exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
    echo "Error: Node.js / npm is not installed or not in PATH." >&2
    exit 1
fi

echo "==> Restoring locked .NET packages..."
dotnet restore --locked-mode

echo "==> Installing locked Angular packages..."
npm --prefix ClientApp ci

echo "==> Building Angular production bundle..."
npm --prefix ClientApp run build

echo "==> Syncing built Angular assets to wwwroot..."
BROWSER_DIST="$REPO_ROOT/ClientApp/dist/ClientApp/browser"
WWW_ROOT="$REPO_ROOT/wwwroot"
if [[ ! -f "$BROWSER_DIST/index.html" ]]; then
    echo "Error: Expected Angular build output at $BROWSER_DIST/index.html was not found." >&2
    exit 1
fi
mkdir -p "$WWW_ROOT"
find "$WWW_ROOT" -mindepth 1 -delete
cp -R "$BROWSER_DIST/." "$WWW_ROOT/"

echo "==> Starting Proof Desk (.NET 10)..."
dotnet run --no-restore