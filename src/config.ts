// Konfiguration der Waschmaschinen-Erkennung.
//
// Reihenfolge beim Lesen: Umgebungsvariable bzw. .env → Registry → Default.
// Geschrieben wird ausschließlich in die Registry (HKLM\Software\WaschmaschineTracking):
// dort darf der Dienst als LocalSystem schreiben, ohne dass im Programmverzeichnis
// Adminrechte nötig wären. In der Entwicklung überstimmt eine vorhandene .env die
// Registry – die Config-Seite weist darauf hin.

export const REGISTRY_KEY = (process.env.WASH_REGISTRY_KEY ?? "HKLM\\Software\\WaschmaschineTracking").trim();

export type ConfigSource = "env" | "registry" | "default";

export type ConfigKey =
  | "SHELLY_PLUG_IP"
  | "SHELLY_PLUG_PORT"
  | "SERVER_HOST_ADDRESS"
  | "SERVER_HOST_PORT"
  | "WASH_RUNNING_WATTS"
  | "WASH_DONE_QUIET_MS"
  | "WASH_MIN_RUN_MS";

/** Wirksame Werte – jeder Schlüssel genau einmal vorhanden. */
export type ConfigValues = Record<ConfigKey, string>;

export interface FieldDef {
  /** Name der Umgebungsvariablen und Schlüssel im Formular. */
  key: ConfigKey;
  /** Wertname in der Registry (Shelly-Werte heißen dort anders, damit der Installer passt). */
  registryName: string;
  label: string;
  hint: string;
  defaultValue: string;
  /** "text" oder "int" – bestimmt die Prüfung. */
  kind: "text" | "int";
  /** Einheit im Formular; leer bei reinen Zahlen ohne Einheit. */
  unit: string;
  /** Formularwert * factor = gespeicherter Wert (für ms-Angaben in Minuten/Sekunden). */
  factor: number;
  /** Grenzen in Formular-Einheiten. */
  min?: number;
  max?: number;
  /** Zusätzliche Prüfung für Textfelder. */
  pattern?: RegExp;
  patternHint?: string;
}

export const FIELDS: FieldDef[] = [
  {
    key: "SHELLY_PLUG_IP",
    registryName: "ShellyIp",
    label: "IP-Adresse des Shelly Plug",
    hint: "Steht in der Shelly-App unter Geräteinfo oder in der Geräteliste des Routers.",
    defaultValue: "",
    kind: "text",
    unit: "",
    factor: 1,
    pattern: /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/,
    patternHint: "Nur Buchstaben, Ziffern, Punkt und Bindestrich.",
  },
  {
    key: "SHELLY_PLUG_PORT",
    registryName: "ShellyPort",
    label: "Port des Shelly Plug",
    hint: "Beim Plug M Gen3 ist das 80.",
    defaultValue: "80",
    kind: "int",
    unit: "",
    factor: 1,
    min: 1,
    max: 65535,
  },
  {
    key: "SERVER_HOST_ADDRESS",
    registryName: "SERVER_HOST_ADDRESS",
    label: "Adresse der Web-Oberfläche",
    hint: "0.0.0.0 lauscht auf allen Netzwerkkarten, 127.0.0.1 nur lokal.",
    defaultValue: "0.0.0.0",
    kind: "text",
    unit: "",
    factor: 1,
    pattern: /^[A-Za-z0-9.:-]+$/,
    patternHint: "Nur Buchstaben, Ziffern, Punkt, Doppelpunkt und Bindestrich.",
  },
  {
    key: "SERVER_HOST_PORT",
    registryName: "SERVER_HOST_PORT",
    label: "Port der Web-Oberfläche",
    hint: "Nach einer Änderung muss der Dienst neu gestartet werden.",
    defaultValue: "3210",
    kind: "int",
    unit: "",
    factor: 1,
    min: 1,
    max: 65535,
  },
  {
    key: "WASH_RUNNING_WATTS",
    registryName: "WASH_RUNNING_WATTS",
    label: "Erkennungsschwelle",
    hint: "Ab dieser Leistung gilt die Maschine als eingeschaltet. Standby liegt meist bei 1–3 W.",
    defaultValue: "15",
    kind: "int",
    unit: "W",
    factor: 1,
    min: 1,
    max: 20000,
  },
  {
    key: "WASH_DONE_QUIET_MS",
    registryName: "WASH_DONE_QUIET_MS",
    label: "Stillezeit bis „fertig\"",
    hint: "So lange ohne Last, bis sicher fertig ist. Pausen im Programm müssen kürzer sein.",
    defaultValue: "420000",
    kind: "int",
    unit: "min",
    factor: 60_000,
    min: 1,
    max: 120,
  },
  {
    key: "WASH_MIN_RUN_MS",
    registryName: "WASH_MIN_RUN_MS",
    label: "Kürzeste gültige Laufzeit",
    hint: "Kürzere Läufe gelten als Fehlauslösung und lösen keinen Alarm aus. 0 schaltet die Prüfung ab.",
    defaultValue: "60000",
    kind: "int",
    unit: "s",
    factor: 1_000,
    min: 0,
    max: 3600,
  },
];

