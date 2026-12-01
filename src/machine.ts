// Zustandserkennung einer Waschmaschine anhand der Leistungsmessung.
// Reine Logik ohne I/O – mit injizierbarer Zeit, damit sie testbar bleibt.
//
// Ablauf:  idle ──(Last)──> running ──(keine Last)──> settling ──(Stille lang genug)──> done
//               ^                        │                                            │
//               │                        └──────────(wieder Last)─────────────────────┘
//               └─────────────────────────── Quittung ─────────────────────────────────┘

export type MachineState = "idle" | "running" | "settling" | "done";

export interface MachineConfig {
  /** Ab dieser Leistung gilt die Maschine als eingeschaltet ("hohe Last"). */
  runningWatts: number;
  /** So lange durchgehend unter der Schwelle, bis sicher "fertig" gilt. */
  doneQuietMs: number;
  /** Kürzere Läufe gelten als Fehlauslösung und lösen keinen Alarm aus. */
  minRunMs: number;
}

export interface MachineSnapshot {
  state: MachineState;
  /** Beginn des aktuellen bzw. letzten Laufs. */
  startedAt: number | null;
  /** Laufzeit bis zur letzten hohen Last (bei "running" live). */
  runMs: number;
  /** Wie lange die Leistung schon unter der Schwelle ist. */
  quietMs: number;
  alarmActive: boolean;
  alarmSince: number | null;
  config: MachineConfig;
}

export const defaultMachineConfig: MachineConfig = {
  runningWatts: 15,
  doneQuietMs: 7 * 60_000,
  minRunMs: 60_000,
};

export class MachineTracker {
  private state: MachineState = "idle";
  private startedAt: number | null = null;
  private lastHighAt: number | null = null;
  private quietSince: number | null = null;
  private alarmActive = false;
  private alarmSince: number | null = null;

  constructor(readonly config: MachineConfig = defaultMachineConfig) {}

  /** Schwellwerte im Betrieb ändern (Config-Seite), ohne den laufenden Zustand zu verlieren. */
  setConfig(patch: Partial<MachineConfig>): void {
    Object.assign(this.config, patch);
  }

  /** Ein Messwert (Watt) schaltet den Zustand weiter. */
  update(power: number | undefined, now: number = Date.now()): void {
    // Solange der Alarm nicht quittiert ist, bleibt der Zustand stehen.
    if (this.state === "done") return;

    const high = typeof power === "number" && power >= this.config.runningWatts;

    if (high) {
      if (this.state === "idle") this.startedAt = now;
      this.state = "running";
      this.quietSince = null;
      this.lastHighAt = now;
      return;
    }

    if (this.state === "running") {
      // Lauf unterbrochen: erst einmal abwarten, ob es nur eine Pause im Programm ist.
      // Die Stille zählt ab der letzten hohen Last, nicht ab dem ersten Messwert darunter.
      this.state = "settling";
      this.quietSince = this.lastHighAt ?? now;
      return;
    }

    if (this.state === "settling" && this.quietSince !== null) {
      if (now - this.quietSince < this.config.doneQuietMs) return;

      const runMs = this.currentRunMs(now);
      if (runMs >= this.config.minRunMs) {
        this.state = "done";
        this.alarmActive = true;
        this.alarmSince = now;
      } else {
        this.reset();
      }
    }
  }

  /** Alarm quittieren – danach ist die Maschine wieder "aus". */
  acknowledge(): void {
    if (this.state === "done") this.reset();
  }

  snapshot(now: number = Date.now()): MachineSnapshot {
    return {
      state: this.state,
      startedAt: this.startedAt,
      runMs: this.currentRunMs(now),
      quietMs: this.quietSince === null ? 0 : Math.max(0, now - this.quietSince),
      alarmActive: this.alarmActive,
      alarmSince: this.alarmSince,
      config: this.config,
    };
  }

  private currentRunMs(now: number): number {
    if (this.startedAt === null) return 0;
    if (this.state === "running") return Math.max(0, now - this.startedAt);
    if (this.lastHighAt === null) return 0;
    return Math.max(0, this.lastHighAt - this.startedAt);
  }

  private reset(): void {
    this.state = "idle";
    this.startedAt = null;
    this.lastHighAt = null;
    this.quietSince = null;
    this.alarmActive = false;
    this.alarmSince = null;
  }
}
