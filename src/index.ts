import express from "express";
import http from "node:http";
import path from "node:path";
import { existsSync } from "node:fs";
import { WebSocketServer } from "ws";
import { MachineTracker, type MachineSnapshot, type MachineState } from "./machine";
import { alarmOptions, playAlarmSound, runningAsService, showToast } from "./alarm";

// Konfiguration: .env / Umgebungsvariablen haben Vorrang, sonst Registry.
// Die Registry-Werte setzt der MSI-Installer aus den Eingaben des Dialogs –
// deklarativ, damit keine Custom Action fehlschlagen kann.
const REGISTRY_KEY = (process.env.WASH_REGISTRY_KEY ?? "HKLM\\Software\\WaschmaschineTracking").trim();

function registryValue(name: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    const proc = Bun.spawnSync(["reg", "query", REGISTRY_KEY, "/v", name]);
    if (proc.exitCode !== 0) return undefined;
    const text = new TextDecoder().decode(proc.stdout);
    const match = text.match(/REG_SZ\s+(.+)$/m);
    return match?.[1]?.trim();
  } catch {
    return undefined;
  }
}

const SHELLY_IP = (process.env.SHELLY_PLUG_IP ?? registryValue("ShellyIp") ?? "").trim();
const SHELLY_PORT = (process.env.SHELLY_PLUG_PORT ?? registryValue("ShellyPort") ?? "80").trim();
const SHELLY_WS_URL = SHELLY_IP ? `ws://${SHELLY_IP}:${SHELLY_PORT}/rpc` : null;

const SERVER_HOST = (process.env.SERVER_HOST_ADDRESS ?? "0.0.0.0").trim();
const SERVER_PORT = Number(process.env.SERVER_HOST_PORT ?? 3210);

const HISTORY_LIMIT = 900; // 15 Minuten bei 1 Sample/s

// Waschmaschinen-Erkennung – Schwellwerte per .env überschreibbar
const machine = new MachineTracker({
  runningWatts: Number(process.env.WASH_RUNNING_WATTS ?? 15),
  doneQuietMs: Number(process.env.WASH_DONE_QUIET_MS ?? 7 * 60_000),
  minRunMs: Number(process.env.WASH_MIN_RUN_MS ?? 60_000),
});

// Prozess-Alarm (zusätzlich zur Website) – Wiederholung des Tons bis zur Quittung
const ALARM_REPEAT_MS = Number(process.env.ALARM_REPEAT_MS ?? 30_000);
let lastAlarmSoundAt = 0;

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

// ---------- Shelly WebSocket-Client ----------
// Der Plug M Gen3 schickt von sich aus keine NotifyStatus-Ereignisse (gemessen:
// 100 s ohne eine einzige Benachrichtigung, während die Leistung schwankte).
// Deshalb wird der Status jede Sekunde über dieselbe Verbindung abgefragt;
// eintreffende NotifyStatus werden zusätzlich eingemischt.

let shelly: WebSocket | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let requestId = 0;

const POLL_INTERVAL_MS = 1_000;

