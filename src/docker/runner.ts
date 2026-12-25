import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { resolveInside } from "../lab/files.ts";
import type { Check, Lab, Step } from "../lab/types.ts";
import { bindsOf, nestedBinds, validateResolved, validateSource, type Bind } from "../lab/validate.ts";
import type { Engine, RunResult } from "./engine.ts";
import { BINDS_LABEL, GATEWAY_IMAGE, PLUGIN_ID, projectOf, renderOverride } from "./override.ts";

export type CheckResult = { id: string; title: string; status: "passed" | "failed" | "error"; detail: string };
export interface LabRef { id: string; dir: string; lab: Lab; ports: Record<string, number> }
export interface ServiceState { name: string; state: string; exitCode?: number }
export interface ObservationResult { id: string; title: string; ok: boolean; output: string }
export interface Runner {
  up(ref: LabRef, signal?: AbortSignal): Promise<void>;
  runSteps(ref: LabRef, steps: Step[], signal?: AbortSignal): Promise<void>;
  runChecks(ref: LabRef, checks: Check[], signal?: AbortSignal): Promise<CheckResult[]>;
  observe(ref: LabRef, signal?: AbortSignal): Promise<ObservationResult[]>;
  services(id: string): Promise<ServiceState[]>;
  /** Every lab of this plugin that has containers, known to the plugin or not. */
  overview(): Promise<{ id: string; running: number; total: number }[]>;
  /** Upper bound: images built for the lab, shared layers included. */
  diskMiB(id: string): Promise<number>;
  logs(id: string, service: string, lines: number): Promise<string>;
  stop(id: string): Promise<void>;
  start(id: string): Promise<void>;
  down(id: string): Promise<void>;
  /** Linux: containers run as root and leave files the user cannot delete. */
  unlock(dir: string): Promise<void>;
}
export class LabInvalidError extends Error {
  violations: string[];
  constructor(violations: string[]) { super(`The lab is not allowed to run:\n${violations.join("\n")}`); this.name = "LabInvalidError"; this.violations = violations; }
}
export class PortBusyError extends Error {
  port: number;
  constructor(port: number) { super(`Port ${port} on this computer is taken by another program`); this.name = "PortBusyError"; this.port = port; }
}

const RETRY_MS = 1500;
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(signal!.reason); }, timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
  signal?.addEventListener("abort", abort, { once: true });
});
const output = (r: RunResult, max: number) => `${r.stdout}${r.stdout && r.stderr && !r.stdout.endsWith("\n") ? "\n" : ""}${r.stderr}`.trim().slice(-max);