export function fieldByKey(key: ConfigKey): FieldDef | undefined {
  return FIELDS.find((f) => f.key === key);
}

/** Wert aus der Registry lesen; undefined, wenn nicht gesetzt oder nicht lesbar. */
export function readRegistryValue(name: string): string | undefined {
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

/** Werte in die Registry schreiben (REG_SZ, wie der Installer es tut). */
export function writeRegistryValues(values: Record<string, string>): void {
  if (process.platform !== "win32") throw new Error("Registry nur unter Windows verfügbar.");
  for (const [name, value] of Object.entries(values)) {
    const proc = Bun.spawnSync(["reg", "add", REGISTRY_KEY, "/v", name, "/t", "REG_SZ", "/d", value, "/f"]);
    if (proc.exitCode !== 0) {
      const err = new TextDecoder().decode(proc.stderr).trim();
      throw new Error(`Registry-Wert ${name} konnte nicht geschrieben werden: ${err || proc.exitCode}`);
    }
  }
}

export interface LoadedConfig {
  /** Wirksame Werte in gespeicherter Form (ms bleiben ms). */
  values: ConfigValues;
  sources: Record<ConfigKey, ConfigSource>;
}

export function loadConfig(): LoadedConfig {
  const values = {} as ConfigValues;
  const sources = {} as Record<ConfigKey, ConfigSource>;

  for (const field of FIELDS) {
    const fromEnv = process.env[field.key]?.trim();
    if (fromEnv) {
      values[field.key] = fromEnv;
      sources[field.key] = "env";
      continue;
    }
    const fromRegistry = readRegistryValue(field.registryName);
    if (fromRegistry) {
      values[field.key] = fromRegistry;
      sources[field.key] = "registry";
      continue;
    }
    values[field.key] = field.defaultValue;
    sources[field.key] = "default";
  }

  // Unsinnige Registry-Werte (z. B. Text in einer Zahl) fallen auf den Default zurück,
  // damit ein Tippfehler den Dienst nicht lahmlegt.
  for (const field of FIELDS) {
    if (field.kind === "int" && !Number.isFinite(Number(values[field.key]))) {
      values[field.key] = field.defaultValue;
      if (sources[field.key] !== "default") sources[field.key] = "default";
    }
  }

  return { values, sources };
}

/** Gespeicherten Wert in die Formulardarstellung bringen (ms → Minuten/Sekunden). */
export function toFormValue(field: FieldDef, stored: string): string {
  if (field.factor === 1) return stored;
  const n = Number(stored);
  if (!Number.isFinite(n)) return stored;
  return String(n / field.factor);
}

export interface ValidationResult {
  ok: boolean;
  /** Gespeicherter Wert (ms bleiben ms). */
  value?: string;
  error?: string;
}

/** Formulareingabe prüfen und in die gespeicherte Form umrechnen. */
export function validateInput(field: FieldDef, raw: string): ValidationResult {
  const input = raw.trim();

  if (field.kind === "text") {
    if (!input && field.key === "SHELLY_PLUG_IP") return { ok: false, error: "IP-Adresse fehlt." };
    if (!input) return { ok: false, error: "Wert fehlt." };
    if (field.pattern && !field.pattern.test(input)) {
      return { ok: false, error: field.patternHint ?? "Ungültige Zeichen." };
    }
    return { ok: true, value: input };
  }

  if (!/^-?\d+$/.test(input)) return { ok: false, error: "Bitte eine ganze Zahl eintragen." };
  const n = Number(input);
  if (field.min !== undefined && n < field.min) {
    return { ok: false, error: `Mindestens ${field.min}${field.unit ? " " + field.unit : ""}.` };
  }
  if (field.max !== undefined && n > field.max) {
    return { ok: false, error: `Höchstens ${field.max}${field.unit ? " " + field.unit : ""}.` };
  }
  return { ok: true, value: String(n * field.factor) };
}

export function defaultConfigValues(): ConfigValues {
  const out = {} as ConfigValues;
  for (const field of FIELDS) out[field.key] = field.defaultValue;
  return out;
}
