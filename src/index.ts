import express from "express";
import http from "node:http";
import path from "node:path";
import { existsSync } from "node:fs";
import { WebSocketServer } from "ws";
import { MachineTracker, type MachineSnapshot, type MachineState } from "./machine";
import { alarmOptions, playAlarmSound, runningAsService, showToast } from "./alarm";
import { FIELDS, loadConfig, toFormValue, validateInput, writeRegistryValues } from "./config";

// Konfiguration: .env / Umgebungsvariablen haben Vorrang, sonst Registry, sonst Default.
// Die Config-Seite schreibt in die Registry (HKLM\Software\WaschmaschineTracking) –
// dorthin darf der Dienst als LocalSystem schreiben, ohne Adminrechte im
// Programmverzeichnis. Der Installer legt dort bereits IP und Port ab.
const startupConfig = loadConfig();

const SHELLY_IP = startupConfig.values.SHELLY_PLUG_IP;
const SHELLY_PORT = startupConfig.values.SHELLY_PLUG_PORT;
let shellyWsUrl = SHELLY_IP ? `ws://${SHELLY_IP}:${SHELLY_PORT}/rpc` : null;

const SERVER_HOST = startupConfig.values.SERVER_HOST_ADDRESS;
const SERVER_PORT = Number(startupConfig.values.SERVER_HOST_PORT);

const HISTORY_LIMIT = 900; // 15 Minuten bei 1 Sample/s