export function createRunner(engine: Engine, o: { dependencyWaitMs?: number } = {}): Runner {
  const container = (id: string, service: string) => `${projectOf(id)}-${service}-1`;
  const ofLab = (id: string) => ["--filter", `label=com.docker.compose.project=${projectOf(id)}`];
  async function must(args: string[], timeoutMs: number, signal?: AbortSignal, cwd?: string): Promise<RunResult> {
    const r = await engine.docker(args, { timeoutMs, ...(signal && { signal }), ...(cwd && { cwd }) });
    if (r.code === 0) return r;
    const text = r.timedOut ? `did not finish in ${Math.round(timeoutMs / 1000)} s\n${output(r, 3000)}` : output(r, 4000);
    const busy = /(?:address already in use|already allocated|ports are not available)/.test(text) && /127\.0\.0\.1:(\d+)/.exec(text);
    if (busy) throw new PortBusyError(Number(busy[1]));
    throw new Error(`docker ${args.find(a => /^[a-z]/.test(a))} failed: ${text}`);
  }
  const lines = async (args: string[]) => (await must(args, 30000)).stdout.split("\n").map(l => l.trim()).filter(Boolean);
  const containers = (id: string) => lines(["ps", "-aq", ...ofLab(id)]);

  /** What the containers of the lab mount now. It can differ from compose.yaml, which may have changed since. */
  async function liveBinds(id: string): Promise<Bind[]> {
    const ids = await containers(id);
    if (!ids.length) return [];
    return (await lines(["inspect", "--format", "{{json .Config.Labels}}", ...ids])).flatMap(line => {
      const labels = JSON.parse(line) as Record<string, string>;
      return (JSON.parse(labels[BINDS_LABEL] ?? "[]") as Omit<Bind, "service">[]).map(b => ({ ...b, service: labels["com.docker.compose.service"] ?? "?" }));
    });
  }

  /** The learner may have edited the workspace, so it is checked again before every use of compose.yaml. */
  async function prepare(ref: LabRef, signal?: AbortSignal) {
    const cwd = join(ref.dir, "workspace"), base = ["compose", "-p", projectOf(ref.id), "--project-directory", cwd, "-f", "compose.yaml"];
    const text = await readFile(join(cwd, "compose.yaml"), "utf8"), bad = validateSource(text, ref.lab);
    if (bad.length) throw new LabInvalidError(bad);
    const config = await engine.docker([...base, "config", "--format", "json"], { timeoutMs: 30000, cwd, ...(signal && { signal }) });
    if (config.code !== 0) throw new LabInvalidError([`compose.yaml: ${output(config, 2000)}`]);
    let resolved: any;
    try { resolved = JSON.parse(config.stdout); } catch { throw new LabInvalidError(["compose.yaml: too large"]); }
    const refused = validateResolved(resolved, ref.lab, cwd);
    if (refused.length) throw new LabInvalidError(refused);
    // Holds for all containers of a lab together, so no later start or restart can be led outside either.
    const binds = bindsOf(resolved), nested = nestedBinds([...await liveBinds(ref.id), ...binds]);
    if (nested.length) throw new LabInvalidError(nested);
    await writeFile(join(cwd, "compose.override.yaml"), renderOverride(ref.lab, ref.id, Object.keys(resolved.services), Object.keys(parse(text).volumes ?? {}), ref.ports, binds));
    return (args: string[], timeoutMs: number) => must([...base, "-f", "compose.override.yaml", ...args], timeoutMs, signal, cwd);
  }

  async function attempt(ref: LabRef, c: Check, signal?: AbortSignal): Promise<CheckResult> {
    const r = await engine.docker(["exec", container(ref.id, c.service), ...c.argv], { timeoutMs: c.timeoutSec * 1000, ...(signal && { signal }) });
    const result = (status: CheckResult["status"], detail: string) => ({ id: c.id, title: c.title, status, detail });
    if (r.timedOut) return result("error", `no answer in ${c.timeoutSec} s`);
    if (/^Error response from daemon: .*(is not running|is paused|No such container)/im.test(r.stderr)) return result("failed", `service ${c.service} is not running`);
    if (/^(OCI runtime exec failed|Error response from daemon|Cannot connect|failed to connect to the docker API|error during connect)/im.test(output(r, 65536)) && r.code !== c.exitCode) return result("error", output(r, 400));
    return result(r.code === c.exitCode && (!c.stdoutMatches || new RegExp(c.stdoutMatches).test(r.stdout)) ? "passed" : "failed", output(r, 400));
  }

  const runner: Runner = {
    async up(ref, signal) {
      const compose = await prepare(ref, signal);
      await compose(["up", "-d", "--build", "--quiet-pull", "--remove-orphans"], 900000);
      const ready = await runner.runChecks(ref, ref.lab.ready, signal), waiting = ready.filter(c => c.status !== "passed");
      if (waiting.length) throw new Error(`The lab did not become ready: ${waiting.map(c => `${c.id} (${c.status}): ${c.detail}`).join("\n")}`);
    },
    async runSteps(ref, steps, signal) {
      for (const step of steps) {
        if (step.kind === "file") {
          const to = resolveInside(join(ref.dir, "workspace"), step.to);
          await mkdir(dirname(to), { recursive: true });
          await copyFile(resolveInside(join(ref.dir, "bundle"), step.from), to);
        } else if (step.kind === "exec") {
          const r = await engine.docker(["exec", container(ref.id, step.service), ...step.argv], { timeoutMs: (step.timeoutSec ?? 60) * 1000, ...(signal && { signal }) });
          if (r.code !== 0) throw new Error(`Step ${JSON.stringify(step).slice(0, 500)} failed, ${r.timedOut ? "no answer in time" : `exit code ${r.code}`}:\n${output(r, 2000)}`);
        } else if (step.op === "recreate") await (await prepare(ref, signal))(["up", "-d", "--build", "--no-deps", "--force-recreate", step.service], 300000);
        else await must([step.op, ...(step.op === "stop" || step.op === "restart" ? ["-t", "5"] : []), container(ref.id, step.service)], 60000, signal);
      }
    },
    runChecks: (ref, checks, signal) => Promise.all(checks.map(async c => {
      for (let left = c.retries; ; left--) {
        const r = await attempt(ref, c, signal);
        if (r.status === "passed" || left <= 0) return r;
        await pause(RETRY_MS, signal);
      }
    })),
    observe: (ref, signal) => Promise.all(ref.lab.observations.map(async o => {
      const r = await engine.docker(["exec", container(ref.id, o.service), ...o.argv], { timeoutMs: (o.timeoutSec ?? 30) * 1000, ...(signal && { signal }) });
      return { id: o.id, title: o.title, ok: r.code === 0, output: r.timedOut ? "no answer in time" : output(r, 4000) };
    })),
    async services(id) {
      const rows = (await lines(["ps", "-a", "--format", '{{.Label "com.docker.compose.service"}}\t{{.State}}\t{{.Status}}', ...ofLab(id)])).map(l => l.split("\t"));
      return rows.filter(([name]) => name && !name.startsWith("lhlab-gw-")).map(([name, state, status]) => {
        const code = state === "exited" && /^Exited \((\d+)\)/.exec(status ?? "");
        return { name: name!, state: state ?? "unknown", ...(code && { exitCode: Number(code[1]) }) };
      }).sort((a, b) => a.name.localeCompare(b.name));
    },
    async overview() {
      const labs = new Map<string, { id: string; running: number; total: number }>();
      for (const line of await lines(["ps", "-a", "--format", '{{.Label "io.lhlab.id"}}\t{{.State}}\t{{.Label "com.docker.compose.service"}}', "--filter", `label=io.lhlab.plugin=${PLUGIN_ID}`])) {
        const [id, state, service] = line.split("\t");
        if (!id || !/^[a-z0-9]{8}$/.test(id)) continue;
        const lab = labs.get(id) ?? { id, running: 0, total: 0 };
        lab.total++;
        if ((state === "running" || state === "paused") && !service?.startsWith("lhlab-gw-")) lab.running++;
        labs.set(id, lab);
      }
      return [...labs.values()];
    },
    async diskMiB(id) {
      const images = [...new Set(await lines(["images", "-q", "--filter", `reference=${projectOf(id)}-*`]))];
      if (!images.length) return 0;
      return Math.ceil((await lines(["image", "inspect", "--format", "{{.Size}}", ...images])).reduce((sum, n) => sum + Number(n), 0) / 1048576);
    },
    async logs(id, service, count) { return output(await must(["logs", "--tail", String(count), container(id, service)], 20000), 16000); },
    async stop(id) { const all = await containers(id); if (all.length) await must(["stop", "-t", "5", ...all], 120000); },
    /** Like `docker compose start`, but without reading compose.yaml and without giving up on a sick dependency: in a broken lab that is normal. */
    async start(id) {
      const ids = await containers(id);
      if (!ids.length) throw new Error("The containers of this lab are gone");
      const rows = (await lines(["inspect", "--format", '{{.Id}}\t{{index .Config.Labels "com.docker.compose.service"}}\t{{index .Config.Labels "com.docker.compose.depends_on"}}\t{{range $name, $_ := .NetworkSettings.Networks}}{{$name}},{{end}}', ...ids])).map(l => l.split("\t"));
      const waiting = rows.map(([container, service, needs, networks]) => ({ container: container!, service: service!, networks: (networks ?? "").split(","), needs: (needs ?? "").split(",").filter(Boolean).map(n => n.split(":") as [string, string]) }));
      const byService = new Map(waiting.map(w => [w.service, w.container])), started = new Set<string>();
      const settled = async (service: string, condition: string) => {
        const container = byService.get(service), end = Date.now() + (o.dependencyWaitMs ?? 60000);
        while (container && condition !== "service_started" && Date.now() < end) {
          const [state, health] = (await lines(["inspect", "--format", "{{.State.Status}}\t{{if .State.Health}}{{.State.Health.Status}}{{end}}", container]))[0]!.split("\t");
          if (condition === "service_healthy" ? health === "healthy" || !health || state !== "running" : state !== "running") return;
          await pause(500);
        }
      };
      // Gateways first: when a port is taken, nothing else has been started yet.
      const gateways = waiting.filter(w => w.service.startsWith("lhlab-gw-"));
      // Docker 29.4 takes a container off its network when a start fails because of a taken port. Later starts then succeed, but without the port.
      for (const g of gateways) for (const network of ["default", "edge"].map(n => `${projectOf(id)}_${n}`)) if (!g.networks.includes(network)) await must(["network", "connect", network, g.container], 20000);
      if (gateways.length) await must(["start", ...gateways.map(w => w.container)], 60000);
      for (let rest = waiting.filter(w => !gateways.includes(w)); rest.length;) {
        const next = rest.filter(w => w.needs.every(([s]) => started.has(s) || !byService.has(s))), batch = next.length ? next : rest;
        await Promise.all(batch.flatMap(w => w.needs).map(([s, condition]) => settled(s, condition)));
        await must(["start", ...batch.map(w => w.container)], 120000);
        for (const w of batch) started.add(w.service);
        rest = rest.filter(w => !batch.includes(w));
      }
    },
    async down(id) {
      const project = projectOf(id);
      const sweep = async (find: string[], remove: string[]) => { const found = await lines(find); if (found.length) await must([...remove, ...new Set(found)], 120000); };
      await sweep(["ps", "-aq", ...ofLab(id)], ["rm", "-f", "-v"]);
      await Promise.all([sweep(["volume", "ls", "-q", ...ofLab(id)], ["volume", "rm"]), sweep(["network", "ls", "-q", ...ofLab(id)], ["network", "rm"]),
        sweep(["images", "--format", "{{.Repository}}:{{.Tag}}", "--filter", `reference=${project}-*`], ["image", "rm", "-f"])]);
    },
    async unlock(dir) { await must(["run", "--rm", "--network", "none", "--mount", `type=bind,source=${dir},target=/lab`, GATEWAY_IMAGE, "chmod", "-R", "a+rwX", "/lab"], 60000); },
  };
  return runner;
}

/** Ports that are free right now. All sockets stay open until every port is known, so they differ. */
export async function freePorts(names: string[]): Promise<Record<string, number>> {
  const open = await Promise.all(names.map(name => new Promise<{ name: string; port: number; close(): Promise<void> }>((resolve, reject) => {
    const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => resolve({ name, port: (server.address() as AddressInfo).port, close: () => new Promise(done => server.close(() => done())) }));
  })));
  await Promise.all(open.map(o => o.close()));
  return Object.fromEntries(open.map(o => [o.name, o.port]));
}
