import assert from "node:assert/strict";
import { cp, readdir } from "node:fs/promises";
import { test } from "node:test";
import { createRunner } from "../../src/docker/runner.ts";
import { createManager } from "../../src/manager.ts";
import { fixture, tempDir } from "../helpers.ts";
import { leftovers, realEngine } from "./support.ts";

test("build, stop, restart the app, start, reset, remove", async t => {
  const engine = await realEngine(), runner = createRunner(engine), root = tempDir(t), make = () => createManager({ root, limitMiB: () => 4096 }), first = make();
  const { id } = await first.beginBuild({ chatId: "c", planQuestionId: "q", memoryMiB: 64, internet: false, title: "t", symptom: "s" });
  t.after(() => runner.down(id));
  await cp(fixture("tiny"), first.bundleDir(id), { recursive: true });
  const proof = await first.prove(id); assert.ok(proof.ok, JSON.stringify(proof));
  const view = await first.finishBuild(id); assert.equal(view.status, "running");
  assert.equal(await (await fetch(view.connect[0]!.url!)).text(), "broken\n");
  const ref = { id, dir: first.bundleDir(id), lab: {} as never, ports: {} };
  await runner.runSteps(ref, [{ kind: "exec", service: "web", argv: ["touch", "/mine"] }]);
  await first.stop(id);

  const next = make(); await next.reconcile();
  assert.equal((await next.forChat("c"))!.status, "stopped");
  await next.start(id);
  await runner.runSteps(ref, [{ kind: "exec", service: "web", argv: ["test", "-e", "/mine"] }]);
  assert.equal((await next.check(id))[0]!.status, "failed");
  assert.equal((await next.inspect(id, { logs: { service: "web", lines: 5 } })).observations[0]!.output, "broken");
  await next.reset(id);
  await assert.rejects(runner.runSteps(ref, [{ kind: "exec", service: "web", argv: ["test", "-e", "/mine"] }]), "a reset throws the learner's changes away");
  const { labs, orphans } = await next.list();
  assert.equal(labs.length, 1); assert.equal(labs[0]!.status, "running"); assert.equal(orphans.some(o => o.id === id), false);

  await next.remove(id);
  assert.deepEqual(await leftovers(engine, id), []); assert.equal((await readdir(root)).includes(id), false);
});
