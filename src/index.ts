import express from "express";
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";

// Bun lädt .env automatisch in process.env
const SHELLY_IP = (process.env.SHELLY_PLUG_IP ?? "").trim();
const SHELLY_PORT = (process.env.SHELLY_PLUG_PORT ?? "80").trim();
const SHELLY_WS_URL = SHELLY_IP ? `ws://${SHELLY_IP}:${SHELLY_PORT}/rpc` : null;

const SERVER_HOST = (process.env.SERVER_HOST_ADDRESS ?? "0.0.0.0").trim();
const SERVER_PORT = Number(process.env.SERVER_HOST_PORT ?? 3000);

const HISTORY_LIMIT = 900; // 15 Minuten bei 1 Sample/s

type Json = Record<string, unknown>;

let state: Json = {};
let history: { t: number; power: number }[] = [];
let shellyConnected = false;
let lastEventAt = 0;
let lastLoggedPower: number | undefined;

// ---------- JSON-Helfer ----------
// Shelly liefert in NotifyStatus flache Keys wie "switch:0": {...},
// in GetStatus verschachtelt { switch: { "0": {...} } }. Normalisieren auf verschachtelt.

function setDeep(target: Json, keys: string[], value: unknown) {
  let cur: Json = target;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (typeof cur[k] !== "object" || cur[k] === null || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k] as Json;
  }
  cur[keys[keys.length - 1]] = value;
}

function normalize(input: unknown): unknown {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return input;
  const out: Json = {};
  for (const [k, v] of Object.entries(input as Json)) {
    if (k.includes(":")) setDeep(out, k.split(":"), normalize(v));
    else out[k] = normalize(v);
  }
  return out;
}

function mergeInto(target: Json, src: Json) {
  for (const [k, v] of Object.entries(src)) {
    const tv = target[k];
    if (
      v !== null && typeof v === "object" && !Array.isArray(v) &&
      tv !== null && typeof tv === "object" && !Array.isArray(tv)
    ) {
      mergeInto(tv as Json, v as Json);
    } else {
      target[k] = v;
    }
  }
}

function currentPower(): number | undefined {
  const sw = (state as { switch?: Record<string, Json> }).switch?.["0"];
  const p = sw?.apower;
  return typeof p === "number" ? p : undefined;
}

// ---------- Shelly WebSocket-Client (Push statt Polling) ----------

let shelly: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | undefined;

function connectShelly() {
  if (!SHELLY_WS_URL) {
    console.warn("[shelly] SHELLY_PLUG_IP ist nicht gesetzt (.env) – keine Verbindung möglich.");
    setTimeout(connectShelly, 15_000); // retry, falls .env später ergänzt wird
    return;
  }
  console.log(`[shelly] verbinde zu ${SHELLY_WS_URL} …`);
  shelly = new WebSocket(SHELLY_WS_URL);

  shelly.onopen = () => {
    shellyConnected = true;
    lastEventAt = Date.now();
    // Vollstatus einmalig anfordern, danach pusht der Plug Änderungen als NotifyStatus
    shelly!.send(JSON.stringify({ id: 1, method: "Shelly.GetStatus" }));
    pingTimer = setInterval(() => {
      try {
        shelly?.send(JSON.stringify({ id: Date.now(), method: "Shelly.Ping" }));
      } catch {
        // Verbindung wird über onclose/onerror behandelt
      }
    }, 25_000);
    console.log("[shelly] verbunden.");
    broadcast();
  };

  shelly.onmessage = (ev) => {
    lastEventAt = Date.now();
    try {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === "NotifyStatus" && msg.params) {
        mergeInto(state, normalize(msg.params) as Json);
      } else if (msg.result && typeof msg.result === "object") {
        state = normalize(msg.result) as Json;
      }
    } catch (err) {
      console.warn("[shelly] konnte Nachricht nicht parsen:", err);
    }
    broadcast();
  };

  shelly.onclose = () => {
    if (shellyConnected) console.log("[shelly] Verbindung getrennt – Reconnect in 5 s.");
    shellyConnected = false;
    clearInterval(pingTimer);
    broadcast();
    setTimeout(connectShelly, 5_000);
  };

  shelly.onerror = () => {
    try {
      shelly?.close();
    } catch {
      // close wird ohnehin über onclose behandelt
    }
  };
}

connectShelly();

// 1-Sekunden-Tick: History befüllen (damit der Chart auch bei konstantem Verbrauch läuft)
setInterval(() => {
  const p = currentPower();
  if (typeof p === "number") {
    history.push({ t: Date.now(), power: p });
    if (history.length > HISTORY_LIMIT) history = history.slice(-HISTORY_LIMIT);
    if (p !== lastLoggedPower) {
      lastLoggedPower = p;
      console.log(`[shelly] ${p.toFixed(1)} W`);
    }
  }
  broadcast();
}, 1_000);

// ---------- HTTP-Server (Express) + WebSocket für den Browser ----------

const app = express();
app.use(express.static(path.join(import.meta.dir, "..", "public")));

app.get("/api/status", (_req, res) => {
  res.json(payload());
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function payload() {
  return {
    type: "status",
    shelly: { connected: shellyConnected, lastEventAt, url: SHELLY_WS_URL },
    state,
    history,
  };
}

function broadcast() {
  const msg = JSON.stringify(payload());
  for (const client of wss.clients) {
    if (client.readyState === client.OPEN) client.send(msg);
  }
}

wss.on("connection", (ws) => {
  console.log("[web] Browser-Client verbunden.");
  ws.send(JSON.stringify(payload()));
  ws.on("close", () => console.log("[web] Browser-Client getrennt."));
});

server.listen(SERVER_PORT, SERVER_HOST, () => {
  console.log(`[web] Server läuft auf http://${SERVER_HOST}:${SERVER_PORT}`);
});
