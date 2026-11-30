# shelly-waschmachine-tracking

Express-Server (Bun), der per WebSocket (`ws://<shelly-ip>/rpc`) Push-Events
(`NotifyStatus`) von einem Shelly Plug M Gen3 empfängt, daraus den Zustand der
Waschmaschine ableitet und bei Programmende einen Alarm auslöst.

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

Der Prozess muss dauerhaft laufen, damit Läufe erkannt werden. Der Alarm wird auf
der Website abgespielt – dafür muss dort ein Tab offen sein und der Ton einmal per
Klick freigegeben werden (Autoplay-Policy des Browsers).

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

- `GET /` – Live-Webseite (pusht per WebSocket auf `/ws`)
- `GET /api/status` – Shelly-Status, Maschinenzustand und Verlauf als JSON
- `POST /api/acknowledge` – quittiert den Alarm

This project was created using `bun init` in bun v1.2.8. [Bun](https://bun.sh) is a fast all-in-one JavaScript runtime.
