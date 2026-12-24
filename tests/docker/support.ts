import { randomBytes } from "node:crypto";
import { resetWorkspace } from "../../src/lab/files.ts";
import { connectEngine, type Engine } from "../../src/docker/engine.ts";
import { createRunner, freePorts, type LabRef, type Runner } from "../../src/docker/runner.ts";
import { fixture, labDir, labOf } from "../helpers.ts";

export async function realEngine(): Promise<Engine> {
  const engine = await connectEngine();
  if (!("docker" in engine)) throw new Error(JSON.stringify(engine));
  return engine;
}
export async function realLab(t: { after(fn: () => unknown): void }, name = "tiny"): Promise<{ engine: Engine; runner: Runner; ref: LabRef }> {
  const engine = await realEngine(), runner = createRunner(engine), lab = labOf(fixture(name)), id = randomBytes(4).toString("hex");
  const dir = labDir(t, name);
  t.after(() => runner.down(id));
  await resetWorkspace(dir);
  return { engine, runner, ref: { id, dir, lab, ports: await freePorts(lab.ports.map(p => p.name)) } };
}
/** Everything Docker still has with the label of this lab. */
export async function leftovers(engine: Engine, id: string): Promise<string[]> {
  const ask = async (args: string[]) => (await engine.docker(args, { timeoutMs: 20000 })).stdout.split("\n").filter(Boolean);
  const label = ["--filter", `label=io.lhlab.id=${id}`];
  return (await Promise.all([ask(["ps", "-aq", ...label]), ask(["volume", "ls", "-q", ...label]), ask(["network", "ls", "-q", ...label]), ask(["images", "-q", "--filter", `reference=lhlab-${id}-*`])])).flat();
}
