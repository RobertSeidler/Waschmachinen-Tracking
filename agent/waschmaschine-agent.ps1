<#
.SYNOPSIS
  Alarm-Agent mit System-Tray-Icon für die Benutzersitzung.

.DESCRIPTION
  Läuft (anders als der Dienst) in der angemeldeten Sitzung und kann deshalb Ton
  abspielen, Windows-Benachrichtigungen anzeigen und ein Tray-Icon führen.
  Er fragt den lokalen Server regelmäßig nach dem Maschinenzustand, alarmiert,
  solange der Alarm nicht quittiert ist, und bietet ein Kontextmenü zum Öffnen der
  Website sowie zum Beenden/Deaktivieren des Dienstes.

.PARAMETER Port
  Port des Servers. Ohne Angabe wird SERVER_HOST_PORT aus der .env gelesen.

.PARAMETER NoTray
  Ohne Tray-Icon und ohne Fenster-Message-Loop (für Tests und Server ohne Desktop).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File waschmaschine-agent.ps1
#>
param(
  [int]$Port = 0,
  [int]$PollSeconds = 2,
  [switch]$NoTray
)

$ErrorActionPreference = "SilentlyContinue"

$ServiceName = "WaschmaschineTracking"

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
$webUri = "http://localhost:$Port"
# Klick auf den Toast öffnet die Seite, der Knopf quittiert direkt.
$ackUri = "$webUri/ack"

$logDir = Join-Path $env:LOCALAPPDATA "WaschmaschineTracking"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logFile = Join-Path $logDir "agent.log"

$script:alarmPlayer = $null
$script:lastState = $null
$script:lastServerState = $null
$script:lastSoundAt = [datetime]::MinValue
$script:toastShown = $false
$script:runNotified = $false
$script:lastStatus = $null
$script:currentColor = ""

function Write-Log {
  param([string]$Message)
  $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Add-Content -Path $logFile -Value $line
}

function Get-Status {
  try { return Invoke-RestMethod -Uri $statusUri -TimeoutSec 2 } catch { return $null }
}

function Show-Toast {
  param(
    [string]$Title,
    [string]$Body,
    [ValidateSet('alarm', 'status')][string]$Group = 'status',
    [string]$ActionContent = '',
    [string]$ActionUri = ''
  )
  try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
    # Protokoll-Aktivierung: Windows öffnet die URLs im Standardbrowser. Das
    # braucht keinen registrierten COM-Activator. Tag/Group ersetzen eine
    # frühere Meldung derselben Gruppe, statt sie zu stapeln.
    $actions = ''
    if ($ActionContent -and $ActionUri) {
      $actions = '<actions><action content="' + $ActionContent + '" activationType="protocol" arguments="' + $ActionUri + '" /></actions>'
    }
    $xml = @"
<toast launch="$webUri" activationType="protocol"><visual><binding template="ToastGeneric"><text>$Title</text><text>$Body</text></binding></visual>$actions<audio silent="true" /></toast>
"@
    $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
    $doc.LoadXml($xml)
    $toast = New-Object Windows.UI.Notifications.ToastNotification $doc
    $toast.Tag = 'waschmaschine'
    $toast.Group = $Group
    $aumid = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast)
  } catch {
    Write-Log "Toast fehlgeschlagen: $($_.Exception.Message)"
  }
}

# Nicht blockierend (Play statt PlaySync), damit Quittieren sofort greift.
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

# ---------- Dienststeuerung (benötigt Administratorrechte) ----------

function Invoke-ServiceCommand {
  param([string]$Command, [string]$Description)
  Write-Log "Dienst-Aktion: $Description"
  try {
    Start-Process -FilePath "powershell.exe" `
      -ArgumentList "-NoProfile", "-WindowStyle", "Hidden", "-Command", $Command `
      -Verb RunAs | Out-Null
  } catch {
    Write-Log "Dienst-Aktion abgebrochen: $($_.Exception.Message)"
  }
}

function Show-StatusBalloon {
  param([string]$Text)
  if ($NoTray -or $null -eq $script:notify) { return }
  $script:notify.BalloonTipTitle = "Waschmaschinen-Erkennung"
  $script:notify.BalloonTipText = $Text
  $script:notify.ShowBalloonTip(4000)
}

# ---------- Tray-Icon ----------

