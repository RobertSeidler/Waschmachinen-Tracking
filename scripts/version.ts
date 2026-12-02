// Setzt oder hebt die Version an und committet dabei nur die beiden
// Versionsdateien – in der package.json und in der Version des MSI-Pakets.
//   bun run version          aktuelle Version ausgeben (ändert nichts)
//   bun run version 1.2.0    genau diese Version setzen
//   bun run version:patch    1.0.12 -> 1.0.13
//   bun run version:minor    1.0.12 -> 1.1.0
//   bun run version:major    1.0.12 -> 2.0.0
import { git } from "./git";
import {
  bumpVersion,
  isVersion,
  readPackageVersion,
  VERSION_FILES,
  writeVersionToAll,
  type BumpPart,
} from "./versions";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const PARTS: BumpPart[] = ["major", "minor", "patch"];
// "bun run version -- 1.2.0" reicht das "--" als Argument durch; es gehört nicht dazu.
const arg = process.argv.slice(2).find((value) => value !== "--");

// Ohne Argument nur ausgeben, was gerade drinsteht – eine Zeile, damit sich das
// Ergebnis in Skripten weiterverwenden lässt.
if (!arg) {
  console.log(readPackageVersion());
  process.exit(0);
}

const current = readPackageVersion();
let next: string;
let label: string;

if (PARTS.includes(arg as BumpPart)) {
  next = bumpVersion(current, arg as BumpPart);
  label = arg;
} else if (isVersion(arg)) {
  next = arg;
  label = "gesetzt";
} else {
  fail(`Unerwartetes Argument "${arg}" – erlaubt sind ${PARTS.join(", ")} oder eine Version wie 1.2.3`);
}

if (next === current) {
  console.log(`Version ist bereits ${current} – nichts zu tun.`);
  process.exit(0);
}

writeVersionToAll(next);

// Nur die Versionsdateien in die Staging-Area legen und committen; was sonst im
// Arbeitsbaum liegt, bleibt unangetastet.
const add = git(["add", "--", ...VERSION_FILES]);
if (add.code !== 0) fail(`git add schlug fehl: ${add.output}`);

const message = `release ${next}`;
const commit = git(["commit", "--message", message]);
if (commit.code !== 0) fail(`git commit schlug fehl: ${commit.output}`);

console.log(`Version ${current} -> ${next} (${label})`);
console.log(`  committet: ${VERSION_FILES.join(", ")}`);
console.log("");
console.log(`Nächster Schritt: bun run release   (Tag v${next} anlegen und pushen)`);
