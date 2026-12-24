// Free check of the spike tools: prove the hand-made lab, then reject bad ones.
const fs = require("node:fs"), path = require("node:path"); const { LabBox } = require("./plugin/labs-spike/dist/backend.cjs");
const root = path.join(__dirname, "out", "lab тест"), fixture = path.join(__dirname, "../tests/fixtures/kafka");
const mode = process.argv[2], box = new LabBox(root, mode.padEnd(8, "0").slice(0, 8)); fs.cpSync(fixture, box.bundle, { recursive: true });
const edit = (f, a, b) => { const p = path.join(box.bundle, f), s = fs.readFileSync(p, "utf8"); if (!s.includes(a)) throw new Error("edit target missing"); fs.writeFileSync(p, s.replace(a, b)); };
if (mode === "nofault") edit("tutor/consumer.broken.json", '"order"', '"orders"');
if (mode === "mount") edit("compose.yaml", '"./files/app:/app:ro"', '"/etc:/app:ro"');
if (mode === "socket") edit("compose.yaml", '"./files/app:/app:ro"', '"/var/run/docker.sock:/app"');
(async () => { const t = Date.now(), r = await box.proof(); console.log(mode, JSON.stringify(r).slice(0, 700), Math.round((Date.now() - t) / 1000) + "s");
  if (r.ok) console.log("ui http", (await fetch(`http://127.0.0.1:${r.ports.ui}/`)).status); const d = await box.down(); console.log("down", d.code); })();