# Waschmaschinen-Motiv (MDI "washing-machine", Apache-2.0 – siehe ICON-LICENSE.txt)
$script:baseIconPath = Join-Path $PSScriptRoot "waschmaschine.ico"

function New-StatusIcon {
  param([System.Drawing.Color]$Color)
  $bmp = New-Object System.Drawing.Bitmap 16, 16
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  if (Test-Path $script:baseIconPath) {
    $base = New-Object System.Drawing.Icon($script:baseIconPath, 16, 16)
    $g.DrawIcon($base, (New-Object System.Drawing.Rectangle 0, 0, 16, 16))
  }

  # Statuspunkt unten rechts, mit hellem Rand für Kontrast auf hellen und dunklen Leisten
  $g.FillEllipse([System.Drawing.Brushes]::White, 8, 8, 8, 8)
  $brush = New-Object System.Drawing.SolidBrush $Color
  $g.FillEllipse($brush, 9, 9, 6, 6)

  $g.Dispose()
  $brush.Dispose()
  $handle = $bmp.GetHicon()
  $icon = [System.Drawing.Icon]::FromHandle($handle)
  $bmp.Dispose()
  return $icon
}

function Set-TrayAppearance {
  param([string]$State, [bool]$Connected, [double]$Power)
  if ($NoTray -or $null -eq $script:notify) { return }

  $color = "65909A"   # grau: unbekannt
  if (-not $Connected) { $color = "808080" }
  elseif ($State -eq "running") { $color = "3DDC84" }
  elseif ($State -eq "settling") { $color = "F0B429" }
  elseif ($State -eq "done") { $color = "FF4D4D" }

  if ($color -ne $script:currentColor) {
    $script:notify.Icon = New-StatusIcon ([System.Drawing.ColorTranslator]::FromHtml("#$color"))
    $script:currentColor = $color
  }

  $label = "Waschmaschinen-Erkennung`n"
  if (-not $Connected) { $label += "Server/Plug nicht erreichbar" }
  else {
    switch ($State) {
      "running"  { $label += ("Läuft – {0:N0} W" -f $Power) }
      "settling" { $label += ("keine Last – prüfe Fertig ({0:N0} W)" -f $Power) }
      "done"     { $label += "FERTIG – Alarm bis Quittung" }
      default    { $label += ("bereit – {0:N0} W" -f $Power) }
    }
  }
  # Tooltip darf maximal 63 Zeichen haben
  if ($label.Length -gt 63) { $label = $label.Substring(0, 63) }
  $script:notify.Text = $label
}

# ---------- Statusabfrage und Alarm ----------

function Update-FromServer {
  $status = Get-Status
  $script:lastStatus = $status

  if ($null -eq $status) {
    if ($script:lastServerState -ne "offline") {
      Write-Log "Server nicht erreichbar – warte."
      $script:lastServerState = "offline"
    }
    Stop-AlarmSound
    Set-TrayAppearance -State "idle" -Connected $false -Power 0
    return
  }

  $machine = $status.machine
  $power = 0
  if ($status.state -and $status.state.switch -and $status.state.switch."0" -and $status.state.switch."0".apower) {
    $power = [double]$status.state.switch."0".apower
  }

  if ($script:lastServerState -ne $machine.state) {
    Write-Log "Zustand: $($machine.state)"
    # Einmal pro Lauf: Meldung beim Wechsel aus "aus" nach "läuft". Pausen im
    # Programm (settling) gelten nicht als neuer Lauf.
    if ($machine.state -eq 'running' -and -not $script:runNotified) {
      Show-Toast -Title "Waschmaschine läuft" -Body "Lauf erkannt – Klick öffnet die Seite."
      Write-Log "Benachrichtigung: Lauf erkannt."
      $script:runNotified = $true
    }
    if ($machine.state -eq 'idle' -or $machine.state -eq 'done') { $script:runNotified = $false }
    $script:lastServerState = $machine.state
  }

  if ($machine.alarmActive) {
    if (-not $script:toastShown) {
      $minutes = [math]::Round([double]$machine.runMs / 60000)
      Show-Toast -Title "Waschmaschine fertig" -Body "Laufzeit ca. $minutes min – Knopf drücken oder auf die Meldung klicken." -Group 'alarm' -ActionContent 'Alarm quittieren' -ActionUri $ackUri
      Write-Log "Alarm aktiv – Ton bis zur Quittung."
      $script:toastShown = $true
      $script:lastSoundAt = [datetime]::MinValue
    }

    # Ton alle 3 Sekunden wiederholen
    if (([datetime]::Now - $script:lastSoundAt).TotalSeconds -ge 3) {
      Start-AlarmSound
      $script:lastSoundAt = [datetime]::Now
    }
  } else {
    if ($script:toastShown) { Write-Log "Alarm beendet." }
    $script:toastShown = $false
    Stop-AlarmSound
  }

  Set-TrayAppearance -State $machine.state -Connected ([bool]$status.shelly.connected) -Power $power
}

