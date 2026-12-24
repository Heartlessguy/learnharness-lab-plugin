import assert from "node:assert/strict";
import { test } from "node:test";
import { connectEngine } from "../../src/docker/engine.ts";

test("the real Docker answers", async () => {
  const engine = await connectEngine();
  assert.ok("docker" in engine, JSON.stringify(engine));
  assert.ok(engine.memTotalMiB > 0);
  assert.equal((await engine.docker(["compose", "ls", "--format", "json"], { timeoutMs: 20000 })).code, 0);
});
