import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixture, tempDir } from "../helpers.ts";
import { fakeHost } from "../host.ts";
import { session } from "../session.ts";
import { leftovers, realEngine } from "./support.ts";

const walk = (dir: string): string[] => readdirSync(dir).flatMap(n => statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]);
test("the built plugin: consent, build, repair, delete", async t => {
  execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/build.mjs", import.meta.url))]);
  const engine = await realEngine(), host = fakeHost(tempDir(t), { chat1: session([{ id: "q1", answer: { decision: "approve" } }]) });
  createRequire(import.meta.url)("../../dist/backend.cjs").activate(host.ctx);
  assert.match(await host.teacher("lab_status"), /no lab/); await host.teacher("lab_build", { questionId: "q1" });
  const files = walk(fixture("tiny")).map(p => ({ path: relative(fixture("tiny"), p).replaceAll("\\", "/"), content: readFileSync(p, "utf8") }));
  await host.builder("task1", "write_files", { files }); const { id } = (await host.call("forChat", { chatId: "chat1" })).value; t.after(() => host.call("remove", { id }));
  assert.match(await host.builder("task1", "run_proof"), /^ok/); await host.submit("task1"); assert.match((await host.format("task1")).text, /running/);
  assert.match(await host.teacher("lab_check"), /still there/);
  const { value: view } = await host.call("forChat", { chatId: "chat1" }); execFileSync(process.platform === "win32" ? "cmd" : "sh", process.platform === "win32" ? ["/c", `echo ok> index.html`] : ["-c", "echo ok > index.html"], { cwd: join(view.workspace, "files") }); // the learner
  assert.match(await host.teacher("lab_check"), /passed/); assert.deepEqual(await host.call("remove", { id }), { value: null }); assert.deepEqual(await leftovers(engine, id), []);
});
