# shelly-waschmachine-tracking

Express-Server (Bun), der per WebSocket (`ws://<shelly-ip>/rpc`) die
`NotifyStatus`-Ereignisse eines Shelly Plug M Gen3 empfängt, daraus den Zustand
der Waschmaschine ableitet und bei Programmende einen Alarm auslöst.

Push mit `src`: der Plug schickt Benachrichtigungen nur an Clients, die ihm eine
Quelle genannt haben. Der erste Frame muss deshalb ein `src` tragen:

```json
{ "id": 1, "src": "waschmaschine", "method": "Shelly.GetStatus" }
```

`src` ist eine frei wählbare Kennung des Clients – der Plug adressiert seine
Frames damit (`"dst": "waschmaschine"`); seine eigene Kennung ist
`shellyplugmg3-<mac>`. Ohne `src` bleibt die Verbindung anonym und es kommen
keine Ereignisse an, auch nicht bei stark schwankender Leistung. Als
Sicherheitsnetz wird zusätzlich alle 60 s der Vollstatus geholt, falls
Benachrichtigungen ausbleiben oder die Verbindung neu aufgebaut wurde.

## Zustandserkennung

`src/machine.ts` führt einen Zustandsautomaten über die Leistungsmessung:

| Zustand | Bedeutung |
|---|---|
| `idle` | Maschine aus – die Seite zeigt bewusst nur einen ruhigen Hinweis |
| `running` | Last über `WASH_RUNNING_WATTS`, Laufzeit läuft mit |
| `settling` | keine Last mehr – Pause im Programm oder wirklich fertig |
| `done` | `WASH_DONE_QUIET_MS` lang keine Last → Alarm bis zur Quittung |

Pausen zwischen Wasch- und Schleudergang beenden den Lauf nicht. Läufe kürzer als
`WASH_MIN_RUN_MS` gelten als Fehlauslösung. Bei getrennter Verbindung zum Plug wird
nicht entschieden – ein Netzwerkabbruch löst keinen Fehlalarm aus.

## Setup

```bash
bun install
```

IP und Port des Shelly sowie Host/Port des Servers in `.env` eintragen:

```
SHELLY_PLUG_IP = 192.168.1.50
SHELLY_PLUG_PORT = 80

SERVER_HOST_ADDRESS = 0.0.0.0
SERVER_HOST_PORT = 3000

WASH_RUNNING_WATTS = 15
WASH_DONE_QUIET_MS = 420000
WASH_MIN_RUN_MS = 60000
```

## Start

```bash
bun run start        # per .env konfiguriert, z. B. http://localhost:3000
bun run dev          # gleiche, mit --watch
```

Der Prozess muss dauerhaft laufen, damit Läufe erkannt werden (im Betrieb: als
Windows-Dienst, siehe unten).

## Alarm

Drei Kanäle, unabhängig voneinander:

1. **Website** – pulsierendes Panel mit Beep-Folge, bis „Alarm quittieren" gedrückt
   wird. Ein Tab muss offen sein, der Ton einmal per Klick freigegeben werden
   (Autoplay-Policy des Browsers).
2. **Prozess** – `ALARM_SOUND=1` / `ALARM_TOAST=1` lassen den Server selbst Ton und
   Windows-Benachrichtigung auslösen. Wirkt nur in einer angemeldeten Sitzung; ein
   Dienst (Session 0) kann weder Ton abspielen noch Toasts anzeigen.
3. **Alarm-Agent** (`agent/`) – läuft in der Benutzersitzung, fragt den Server und
   alarmiert per Ton + Windows-Toast, solange der Alarm nicht quittiert ist.
   Beim Übergang von „aus" nach „läuft" kommt einmal pro Lauf eine leise Meldung
   „Waschmaschine läuft"; ein Klick darauf öffnet die Website.
   Quittieren: Knopf „Alarm quittieren" in der Benachrichtigung, Klick auf das
   Tray-Icon (öffnet die Seite), Tray-Menü → „Alarm quittieren",
   `agent/acknowledge.cmd`, `agent/acknowledge.ps1` oder Website.

Die Benachrichtigung nutzt Protokoll-Aktivierung: der Knopf öffnet
`http://localhost:<port>/ack`, ein Klick auf die Meldung selbst die Startseite.
Beides landet im Standardbrowser und braucht keinen registrierten
COM-Activator. Alle Meldungen teilen sich `Tag`/`Group`, ersetzen sich also
gegenseitig statt sich zu stapeln.

### Tray-Icon

