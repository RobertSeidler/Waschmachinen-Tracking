// Die Version steht an zwei Stellen: in der package.json (Quelle) und im
// MSI-Paket (build/installer/Waschmaschine.wxs). Beide werden hier gelesen und
// geschrieben, damit Tag und MSI nicht auseinanderlaufen.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./git";

// Nur diese beiden Dateien tragen die Version – und nur sie werden committet.
export const PACKAGE_FILE = "package.json";
export const WXS_FILE = "build/installer/Waschmaschine.wxs";
export const VERSION_FILES = [PACKAGE_FILE, WXS_FILE];

const PACKAGE_JSON = path.join(ROOT, PACKAGE_FILE);
const WXS = path.join(ROOT, WXS_FILE);

// Beide Muster haben dieselbe Gruppenform: Präfix, Version, Suffix. Dadurch
// bleibt beim Schreiben die Formatierung der Datei erhalten.
const PACKAGE_VERSION = /("version":\s*")(\d+\.\d+\.\d+)(")/;
const WXS_VERSION = /(<Package\b[\s\S]*?Version=")(\d+\.\d+\.\d+)(")/;

function readVersion(file: string, pattern: RegExp): string {
  const match = readFileSync(file, "utf8").match(pattern);
  if (!match) throw new Error(`Version nicht gefunden: ${path.relative(ROOT, file)}`);
  return match[2]!;
}

function writeVersion(file: string, pattern: RegExp, version: string): void {
  const content = readFileSync(file, "utf8");
  if (!pattern.test(content)) throw new Error(`Version nicht gefunden: ${path.relative(ROOT, file)}`);
  // Ohne /g wird nur die erste Fundstelle ersetzt – weitere Version-Attribute
  // im WXS bleiben unberührt.
  const next = content.replace(
    pattern,
    (_match, prefix: string, _old: string, suffix: string) => `${prefix}${version}${suffix}`,
  );
  writeFileSync(file, next);
}

export function readPackageVersion(): string {
  return readVersion(PACKAGE_JSON, PACKAGE_VERSION);
}

export function readWxsVersion(): string {
  return readVersion(WXS, WXS_VERSION);
}

export type BumpPart = "major" | "minor" | "patch";

export function isVersion(value: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(value);
}

// Hebt die gewählte Stelle an und setzt die niedrigeren auf 0 – Semver:
// 1.0.12 -> 1.1.0 (minor), 1.0.12 -> 2.0.0 (major), 1.0.12 -> 1.0.13 (patch).
export function bumpVersion(version: string, part: BumpPart): string {
  const parts = version.split(".");
  if (parts.length !== 3 || parts.some((value) => !/^\d+$/.test(value))) {
    throw new Error(`Unerwartete Version "${version}" – erwartet wird X.Y.Z`);
  }
  const [major, minor, patch] = parts.map(Number) as [number, number, number];

  if (part === "major") return `${major + 1}.0.0`;
  if (part === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

export function writeVersionToAll(version: string): void {
  writeVersion(PACKAGE_JSON, PACKAGE_VERSION, version);
  writeVersion(WXS, WXS_VERSION, version);
}
