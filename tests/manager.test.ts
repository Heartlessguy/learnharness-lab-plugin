import assert from "node:assert/strict";
import { appendFile, cp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { EngineProblem } from "../src/docker/engine.ts";
import { LabInvalidError, PortBusyError, type LabRef, type Runner } from "../src/docker/runner.ts";
import { LabError, createManager, type LabManager } from "../src/manager.ts";
import type { ProofResult } from "../src/proof.ts";
import { hashBundle } from "../src/lab/files.ts";
import { fixture, readJson, tempDir } from "./helpers.ts";

type T = Parameters<typeof tempDir>[0];
/** A manager over a pretend Docker that only remembers which labs have containers. */
function setup(t: T, root = tempDir(t)) {
  const docker = new Map<string, "running" | "exited">(), log: string[] = [], engine: { problem: EngineProblem["problem"] | null } = { problem: null };
  const runner: Runner = {
    async up(ref) { log.push("up"); docker.set(ref.id, "running"); },
    async runSteps(_r, steps) { log.push(`steps:${steps.map(s => s.kind).join()}`); },
    async runChecks(_r, checks) { log.push("check"); return checks.map(c => ({ id: c.id, title: c.title, status: "failed" as const, detail: "no ok" })); },
    async observe() { return [{ id: "page", title: "Что отдаёт страница", ok: true, output: "broken" }]; },
    async services(id) { return docker.has(id) ? [{ name: "web", state: docker.get(id)! }] : []; },
    async overview() { return [...docker].map(([id, s]) => ({ id, running: s === "running" ? 1 : 0, total: 1 })); },
    async diskMiB() { return 5; },
    async logs(_id, service, n) { return `${n} lines of ${service}`; },
    async stop(id) { log.push("stop"); docker.set(id, "exited"); }, async start(id) { log.push("start"); if (!docker.has(id)) throw new Error("gone"); docker.set(id, "running"); },
    async down(id) { log.push("down"); docker.delete(id); }, async unlock() {},
  };
  const proof = async (_r: Runner, ref: LabRef): Promise<ProofResult> => { docker.set(ref.id, "running"); return { ok: true, hash: await hashBundle(join(ref.dir, "bundle")) }; };
  const make = () => createManager({ root, limitMiB: () => 4096, connect: async () => engine.problem ? { problem: engine.problem, detail: "" } : { memTotalMiB: 8000, docker: async () => { throw new Error("unused"); } }, createRunner: () => runner, prove: proof, engineCacheMs: 0 });
  return { root, docker, log, engine, runner, make, manager: make() };
}
const request = (o = {}) => ({ chatId: "chat1", planQuestionId: "q1", memoryMiB: 64, internet: false, title: "План", symptom: "Симптом", ...o });
async function build(m: LabManager, o = {}) {
  const state = await m.beginBuild(request(o));
  await cp(fixture("tiny"), m.bundleDir(state.id), { recursive: true });
  const r = await m.prove(state.id); assert.ok(r.ok, JSON.stringify(r));
  return m.finishBuild(state.id);
}
const code = (c: string, params: object = {}) => (e: unknown) => { assert.ok(e instanceof LabError, String(e)); assert.equal(e.code, c); for (const [k, v] of Object.entries(params)) assert.equal(e.params[k], v); return true; };

test("a built lab is running and tells how to connect", async t => {
  const { manager } = setup(t), view = await build(manager);
  assert.equal(view.status, "running"); assert.equal(view.title, "Страница показывает не то");
  assert.equal(view.connect[0]!.url, `http://127.0.0.1:${view.ports.web}/`);
  assert.equal(view.connect[1]!.command, `docker compose -p lhlab-${view.id} exec web sh`);
  assert.deepEqual(await manager.forChat("chat1"), view); assert.equal(await manager.forChat("other"), null);
});
test("nothing a view contains gives the cause away", async t => {
  const { manager } = setup(t), view = await build(manager);
  assert.doesNotMatch(JSON.stringify([view, await manager.list(), await manager.inspect(view.id, {}), await manager.check(view.id)]), /tiny-secret|tutor\/|fault|solution/);
  assert.match((await manager.solution(view.id)).cause, /tiny-secret-cause/);
});
test("one lab at a time: building or running", async t => {
  const { manager } = setup(t), first = await manager.beginBuild(request());
  await assert.rejects(manager.beginBuild(request({ planQuestionId: "q2" })), code("active", { title: "План" }));
  await manager.failBuild(first.id, "timeout");
  const lab = await build(manager, { planQuestionId: "q2" });
  await assert.rejects(manager.beginBuild(request({ planQuestionId: "q3" })), code("active", { title: lab.title }));
  await manager.stop(lab.id);
  const second = await build(manager, { chatId: "chat2", planQuestionId: "q3" });
  await assert.rejects(manager.start(lab.id), code("active", { id: second.id, title: second.title }));
  await assert.rejects(manager.reset(lab.id), code("active"));
});
test("two builds asked for at the same moment: one wins", async t => {
  const { manager } = setup(t), r = await Promise.allSettled([manager.beginBuild(request()), manager.beginBuild(request({ planQuestionId: "q2" }))]);
  assert.deepEqual(r.map(x => x.status).sort(), ["fulfilled", "rejected"]);
});
test("a build needs Docker and enough memory", async t => {
  const { manager, engine } = setup(t);
  await assert.rejects(manager.beginBuild(request({ memoryMiB: 5000 })), code("memory", { limit: 4096 }));
  engine.problem = "not-running"; await assert.rejects(manager.beginBuild(request()), code("docker", { problem: "not-running" }));
});
test("a lab cannot exceed what the learner agreed to", async t => {
  const { manager } = setup(t), { id } = await manager.beginBuild(request({ memoryMiB: 40 }));
  await cp(fixture("tiny"), manager.bundleDir(id), { recursive: true });
  const memory = await manager.prove(id); assert.ok(!memory.ok); assert.match(memory.report, /64.*40/);
  const lab = readJson(join(fixture("tiny"), "lab.json"));
  await writeFile(join(manager.bundleDir(id), "lab.json"), JSON.stringify({ ...lab, requirements: { memoryMiB: 40, internet: true } }));
  const internet = await manager.prove(id); assert.ok(!internet.ok); assert.match(internet.report, /internet/);
});
test("a broken lab.json is a report, not a crash", async t => {
  const { manager } = setup(t), { id } = await manager.beginBuild(request());
  for (const [content, mention] of [[null, /lab\.json/], ["{", /JSON/], ["{}", /title/]] as const) {
    if (content !== null) await writeFile(join(manager.bundleDir(id), "lab.json"), content);
    const r = await manager.prove(id); assert.ok(!r.ok); assert.equal(r.stage, "validate"); assert.match(r.report, mention);
  }
});
test("finishBuild refuses a lab without a proof or changed after it", async t => {
  const { manager } = setup(t), { id } = await manager.beginBuild(request());
  await cp(fixture("tiny"), manager.bundleDir(id), { recursive: true });
  await assert.rejects(manager.finishBuild(id), code("unproven"));
  await manager.prove(id); await appendFile(join(manager.bundleDir(id), "files/index.html"), "x");
  await assert.rejects(manager.finishBuild(id), code("unproven"));
});
test("a failed build is cleaned up, also when Docker is gone by then", async t => {
  const { manager, engine, log } = setup(t), { id } = await manager.beginBuild(request());
  await manager.failBuild(id, "timeout"); assert.ok(log.includes("down"));
  const view = await manager.forChat("chat1"); assert.equal(view!.status, "error"); assert.equal(view!.error, "timeout");
  const second = await manager.beginBuild(request()); engine.problem = "not-running";
  await manager.failBuild(second.id, "x");
  assert.equal((await manager.forChat("chat1"))!.status, "error");
});
test("after a restart of the app an interrupted build is an error and its containers are gone", async t => {
  const s = setup(t), { id } = await s.manager.beginBuild(request()); s.docker.set(id, "running");
  const next = s.make(); await next.reconcile();
  const view = await next.forChat("chat1"); assert.equal(view!.status, "error"); assert.equal(view!.error, "interrupted"); assert.equal(s.docker.size, 0);
});
test("reconcile leaves a build of this very run alone", async t => {
  const { manager } = setup(t); await manager.beginBuild(request()); await manager.reconcile();
  assert.equal((await manager.forChat("chat1"))!.status, "building");
});
test("an interrupted build is cleaned up later when Docker was off at the start", async t => {
  const s = setup(t), { id } = await s.manager.beginBuild(request()); s.docker.set(id, "running"); s.engine.problem = "not-running";
  const next = s.make(); await next.reconcile(); assert.equal((await next.forChat("chat1"))!.status, "error"); assert.equal(s.docker.size, 1);
  s.engine.problem = null; await next.list(); assert.equal(s.docker.size, 0);
});
test("the status follows what the learner did in the terminal", async t => {
  const { manager, docker } = setup(t), { id } = await build(manager);
  docker.set(id, "exited"); assert.equal((await manager.forChat("chat1"))!.status, "stopped");
  docker.set(id, "running"); assert.equal((await manager.forChat("chat1"))!.status, "running");
  docker.delete(id); assert.equal((await manager.forChat("chat1"))!.status, "stopped");
});
test("without Docker the lab is unavailable, not lost", async t => {
  const { manager, engine, root } = setup(t), { id } = await build(manager), file = join(root, id, "state.json"), before = await readFile(file, "utf8");
  engine.problem = "not-running";
  assert.equal((await manager.forChat("chat1"))!.status, "docker-unavailable");
  assert.equal((await manager.list()).labs[0]!.status, "docker-unavailable");
  await assert.rejects(manager.check(id), code("docker")); await assert.rejects(manager.remove(id), code("docker"));
  assert.equal(await readFile(file, "utf8"), before);
  engine.problem = null; assert.equal((await manager.forChat("chat1"))!.status, "running");
});
test("the last check is remembered over a restart", async t => {
  const s = setup(t), { id } = await build(s.manager), results = await s.manager.check(id);
  assert.equal(results[0]!.status, "failed");
  assert.deepEqual((await s.make().forChat("chat1"))!.lastChecks!.results, results);
});
test("a check asked for by a person does not retry for minutes", async t => {
  const { manager, runner } = setup(t), { id } = await build(manager); let retries = -1; const old = runner.runChecks;
  runner.runChecks = async (r, c) => { retries = c[0]!.retries; return old(r, c); };
  const file = join(manager.bundleDir(id), "lab.json"), lab = readJson(file); lab.checks[0].retries = 100; await writeFile(file, JSON.stringify(lab));
  await manager.check(id); assert.ok(retries <= 3);
});
test("removing during a check waits for it, later calls say the lab is gone", async t => {
  const { manager, runner, root } = setup(t), { id } = await build(manager), order: string[] = []; let finish = () => {};
  runner.runChecks = () => new Promise(r => { finish = () => { order.push("check"); r([]); }; });
  const down = runner.down; runner.down = async x => { order.push("down"); return down(x); };
  const checking = manager.check(id), removing = manager.remove(id), late = manager.check(id);
  late.catch(() => {});
  await new Promise(r => setTimeout(r, 50)); assert.deepEqual(order, []); finish();
  await checking; await removing; await assert.rejects(late, code("gone"));
  assert.deepEqual(order, ["check", "down"]); assert.deepEqual(await readdir(root), []);
  await assert.rejects(manager.remove(id), code("gone")); await assert.rejects(manager.remove("../../x"), code("gone"));
});
test("actions: by name only, and only while running", async t => {
  const { manager, log } = setup(t), { id } = await build(manager);
  await manager.act(id, "restart-web"); assert.ok(log.includes("steps:service"));
  await assert.rejects(manager.act(id, "rm"), code("unknown-action", { available: "restart-web" }));
  await manager.stop(id); await assert.rejects(manager.act(id, "restart-web"), code("not-running")); await assert.rejects(manager.check(id), code("not-running"));
});
test("a compose.yaml the learner made unsafe is reported, and a reset repairs it", async t => {
  const { manager, runner, root } = setup(t), { id } = await build(manager), old = runner.runSteps;
  runner.runSteps = async () => { throw new LabInvalidError(["service web: privileged is not allowed"]); };
  await assert.rejects(manager.act(id, "restart-web"), code("invalid", { violations: "service web: privileged is not allowed" }));
  runner.runSteps = old; await writeFile(join(root, id, "workspace-marker"), "");
  await manager.reset(id); assert.equal(await readFile(join(root, id, "workspace/compose.yaml"), "utf8"), await readFile(join(fixture("tiny"), "compose.yaml"), "utf8"));
});
test("a taken port is named and nothing is lost", async t => {
  const { manager, runner, docker } = setup(t), { id } = await build(manager); await manager.stop(id);
  runner.start = async () => { throw new PortBusyError(50123); };
  await assert.rejects(manager.start(id), code("port", { port: 50123 })); assert.ok(docker.has(id)); assert.equal((await manager.forChat("chat1"))!.status, "stopped");
});
test("a reset moves to new ports when the old ones are taken", async t => {
  const { manager, runner } = setup(t), before = await build(manager), up = runner.up; let first = true;
  runner.up = async (ref, s) => { if (first) { first = false; throw new PortBusyError(1); } return up(ref, s); };
  await manager.reset(before.id); const after = (await manager.forChat("chat1"))!;
  assert.equal(after.status, "running"); assert.notEqual(after.ports.web, before.ports.web);
});
test("a reset brings back the fault, forgets old checks and never tells the fault in an error", async t => {
  const { manager, runner, log } = setup(t), { id } = await build(manager); await manager.check(id); log.length = 0;
  await manager.reset(id); assert.deepEqual(log, ["down", "up", "steps:file"]); assert.equal((await manager.forChat("chat1"))!.lastChecks, undefined);
  runner.runSteps = async () => { throw new Error("Step tutor/index.broken.html failed"); };
  await assert.rejects(manager.reset(id), e => { assert.doesNotMatch(String((e as Error).message) + JSON.stringify((e as LabError).params), /tutor/); return code("reset")(e); });
});
test("starting a lab whose containers were deleted asks for a reset", async t => {
  const { manager, docker } = setup(t), { id } = await build(manager); docker.delete(id);
  await assert.rejects(manager.start(id), code("containers-gone"));
});
test("lost containers are listed and removed only on request", async t => {
  const { manager, docker } = setup(t); await build(manager); docker.set("deadbeef", "running");
  assert.deepEqual((await manager.list()).orphans, [{ id: "deadbeef", containers: 1 }]);
  const mine = (await manager.forChat("chat1"))!.id; await assert.rejects(manager.removeOrphan(mine), code("gone"));
  await manager.removeOrphan("deadbeef"); assert.deepEqual((await manager.list()).orphans, []);
});
test("a state file from a newer version is not touched", async t => {
  const s = setup(t), { id } = await build(s.manager), file = join(s.root, id, "state.json");
  await writeFile(file, JSON.stringify({ ...readJson(file), version: 2 })); const before = await readFile(file, "utf8"), next = s.make();
  await next.reconcile(); assert.deepEqual((await next.list()).labs, []); assert.deepEqual((await next.list()).orphans, []);
  await assert.rejects(next.remove(id), code("gone")); assert.equal(await readFile(file, "utf8"), before);
});
test("a damaged state file does not hide the other labs", async t => {
  const s = setup(t); await build(s.manager); await cp(join(s.root, (await s.manager.list()).labs[0]!.id), join(s.root, "aaaaaaaa"), { recursive: true });
  await writeFile(join(s.root, "aaaaaaaa/state.json"), "{"); assert.equal((await s.make().list()).labs.length, 1);
});
test("listeners hear about changes until they leave", async t => {
  const { manager } = setup(t); let n = 0; const off = manager.subscribe(() => { n++; }); await manager.beginBuild(request()); assert.ok(n > 0); off(); const seen = n;
  await manager.failBuild((await manager.forChat("chat1"))!.id, "x"); assert.equal(n, seen);
});
test("budget tells what is possible", async t => {
  const { manager, engine } = setup(t); assert.deepEqual(await manager.budget(), { engine: "ok", limitMiB: 4096 });
  const lab = await build(manager); assert.deepEqual((await manager.budget()).activeLab, { id: lab.id, title: lab.title });
  engine.problem = "remote"; assert.deepEqual((await manager.budget()).engine, { problem: "remote", detail: "" });
});
