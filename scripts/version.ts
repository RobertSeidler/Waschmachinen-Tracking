// Setzt oder hebt die Version an – in der package.json und in der Version des
// MSI-Pakets.
//   bun run version          aktuelle Version ausgeben
//   bun run version 1.2.0    genau diese Version setzen
//   bun run version:patch    1.0.12 -> 1.0.13
//   bun run version:minor    1.0.12 -> 1.1.0
//   bun run version:major    1.0.12 -> 2.0.0
import { bumpVersion, isVersion, readPackageVersion, writeVersionToAll, type BumpPart } from "./versions";

const PARTS: BumpPart[] = ["major", "minor", "patch"];
const arg = process.argv[2];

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
  console.error(`Unerwartetes Argument "${arg}" – erlaubt sind ${PARTS.join(", ")} oder eine Version wie 1.2.3`);
  process.exit(1);
}

writeVersionToAll(next);

console.log(`Version ${current} -> ${next} (${label})`);
console.log("  package.json");
console.log("  build/installer/Waschmaschine.wxs");
console.log("");
console.log(`Nächster Schritt: git commit -am "release ${next}", danach bun run release`);
