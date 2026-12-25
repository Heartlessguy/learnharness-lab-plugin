// Free check of write_files: several files at once, and all-or-nothing on a bad path.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert"); const { LabBox, tools } = require("./plugin/labs-spike/dist/backend.cjs");
const box = new LabBox(path.join(__dirname, "out"), "writechk"), w = tools(box).find(t => t.name === "write_files");
(async () => { const ok = await w.execute("1", { files: [{ path: "lab.json", content: "{}" }, { path: "files/a/b.txt", content: "привет" }] });
  assert.match(ok.content[0].text, /files\/a\/b\.txt, lab\.json/); assert.equal(fs.readFileSync(path.join(box.bundle, "files/a/b.txt"), "utf8"), "привет");
  for (const bad of ["../x", "files/../../x", "etc/x", "files/.env"]) await assert.rejects(async () => w.execute("2", { files: [{ path: "files/new.txt", content: "x" }, { path: bad, content: "x" }] }));
  assert.ok(!fs.existsSync(path.join(box.bundle, "files/new.txt"))); console.log("write_files ok"); })();