Der Alarm-Agent zeigt ein Icon im Infobereich. Farbe und Tooltip spiegeln den
Zustand: grau = Dienst/Plug nicht erreichbar, grün = läuft, gelb = keine Last mehr
(prüft Fertig-Erkennung), rot = fertig/Alarm.

| Bedienung | Wirkung |
|---|---|
| Doppelklick / Klick links | Website öffnen |
| Menü → Website öffnen | Website öffnen |
| Menü → Alarm quittieren | Alarm am Server quittieren |
| Menü → Dienst beenden / starten | Dienst stoppen bzw. starten (UAC) |
| Menü → Autostart deaktivieren / aktivieren | Dienst auf „Deaktiviert" bzw. „Automatisch" setzen (UAC) |
| Menü → Agent beenden | Tray-Agent schließen (startet bei der nächsten Anmeldung wieder) |

Dienst-Aktionen brauchen Administratorrechte und lösen daher eine UAC-Abfrage aus.
Ohne Tray (z. B. für Tests) läuft der Agent mit `-NoTray`.

## Windows-Dienst und Installer

| Baustein | Aufgabe |
|---|---|
| `WaschmaschineService.exe` | kompilierter Server (Erkennung + Web-Oberfläche) |
| `WaschmaschineDienst.exe` (WinSW) | Dienst-Wrapper, startet die EXE als Kindprozess |
| `agent/` | Alarm-Agent für die Benutzersitzung (Autostart) |

Der Dienst läuft in Session 0 – dort gibt es keine Audio-Session und keinen
Bildschirm. Deshalb macht der Dienst nur Erkennung und Website; Ton und
Benachrichtigungen kommen vom Agenten in der angemeldeten Sitzung.

### Bauen

Voraussetzung: WiX 5 lokal im Repo (`build/tools/wix`), die UI-Erweiterung und WinSW.

```bash
dotnet tool install --tool-path build/tools/wix wix --version 5.0.2
curl -L -o /tmp/uiext.nupkg https://www.nuget.org/api/v2/package/WixToolset.UI.wixext/5.0.2
unzip -o /tmp/uiext.nupkg -d /tmp/uiext && cp /tmp/uiext/wixext5/WixToolset.UI.wixext.dll build/tools/wix/extensions/
curl -L -o build/tools/WinSW-x64.exe https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe

bun run build          # build/dist + build/dist/WaschmaschineSetup.msi
bun run build:dist     # nur Verteilerordner, ohne MSI
```

### Release über GitHub Actions

`.github/workflows/release.yml` reagiert auf Tags der Form `v*`: der Runner holt sich
WiX und WinSW selbst, führt `bun test` aus, baut das MSI und hängt
`WaschmaschineSetup.msi` samt `SHA256SUMS.txt` an ein neues Release.

```bash
bun run version:patch  # 1.0.12 -> 1.0.13, committet die beiden Versionsdateien
bun run release        # Branch pushen, Tag v1.0.13 anlegen und pushen
```

Für größere Sprünge gibt es `version:minor` (1.0.12 → 1.1.0) und `version:major`
(1.0.12 → 2.0.0); beide setzen die niedrigeren Stellen auf 0. `bun run version`
gibt ohne Argument die aktuelle Version aus und setzt mit Argument genau diese
Version (`bun run version 1.2.0`) – ohne Argument wird nichts geändert und nichts
committet. Alle Varianten schreiben dieselbe Version in die
`package.json` und in das `Package`-Element von
`build/installer/Waschmaschine.wxs` und committen genau diese beiden Dateien unter
`release <Version>`; was sonst noch im Arbeitsbaum liegt, bleibt unangetastet –
der Workflow bricht ab, wenn Tag und
MSI-Version auseinanderlaufen. `bun run release` verweigert den Lauf
bei uncommitteten Änderungen, bei ungleichen Versionen und wenn der Tag schon
existiert; sonst pusht es den Branch, taggt und pusht den Tag. `workflow_dispatch`
(Actions → Release → Run workflow) baut nur das Artefakt und legt kein Release an;
das ist der trockene Probelauf.

Das MSI selbst bleibt aus dem Repo (`build/dist` ist ignoriert), es hängt
ausschließlich am Release.

### Was der MSI macht

- installiert nach `C:\Program Files\WaschmaschineTracking`
- **fragt im Dialog nach IP-Adresse und Port des Shelly** und legt beide als
  Registry-Werte ab (`HKLM\Software\WaschmaschineTracking`, `ShellyIp` /
  `ShellyPort`) – über „Ändern" in Apps & Features jederzeit korrigierbar
