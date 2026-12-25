import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { activate } from "../src/backend.ts";
import { BUILDER, EXAMPLE } from "../src/agent/prompts.ts";
import { parseLab } from "../src/lab/types.ts";
import { validateFiles, validateSource } from "../src/lab/validate.ts";
import { setup } from "./fake-docker.ts";
import { fakeHost } from "./host.ts";
import { fixture, tempDir } from "./helpers.ts";
import { plan, session, type Posed } from "./session.ts";

const approved: Posed = { id: "q1", answer: { decision: "approve" } };
function start(t: Parameters<typeof setup>[0], posed: Posed[] = [approved], o: { chat?: object; catalog?: object } = {}) {
  const docker = setup(t), sessions = { chat1: session(posed, o.chat) }, host = fakeHost(tempDir(t), sessions, o.catalog);
  activate(host.ctx, { manager: docker.manager });
  return { ...docker, host, sessions };
}
const walk = (dir: string): string[] => readdirSync(dir).flatMap(n => statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]);
const tiny = walk(fixture("tiny")).map(p => ({ path: relative(fixture("tiny"), p).replaceAll("\\", "/"), content: readFileSync(p, "utf8") }));
const settled = () => new Promise(r => setTimeout(r, 30));
/** The task has really started: its lab exists. A fixed pause is too short on a busy computer. */
async function opened(s: ReturnType<typeof start>) { for (const end = Date.now() + 10000; Date.now() < end; await settled()) if (await s.manager.forChat("chat1")) return; throw new Error("the build did not start"); }
async function built(s: ReturnType<typeof start>, id = "task1") { await s.host.builder(id, "write_files", { files: tiny }); await s.host.builder(id, "run_proof"); await s.host.submit(id); return s.host.format(id); }

test("consent, build, hand over", async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" });
  assert.equal(s.host.tasks.length, 1); assert.equal(await s.manager.forChat("chat1"), null, "preparing has no side effects");
  const { options } = s.host.tasks[0]!; assert.equal(options.maxTurns, 60); assert.equal(options.timeoutMs, 1800000); assert.deepEqual(options.model, { provider: "p", id: "strong" }); assert.match(options.prompt, /Консюмер молчит/);
  s.host.run("task1"); await opened(s); assert.equal((await s.manager.forChat("chat1"))!.status, "building");
  const { text } = await built(s), view = (await s.manager.forChat("chat1"))!;
  assert.equal(view.status, "running"); assert.match(text, new RegExp(view.id)); assert.match(text, /docker compose -p lhlab-/); assert.match(text, /слова ok на ней нет/);
  assert.doesNotMatch(text, /tiny-secret/);
});
for (const [name, posed] of [["declined", { id: "q1", answer: { decision: "decline" } }], ["unanswered", { id: "q1" }]] as [string, Posed][])
  test(`no build without consent: ${name}`, async t => { const s = start(t, [posed]); await assert.rejects(s.host.teacher("lab_build", { questionId: "q1" })); assert.equal(s.host.tasks.length, 0); });
test("one consent gives one lab, a failed build may be repeated", async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); s.host.run("task1"); await opened(s);
  await assert.rejects(s.host.teacher("lab_build", { questionId: "q1" }), /already/);
  s.host.fail("task1", "failed"); assert.match((await s.host.format("task1")).text, /timeout/); assert.equal((await s.manager.forChat("chat1"))!.error, "timeout");
  await s.host.teacher("lab_build", { questionId: "q1" }); await built(s, "task2");
  assert.equal((await s.manager.list()).labs.length, 1, "the failed one is replaced"); await assert.rejects(s.host.teacher("lab_build", { questionId: "q1" }), /already/);
});
test("a deleted lab does not come back on the old consent", async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); await built(s); await s.host.call("remove", { id: (await s.manager.forChat("chat1"))!.id });
  await assert.rejects(s.host.teacher("lab_build", { questionId: "q1" }), /new lab_plan/); assert.equal(s.host.tasks.length, 1, "no model is paid");
});
for (const status of ["failed", "cancelled", "interrupted"] as const) test(`a ${status} task leaves an error and no containers`, async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); await s.host.builder("task1", "write_files", { files: tiny }); await s.host.builder("task1", "run_proof"); assert.equal(s.docker.size, 1);
  s.host.fail("task1", status, status === "failed" ? "max_turns" : status); await s.host.format("task1"); assert.equal((await s.manager.forChat("chat1"))!.status, "error"); assert.equal(s.docker.size, 0);
});
test("a task stopped before it ran still gets an answer", async t => { const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); s.host.fail("task1", "cancelled", "cancelled"); assert.match((await s.host.format("task1")).text, /cancelled/); });
test("when the lab cannot begin, the builder is stopped and the teacher learns why", async t => {
  const s = start(t, [approved, { id: "q2", answer: { decision: "approve" } }]); await s.host.teacher("lab_build", { questionId: "q1" }); await s.host.teacher("lab_build", { questionId: "q2" });
  s.host.run("task1"); await opened(s); s.host.run("task2");
  assert.match((await s.host.format("task2")).text, /Another lab/); assert.ok(s.host.tasks[1]!.abort.signal.aborted);
});
test("Docker off or another lab running: refused before any model is paid", async t => {
  const s = start(t, [approved, { id: "q2", answer: { decision: "approve" } }]); s.engine.problem = "not-running"; await assert.rejects(s.host.teacher("lab_build", { questionId: "q1" }), /Docker/);
  s.engine.problem = null; await s.host.teacher("lab_build", { questionId: "q1" }); await built(s); await assert.rejects(s.host.teacher("lab_build", { questionId: "q2" }), /Another lab/); assert.equal(s.host.tasks.length, 1);
});

