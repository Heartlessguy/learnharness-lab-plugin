import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { Engine, RunResult } from "../src/docker/engine.ts";
import { createRunner, LabInvalidError, type LabRef } from "../src/docker/runner.ts";
import { resetWorkspace } from "../src/lab/files.ts";
import { fixture, labDir, labOf } from "./helpers.ts";

const answer = (r: Partial<RunResult> = {}): RunResult => ({ code: 0, stdout: "", stderr: "", truncated: false, timedOut: false, ...r });
const engine = (reply: (args: string[]) => Partial<RunResult>): Engine => ({ memTotalMiB: 8000, docker: async args => answer(reply(args)) });
async function tiny(t: Parameters<typeof labDir>[0]): Promise<LabRef> { const dir = labDir(t, "tiny"); await resetWorkspace(dir); return { id: "abc12345", dir, lab: labOf(fixture("tiny")), ports: { web: 50123 } }; }

for (const stderr of ["Cannot connect to the Docker daemon at unix:///x. Is the docker daemon running?", "failed to connect to the docker API at unix:///x; check if the path is correct", "error during connect: Get \"http://%2Fx\": EOF"])
  test(`Docker went away during a check, that says nothing about the lab: ${stderr.slice(0, 24)}`, async t => {
    const ref = await tiny(t), [r] = await createRunner(engine(() => ({ code: 1, stderr }))).runChecks(ref, ref.lab.checks.map(c => ({ ...c, retries: 0 })));
    assert.equal(r!.status, "error");
  });

test("a service missing from the learner's compose.yaml is named without the steps that need it", async t => {
  const ref = await tiny(t); ref.lab.fault = [{ kind: "service", service: "web", op: "restart" }]; ref.lab.solution = ref.lab.fault;
  writeFileSync(join(ref.dir, "workspace/compose.yaml"), "services:\n  other: { image: 'busybox:1.37', mem_limit: 32m }\n");
  await assert.rejects(createRunner(engine(() => ({}))).up(ref), e => { assert.ok(e instanceof LabInvalidError); assert.match(e.message, /service web/); assert.doesNotMatch(e.message, /lab\.json|fault|solution/); return true; });
});

test("a container that is still there counts too: nobody may write around the mount of another", async t => {
  const ref = await tiny(t), files = join(ref.dir, "workspace/files"), labels = (writable: boolean) => JSON.stringify({ "com.docker.compose.service": "old", "io.lhlab.binds": JSON.stringify([{ source: files, writable }]) });
  await mkdir(join(files, "data"));
  const config = JSON.stringify({ name: "lhlab-abc12345", services: { web: { image: "busybox:1.37", mem_limit: "33554432", networks: { default: null }, volumes: [{ type: "bind", source: join(files, "data"), target: "/d" }] } }, networks: { default: { name: "lhlab-abc12345_default", ipam: {} } } });
  const recreate = (writable: boolean) => createRunner(engine(args => ({ stdout: args.includes("config") ? config : args[0] === "ps" ? "c1\n" : args[0] === "inspect" ? `${labels(writable)}\n` : "" }))).runSteps(ref, [{ kind: "service", service: "web", op: "recreate" }]);
  await assert.rejects(recreate(true), (e: Error) => e instanceof LabInvalidError && /old/.test(e.message));
  await recreate(false);
  const override = JSON.parse(await readFile(join(ref.dir, "workspace/compose.override.yaml"), "utf8"));
  assert.deepEqual(JSON.parse(override.services.web.labels["io.lhlab.binds"]), [{ source: join(files, "data"), writable: true }]);
});
