// Prove an already written lab without a model: node spike/prove-bundle.cjs <bundle dir> <8-char id>
const fs = require("node:fs"), path = require("node:path"); const { LabBox } = require("./plugin/labs-spike/dist/backend.cjs");
const box = new LabBox(path.join(__dirname, "out"), process.argv[3]); fs.cpSync(process.argv[2], box.bundle, { recursive: true });
(async () => { const t = Date.now(), r = await box.proof(); console.log(process.argv[3], r.ok ? "proof ok" : `REJECTED at ${r.stage}: ${r.report.slice(0, 700)}`, Math.round((Date.now() - t) / 1000) + "s", "down", (await box.down()).code); })();
