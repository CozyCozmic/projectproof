Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Label,
        [Parameter(Mandatory = $true)]
        [scriptblock]$Command
    )

    Write-Host "==> $Label" -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE."
    }
}

if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    throw ".NET SDK (net10.0) is not installed or not in PATH."
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "Node.js / npm is not installed or not in PATH."
}

Invoke-Native -Label "Restoring locked .NET packages..." -Command {
    dotnet restore --locked-mode
}

Invoke-Native -Label "Installing locked Angular packages..." -Command {
    npm --prefix ClientApp ci
}

Invoke-Native -Label "Building Angular production bundle..." -Command {
    npm --prefix ClientApp run build
}

Write-Host "==> Syncing built Angular assets to wwwroot..." -ForegroundColor Cyan
$BrowserDist = Join-Path $RepoRoot "ClientApp\dist\ClientApp\browser"
$WwwRoot = Join-Path $RepoRoot "wwwroot"
if (-not (Test-Path (Join-Path $BrowserDist "index.html"))) {
    throw "Expected Angular build output at $BrowserDist\index.html was not found."
}
New-Item -ItemType Directory -Force -Path $WwwRoot | Out-Null
Get-ChildItem -Path $WwwRoot -Force | Where-Object { $_.Name -ne "index.html" -or $false } | Remove-Item -Recurse -Force
Copy-Item -Path (Join-Path $BrowserDist "*") -Destination $WwwRoot -Recurse -Force

Invoke-Native -Label "Starting Proof Desk (.NET 10)..." -Command {
    dotnet run --no-restore
}