// Waschmaschinen-Erkennung – Schwellwerte zur Laufzeit über /config änderbar
const machine = new MachineTracker({
  runningWatts: Number(startupConfig.values.WASH_RUNNING_WATTS),
  doneQuietMs: Number(startupConfig.values.WASH_DONE_QUIET_MS),
  minRunMs: Number(startupConfig.values.WASH_MIN_RUN_MS),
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
// Der Plug schickt NotifyStatus-Ereignisse, sobald ein Frame mit "src" gesendet
// wurde – ohne src gilt die Verbindung als anonym und es kommt nichts an. "src"
// ist eine frei wählbare Kennung des Clients, an die der Plug seine
// Benachrichtigungen adressiert (seine eigenen Frames tragen "dst": <src>).
//
// Hauptweg ist damit der Push. Zusätzlich wird selten der Vollstatus geholt:
// als Sicherheitsnetz, falls Benachrichtigungen ausbleiben, und damit sich der
// Zustand nach einem Reconnect sicher füllt.

let shelly: WebSocket | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let requestId = 0;

const SHELLY_SRC = "waschmaschine";
const FALLBACK_POLL_MS = 60_000;

function requestStatus() {
  try {
    shelly?.send(JSON.stringify({ id: ++requestId, src: SHELLY_SRC, method: "Shelly.GetStatus" }));
  } catch {
    // Verbindung wird über onclose/onerror behandelt
  }
}

function connectShelly() {
  if (!shellyWsUrl) {
    console.warn("[shelly] SHELLY_PLUG_IP ist nicht gesetzt (.env) – keine Verbindung möglich.");
    setTimeout(connectShelly, 15_000); // retry, falls .env später ergänzt wird
    return;
  }
  console.log(`[shelly] verbinde zu ${shellyWsUrl} …`);
  shelly = new WebSocket(shellyWsUrl);

  shelly.onopen = () => {
    shellyConnected = true;
    lastEventAt = Date.now();
    // Registriert src und holt den Vollstatus; danach kommen Änderungen als Push.
    requestStatus();
    pollTimer = setInterval(requestStatus, FALLBACK_POLL_MS);
    console.log("[shelly] verbunden.");
    broadcast();
  };

  shelly.onmessage = (ev) => {
    lastEventAt = Date.now();
    try {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === "NotifyStatus" && msg.params) {
        mergeInto(state, normalize(msg.params) as Json);
      } else if (msg.method === "NotifyFullStatus" && msg.params) {
        state = normalize(msg.params) as Json;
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

// Neue Shelly-Adresse aus der Config anwenden: alte Verbindung ohne
// automatischen Reconnect schließen, dann frisch verbinden.
function reconnectShelly() {
  clearInterval(pollTimer);
  pollTimer = undefined;
  const previous = shelly;
  shelly = null;
  if (previous) {
    previous.onopen = null;
    previous.onmessage = null;
    previous.onclose = null;
    previous.onerror = null;
    try {
      previous.close();
    } catch {
      // bereits geschlossen
    }
  }
  shellyConnected = false;
  state = {};
  history = [];
  broadcast();
  connectShelly();
}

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

    // Nur beim Übergang aus "aus" nach "läuft" – Pausen im Programm (settling)
    // sind kein neuer Lauf und sollen keine Meldung auslösen.
    if (before === "idle" && after.state === "running") {
      showToast("Waschmaschine läuft", "Lauf erkannt – Klick öffnet die Seite.", {
        open: `http://localhost:${SERVER_PORT}`,
        group: "status",
      });
    }

    // Alarm zusätzlich zum Browser direkt aus dem Prozess (Ton + Windows-Toast)
    if (after.alarmActive) {
      if (before !== "done") {
        playAlarmSound();
        const base = `http://localhost:${SERVER_PORT}`;
        showToast(
          "Waschmaschine fertig",
          `Laufzeit ${formatDuration(after.runMs)} – Knopf drücken oder auf die Meldung klicken.`,
          { open: base, acknowledge: `${base}/ack`, group: "alarm" },
        );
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
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

// Live-Statusseite mit den Rohdaten des Plug; die Startseite ist die Alarmseite.
app.get("/status", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "status.html"));
});

// Favicon: dasselbe Waschmaschinen-Symbol wie im Infobereich (Tray-Icon des
// Agenten). Bewusst keine zweite Kopie im public-Ordner, damit es nur eine
// Quelle für das Symbol gibt – der Installer legt sie unter agent/ ab.
app.get("/favicon.ico", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "..", "agent", "waschmaschine.ico"), (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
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

// Quittieren per Link – für den Knopf in der Windows-Benachrichtigung.
// Bewusst GET mit Weiterleitung, damit ein Klick ohne Umweg über die Seite
// reicht; ohne aktiven Alarm passiert nichts.
app.get("/ack", (_req, res) => {
  if (machine.snapshot().alarmActive) {
    machine.acknowledge();
    console.log("[machine] Alarm per Link quittiert.");
    broadcast();
  }
  res.redirect(302, "/");
});

// ---------- Konfiguration (Seite + API) ----------
// Lesen darf jeder im LAN, speichern nur von diesem Rechner: die Registry-Werte
// gelten für den Dienst, ein Schutz gegen fremde Änderungen im WLAN ist angebracht.

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.replace(/^::ffff:/, "");
  return a === "127.0.0.1" || a === "::1";
}

function configState() {
  const loaded = loadConfig();
  return {
    fields: FIELDS.map((field) => ({
      key: field.key,
      label: field.label,
      hint: field.hint,
      unit: field.unit,
      kind: field.kind,
      min: field.min,
      max: field.max,
      value: toFormValue(field, loaded.values[field.key]),
      source: loaded.sources[field.key],
    })),
    restartRequired:
      loaded.values.SERVER_HOST_ADDRESS !== SERVER_HOST ||
      Number(loaded.values.SERVER_HOST_PORT) !== SERVER_PORT,
    running: { host: SERVER_HOST, port: SERVER_PORT },
  };
}

app.get("/config", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "config.html"));
});

app.get("/api/config", (req, res) => {
  res.json({ ...configState(), canWrite: isLoopback(req.socket.remoteAddress) });
});

app.post("/api/config", (req, res) => {
  if (!isLoopback(req.socket.remoteAddress)) {
    res.status(403).json({ ok: false, error: "Änderungen sind nur direkt auf diesem Rechner möglich." });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const values: Record<string, string> = {};
  const registryValues: Record<string, string> = {};
  const errors: Record<string, string> = {};

  for (const field of FIELDS) {
    const raw = body[field.key];
    if (typeof raw !== "string") {
      errors[field.key] = "Wert fehlt.";
      continue;
    }
    const result = validateInput(field, raw);
    if (!result.ok || result.value === undefined) {
      errors[field.key] = result.error ?? "Ungültiger Wert.";
      continue;
    }
    values[field.key] = result.value;
    registryValues[field.registryName] = result.value;
  }

  if (Object.keys(errors).length > 0) {
    res.status(400).json({ ok: false, errors });
    return;
  }

  try {
    writeRegistryValues(registryValues);
  } catch (err) {
    console.error("[config] Schreiben fehlgeschlagen:", err);
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    return;
  }

  // Eine .env bzw. echte Umgebungsvariable hat Vorrang – dann bleibt der
  // gespeicherte Wert wirkungslos, bis sie angepasst wird.
  const overridden = FIELDS.filter((field) => {
    const fromEnv = (process.env[field.key] ?? "").trim();
    return fromEnv !== "" && fromEnv !== values[field.key];
  }).map((field) => field.key);

  machine.setConfig({
    runningWatts: Number(values.WASH_RUNNING_WATTS),
    doneQuietMs: Number(values.WASH_DONE_QUIET_MS),
    minRunMs: Number(values.WASH_MIN_RUN_MS),
  });

  const nextUrl = values.SHELLY_PLUG_IP
    ? `ws://${values.SHELLY_PLUG_IP}:${values.SHELLY_PLUG_PORT}/rpc`
    : null;
  const shellyChanged =
    nextUrl !== shellyWsUrl &&
    !overridden.includes("SHELLY_PLUG_IP") &&
    !overridden.includes("SHELLY_PLUG_PORT");
  if (shellyChanged) {
    shellyWsUrl = nextUrl;
    reconnectShelly();
  }

  console.log(`[config] gespeichert: ${Object.keys(registryValues).join(", ")}`);
  res.json({
    ok: true,
    canWrite: true,
    overridden,
    shellyReconnected: shellyChanged,
    ...configState(),
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function payload() {
  return {
    type: "status",
    shelly: { connected: shellyConnected, lastEventAt, url: shellyWsUrl },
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
