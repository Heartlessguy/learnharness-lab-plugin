import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { hashBundle } from "../src/lab/files.ts";
import type { CheckResult, LabRef, Runner } from "../src/docker/runner.ts";
import { prove, type Clock, type ProofStage } from "../src/proof.ts";
import { fixture, labDir, labOf } from "./helpers.ts";

type World = { broken: boolean; since: number; runs: number; restarts: number; ups: number };
/** A lab in virtual time. `status` decides what the check says. */
function fake(t: Parameters<typeof labDir>[0], o: { status?: (w: World, now: number) => CheckResult["status"]; steps?: (kind: string, w: World) => void; observeOk?: boolean; startMs?: number } = {}) {
  let now = 0;
  const log: string[] = [], world: World = { broken: false, since: 0, runs: 0, restarts: 0, ups: 0 }, lab = labOf(fixture("tiny"));
  const ref: LabRef = { id: "abc12345", dir: labDir(t, "tiny"), lab, ports: { web: 1 } };
  const clock: Clock = { now: () => now, sleep: async ms => { now += ms; } };
  const result = (status: CheckResult["status"]): CheckResult => ({ id: "page", title: "", status, detail: `said ${status}` });
  const runner: Runner = {
    async up() { log.push("up"); world.ups++; world.broken = false; world.since = now; now += o.startMs ?? 5000; },
    async runSteps(_r, steps) {
      const kind = steps === lab.fault ? "fault" : steps === lab.solution ? "solution" : "action"; log.push(kind);
      if (kind !== "action") { world.broken = kind === "fault"; world.since = now; }
      o.steps?.(kind, world);
    },
    async runChecks(_r, checks) { now += 100; world.runs++; if (checks === lab.ready) return [result("passed")]; return [result(o.status ? o.status(world, now) : world.broken ? "failed" : "passed")]; },
    async observe() { log.push("observe"); return [{ id: "page", title: "", ok: o.observeOk ?? true, output: "seen" }]; },
    async services() { return [{ name: "web", state: "running" }]; },
    async overview() { return []; }, async diskMiB() { return 0; },
    async logs(_id, service) { return `log of ${service}`; },
    async stop() { log.push("stop"); }, async start() { log.push("start"); world.restarts++; world.since = now; },
    async down() { log.push("down"); }, async unlock() {},
  };
  const stages: ProofStage[] = [];
  return { ref, runner, log, world, stages, run: () => prove(runner, ref, { clock, onStage: s => { stages.push(s); } }) };
}
const normal = (w: World) => w.broken ? "failed" as const : "passed" as const;

test("a good lab is proven and left broken", async t => {
  const f = fake(t), r = await f.run();
  assert.deepEqual(r, { ok: true, hash: await hashBundle(join(f.ref.dir, "bundle")) });
  assert.deepEqual(f.stages, ["validate", "healthy", "fault", "solution", "solution-restart", "actions", "handoff", "fault-restart"]);
  assert.equal(f.world.broken, true);
  assert.equal(f.log.join(" "), "down up fault solution stop start observe action down up fault stop start");
});
test("every action starts from a clean lab", async t => {
  const f = fake(t); f.ref.lab.actions.push({ ...f.ref.lab.actions[0]!, id: "second" });
  await f.run();
  assert.match(f.log.join(" "), /observe action down up action down up fault/);
});

for (const [name, stage, options] of [
  ["a check fails on the healthy lab", "healthy", { status: () => "failed" }],
  ["the fault breaks nothing", "fault", { status: () => "passed" }],
  ["only a restart fails for ten seconds", "fault", { status: (w, now) => w.broken && now - w.since < 10000 ? "failed" : "passed" }],
  ["the failure comes and goes", "fault", { status: w => w.broken && w.runs % 4 ? "failed" : "passed" }],
  ["the check only reports errors", "fault", { status: w => w.broken ? "error" : "passed" }],
  ["the solution does not repair", "solution", { steps: (k, w) => { if (k === "solution") w.broken = true; } }],
  ["the repair does not survive a restart", "solution-restart", { status: w => w.restarts === 1 ? "failed" : normal(w) }],
  ["an action fails", "actions", { steps: k => { if (k === "action") throw new Error("action broke"); } }],
  ["an observation fails", "actions", { observeOk: false }],
  ["the fault does not come back on a clean lab", "handoff", { status: w => w.ups > 1 ? "passed" : normal(w) }],
  ["the fault disappears after a restart", "fault-restart", { status: w => w.restarts > 1 ? "passed" : normal(w) }],
] as [string, ProofStage, Parameters<typeof fake>[1]][]) test(`refused at ${stage}: ${name}`, async t => {
  const r = await fake(t, options).run();
  assert.ok(!r.ok); assert.equal(r.stage, stage, r.report);
});

test("a symptom that needs ten seconds to show is fine", async t =>
  assert.equal((await fake(t, { status: (w, now) => w.broken && now - w.since > 10000 ? "failed" : "passed" }).run()).ok, true));
test("a lab that starts slowly gets twice its start time before the fault counts as lasting", async t => {
  const back = (w: World, now: number) => w.restarts > 1 && now - w.since > 35000 ? "passed" as const : normal(w); // recovers 35 s after the last start
  assert.equal((await fake(t, { status: back }).run()).ok, true, "starts in 5 s: 30 s of failure are enough");
  const slow = await fake(t, { status: back, startMs: 20000 }).run();
  assert.ok(!slow.ok); assert.equal(slow.stage, "fault-restart");
});
test("the report shows the checks and the logs", async t => {
  const r = await fake(t, { status: () => "failed" }).run();
  assert.ok(!r.ok); assert.match(r.report, /page[\s\S]*said failed[\s\S]*log of web/);
});
test("an incomplete lab is refused before Docker is used", async t => {
  const f = fake(t); f.ref.lab.fault = [{ kind: "file", from: "tutor/none", to: "files/index.html" }];
  const r = await f.run();
  assert.ok(!r.ok); assert.equal(r.stage, "validate"); assert.match(r.report, /tutor\/none/); assert.deepEqual(f.log, []);
});
test("editing the lab during the proof makes it worthless", async t => {
  const f = fake(t), start = f.runner.start;
  f.runner.start = async id => { await appendFile(join(f.ref.dir, "bundle/files/index.html"), "x"); return start(id); };
  const r = await f.run();
  assert.ok(!r.ok); assert.match(r.report, /changed/);
});
test("an abort is passed on, not reported as a bad lab", async t => {
  const f = fake(t); f.runner.up = async () => { throw new DOMException("stop", "AbortError"); };
  await assert.rejects(f.run(), { name: "AbortError" });
});