- **belegt diese Felder mit den vorhandenen Registry-Werten vor** (`RegistrySearch`
  über `AppSearch`): ein Upgrade setzt damit nicht zurück, was auf der
  Config-Seite eingetragen wurde. Die Defaults `192.168.1.50` / `80` gelten nur,
  wenn noch keine Werte in der Registry stehen.
- richtet den Dienst `WaschmaschineTracking` ein (Autostart, Neustart bei Absturz)
- trägt den Alarm-Agenten in `HKLM\...\CurrentVersion\Run` ein (Start bei Anmeldung)
- empfiehlt auf der Abschlussseite einen Neustart: der Agent startet erst bei der
  nächsten Anmeldung, vorher fehlt sein Symbol im Infobereich. Ein Neustart ist
  dafür nicht zwingend – Ab- und Anmelden genügt.

Der Run-Key wird von Windows ausschließlich bei der Anmeldung ausgewertet. Das MSI
startet den Agenten deshalb nicht selbst: Custom Actions laufen als SYSTEM in
Session 0, ein dort gestartetes Tray-Programm erscheint nie in der Benutzersitzung.

Der Server liest die Werte in dieser Reihenfolge: Umgebungsvariable / `.env` →
Registry → Default. So bleiben Entwicklung und Handbetrieb unverändert, während der
installierte Dienst ohne Dateimanipulation auskommt.

Installation und Deinstallation erfordern Administratorrechte (UAC).

### Ohne MSI

```bash
bun run build:dist
cd build/dist
./WaschmaschineDienst.exe install   # Dienst einrichten (Admin)
./WaschmaschineDienst.exe start
```

IP und Port dann in der `.env` neben der EXE eintragen (oder als Registry-Werte
unter `HKLM\Software\WaschmaschineTracking`).

## Test ohne echten Shelly

```bash
bun run mock         # simuliert Shelly auf ws://127.0.0.1:9999/rpc
bun run start        # .env zeigt bereits auf 127.0.0.1:9999 / Port 3210
bun run test:client  # prüft den WebSocket-Push an Browser-Clients
bun test             # Unit-Tests der Zustandslogik
```

Für einen Fertig-Alarm in Sekunden statt Minuten:

```bash
MOCK_MODE=once MOCK_PHASE_MS=8000 bun run mock
WASH_DONE_QUIET_MS=5000 WASH_MIN_RUN_MS=1000 bun run start
```

## API des Servers

- `GET /` – Alarmseite, die auch den Live-Zustand zeigt (pusht per WebSocket auf `/ws`)
- `GET /status` – Live-Statusseite mit den Rohdaten des Plug (Leistung, Spannung,
  Strom, Energie, Temperatur, WLAN, Leistungsverlauf), verlinkt von der Startseite
- `GET /config` – Einstellungen für Shelly-Adresse, Web-Adresse und Erkennung
- `GET /api/config` – aktuelle Werte samt Herkunft (`.env`, Registry, Default)
- `POST /api/config` – speichert die Werte; nur von `127.0.0.1`/`::1` erlaubt
- `GET /api/status` – Shelly-Status, Maschinenzustand und Verlauf als JSON
- `GET /ack` – quittiert den Alarm per Link (Knopf in der Benachrichtigung) und
  leitet auf `/` weiter
- `POST /api/acknowledge` – quittiert den Alarm

## Einstellungen im Browser

`http://<host>:3210/config` ändert alles, was sonst in der `.env` steht:
Shelly-IP und -Port, Adresse und Port der Web-Oberfläche, Erkennungsschwelle,
Stillezeit und kürzeste Laufzeit.

- gespeichert wird in der Registry unter `HKLM\Software\WaschmaschineTracking`
  (dorthin darf der Dienst als LocalSystem schreiben; im Programmverzeichnis
  bräuchte eine `.env` Adminrechte). Die Shelly-Werte heißen dort `ShellyIp` und
  `ShellyPort`, die übrigen wie ihre Umgebungsvariablen.
- Schwellwerte und Stillezeit wirken sofort; eine geänderte Shelly-Adresse baut
  die Verbindung neu auf. Adresse und Port der Web-Oberfläche brauchen einen
  Neustart des Dienstes, die Seite weist darauf hin.
- geschrieben werden darf nur von `127.0.0.1`/`::1` – lesen darf jeder im LAN.
- eine vorhandene `.env` bzw. Umgebungsvariable hat weiterhin Vorrang; die Seite
  zeigt pro Feld, woher der Wert kommt, und meldet, wenn ein gespeicherter Wert
  dadurch wirkungslos bleibt.

This project was created using `bun init` in bun v1.2.8. [Bun](https://bun.sh) is a fast all-in-one JavaScript runtime.
