$shPath = Join-Path (Get-Location) "scripts\run.sh"
$shRaw = [System.IO.File]::ReadAllText($shPath)

$oldShBlock = @'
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
'@

$newShBlock = @'
echo "==> Starting Angular dev server (ng serve -o)..."
npm --prefix ClientApp run start -- -o &
NG_PID=$!

cleanup() {
    if kill -0 "$NG_PID" 2>/dev/null; then
        echo "==> Stopping Angular dev server..."
        kill "$NG_PID" 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM

echo "==> Starting Proof Desk (.NET 10)..."
dotnet run --no-restore
'@

if ($shRaw.Contains($oldShBlock)) {
    [System.IO.File]::WriteAllText($shPath, $shRaw.Replace($oldShBlock, $newShBlock))
}
wsl bash -n scripts/run.sh