import { join } from "node:path";
import type { EngineProblem } from "../src/docker/engine.ts";
import type { LabRef, Runner } from "../src/docker/runner.ts";
import { hashBundle } from "../src/lab/files.ts";
import { createManager } from "../src/manager.ts";
import type { ProofResult } from "../src/proof.ts";
import { tempDir } from "./helpers.ts";

type T = Parameters<typeof tempDir>[0];
/** A manager over a pretend Docker that only remembers which labs have containers. */
export function setup(t: T, root = tempDir(t)) {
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
