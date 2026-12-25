import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, LabInvalidError, PortBusyError } from "../../src/docker/runner.ts";
import { leftovers, realLab } from "./support.ts";

test("a lab goes through its whole life", async t => {
  const { engine, runner, ref } = await realLab(t), page = async () => (await fetch(`http://127.0.0.1:${ref.ports.web}/`)).text();
  const status = async () => (await runner.runChecks(ref, ref.lab.checks))[0]!.status;
  const stranger = (await engine.docker(["run", "-d", "--rm", "busybox:1.37", "sleep", "120"], { timeoutMs: 60000 })).stdout.trim();
  t.after(() => engine.docker(["rm", "-f", stranger], { timeoutMs: 20000 }));

  await runner.up(ref);
  assert.equal(await status(), "passed");
  assert.equal(await page(), "ok\n");
  assert.deepEqual(await runner.observe(ref), [{ id: "page", title: "Что отдаёт страница", ok: true, output: "ok" }]);
  assert.deepEqual(await runner.services(ref.id), [{ name: "web", state: "running" }]);

  await t.test("no way out to the internet", async () => {
    const out = { id: "out", title: "", service: "web", argv: ["wget", "-T", "5", "-qO-", "http://example.com"], exitCode: 0, timeoutSec: 20, retries: 0 };
    assert.equal((await runner.runChecks(ref, [out]))[0]!.status, "failed");
  });
  await t.test("the fault breaks it and the solution repairs it", async () => {
    await runner.runSteps(ref, ref.lab.fault); assert.equal(await status(), "failed");
    await runner.runSteps(ref, ref.lab.solution); assert.equal(await status(), "passed");
  });
  await t.test("a hanging check is an error, not a failure", async () => {
    const [r] = await runner.runChecks(ref, [{ ...ref.lab.checks[0]!, argv: ["sleep", "60"], timeoutSec: 1, retries: 0 }]);
    assert.equal(r!.status, "error");
  });
  await t.test("a check that cannot run at all is an error", async () => {
    const [r] = await runner.runChecks(ref, [{ ...ref.lab.checks[0]!, argv: ["no-such-program"], retries: 0 }]);
    assert.equal(r!.status, "error");
  });
  await t.test("a failing step says which one", async () =>
    assert.rejects(runner.runSteps(ref, [{ kind: "exec", service: "web", argv: ["sh", "-c", "echo why >&2; exit 3"] }]), /exit code 3[\s\S]*why/));
  await t.test("every service operation works", async () => {
    for (const op of ["restart", "pause", "unpause", "stop", "start", "recreate"] as const) await runner.runSteps(ref, [{ kind: "service", service: "web", op }]);
    assert.equal(await status(), "passed");
    assert.equal(await page(), "ok\n");
  });
  await t.test("logs of one service", async () => {
    await runner.runSteps(ref, [{ kind: "service", service: "web", op: "stop" }]);
    assert.equal((await runner.runChecks(ref, ref.lab.checks.map(c => ({ ...c, retries: 0 }))))[0]!.status, "failed", "a stopped service means the lab is broken");
    assert.equal((await runner.services(ref.id))[0]!.state, "exited");
    assert.equal(typeof await runner.logs(ref.id, "web", 10), "string");
  });
  await t.test("stop and start keep what is inside the containers", async () => {
    await runner.start(ref.id);
    await runner.runSteps(ref, [{ kind: "exec", service: "web", argv: ["touch", "/kept"] }]);
    await runner.stop(ref.id);
    const taken = createServer().listen(ref.ports.web, "127.0.0.1"); await new Promise(r => taken.once("listening", r));
    await assert.rejects(runner.start(ref.id), (e: Error) => e instanceof PortBusyError && e.port === ref.ports.web);
    await new Promise(r => taken.close(r));
    await runner.start(ref.id);
    await runner.runSteps(ref, [{ kind: "exec", service: "web", argv: ["test", "-e", "/kept"] }]);
    assert.equal(await page(), "ok\n");
  });
  // Docker 29.4 does this by itself after a start that failed because of a taken port, and then starts without the port.
  await t.test("start brings back the port of a gateway that lost its network", async () => {
    await runner.stop(ref.id);
    const lost = await engine.docker(["network", "disconnect", `lhlab-${ref.id}_edge`, `lhlab-${ref.id}-lhlab-gw-web-1`], { timeoutMs: 20000 });
    assert.equal(lost.code, 0, lost.stderr);
    await runner.start(ref.id);
    assert.equal(await page(), "ok\n");
  });
  await t.test("down leaves nothing of the lab and does not touch others", async () => {
    await runner.down(ref.id);
    assert.deepEqual(await leftovers(engine, ref.id), []);
    assert.match((await engine.docker(["ps", "-q", "--no-trunc"], { timeoutMs: 20000 })).stdout, new RegExp(stranger));
    await runner.down(ref.id);
  });
});