function Acknowledge-Alarm {
  try {
    Invoke-RestMethod -Method Post -Uri "$statusUri".Replace("/status", "/acknowledge") -TimeoutSec 3 | Out-Null
    Write-Log "Alarm quittiert (Tray)."
    $script:toastShown = $false
    Stop-AlarmSound
    Update-FromServer
  } catch {
    Write-Log "Quittieren fehlgeschlagen: $($_.Exception.Message)"
    Show-StatusBalloon "Quittieren fehlgeschlagen – läuft der Dienst?"
  }
}

# ---------- Ohne Tray (Tests / Server) ----------

if ($NoTray) {
  Write-Log "Agent gestartet ohne Tray (Port $Port)."
  while ($true) {
    Update-FromServer
    Start-Sleep -Seconds $PollSeconds
  }
}

# ---------- Tray-Modus ----------

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:notify = New-Object System.Windows.Forms.NotifyIcon
$script:notify.Visible = $true
$script:currentColor = ""
Set-TrayAppearance -State "idle" -Connected $false -Power 0

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$itemOpen = $menu.Items.Add("Website öffnen")
$itemOpen.add_Click({ Start-Process $webUri })

$itemAck = $menu.Items.Add("Alarm quittieren")
$itemAck.add_Click({ Acknowledge-Alarm })

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$itemStatus = $menu.Items.Add("Status: –")
$itemStatus.Enabled = $false

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$itemStop = $menu.Items.Add("Dienst beenden")
$itemStop.add_Click({
  Invoke-ServiceCommand -Command "Stop-Service -Name '$ServiceName' -Force -ErrorAction Stop" -Description "beenden"
  Start-Sleep -Seconds 2
  Update-FromServer
})

$itemStart = $menu.Items.Add("Dienst starten")
$itemStart.add_Click({
  Invoke-ServiceCommand -Command "Start-Service -Name '$ServiceName' -ErrorAction Stop" -Description "starten"
  Start-Sleep -Seconds 3
  Update-FromServer
})

$itemDisable = $menu.Items.Add("Autostart deaktivieren")
$itemDisable.add_Click({
  Invoke-ServiceCommand -Command "Stop-Service -Name '$ServiceName' -Force -ErrorAction SilentlyContinue; Set-Service -Name '$ServiceName' -StartupType Disabled" -Description "deaktivieren"
  Start-Sleep -Seconds 2
  Update-FromServer
})

$itemEnable = $menu.Items.Add("Autostart aktivieren")
$itemEnable.add_Click({
  Invoke-ServiceCommand -Command "Set-Service -Name '$ServiceName' -StartupType Automatic; Start-Service -Name '$ServiceName'" -Description "aktivieren"
  Start-Sleep -Seconds 3
  Update-FromServer
})

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$itemQuit = $menu.Items.Add("Agent beenden")
$itemQuit.add_Click({
  $script:notify.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})

$script:notify.ContextMenuStrip = $menu
$script:notify.add_DoubleClick({ Start-Process $webUri })
$script:notify.add_MouseClick({
  param($sender, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Start-Process $webUri }
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.add_Tick({
  Update-FromServer
  $st = $script:lastStatus
  if ($null -ne $st) {
    $itemStatus.Text = "Status: $($st.machine.state) – Port $Port"
    $running = $true
  } else {
    $itemStatus.Text = "Status: Dienst nicht erreichbar"
    $running = $false
  }
  # Menüpunkte passend zum Dienstzustand ein-/ausblenden
  $itemStop.Visible = $script:lastStatus -ne $null
  $itemStart.Visible = $script:lastStatus -eq $null
})
$timer.Start()

Write-Log "Agent mit Tray gestartet (Port $Port)."
[System.Windows.Forms.Application]::Run()