test("write_files writes all or nothing", async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); s.host.run("task1"); await opened(s);
  const dir = s.manager.bundleDir((await s.manager.forChat("chat1"))!.id);
  for (const path of ["../x", "files/../../x", "/etc/x", "files/.env", "state.json", "files/a b", "files/c:x", "files/", "compose.override.yaml", "files/a/../b"])
    await assert.rejects(s.host.builder("task1", "write_files", { files: [{ path: "lab.json", content: "{}" }, { path, content: "x" }] }), /[Nn]othing was written/, path);
  await assert.rejects(s.host.builder("task1", "write_files", { files: [{ path: "lab.json", content: "{}" }, { path: "files/big", content: "я".repeat(131073) }] }), /256/);
  await assert.rejects(s.host.builder("task1", "write_files", { files: [{ path: "files/A.txt", content: "" }, { path: "files/a.txt", content: "" }] }), /twice/);
  assert.equal(existsSync(join(dir, "lab.json")), false);
  assert.match(await s.host.builder("task1", "write_files", { files: tiny }), /tutor\/cause\.md/);
  assert.match(await s.host.builder("task1", "read_file", { path: "lab.json" }), /formatVersion/); await assert.rejects(s.host.builder("task1", "read_file", { path: "../state.json" }));
  assert.match(await s.host.builder("task1", "list_files"), /compose\.yaml/);
});
test("no result without a proof of the current files", async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); await s.host.builder("task1", "write_files", { files: tiny }); await assert.rejects(s.host.submit("task1"), /run_proof/);
  await s.host.builder("task1", "run_proof"); await s.host.builder("task1", "write_files", { files: [{ path: "files/index.html", content: "ok 2" }] }); await assert.rejects(s.host.submit("task1"), /run_proof/);
  await s.host.builder("task1", "run_proof"); await s.host.submit("task1");
});
test("a failed proof is a report for the builder", async t => { const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); assert.match(await s.host.builder("task1", "run_proof"), /validate[\s\S]*lab\.json/); });

test("the model: settings, then the session, then the strong slot, else a clear refusal", async t => {
  const mine = { provider: "p", id: "mine" }, chat = { settings: { model: mine, thinkingLevel: "high" } };
  const one = start(t, [approved], { chat }); await one.host.teacher("lab_build", { questionId: "q1" }); assert.deepEqual(one.host.tasks[0]!.options.model, { ...mine, thinkingLevel: "high" });
  const two = start(t, [approved], { chat }); await two.host.call("saveSettings", { memoryLimitMiB: 4096, language: "auto", builderModel: { provider: "p", id: "strong" } }); await two.host.teacher("lab_build", { questionId: "q1" }); assert.deepEqual(two.host.tasks[0]!.options.model, { provider: "p", id: "strong" });
  const none = start(t, [approved], { catalog: { models: [], slots: { strong: null }, providers: [] } }); await assert.rejects(none.host.teacher("lab_build", { questionId: "q1" }), /model/i);
  const gone = start(t, [approved]); await gone.host.call("saveSettings", { memoryLimitMiB: 4096, language: "auto", builderModel: { provider: "p", id: "old" } }); await assert.rejects(gone.host.teacher("lab_build", { questionId: "q1" }), /p\/old/);
});

test("rebuild: only a failed lab, same plan, the old one goes", async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); s.host.run("task1"); await opened(s); s.host.fail("task1", "failed"); await s.host.format("task1");
  const old = (await s.manager.forChat("chat1"))!.id; const twice = await Promise.all([s.host.call("rebuild", { id: old }), s.host.call("rebuild", { id: old })]);
  assert.equal(twice.filter(r => "error" in r).length, 1, "a double click starts one build"); assert.equal(s.host.tasks.length, 2); assert.equal(s.host.tasks[1]!.options.purpose, "user");
  const now = (await s.manager.forChat("chat1"))!; assert.equal(now.status, "building"); assert.notEqual(now.id, old); assert.equal((await s.manager.list()).labs.length, 1);
  await built(s, "task2"); assert.equal((await s.manager.forChat("chat1"))!.status, "running"); assert.ok("error" in await s.host.call("rebuild", { id: now.id }));
});
test("a build can be stopped from the interface", async t => {
  const s = start(t); await s.host.teacher("lab_build", { questionId: "q1" }); s.host.run("task1"); await opened(s); const { id } = (await s.manager.forChat("chat1"))!;
  await s.host.call("cancelBuild", { id }); await s.host.format("task1"); assert.equal((await s.manager.forChat("chat1"))!.error, "cancelled");
});

test("the example in the instructions is a valid lab", () => {
  const files = Object.fromEntries(Object.entries(EXAMPLE).map(([k, v]) => [k, v])), parsed = parseLab(JSON.parse(files["lab.json"]!)); assert.ok("lab" in parsed, JSON.stringify(parsed));
  assert.deepEqual(validateSource(files["compose.yaml"]!, parsed.lab), []); assert.deepEqual(validateFiles(Object.keys(files), parsed.lab), []);
  for (const content of Object.values(files)) assert.ok(BUILDER.includes(content.trim()));
});
