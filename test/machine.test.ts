import { describe, expect, test } from "bun:test";
import { MachineTracker, type MachineConfig } from "../src/machine";

const cfg: MachineConfig = {
  runningWatts: 15,
  doneQuietMs: 5 * 60_000, // 5 Minuten Stille -> fertig
  minRunMs: 60_000,
};

const ON = 1500; // Watt während des Programms
const OFF = 3; // Watt im Standby

function ticker(tracker: MachineTracker, start: number) {
  return (power: number, atMs: number) => tracker.update(power, start + atMs);
}

describe("MachineTracker", () => {
  test("bleibt idle ohne Last", () => {
    const t = new MachineTracker(cfg);
    const at = ticker(t, 0);
    at(OFF, 0);
    at(OFF, 60_000);
    expect(t.snapshot(60_000).state).toBe("idle");
    expect(t.snapshot(60_000).alarmActive).toBe(false);
  });

  test("erkennt Start und misst Laufzeit live", () => {
    const t = new MachineTracker(cfg);
    const at = ticker(t, 0);
    at(OFF, 0);
    at(ON, 10_000);
    expect(t.snapshot(10_000).state).toBe("running");
    at(ON, 130_000);
    const s = t.snapshot(130_000);
    expect(s.state).toBe("running");
    expect(s.runMs).toBe(120_000);
    expect(s.startedAt).toBe(10_000);
  });

  test("Pause im Programm beendet den Lauf nicht", () => {
    const t = new MachineTracker(cfg);
    const at = ticker(t, 0);
    at(ON, 0);
    at(OFF, 120_000); // kurze Pause
    expect(t.snapshot(120_000).state).toBe("settling");
    at(ON, 180_000); // Programm läuft weiter
    expect(t.snapshot(180_000).state).toBe("running");
    at(OFF, 300_000); // Ende, danach nie wieder Last
    at(OFF, 400_000);
    expect(t.snapshot(400_000).state).toBe("settling");
  });

  test("meldet fertig und setzt Alarm nach ausreichend Stille", () => {
    const t = new MachineTracker(cfg);
    const at = ticker(t, 0);
    at(ON, 0);
    at(ON, 1_200_000); // 20 min Programm
    at(OFF, 1_210_000);
    expect(t.snapshot(1_210_000).state).toBe("settling");
    expect(t.snapshot(1_210_000).alarmActive).toBe(false);

    at(OFF, 1_500_000); // 5 min nach letzter Last
    const s = t.snapshot(1_500_000);
    expect(s.state).toBe("done");
    expect(s.alarmActive).toBe(true);
    expect(s.alarmSince).toBe(1_500_000);
    expect(s.runMs).toBe(1_200_000);
  });

  test("zu kurze Läufe lösen keinen Alarm aus", () => {
    const t = new MachineTracker(cfg);
    const at = ticker(t, 0);
    at(ON, 0);
    at(OFF, 20_000); // nur 20 s an, minRunMs ist 60 s
    at(OFF, 400_000);
    expect(t.snapshot(400_000).state).toBe("idle");
    expect(t.snapshot(400_000).alarmActive).toBe(false);
  });

  test("Alarm bleibt bis zur Quittung bestehen", () => {
    const t = new MachineTracker(cfg);
    const at = ticker(t, 0);
    at(ON, 0);
    at(ON, 600_000);
    at(OFF, 600_000);
    at(OFF, 900_000);
    expect(t.snapshot(900_000).state).toBe("done");

    // neue Last ignoriert den Alarmzustand nicht – er bleibt bis zur Quittung
    at(ON, 1_000_000);
    expect(t.snapshot(1_000_000).state).toBe("done");
    expect(t.snapshot(1_000_000).alarmActive).toBe(true);

    t.acknowledge();
    const s = t.snapshot(1_000_001);
    expect(s.state).toBe("idle");
    expect(s.alarmActive).toBe(false);
    expect(s.runMs).toBe(0);
  });

  test("nach der Quittung startet ein neuer Lauf sauber", () => {
    const t = new MachineTracker(cfg);
    const at = ticker(t, 0);
    at(ON, 0);
    at(OFF, 600_000);
    at(OFF, 900_000);
    t.acknowledge();
    at(ON, 1_000_000);
    const s = t.snapshot(1_060_000);
    expect(s.state).toBe("running");
    expect(s.startedAt).toBe(1_000_000);
    expect(s.runMs).toBe(60_000);
  });
});
