// Build the plugin into dist/. dist/data would be a learner's data, so its presence stops the build.
import { copyFileSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url)), dist = join(root, "dist");
const stat = path => lstatSync(path, { throwIfNoEntry: false });
if (stat(dist)?.isSymbolicLink()) throw new Error("dist is a link: refusing to delete what it points to");
if (stat(join(dist, "data"))) throw new Error("dist/data exists: move the plugin data away first");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);

const common = { absWorkingDir: root, bundle: true, target: "es2022", logLevel: "warning", loader: { ".md": "text" } };
await build({ ...common, entryPoints: ["src/backend.ts"], outfile: "dist/backend.cjs", platform: "node", format: "cjs" });
await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.js", platform: "browser", format: "esm" });
copyFileSync(join(root, "src/styles.css"), join(dist, "styles.css"));
copyFileSync(join(root, "manifest.json"), join(dist, "manifest.json"));
console.log("Built dist/");