test("a dangerous compose.yaml in the workspace never starts", async t => {
  const { engine, runner, ref } = await realLab(t);
  await writeFile(join(ref.dir, "workspace/compose.yaml"), "services:\n  web:\n    image: busybox:1.37\n    mem_limit: 32m\n    privileged: true\n");
  await assert.rejects(runner.up(ref), (e: Error) => e instanceof LabInvalidError && /privileged/.test(e.violations.join()));
  await writeFile(join(ref.dir, "workspace/compose.yaml"), "services:\n  web:\n    image: busybox:1.37\n    mem_limit: 32m\n    volumes: ['/:/host']\n");
  await assert.rejects(runner.up(ref), LabInvalidError);
  assert.deepEqual(await leftovers(engine, ref.id), []);
});

test("an abort stops the start", async t => {
  const { runner, ref } = await realLab(t);
  await assert.rejects(runner.up(ref, AbortSignal.abort()), { name: "AbortError" });
});

test("start follows depends_on, and a dependency that stays sick does not block it", async t => {
  const { engine, runner, ref } = await realLab(t);
  ref.lab.requirements.memoryMiB = 128;
  await writeFile(join(ref.dir, "workspace/compose.yaml"), `services:
  web:
    image: busybox:1.37
    init: true
    mem_limit: 32m
    command: ["sh", "-c", "sleep 2; exec httpd -f -p 8080 -h /www"]
    healthcheck: { test: ["CMD", "sh", "-c", "test ! -e /sick && wget -qO- http://127.0.0.1:8080/"], interval: 1s, retries: 30 }
    volumes: ["./files:/www:ro"]
  client:
    image: busybox:1.37
    init: true
    mem_limit: 32m
    command: ["sh", "-c", "wget -qO- http://web:8080/ && exec sleep 600"]
    depends_on: { web: { condition: service_healthy } }
`);
  await runner.up(ref);
  await runner.stop(ref.id); await runner.start(ref.id);
  await new Promise(r => setTimeout(r, 500));
  assert.deepEqual((await runner.services(ref.id)).map(s => [s.name, s.state]), [["client", "running"], ["web", "running"]]);
  await runner.runSteps(ref, [{ kind: "exec", service: "web", argv: ["touch", "/sick"] }]);
  await runner.stop(ref.id);
  await createRunner(engine, { dependencyWaitMs: 4000 }).start(ref.id);
  assert.equal((await runner.services(ref.id)).find(s => s.name === "client")!.state, "running");
});

test("a service cannot swap the folder another service mounts", async t => {
  const { engine, runner, ref } = await realLab(t), compose = join(ref.dir, "workspace/compose.yaml"), files = join(ref.dir, "workspace/files");
  ref.lab.requirements.memoryMiB = 128; await mkdir(join(files, "data"));
  const yaml = (a: string, b: string) => `services:\n  web:\n    image: busybox:1.37\n    init: true\n    mem_limit: 32m\n    command: httpd -f -p 8080 -h /w\n    volumes: ['${a}']\n  b:\n    image: busybox:1.37\n    init: true\n    mem_limit: 32m\n    command: sleep 600\n    volumes: [${b}]\n`;
  await writeFile(compose, yaml("./files:/w", "'./files/data:/data'"));
  await assert.rejects(runner.up(ref), (e: Error) => e instanceof LabInvalidError && /service web/.test(e.message));
  assert.deepEqual(await leftovers(engine, ref.id), []);
  // The same in two moves: first without the inner mount, then a new compose.yaml that looks harmless on its own.
  await writeFile(compose, yaml("./files:/w", "")); await runner.up(ref);
  await writeFile(compose, yaml("./files:/w:ro", "'./files/data:/data'"));
  await assert.rejects(runner.runSteps(ref, [{ kind: "service", service: "b", op: "recreate" }]), (e: Error) => e instanceof LabInvalidError && /service web/.test(e.message));
});
