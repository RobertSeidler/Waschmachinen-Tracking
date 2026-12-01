<#
.SYNOPSIS
  Alarm-Agent für die Benutzersitzung.

.DESCRIPTION
  Läuft (anders als der Dienst) in der angemeldeten Sitzung und kann deshalb
  Ton abspielen und Windows-Benachrichtigungen anzeigen. Er fragt den lokalen
  Server regelmäßig nach dem Maschinenzustand und alarmiert, solange der Alarm
  nicht quittiert ist.

.PARAMETER Port
  Port des Servers. Ohne Angabe wird SERVER_HOST_PORT aus der .env gelesen.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File waschmaschine-agent.ps1
#>
param(
  [int]$Port = 0,
  [int]$PollSeconds = 2
)

$ErrorActionPreference = "SilentlyContinue"

function Get-ServerPort {
  param([int]$Fallback = 3210)
  $envFile = Join-Path $PSScriptRoot ".env"
  if (Test-Path $envFile) {
    $line = Get-Content -Path $envFile |
      Where-Object { $_ -match '^\s*SERVER_HOST_PORT\s*=' } |
      Select-Object -First 1
    if ($line -and $line -match '=\s*(\d+)') { return [int]$matches[1] }
  }
  return $Fallback
}

if ($Port -le 0) { $Port = Get-ServerPort }
$statusUri = "http://127.0.0.1:$Port/api/status"

$logDir = Join-Path $env:LOCALAPPDATA "WaschmaschineTracking"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logFile = Join-Path $logDir "agent.log"

$script:alarmPlayer = $null

function Write-Log {
  param([string]$Message)
  $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Add-Content -Path $logFile -Value $line
}

function Show-AlarmToast {
  param([string]$Title, [string]$Body)
  try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
    $xml = @"
<toast><visual><binding template="ToastGeneric"><text>$Title</text><text>$Body</text></binding></visual><audio silent="true"/></toast>
"@
    $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
    $doc.LoadXml($xml)
    $toast = New-Object Windows.UI.Notifications.ToastNotification $doc
    $aumid = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast)
  } catch {
    Write-Log "Toast fehlgeschlagen: $($_.Exception.Message)"
  }
}

# Nicht blockierend (Play statt PlaySync), damit eine Quittung sofort greift.
function Start-AlarmSound {
  $wav = "C:\Windows\Media\Alarm01.wav"
  if (Test-Path $wav) {
    if ($null -eq $script:alarmPlayer) {
      $script:alarmPlayer = New-Object System.Media.SoundPlayer $wav
    }
    $script:alarmPlayer.Play()
  } else {
    [console]::beep(880, 400)
  }
}

function Stop-AlarmSound {
  if ($null -ne $script:alarmPlayer) { $script:alarmPlayer.Stop() }
}

function Get-Status {
  try { return Invoke-RestMethod -Uri $statusUri -TimeoutSec 5 } catch { return $null }
}

Write-Log "Agent gestartet (Port $Port)."
$lastServerState = $null

while ($true) {
  $status = Get-Status

  if ($null -eq $status) {
    if ($lastServerState -ne "offline") {
      Write-Log "Server nicht erreichbar – warte."
      $lastServerState = "offline"
    }
    Start-Sleep -Seconds $PollSeconds
    continue
  }

  if ($lastServerState -ne $status.machine.state) {
    Write-Log "Zustand: $($status.machine.state)"
    $lastServerState = $status.machine.state
  }

  if ($status.machine.alarmActive) {
    $minutes = [math]::Round([double]$status.machine.runMs / 60000)
    Show-AlarmToast "Waschmaschine fertig" "Laufzeit ca. $minutes min. Quittieren: http://localhost:$Port"
    Write-Log "Alarm aktiv – Ton bis zur Quittung."

    $acknowledged = $false
    while (-not $acknowledged) {
      Start-AlarmSound

      # 3 Sekunden klingeln, dabei jede Viertelsekunde die Quittung prüfen
      $checkUntil = (Get-Date).AddSeconds(3)
      while ((Get-Date) -lt $checkUntil) {
        Start-Sleep -Milliseconds 250
        $again = Get-Status
        if ($null -eq $again) { break }                 # Server weg: später erneut
        if (-not $again.machine.alarmActive) {          # quittiert
          $acknowledged = $true
          break
        }
      }
    }

    Stop-AlarmSound
    if ($acknowledged) {
      Write-Log "Alarm quittiert."
      $lastServerState = $null
    }
  }

  Start-Sleep -Seconds $PollSeconds
}
