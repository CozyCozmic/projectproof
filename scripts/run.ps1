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

function Get-FilesHash {
    param([string[]]$Paths)

    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        foreach ($p in $Paths) {
            if (Test-Path -LiteralPath $p) {
                $bytes = [System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $p))
                $sha.TransformBlock($bytes, 0, $bytes.Length, $null, 0) | Out-Null
            }
        }
        $sha.TransformFinalBlock([byte[]]@(), 0, 0) | Out-Null
        return ([BitConverter]::ToString($sha.Hash) -replace "-", "").ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }
}

if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    throw ".NET SDK (net10.0) is not installed or not in PATH."
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "Node.js / npm is not installed or not in PATH."
}

# --- 1. .NET locked restore check ---
$DotnetLockFiles = @((Join-Path $RepoRoot "packages.lock.json")) +
    (Get-ChildItem -Path $RepoRoot -Filter "*.csproj" -File | Select-Object -ExpandProperty FullName)
$CurrentDotnetHash = Get-FilesHash -Paths $DotnetLockFiles
$DotnetHashCache = Join-Path $RepoRoot "obj\.restore.lock.hash"
$DotnetAssetsFile = Join-Path $RepoRoot "obj\project.assets.json"

$NeedDotnetRestore = (-not (Test-Path -LiteralPath $DotnetAssetsFile)) -or
    (-not (Test-Path -LiteralPath $DotnetHashCache)) -or
    ((Get-Content -LiteralPath $DotnetHashCache -Raw).Trim() -ne $CurrentDotnetHash)

if ($NeedDotnetRestore) {
    Invoke-Native -Label "Restoring locked .NET packages..." -Command {
        dotnet restore --locked-mode
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $DotnetHashCache) | Out-Null
    Set-Content -Path $DotnetHashCache -Value $CurrentDotnetHash -NoNewline
}
else {
    Write-Host "==> .NET packages already match lockfile; skipping restore." -ForegroundColor DarkCyan
}

# --- 2. Angular locked ci check ---
$ClientAppDir = Join-Path $RepoRoot "ClientApp"
$NpmLockFile = Join-Path $ClientAppDir "package-lock.json"
$NodeModulesDir = Join-Path $ClientAppDir "node_modules"
$NpmHashCache = Join-Path $NodeModulesDir ".package-lock.hash"
$CurrentNpmHash = Get-FilesHash -Paths @($NpmLockFile)

$NeedNpmCi = (-not (Test-Path -LiteralPath $NodeModulesDir)) -or
    (-not (Test-Path -LiteralPath $NpmHashCache)) -or
    ((Get-Content -LiteralPath $NpmHashCache -Raw).Trim() -ne $CurrentNpmHash)

if ($NeedNpmCi) {
    Invoke-Native -Label "Installing locked Angular packages..." -Command {
        npm --prefix ClientApp ci
    }
    New-Item -ItemType Directory -Force -Path $NodeModulesDir | Out-Null
    Set-Content -Path $NpmHashCache -Value $CurrentNpmHash -NoNewline
}
else {
    Write-Host "==> Angular packages already match package-lock.json; skipping npm ci." -ForegroundColor DarkCyan
}

Write-Host "==> Starting Angular dev server (ng serve -o)..." -ForegroundColor Cyan
$NgProc = Invoke-Native -Label "Building Angular bundle into wwwroot..." -Command { npm --prefix ClientApp run build }; Get-ChildItem wwwroot -Exclude favicon.ico -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force; Copy-Item -Path "ClientApp\dist\ClientApp\browser\*" -Destination "wwwroot" -Recurse -Force -ErrorAction SilentlyContinue; if (-not (Test-Path "wwwroot\index.html")) { Copy-Item -Path "ClientApp\dist\ClientApp\*" -Destination "wwwroot" -Recurse -Force }

try {
    Invoke-Native -Label "Starting Proof Desk (.NET 10)..." -Command {
        dotnet run --no-restore
    }
}
finally {
    Get-Process node,projectproof -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}