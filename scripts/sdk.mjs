// Generate the LearnHarness plugin API types into .sdk/ (only needed for `npm run typecheck`).
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TAG = "v0.9.2"; // the oldest supported version, see minAppVersion in manifest.json
const out = fileURLToPath(new URL("../.sdk", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "learnharness-sdk-"));
const run = (command, args, cwd) => {
  const { status, error } = spawnSync(command, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (error || status !== 0) throw error ?? new Error(`${command} ${args[0]} failed (${status})`);
};
try {
  run("git", ["clone", "--depth", "1", "--branch", TAG, "https://github.com/amosblomqvist/learnharness.git", "app"], tmp);
  const app = join(tmp, "app");
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], app);
  run("node", ["scripts/build-plugin-types.mjs", "types-out"], app);
  rmSync(out, { recursive: true, force: true });
  cpSync(join(app, "types-out"), out, { recursive: true });
  console.log(`Plugin API types of LearnHarness ${TAG} are in .sdk/`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
