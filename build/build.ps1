# Baut das Verteilerpaket in build/dist und daraus den MSI-Installer.
#   powershell -ExecutionPolicy Bypass -File build/build.ps1
#   powershell -ExecutionPolicy Bypass -File build/build.ps1 -SkipInstaller
param([switch]$SkipInstaller)

$ErrorActionPreference = "Stop"
$buildDir = $PSScriptRoot
$root = Split-Path -Parent $buildDir
$dist = Join-Path $buildDir "dist"
$wix = Join-Path $buildDir "tools\wix\wix.exe"

Set-Location $root

Write-Host "== Verteilerordner vorbereiten =="
if (Test-Path $dist) { Remove-Item $dist -Recurse -Force }
New-Item -ItemType Directory -Path $dist | Out-Null

Write-Host "== Bun-EXE kompilieren =="
bun build src/index.ts --compile --outfile (Join-Path $dist "WaschmaschineService.exe")
if ($LASTEXITCODE -ne 0) { throw "bun build fehlgeschlagen" }

Write-Host "== Dateien kopieren =="
Copy-Item -Path (Join-Path $root "public") -Destination $dist -Recurse
Copy-Item -Path (Join-Path $root "agent")   -Destination $dist -Recurse
Copy-Item -Path (Join-Path $buildDir "WaschmaschineDienst.xml") -Destination $dist
Copy-Item -Path (Join-Path $buildDir "tools\WinSW-x64.exe") -Destination (Join-Path $dist "WaschmaschineDienst.exe")
Copy-Item -Path (Join-Path $buildDir "templates\.env") -Destination (Join-Path $dist ".env")

if ($SkipInstaller) {
  Write-Host "== Fertig (ohne Installer): $dist =="
  exit 0
}

if (-not (Test-Path $wix)) {
  throw "WiX nicht gefunden: $wix – vorher 'dotnet tool install --tool-path build/tools/wix wix' ausführen."
}

Write-Host "== MSI bauen =="
& $wix build (Join-Path $buildDir "installer\Waschmaschine.wxs") -o (Join-Path $dist "WaschmaschineSetup.msi")
if ($LASTEXITCODE -ne 0) { throw "wix build fehlgeschlagen" }

Write-Host "== Fertig: $(Join-Path $dist 'WaschmaschineSetup.msi') =="
