// Pack dist/ into <id>-<version>.zip for a GitHub release and check the limits of the LearnHarness catalog.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import "./build.mjs";

const root = fileURLToPath(new URL("..", import.meta.url)), dist = join(root, "dist"), MiB = 1048576;
const walk = (at = "") => readdirSync(join(dist, at)).sort().flatMap(name => { const path = at ? `${at}/${name}` : name; return statSync(join(dist, path)).isDirectory() ? walk(path) : [path]; });
const files = walk().map(path => ({ path, data: readFileSync(join(dist, path)) })), manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
const must = (ok, message) => { if (!ok) throw new Error(message); };
must(manifest.version === JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, "manifest.json and package.json have different versions");
for (const entry of [manifest.main, manifest.backend, manifest.styles]) must(files.some(f => f.path === entry && f.data.length), `${entry} is missing or empty`);
for (const path of ["LICENSE", "THIRD-PARTY-LICENSES.txt"]) must(files.some(f => f.path === path && f.data.length), `${path} is missing or empty`);
must(files.every(f => /^[A-Za-z0-9][\w.-]*(\/[A-Za-z0-9][\w.-]*)*$/.test(f.path)), "a file name is not portable");
must(files.length <= 768 && files.every(f => f.data.length <= 16 * MiB) && files.reduce((n, f) => n + f.data.length, 0) <= 48 * MiB, "too many or too large files");
must(files.find(f => f.path === "manifest.json").data.length <= 32 * 1024, "manifest.json is larger than 32 KiB");

// A plain ZIP: local entries, then the central directory. The fixed date keeps the archive reproducible.
const body = [], directory = []; let offset = 0;
for (const { path, data } of files) {
  const name = Buffer.from(path), packed = deflateRawSync(data, { level: 9 }), common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0); common.writeUInt16LE(8, 4); common.writeUInt16LE(0x5c21, 8); common.writeUInt32LE(crc32(data), 10); common.writeUInt32LE(packed.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, name, packed]), tail = Buffer.alloc(14);
  tail.writeUInt32LE(offset, 10);
  directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, name]));
  body.push(local); offset += local.length;
}
const central = Buffer.concat(directory), end = Buffer.alloc(22);
end.write("PK\x05\x06", "latin1"); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...body, central, end]), target = join(root, `${manifest.id}-${manifest.version}.zip`);
must(zip.length <= 16 * MiB, "the archive is larger than 16 MiB");
writeFileSync(target, zip);
console.log(`${target}: ${files.length} files, ${Math.round(zip.length / 1024)} KiB`);
