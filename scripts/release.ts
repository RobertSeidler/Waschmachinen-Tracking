// Legt den Tag v<Version> an und schiebt Branch und Tag zu origin. Die
// GitHub Action baut daraufhin das MSI und legt das Release an.
//   bun run release
import { git } from "./git";
import { readPackageVersion, readWxsVersion } from "./versions";

function fail(message: string): never {
  console.error(`Abbruch: ${message}`);
  process.exit(1);
}

function main(): void {
  const version = readPackageVersion();
  const tag = `v${version}`;

  const wxsVersion = readWxsVersion();
  if (wxsVersion !== version) {
    fail(
      `Die MSI-Version ${wxsVersion} in build/installer/Waschmaschine.wxs passt nicht ` +
        `zur package.json (${version}). Beide müssen gleich sein.`,
    );
  }

  const status = git(["status", "--porcelain"]);
  if (status.code !== 0) fail(`git status schlug fehl: ${status.output}`);
  if (status.output !== "") {
    fail(`Es gibt uncommittete Änderungen:\n${status.output}\nErst committen, dann taggen.`);
  }

  const existing = git(["rev-parse", "--quiet", "--verify", `refs/tags/${tag}`]);
  if (existing.code === 0) fail(`Tag ${tag} existiert bereits.`);

  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).output;

  console.log(`Pushe ${branch} nach origin ...`);
  const pushBranch = git(["push", "origin", "HEAD"]);
  if (pushBranch.output !== "") console.log(pushBranch.output);
  if (pushBranch.code !== 0) fail(`git push ${branch} schlug fehl.`);

  console.log(`Lege Tag ${tag} an ...`);
  const created = git(["tag", "--annotate", tag, "--message", `release ${version}`]);
  if (created.code !== 0) fail(`git tag schlug fehl: ${created.output}`);

  console.log(`Pushe Tag ${tag} ...`);
  const pushTag = git(["push", "origin", tag]);
  if (pushTag.output !== "") console.log(pushTag.output);
  if (pushTag.code !== 0) fail(`git push ${tag} schlug fehl.`);

  console.log("");
  console.log(`${tag} ist unterwegs – die GitHub Action baut das MSI und hängt es an das Release.`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
