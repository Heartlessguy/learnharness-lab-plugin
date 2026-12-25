import { join } from "node:path";
import type { CheckResult, LabRef, Runner } from "./docker/runner.ts";
import { hashBundle, listFiles, resetWorkspace } from "./lab/files.ts";
import type { Check } from "./lab/types.ts";
import { validateFiles } from "./lab/validate.ts";

export type ProofStage = "validate" | "healthy" | "fault" | "solution" | "solution-restart" | "actions" | "handoff" | "fault-restart";
export type ProofResult = { ok: true; hash: string } | { ok: false; stage: ProofStage; report: string };
export interface Clock { now(): number; sleep(ms: number): Promise<void> }

const HOLD_MS = 30000, SETTLE_MS = 40000, MAX_HOLD_MS = 120000, POLL_MS = 1500;
const realClock: Clock = { now: Date.now, sleep: ms => new Promise(done => setTimeout(done, ms)) };
const show = (results: CheckResult[]) => results.map(r => `- ${r.id}: ${r.status}: ${r.detail}`).join("\n");

/** Throw everything away and start the healthy lab from bundle/. */
export async function freshLab(runner: Runner, ref: LabRef, signal?: AbortSignal): Promise<void> {
  await runner.down(ref.id);
  try { await resetWorkspace(ref.dir); } catch (e) {
    if (!["EACCES", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    await runner.unlock(join(ref.dir, "workspace"));
    await resetWorkspace(ref.dir);
  }
  await runner.up(ref, signal);
}

/** Show that the lab works, breaks for good, can be repaired, and leave it broken for the learner. */
export async function prove(runner: Runner, ref: LabRef, o: { signal?: AbortSignal; onStage?(s: ProofStage): void; clock?: Clock }): Promise<ProofResult> {
  const { signal, clock = realClock } = o, { lab } = ref, bundle = join(ref.dir, "bundle");
  let stage: ProofStage = "validate";
  const enter = (s: ProofStage) => { signal?.throwIfAborted(); stage = s; o.onStage?.(s); };
  const pass = async (checks: Check[], message: string) => {
    const results = await runner.runChecks(ref, checks, signal);
    if (results.some(r => r.status !== "passed")) throw new Error(`${message}\n${show(results)}`);
  };
  // A restart also fails for a moment, so the failure must hold without a break: at least three runs over holdMs.
  // It has 40 s to begin, because traces of the healthy run can outlive the fault for a while.
  const broken = async (message: string, holdMs = HOLD_MS) => {
    const once = lab.checks.map(c => ({ ...c, retries: 0 })), begin = clock.now();
    for (let since = 0, runs = 0; ;) {
      const at = clock.now(), results = await runner.runChecks(ref, once, signal);
      if (results.some(r => r.status === "failed")) {
        if (!runs++) since = at;
        if (runs >= 3 && clock.now() - since >= holdMs) return;
      } else { runs = 0; if (clock.now() - begin > SETTLE_MS) throw new Error(`${message}\n${show(results)}`); }
      signal?.throwIfAborted();
      await clock.sleep(POLL_MS);
    }
  };
  const restart = async () => { await runner.stop(ref.id); await runner.start(ref.id); };

  try {
    enter("validate");
    const missing = validateFiles(await listFiles(bundle), lab);
    if (missing.length) return { ok: false, stage, report: missing.join("\n") };
    const hash = await hashBundle(bundle);
    enter("healthy");
    await freshLab(runner, ref, signal);
    await pass(lab.checks, "All checks must pass on the healthy lab.");
    enter("fault");
    await runner.runSteps(ref, lab.fault, signal);
    await broken("After the fault at least one check must fail and keep failing for 30 seconds.");
    enter("solution");
    await runner.runSteps(ref, lab.solution, signal);
    await pass(lab.checks, "All checks must pass after the solution.");
    enter("solution-restart");
    await restart();
    await pass(lab.ready, "The repaired lab must become ready again after stop and start.");
    await pass(lab.checks, "All checks must still pass after the repaired lab is stopped and started.");
    enter("actions");
    const failed = (await runner.observe(ref, signal)).filter(x => !x.ok);
    if (failed.length) throw new Error(`Every observation must succeed.\n${failed.map(x => `- ${x.id}: ${x.output}`).join("\n")}`);
    for (const [i, action] of lab.actions.entries()) {
      if (i) await freshLab(runner, ref, signal);
      await runner.runSteps(ref, action.steps, signal);
    }
    enter("handoff");
    const start = clock.now();
    await freshLab(runner, ref, signal); // images are cached by now, so this is the usual start time
    const startMs = clock.now() - start;
    await runner.runSteps(ref, lab.fault, signal);
    await broken("The fault did not come back on a clean lab.");
    enter("fault-restart");
    await restart();
    await broken("The fault must survive stop and start. Keep it in a file, a volume or the data, not in a running process.", Math.min(MAX_HOLD_MS, Math.max(HOLD_MS, 2 * startMs)));
    if (await hashBundle(bundle) !== hash) throw new Error("The files of the lab were changed during the proof. Run it again.");
    return { ok: true, hash };
  } catch (e) {
    if (signal?.aborted || (e as Error).name === "AbortError") throw e;
    const services = await runner.services(ref.id).catch(() => []);
    const logs = await Promise.all(services.map(async s => `--- ${s.name} (${s.state}${s.exitCode === undefined ? "" : `, exit code ${s.exitCode}`})\n${(await runner.logs(ref.id, s.name, 50).catch(() => "no logs")).slice(-2500)}`));
    return { ok: false, stage, report: `${(e as Error).message.slice(0, 5000)}\n${logs.join("\n")}`.slice(0, 20000) };
  }
}
