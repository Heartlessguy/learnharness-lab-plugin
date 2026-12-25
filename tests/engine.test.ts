import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { candidateBinaries, connectEngine, isLocalEndpoint, runProcess } from "../src/docker/engine.ts";
import { tempDir } from "./helpers.ts";

for (const [host, local] of [["unix:///x", true], ["npipe:////./pipe/x", true], ["tcp://127.0.0.1:2375", false], ["ssh://h", false], ["", false], ["npipe:////server/pipe/x", false]] as const)
  test(`endpoint ${host || "(empty)"} is ${local ? "local" : "refused"}`, () => assert.equal(isLocalEndpoint(host), local));

test("PATH comes first, then the usual places of macOS", () => {
  const found = candidateBinaries("darwin", { PATH: "/a:/b", HOME: "/home/me" });
  assert.deepEqual(found.slice(0, 2), ["/a/docker", "/b/docker"]);
  for (const p of ["/opt/homebrew/bin/docker", "/usr/local/bin/docker", "/home/me/.orbstack/bin/docker", "/home/me/.rd/bin/docker", "/Applications/Docker.app/Contents/Resources/bin/docker"]) assert.ok(found.includes(p), p);
});
test("Windows looks for docker.exe in Program Files, whatever the case of Path", () => {
  const found = candidateBinaries("win32", { Path: "C:\\a;C:\\b", ProgramFiles: "C:\\Program Files" });
  assert.equal(found[0], "C:\\a\\docker.exe");
  assert.ok(found.includes("C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe"));
});
test("a relative PATH entry is never used", () => assert.ok(candidateBinaries("linux", { PATH: ".::/a" }).every(p => p.startsWith("/"))));

const node = (code: string, o: Partial<Parameters<typeof runProcess>[2]> = {}) => runProcess(process.execPath, ["-e", code], { env: process.env, timeoutMs: 10000, ...o });
test("returns the code and both streams", async () => {
  const r = await node("console.log('вывод'); console.error('ошибка'); process.exit(3)");
  assert.deepEqual([r.code, r.stdout.trim(), r.stderr.trim(), r.truncated, r.timedOut], [3, "вывод", "ошибка", false, false]);
});
test("a timeout kills the process", async () => {
  const start = Date.now(), r = await node("setInterval(() => {}, 1000)", { timeoutMs: 300 });
  assert.equal(r.timedOut, true); assert.ok(Date.now() - start < 5000);
});
test("a process that ignores the polite signal is killed too", { skip: process.platform === "win32" }, async () => {
  const r = await node("process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)", { timeoutMs: 500, graceMs: 200 });
  assert.equal(r.timedOut, true);
});
test("1 MiB of output is cut to 64 KiB", async () => {
  const r = await node("process.stdout.write('x'.repeat(1048576))");
  assert.equal(r.truncated, true); assert.equal(r.stdout.length, 65536);
});
test("the end of a long error output survives", async () => assert.match((await node("process.stderr.write('x'.repeat(1048576) + 'the reason')")).stderr, /the reason$/));
test("an abort ends the process and rejects", async () => {
  const c = new AbortController(), start = Date.now(); setTimeout(() => c.abort(), 200);
  await assert.rejects(node("setInterval(() => {}, 1000)", { signal: c.signal }), { name: "AbortError" });
  assert.ok(Date.now() - start < 5000);
  await assert.rejects(node("0", { signal: c.signal }), { name: "AbortError" });
});
test("a missing program rejects", async () => assert.rejects(runProcess("/no/such/docker", [], { env: {}, timeoutMs: 1000 }), /ENOENT/));

const unix = { skip: process.platform === "win32" && "the fake docker is a script with a shebang" };
function fakeDocker(t: Parameters<typeof tempDir>[0], o: { host?: string; info?: string; compose?: string }) {
  const dir = tempDir(t), file = join(dir, "docker");
  writeFileSync(file, `#!${process.execPath}
const a = process.argv.slice(2), out = (x, code = 0) => { console[code ? "error" : "log"](x); process.exit(code); };
if (a[0] === "context") out(JSON.stringify([{ Endpoints: { docker: { Host: ${JSON.stringify(o.host ?? "unix:///fake.sock")} } } }]));
if (a[0] !== "-H") out("host not pinned: " + a, 1);
if (a[2] === "info") ${o.info ?? "out(JSON.stringify({ MemTotal: 8 * 1073741824 }))"};
if (a[2] === "compose" && a[3] === "version") ${o.compose ?? "out('5.7.0')"};
out(JSON.stringify({ args: a, env: process.env }));
`);
  chmodSync(file, 0o755);
  return { PATH: dir, HOME: dir };
}
test("connects and pins the endpoint, without host variables", unix, async t => {
  const engine = await connectEngine({ ...fakeDocker(t, {}), COMPOSE_FILE: "/evil.yaml", COMPOSE_PROJECT_NAME: "x", SECRET_TOKEN: "s" });
  assert.ok("docker" in engine); assert.equal(engine.memTotalMiB, 8192);
  const seen = JSON.parse((await engine.docker(["ps"], { timeoutMs: 5000 })).stdout);
  assert.deepEqual(seen.args, ["-H", "unix:///fake.sock", "ps"]);
  for (const k of ["COMPOSE_FILE", "COMPOSE_PROJECT_NAME", "SECRET_TOKEN", "DOCKER_HOST"]) assert.equal(k in seen.env, false, k);
  assert.equal(seen.env.COMPOSE_DISABLE_ENV_FILE, "1");
});
test("a local DOCKER_HOST wins over the context", unix, async t => {
  const engine = await connectEngine({ ...fakeDocker(t, {}), DOCKER_HOST: "unix:///rootless.sock" });
  assert.ok("docker" in engine); assert.match((await engine.docker(["ps"], { timeoutMs: 5000 })).stdout, /rootless/);
});
const problem = async (env: NodeJS.ProcessEnv) => { const e = await connectEngine(env, []); return "problem" in e ? e.problem : "ok"; };
test("problems have names", unix, async t => {
  assert.equal(await problem({ PATH: tempDir(t), HOME: tempDir(t) }), "not-installed");
  assert.equal(await problem(fakeDocker(t, { host: "ssh://server" })), "remote");
  assert.equal(await problem({ ...fakeDocker(t, {}), DOCKER_HOST: "tcp://10.0.0.1:2375" }), "remote");
  assert.equal(await problem(fakeDocker(t, { info: "out('Cannot connect to the Docker daemon', 1)" })), "not-running");
  assert.equal(await problem(fakeDocker(t, { compose: "out('docker: unknown command', 1)" })), "no-compose");
  assert.equal(await problem(fakeDocker(t, { compose: "out('1.29.2')" })), "no-compose");
});
