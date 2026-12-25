// Build the plugin into dist/. dist/data would be a learner's data, so its presence stops the build.
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url)), dist = join(root, "dist");
const stat = path => lstatSync(path, { throwIfNoEntry: false });
if (stat(dist)?.isSymbolicLink()) throw new Error("dist is a link: refusing to delete what it points to");
if (stat(join(dist, "data"))) throw new Error("dist/data exists: move the plugin data away first");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);

const common = { absWorkingDir: root, bundle: true, metafile: true, target: "es2022", logLevel: "warning", loader: { ".md": "text" } };
const backend = await build({ ...common, entryPoints: ["src/backend.ts"], outfile: "dist/backend.cjs", platform: "node", format: "cjs" });
const frontend = await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.js", platform: "browser", format: "esm" });
copyFileSync(join(root, "src/styles.css"), join(dist, "styles.css"));
copyFileSync(join(root, "manifest.json"), join(dist, "manifest.json"));
copyFileSync(join(root, "LICENSE"), join(dist, "LICENSE"));

// The licenses of the libraries that really ended up in the bundles. A library without a license text stops the build.
const bundled = [backend, frontend].flatMap(r => Object.values(r.metafile.outputs)).flatMap(o => Object.entries(o.inputs)).filter(([, { bytesInOutput }]) => bytesInOutput > 0);
const libraries = [...new Set(bundled.map(([path]) => /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0]).filter(Boolean))].sort();
writeFileSync(join(dist, "THIRD-PARTY-LICENSES.txt"), libraries.map(dir => {
  const { name, version, license } = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")), file = readdirSync(join(root, dir)).find(f => /^licen[sc]e(\.\w+)?$/i.test(f));
  if (!file) throw new Error(`${name} has no license text`);
  return `${name} ${version} (${license})\n\n${readFileSync(join(root, dir, file), "utf8").replaceAll("\r\n", "\n").trim()}\n`;
}).join(`\n${"-".repeat(72)}\n\n`));
console.log("Built dist/");
