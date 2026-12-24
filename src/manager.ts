import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connectEngine, type Engine, type EngineProblem } from "./docker/engine.ts";
import { projectOf } from "./docker/override.ts";
import { createRunner, freePorts, LabInvalidError, PortBusyError, type CheckResult, type LabRef, type ObservationResult, type Runner, type ServiceState } from "./docker/runner.ts";
import { hashBundle } from "./lab/files.ts";
import { parseLab, type Lab } from "./lab/types.ts";
import { freshLab, prove as proveLab, type ProofResult } from "./proof.ts";
import { LabStore, type LabState } from "./store.ts";

export type LabStatus = LabState["status"] | "docker-unavailable";
export type LabView = Omit<LabState, "status" | "provenHash" | "version"> & { status: LabStatus; connect: Lab["connect"]; goal?: string; workspace: string; diskMiB?: number };
export interface LabInspection { view: LabView; services: ServiceState[]; observations: ObservationResult[]; actions: { id: string; title: string; description: string }[]; logs?: string }
export interface Budget { engine: "ok" | EngineProblem; limitMiB: number; activeLab?: { id: string; title: string; building?: true } }
export type LabErrorCode = "gone" | "active" | "memory" | "docker" | "unproven" | "not-running" | "not-usable" | "unknown-action" | "unknown-service" | "invalid" | "port" | "reset" | "containers-gone" | "used" | "action";

const MESSAGES: Record<LabErrorCode, string> = {
  gone: "This lab was removed.", active: "Another lab is already running or being built: {title}. Stop it first.",
  memory: "The lab needs {needed} MiB, the limit is {limit} MiB.", docker: "Docker is not available ({problem}). {detail}",
  unproven: "run_proof has not succeeded for the current files.", "not-running": "The lab is not running.", "not-usable": "The lab was not built successfully.",
  "unknown-action": "Unknown action. Available: {available}", "unknown-service": "Unknown service. Available: {available}",
  invalid: "The learner's compose.yaml is not allowed to run: {violations}", port: "Port {port} on this computer is taken by another program. Free it, or reset the lab to get new ports.",
  reset: "The lab could not be reset. Try again or remove it.", "containers-gone": "The containers of this lab were deleted. A reset creates them again.",
  used: "This plan already gave a lab. A new lab needs a new lab_plan.", action: "The action did not succeed, so the lab may be in between. Look at lab_status.",
};
export class LabError extends Error {
  code: LabErrorCode; params: Record<string, string | number>;
  constructor(code: LabErrorCode, params: Record<string, string | number> = {}) {
    super(MESSAGES[code].replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? "")).trim()); this.name = "LabError"; this.code = code; this.params = params;
  }
}

