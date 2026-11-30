// Simuliert einen Shelly Plug M Gen3 unter ws://127.0.0.1:9999/rpc
// Start: bun run test/mock-shelly.ts
import { WebSocketServer } from "ws";

const PORT = 9999;
const wss = new WebSocketServer({ port: PORT, path: "/rpc" });

function fullStatus(power: number) {
  return {
    id: 0,
    switch: {
      "0": {
        output: true,
        apower: power,
        voltage: 230.4,
        current: power / 230,
        aenergy: { total: 50_000 + Math.round(power), by_minute: [0, 0, 0], minute_ts: 0 },
      },
    },
    wifi: { ssid: "MockWLAN", rssi: -55 },
    temperature: { "0": { tC: 39.2 } },
    sys: { uptime: 123 },
  };
}

wss.on("connection", (ws) => {
  console.log("[mock] Client verbunden:", ws.protocol || "(kein Protokoll)");

  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    if (msg.method === "Shelly.GetStatus") {
      ws.send(JSON.stringify({ id: msg.id, result: fullStatus(currentPower) }));
    }
    // Shelly.Ping einfach ignorieren
  });

  const iv = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return;
    // Simuliert eine "Waschmaschine": mal Standby (~3 W), mal Heizen (~2000 W)
    currentPower = phase === "standby" ? 3.2 : 1800 + Math.round(Math.sin(Date.now() / 3000) * 400);
    ws.send(
      JSON.stringify({
        method: "NotifyStatus",
        params: {
          "switch:0": {
            output: true,
            apower: currentPower,
            voltage: 230.4,
            current: currentPower / 230,
            aenergy: { total: 50_000 + Math.round(currentPower * 10) },
          },
          wifi: { rssi: -55 },
          "temperature:0": { tC: 39.2 },
        },
      }),
    );
  }, 1000);

  ws.on("close", () => clearInterval(iv));
});

let currentPower = 3.2;
let phase: "standby" | "heating" = "standby";

// MOCK_MODE=once  -> einmal heizen, danach dauerhaft aus (für Fertig-Alarm-Tests)
// MOCK_MODE=cycle -> dauerhaft zwischen Standby und Heizen wechseln (Default)
const MODE = (process.env.MOCK_MODE ?? "cycle") as "cycle" | "once";
const PHASE_MS = Number(process.env.MOCK_PHASE_MS ?? 8000);

if (MODE === "cycle") {
  setInterval(() => {
    phase = phase === "standby" ? "heating" : "standby";
    console.log(`[mock] Phase -> ${phase}`);
  }, PHASE_MS);
} else {
  setTimeout(() => {
    phase = "heating";
    console.log(`[mock] Phase -> heating (einziger Lauf, ${PHASE_MS} ms)`);
  }, 2000);
  setTimeout(() => {
    phase = "standby";
    console.log("[mock] Phase -> standby (Maschine fertig, bleibt aus)");
  }, 2000 + PHASE_MS);
}

console.log(`[mock] Shelly-Mock läuft auf ws://127.0.0.1:${PORT}/rpc (Modus: ${MODE})`);
