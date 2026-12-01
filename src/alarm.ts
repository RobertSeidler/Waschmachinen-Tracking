// Windows-Alarm: Ton und Toast-Benachrichtigung.
// Wichtig: Ein Windows-Dienst läuft in Session 0 – dort gibt es weder Bildschirm
// noch Audio-Session, Toasts erscheinen nicht. Aufrufe sind dort wirkungslos.
import { tmpdir } from "node:os";
import path from "node:path";

const POWERSHELL = "powershell.exe";

/** True, wenn der Prozess als Dienst (Session 0) läuft. */
export const runningAsService = (process.env.SESSIONNAME ?? "").toLowerCase() === "services";

export interface AlarmOptions {
  sound: boolean;
  toast: boolean;
}

export const alarmOptions: AlarmOptions = {
  sound: (process.env.ALARM_SOUND ?? "1") !== "0" && !runningAsService,
  toast: (process.env.ALARM_TOAST ?? "1") !== "0" && !runningAsService,
};

const SOUND_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "Add-Type -AssemblyName System.Windows.Forms",
  "$player = New-Object System.Media.SoundPlayer 'C:\\Windows\\Media\\Alarm01.wav'",
  "if (Test-Path 'C:\\Windows\\Media\\Alarm01.wav') { $player.PlaySync() } else { [console]::beep(880, 400) }",
].join("\n");

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function toastScript(title: string, body: string, options: ToastOptions): string {
  // Knopf und Klick auf den Toast arbeiten mit Protokoll-Aktivierung: Windows
  // öffnet die URL im Standardbrowser. Das braucht keinen registrierten
  // COM-Activator und keinen eigenen AUMID. Tag/Group sorgen dafür, dass eine
  // neue Benachrichtigung die alte ersetzt statt sich zu stapeln.
  const open = options.open ? ` launch="${escapeXml(options.open)}" activationType="protocol"` : "";
  const action = options.acknowledge
    ? `<actions><action content="Alarm quittieren" activationType="protocol" arguments="${escapeXml(options.acknowledge)}"/></actions>`
    : "";
  const xml = `<toast${open}><visual><binding template="ToastGeneric"><text>${escapeXml(title)}</text><text>${escapeXml(body)}</text></binding></visual>${action}<audio silent="true"/></toast>`;
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null",
    "$doc = New-Object Windows.Data.Xml.Dom.XmlDocument",
    "$doc.LoadXml(@'",
    xml,
    "'@)",
    "$toast = New-Object Windows.UI.Notifications.ToastNotification $doc",
    "$toast.Tag = 'waschmaschine'",
    `$toast.Group = '${(options.group ?? "alarm").replaceAll("'", "")}'`,
    // AUMID der PowerShell-App: funktioniert ohne eigene Registrierung im Startmenü
    "$aumid = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast)",
  ].join("\n");
}

export interface ToastOptions {
  /** Klick auf den Toast selbst: öffnet die Website. */
  open?: string;
  /** Knopf "Alarm quittieren": quittiert per Link. */
  acknowledge?: string;
  /** Eigene Gruppe, damit sich Lauf- und Alarmmeldung nicht gegenseitig ersetzen. */
  group?: string;
}

function runPowerShell(script: string, label: string): void {
  const scriptPath = path.join(tmpdir(), "waschmaschine-alarm.ps1");
  Bun.write(scriptPath, script)
    .then(() =>
      Bun.spawn(
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath],
        { stdout: "ignore", stderr: "pipe" },
      ),
    )
    .then(async (proc) => {
      const code = await proc.exited;
      if (code !== 0) {
        const err = await new Response(proc.stderr).text();
        console.warn(`[alarm] ${label} fehlgeschlagen (Exit ${code}): ${err.trim().slice(0, 200)}`);
      }
    })
    .catch((err) => console.warn(`[alarm] ${label} konnte nicht gestartet werden:`, err));
}

export function playAlarmSound(): void {
  if (!alarmOptions.sound) return;
  runPowerShell(SOUND_SCRIPT, "Ton");
}

export function showToast(title: string, body: string, options: ToastOptions = {}): void {
  if (!alarmOptions.toast) return;
  runPowerShell(toastScript(title, body, options), "Benachrichtigung");
}
