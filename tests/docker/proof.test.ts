import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { prove } from "../../src/proof.ts";
import { realLab } from "./support.ts";

// The labs are independent projects, so they are proven at the same time.
test("proof", { concurrency: true }, async t => {
  await Promise.all([
    ...["tiny", "kafka"].map(name => t.test(`${name} is proven and handed over broken`, async t => {
      const { runner, ref } = await realLab(t, name), r = await prove(runner, ref, {});
      assert.ok(r.ok, JSON.stringify(r));
      assert.equal((await runner.runChecks(ref, ref.lab.checks.map(c => ({ ...c, retries: 0 }))))[0]!.status, "failed");
    })),
    t.test("a fault that only restarts the consumer is refused", async t => {
      const { runner, ref } = await realLab(t, "kafka");
      await writeFile(join(ref.dir, "bundle/tutor/consumer.broken.json"), await readFile(join(ref.dir, "bundle/tutor/consumer.fixed.json")));
      const r = await prove(runner, ref, {});
      assert.ok(!r.ok); assert.equal(r.stage, "fault", r.report);
    }),
  ]);
});
