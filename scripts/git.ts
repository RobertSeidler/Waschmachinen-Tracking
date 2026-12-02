// Gemeinsamer git-Zugriff der Skripte; alles läuft im Repo-Wurzelverzeichnis.
import path from "node:path";

export const ROOT = path.resolve(import.meta.dir, "..");

export type GitResult = { code: number; output: string };

export function git(args: string[]): GitResult {
  const proc = Bun.spawnSync(["git", ...args], { cwd: ROOT });
  // Nur am Ende trimmen: git status markiert ungestagte Änderungen mit einem
  // führenden Leerzeichen, das die Ausgabe lesbar hält.
  const output = `${proc.stdout.toString()}${proc.stderr.toString()}`.replace(/\s+$/, "");
  return { code: proc.exitCode ?? 1, output };
}
