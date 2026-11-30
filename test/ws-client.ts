// Testclient: verbindet sich auf den Server-WS (/ws) und loggt 3 Nachrichten.
// Start: bun run test/ws-client.ts [url]
const url = process.argv[2] ?? "ws://127.0.0.1:3210/ws";

const ws = new WebSocket(url);
let n = 0;

ws.onopen = () => console.log(`[test] WS offen: ${url}`);

ws.onmessage = (e) => {
  n++;
  const m = JSON.parse(String(e.data));
  const sw = m.state?.switch?.["0"];
  const mach = m.machine ?? {};
  console.log(
    `[test] Msg ${n}: shelly.connected=${m.shelly?.connected} ` +
    `state=${mach.state} runMs=${mach.runMs} alarm=${mach.alarmActive} ` +
    `apower=${sw?.apower} kWh=${(sw?.aenergy?.total / 1000)?.toFixed?.(3)} history=${m.history?.length}`,
  );
  if (n >= Number(process.env.TEST_MSGS ?? 3)) {
    ws.close();
    process.exit(0);
  }
};

ws.onerror = () => {
  console.error("[test] WS-Fehler – läuft der Server?");
  process.exit(1);
};

setTimeout(() => {
  console.error("[test] Timeout nach 8 s.");
  process.exit(1);
}, 8000);
