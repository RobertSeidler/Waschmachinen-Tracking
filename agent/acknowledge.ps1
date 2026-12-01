<#
.SYNOPSIS
  Quittiert den Waschmaschinen-Alarm am lokalen Server.
#>
param([int]$Port = 0)

$ErrorActionPreference = "Stop"

function Get-ServerPort {
  param([int]$Fallback = 3210)
  $envFile = Join-Path $PSScriptRoot "..\.env"
  if (-not (Test-Path $envFile)) { $envFile = Join-Path $PSScriptRoot ".env" }
  if (Test-Path $envFile) {
    $line = Get-Content -Path $envFile |
      Where-Object { $_ -match '^\s*SERVER_HOST_PORT\s*=' } |
      Select-Object -First 1
    if ($line -and $line -match '=\s*(\d+)') { return [int]$matches[1] }
  }
  return $Fallback
}

if ($Port -le 0) { $Port = Get-ServerPort }

try {
  $result = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/api/acknowledge" -TimeoutSec 5
  Write-Host "Alarm quittiert. Zustand: $($result.machine.state)"
  exit 0
} catch {
  Write-Host "Quittieren fehlgeschlagen: $($_.Exception.Message)"
  exit 1
}