function requestStatus() {
  try {
    shelly?.send(JSON.stringify({ id: ++requestId, method: "Shelly.GetStatus" }));
  } catch {
    // Verbindung wird über onclose/onerror behandelt
  }
}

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
    requestStatus();
    pollTimer = setInterval(requestStatus, POLL_INTERVAL_MS);
    console.log("[shelly] verbunden.");
    broadcast();
  };

  shelly.onmessage = (ev) => {
    lastEventAt = Date.now();
    try {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === "NotifyStatus" && msg.params) {
        mergeInto(state, normalize(msg.params) as Json);
      } else if (msg.result && typeof msg.result === "object" && Object.keys(msg.result).length > 0) {
        // Antwort auf Shelly.GetStatus: vollständiger Zustand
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
    clearInterval(pollTimer);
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

// 1-Sekunden-Tick: History + Zustandserkennung der Waschmaschine
setInterval(() => {
  const now = Date.now();
  const p = currentPower();

  if (typeof p === "number") {
    history.push({ t: now, power: p });
    if (history.length > HISTORY_LIMIT) history = history.slice(-HISTORY_LIMIT);
    if (p !== lastLoggedPower) {
      lastLoggedPower = p;
      console.log(`[shelly] ${p.toFixed(1)} W`);
    }
  }

  // Ohne Verbindung zum Plug wird nichts entschieden – ein Verbindungsabbruch
  // darf nicht als "Maschine fertig" missdeutet werden.
  if (shellyConnected && typeof p === "number") {
    const before = machine.snapshot(now).state;
    machine.update(p, now);
    const after = machine.snapshot(now);
    if (after.state !== before) logMachineTransition(before, after);

    // Alarm zusätzlich zum Browser direkt aus dem Prozess (Ton + Windows-Toast)
    if (after.alarmActive) {
      if (before !== "done") {
        playAlarmSound();
        showToast("Waschmaschine fertig", `Laufzeit ${formatDuration(after.runMs)} – bitte quittieren.`);
        lastAlarmSoundAt = now;
      } else if (now - lastAlarmSoundAt >= ALARM_REPEAT_MS) {
        playAlarmSound();
        lastAlarmSoundAt = now;
      }
    }
  }

  broadcast();
}, 1_000);

function logMachineTransition(before: MachineState, after: MachineSnapshot) {
  if (after.state === "running" && before !== "running") {
    console.log(`[machine] Lauf erkannt (>= ${after.config.runningWatts} W).`);
  } else if (after.state === "settling") {
    console.log("[machine] keine Last mehr – warte auf Stillezeit.");
  } else if (after.state === "done") {
    console.log(`[machine] fertig nach ${formatDuration(after.runMs)} – Alarm bis zur Quittung.`);
  } else {
    console.log("[machine] wieder aus (Lauf zu kurz).");
  }
}

function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min ${s} s`;
}

// ---------- HTTP-Server (Express) + WebSocket für den Browser ----------

const app = express();
// In der kompilierten EXE zeigt import.meta.dir in das virtuelle Bundle ($bunfs),
// dort liegen keine Dateien – dann zählt der Ordner der EXE.
const APP_DIR = existsSync(import.meta.dir) ? import.meta.dir : path.dirname(process.execPath);
// Entwicklung: src/../public · installiert: public/ neben der EXE
const PUBLIC_DIR =
  [path.join(APP_DIR, "public"), path.join(APP_DIR, "..", "public")].find(existsSync) ??
  path.join(APP_DIR, "..", "public");
console.log(`[web] Dateien aus: ${PUBLIC_DIR}`);
app.use(express.static(PUBLIC_DIR));

// Live-Statusseite mit den Rohdaten des Plug; die Startseite ist die Alarmseite.
app.get("/status", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "status.html"));
});

app.get("/api/status", (_req, res) => {
  res.json(payload());
});

app.post("/api/acknowledge", (_req, res) => {
  machine.acknowledge();
  console.log("[machine] Alarm quittiert.");
  broadcast();
  res.json(payload());
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function payload() {
  return {
    type: "status",
    shelly: { connected: shellyConnected, lastEventAt, url: SHELLY_WS_URL },
    machine: machine.snapshot(),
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
  if (runningAsService) {
    console.log("[alarm] Dienst/Session 0 erkannt – Ton und Toast sind hier nicht möglich; das übernimmt der Agent in der Benutzersitzung.");
  } else {
    console.log(
      `[alarm] Prozess-Alarm – Ton: ${alarmOptions.sound ? "an" : "aus"}, ` +
      `Toast: ${alarmOptions.toast ? "an" : "aus"}, Wiederholung: ${ALARM_REPEAT_MS / 1000} s`,
    );
  }
});