export interface LabManager {
  list(): Promise<{ labs: LabView[]; orphans: { id: string; containers: number }[] }>;
  get(id: string): Promise<LabView>;
  forChat(chatId: string): Promise<LabView | null>;
  forPlan(chatId: string, planQuestionId: string): Promise<LabView | null>;
  /** Has this consent already given a working lab? Stays true after the lab is deleted. */
  isUsed(chatId: string, planQuestionId: string): Promise<boolean>;
  budget(): Promise<Budget>;
  beginBuild(o: { chatId: string; planQuestionId: string; memoryMiB: number; internet: boolean; title: string; symptom: string }): Promise<LabState>;
  bundleDir(id: string): string;
  prove(id: string, signal?: AbortSignal): Promise<ProofResult>;
  buildLogs(id: string, service: string): Promise<string>;
  /** Did the proof succeed for exactly the files that are there now? */
  isProven(id: string): Promise<boolean>;
  finishBuild(id: string): Promise<LabView>;
  failBuild(id: string, reason: string): Promise<void>;
  check(id: string, signal?: AbortSignal): Promise<CheckResult[]>;
  act(id: string, actionId: string, signal?: AbortSignal): Promise<void>;
  inspect(id: string, o: { logs?: { service: string; lines: number } }, signal?: AbortSignal): Promise<LabInspection>;
  solution(id: string): Promise<{ cause: string; solution: string }>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  reset(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  removeOrphan(id: string): Promise<void>;
  reconcile(): Promise<void>;
  subscribe(listener: () => void): () => void;
}
export interface ManagerOptions {
  root: string; limitMiB(): number;
  connect?(): Promise<Engine | EngineProblem>; createRunner?(engine: Engine): Runner; prove?: typeof proveLab; engineCacheMs?: number;
}

export function createManager(o: ManagerOptions): LabManager {
  const store = new LabStore(o.root), connect = o.connect ?? (() => connectEngine()), makeRunner = o.createRunner ?? createRunner, prover = o.prove ?? proveLab;
  const listeners = new Set<() => void>(), queues = new Map<string, Promise<unknown>>(), building = new Set<string>();
  let lastCreated = 0, cached: { at: number; engine: Promise<Engine | EngineProblem> } | undefined;

  const changed = () => { for (const l of listeners) l(); };
  const save = async (state: LabState) => { await store.put(state); changed(); };
  /** Operations with the same key run one after another. */
  function queue<T>(key: string, run: () => Promise<T>): Promise<T> {
    const result = (queues.get(key) ?? Promise.resolve()).then(run, run), settled = result.catch(() => {});
    queues.set(key, settled);
    void settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
    return result;
  }
  const exclusive = <T>(run: () => Promise<T>) => queue("*", run); // decides which lab may be active

  const connected = () => {
    if (!cached || Date.now() - cached.at >= (o.engineCacheMs ?? 3000)) cached = { at: Date.now(), engine: connect().catch(e => ({ problem: "not-running" as const, detail: String((e as Error).message) })) };
    return cached.engine;
  };
  async function runner(): Promise<Runner> {
    const engine = await connected();
    if ("problem" in engine) throw new LabError("docker", { problem: engine.problem, detail: engine.detail });
    return makeRunner(engine);
  }
  async function known(id: string): Promise<LabState> { const state = await store.get(id); if (!state) throw new LabError("gone"); return state; }
  async function readLab(id: string): Promise<Lab | string[]> {
    let json: unknown;
    try { json = JSON.parse(await readFile(join(store.dir(id), "bundle", "lab.json"), "utf8")); }
    catch (e) { return [(e as NodeJS.ErrnoException).code === "ENOENT" ? "missing file lab.json" : `lab.json is not valid JSON: ${(e as Error).message}`]; }
    const parsed = parseLab(json);
    return "lab" in parsed ? parsed.lab : parsed.errors;
  }
  async function refOf(state: LabState): Promise<LabRef> {
    const lab = await readLab(state.id);
    if (state.status === "building" || state.status === "error" || Array.isArray(lab)) throw new LabError("not-usable");
    return { id: state.id, dir: store.dir(state.id), lab, ports: state.ports };
  }

  /** What Docker says about all labs, or null without Docker. Also removes containers of failed builds. */
  async function look(): Promise<Map<string, { running: number; total: number }> | null> {
    const engine = await connected();
    if ("problem" in engine) return null;
    const r = makeRunner(engine);
    let seen: Awaited<ReturnType<Runner["overview"]>>;
    try { seen = await r.overview(); } catch { cached = undefined; return null; }
    for (const { id } of seen) if ((await store.get(id))?.status === "error" && !queues.has(id)) await queue(id, () => r.down(id)).catch(() => {});
    return new Map(seen.map(x => [x.id, x]));
  }
  async function view(state: LabState, seen: Awaited<ReturnType<typeof look>>): Promise<LabView> {
    const { status, provenHash: _hash, version: _version, ...rest } = state, lab = status === "running" || status === "stopped" ? await readLab(state.id) : [];
    const fill = (s: string) => s.replaceAll("{{project}}", projectOf(state.id)).replace(/\{\{port\.([a-z0-9_-]+)\}\}/g, (_, n: string) => String(state.ports[n] ?? ""));
    return { ...rest, workspace: join(store.dir(state.id), "workspace"), ...(Array.isArray(lab) ? {} : { goal: lab.goal }),
      connect: Array.isArray(lab) ? [] : lab.connect.map(c => ({ ...c, ...(c.command && { command: fill(c.command) }), ...(c.url && { url: fill(c.url) }) })),
      status: status === "building" || status === "error" ? status : !seen ? "docker-unavailable" : seen.get(state.id)?.running ? "running" : "stopped" };
  }
  /** The lab a lesson is about: the one that works or is being built, else the latest. */
  function newest(all: LabState[], chatId: string, seen: Awaited<ReturnType<typeof look>>): LabState | undefined {
    const mine = all.filter(s => s.chatId === chatId);
    return mine.find(s => s.status === "building" || (s.status !== "error" && (seen ? !!seen.get(s.id)?.running : s.status === "running"))) ?? mine[0];
  }
  async function active(except?: string): Promise<LabState | undefined> {
    const seen = await look();
    return (await store.all()).find(s => s.id !== except && (s.status === "building" || (s.status !== "error" && seen?.get(s.id)?.running)));
  }
  async function refuseSecond(except?: string) { const other = await active(except); if (other) throw new LabError("active", { id: other.id, title: other.title }); }
  /** Give errors of Docker and of the lab a code, so that every caller can explain them. */
  function explain(e: unknown): never {
    if (e instanceof LabInvalidError) throw new LabError("invalid", { violations: e.violations.join("; ") });
    if (e instanceof PortBusyError) throw new LabError("port", { port: e.port });
    throw e;
  }
  async function running(id: string): Promise<{ state: LabState; ref: LabRef; r: Runner }> {
    const state = await known(id), r = await runner(), ref = await refOf(state);
    if (!(await r.overview()).find(x => x.id === id)?.running) throw new LabError("not-running");
    return { state, ref, r };
  }

  const manager: LabManager = {
    async list() {
      const seen = await look(), engine = await connected(), states = await store.all(), ids = new Set(await store.ids());
      const labs = await Promise.all(states.map(async s => {
        const v = await view(s, seen);
        return "problem" in engine || !seen ? v : { ...v, diskMiB: await makeRunner(engine).diskMiB(s.id).catch(() => 0) };
      }));
      return { labs, orphans: [...seen ?? []].filter(([id]) => !ids.has(id)).map(([id, x]) => ({ id, containers: x.total })) };
    },
    async get(id) { return view(await known(id), await look()); },
    async forChat(chatId) { const seen = await look(), state = newest(await store.all(), chatId, seen); return state ? view(state, seen) : null; },
    async forPlan(chatId, planQuestionId) { const seen = await look(), state = (await store.all()).find(s => s.chatId === chatId && s.planQuestionId === planQuestionId); return state ? view(state, seen) : null; },
    isUsed: (chatId, planQuestionId) => store.isUsed(chatId, planQuestionId),
    async budget() {
      const engine = await connected();
      if ("problem" in engine) return { engine, limitMiB: o.limitMiB() };
      const lab = await active();
      return { engine: "ok", limitMiB: Math.min(o.limitMiB(), engine.memTotalMiB), ...(lab && { activeLab: { id: lab.id, title: lab.title, ...(lab.status === "building" && { building: true as const }) } }) };
    },
    beginBuild: request => exclusive(async () => {
      await runner();
      const { limitMiB } = await manager.budget();
      if (request.memoryMiB > limitMiB) throw new LabError("memory", { needed: request.memoryMiB, limit: limitMiB });
      if (await store.isUsed(request.chatId, request.planQuestionId)) throw new LabError("used");
      await refuseSecond();
      lastCreated = Math.max(Date.now(), lastCreated + 1);
      const state: LabState = { version: 1, id: randomBytes(4).toString("hex"), ...request, status: "building", ports: {}, createdAt: new Date(lastCreated).toISOString() };
      building.add(state.id);
      await save(state);
      return state;
    }),
    bundleDir: id => join(store.dir(id), "bundle"),
    prove: (id, signal) => queue(id, async () => {
      const state = await known(id), lab = await readLab(id), refuse = (problems: string[]): ProofResult => ({ ok: false, stage: "validate", report: problems.join("\n") });
      if (state.status !== "building") throw new LabError("not-usable");
      if (Array.isArray(lab)) return refuse(lab);
      if (lab.requirements.memoryMiB > state.memoryMiB) return refuse([`requirements.memoryMiB is ${lab.requirements.memoryMiB}, the learner agreed to ${state.memoryMiB}`]);
      if (lab.requirements.internet && !state.internet) return refuse(["requirements.internet must be false, the learner agreed to a lab without internet"]);
      const ref: LabRef = { id, dir: store.dir(id), lab, ports: await freePorts(lab.ports.map(p => p.name)) }, { provenHash: _old, ...unproven } = state;
      await save({ ...unproven, ports: ref.ports });
      const result = await prover(await runner(), ref, { ...(signal && { signal }) });
      if (result.ok) await save({ ...unproven, ports: ref.ports, provenHash: result.hash });
      return result;
    }),
    async buildLogs(id, service) {
      const r = await runner(), names = (await r.services(id)).map(s => s.name);
      if (!names.includes(service)) throw new LabError("unknown-service", { available: names.join(", ") });
      return r.logs(id, service, 120);
    },
    isProven: async id => { const state = await known(id); return !!state.provenHash && state.provenHash === await hashBundle(manager.bundleDir(id)); },
    finishBuild: id => queue(id, async () => {
      const state = await known(id), lab = await readLab(id);
      if (state.status !== "building" || Array.isArray(lab) || !await manager.isProven(id)) throw new LabError("unproven");
      await store.markUsed(state.chatId, state.planQuestionId);
      await save({ ...state, status: "running", title: lab.title, symptom: lab.symptom });
      building.delete(id);
      return view((await store.get(id))!, await look());
    }),
    failBuild: (id, reason) => queue(id, async () => {
      const state = await store.get(id);
      if (state?.status !== "building") return;
      building.delete(id);
      await save({ ...state, status: "error", error: reason });
      try { await (await runner()).down(id); } catch { /* look() removes the containers when Docker is back */ }
    }),
    check: (id, signal) => queue(id, async () => {
      const { state, ref, r } = await running(id);
      const results = await r.runChecks(ref, ref.lab.checks.map(c => ({ ...c, retries: Math.min(c.retries, 3) })), signal);
      await save({ ...state, lastChecks: { at: new Date().toISOString(), results } });
      return results;
    }),
    act: (id, actionId, signal) => queue(id, async () => {
      const { ref, r } = await running(id), action = ref.lab.actions.find(a => a.id === actionId);
      if (!action) throw new LabError("unknown-action", { available: ref.lab.actions.map(a => a.id).join(", ") });
      try { await r.runSteps(ref, action.steps, signal); } catch (e) {
        if (signal?.aborted || e instanceof LabInvalidError || e instanceof PortBusyError) explain(e);
        throw new LabError("action"); // the message quotes the step, which may name files of tutor/
      } finally { changed(); }
    }),
    inspect: (id, { logs }, signal) => queue(id, async () => {
      const state = await known(id), r = await runner(), ref = await refOf(state), seen = await look(), services = await r.services(id);
      if (logs && !services.some(s => s.name === logs.service)) throw new LabError("unknown-service", { available: services.map(s => s.name).join(", ") });
      return { view: await view(state, seen), services, observations: seen?.get(id)?.running ? await r.observe(ref, signal) : [],
        actions: ref.lab.actions.map(({ id, title, description }) => ({ id, title, description })), ...(logs && { logs: await r.logs(id, logs.service, logs.lines) }) };
    }),
    async solution(id) {
      await refOf(await known(id));
      const [cause, solution] = await Promise.all(["cause", "solution"].map(n => readFile(join(manager.bundleDir(id), "tutor", `${n}.md`), "utf8")));
      return { cause: cause!, solution: solution! };
    },
    start: id => queue(id, () => exclusive(async () => {
      const state = await known(id), r = await runner(); await refOf(state);
      await refuseSecond(id);
      if (!(await r.overview()).some(x => x.id === id)) throw new LabError("containers-gone");
      await r.start(id).catch(explain);
      await save({ ...state, status: "running" });
    })),
    stop: id => queue(id, async () => { const state = await known(id), r = await runner(); await refOf(state); await r.stop(id); await save({ ...state, status: "stopped" }); }),
    reset: id => queue(id, () => exclusive(async () => {
      const { lastChecks: _old, ...state } = await known(id), r = await runner(), ref = await refOf(state);
      await refuseSecond(id);
      const again = async (at: LabRef) => { await freshLab(r, at); await r.runSteps(at, at.lab.fault); };
      try {
        try { await again(ref); } catch (e) {
          if (!(e instanceof PortBusyError)) throw e;
          ref.ports = await freePorts(ref.lab.ports.map(p => p.name));
          await again(ref);
        }
        await save({ ...state, status: "running", ports: ref.ports });
      } catch { // the reason may quote the steps of the fault, so it is not passed on
        await r.down(id).catch(() => {});
        await save({ ...state, status: "stopped" });
        throw new LabError("reset");
      }
    })),
    remove: id => queue(id, async () => {
      const state = await known(id), r = await runner();
      if (state.status === "building" && building.has(id)) throw new LabError("not-usable");
      await r.down(id);
      try { await store.remove(id); } catch (e) {
        if (!["EACCES", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
        await r.unlock(join(store.dir(id), "workspace"));
        await store.remove(id);
      }
      changed();
    }),
    removeOrphan: id => queue(id, async () => {
      if ((await store.ids()).includes(id) || !(await (await runner()).overview()).some(x => x.id === id)) throw new LabError("gone");
      await (await runner()).down(id); changed();
    }),
    async reconcile() {
      for (const state of await store.all()) if (state.status === "building" && !building.has(state.id)) await save({ ...state, status: "error", error: "interrupted" });
      const seen = await look();
      if (seen) for (const state of await store.all()) if (state.status === "running" && !seen.get(state.id)?.running) await save({ ...state, status: "stopped" });
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return manager;
}
