# shelly-waschmachine-tracking

Express-Server (Bun), der per WebSocket (`ws://<shelly-ip>/rpc`) Push-Events
(`NotifyStatus`) von einem Shelly Plug M Gen3 empfängt und die Live-Werte
(Leistung, Energie, Temperatur, WLAN …) auf einer kleinen Webseite anzeigt.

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
```

## Start

```bash
bun run start        # per .env konfiguriert, z. B. http://localhost:3000
bun run dev          # gleiche, mit --watch
```

## Test ohne echten Shelly

```bash
bun run mock         # simuliert Shelly auf ws://127.0.0.1:9999/rpc
bun run start        # .env zeigt bereits auf 127.0.0.1:9999 / Port 3210
bun run test:client  # prüft den WebSocket-Push an Browser-Clients
```

## API des Servers

- `GET /` – Live-Webseite (pusht per WebSocket auf `/ws`)
- `GET /api/status` – letzter Shelly-Status als JSON (Fallback ohne WS)

This project was created using `bun init` in bun v1.2.8. [Bun](https://bun.sh) is a fast all-in-one JavaScript runtime.
