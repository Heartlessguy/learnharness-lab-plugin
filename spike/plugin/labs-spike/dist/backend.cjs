// THROWAWAY spike: can a model build a provable lab? Not product code.
const fs = require("node:fs"), path = require("node:path"), net = require("node:net"), crypto = require("node:crypto"), os = require("node:os");
const { spawn } = require("node:child_process");
const DOCKER = ["/opt/homebrew/bin/docker", "/usr/local/bin/docker", "/usr/bin/docker"].find(p => fs.existsSync(p));
const ENV = { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", HOME: os.homedir() };
const CAP = 64 * 1024, PER_SERVICE = new Set(["image", "build", "command", "entrypoint", "environment", "depends_on", "healthcheck", "mem_limit", "volumes",
  "networks", "init", "working_dir", "user", "hostname", "tmpfs", "stop_grace_period", "stop_signal", "ulimits", "read_only", "shm_size", "expose", "cpus", "cap_add", "restart"]);

function docker(args, { cwd, timeoutMs = 60000, signal } = {}) {
  return new Promise(resolve => {
    const child = spawn(DOCKER, args, { cwd, env: ENV, stdio: ["ignore", "pipe", "pipe"], signal });
    let out = "", err = "", timedOut = false;
    child.stdout.on("data", d => { if (out.length < CAP) out += d; }); child.stderr.on("data", d => { err = (err + d).slice(-CAP); });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.on("error", e => { clearTimeout(timer); resolve({ code: null, out, err: String(e), timedOut }); });
    child.on("close", code => { clearTimeout(timer); resolve({ code, out, err, timedOut }); });
  });
}
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const walk = (dir, base = dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]).sort() : [];
const hash = dir => { const h = crypto.createHash("sha256"); for (const f of walk(dir)) h.update(f + "\0").update(fs.readFileSync(path.join(dir, f))).update("\0"); return h.digest("hex"); };
const inside = (root, rel) => { const p = path.resolve(root, String(rel)); if (!p.startsWith(root + path.sep)) throw new Error(`Path outside the lab: ${rel}`); return p; };

class LabBox {
  constructor(root, id) { this.id = id; this.project = `lhlab-${id}`; this.bundle = path.join(root, id, "bundle"); this.ws = path.join(root, id, "workspace"); this.proven = null; this.proofs = []; fs.mkdirSync(this.bundle, { recursive: true }); }
  compose(args, o) { return docker(["compose", "-p", this.project, ...args], { cwd: this.ws, ...o }); }
  lab() {
    const lab = JSON.parse(fs.readFileSync(path.join(this.bundle, "lab.json"), "utf8")), bad = [];
    for (const k of ["title", "symptom", "goal"]) if (typeof lab[k] !== "string" || !lab[k].trim()) bad.push(`lab.json: ${k} must be a non-empty string`);
    for (const k of ["ports", "connect", "ready", "checks", "observations", "actions", "fault", "solution"]) if (!Array.isArray(lab[k])) bad.push(`lab.json: ${k} must be an array`);
    if (bad.length) throw new Error(bad.join("\n"));
    for (const k of ["ready", "checks", "fault", "solution"]) if (!lab[k].length) bad.push(`lab.json: ${k} must not be empty`);
    for (const c of [...lab.ready, ...lab.checks, ...lab.observations]) if (!c.id || !c.service || !Array.isArray(c.argv)) bad.push(`lab.json: check/observation needs id, service, argv[]: ${JSON.stringify(c)}`);
    for (const s of [...lab.fault, ...lab.solution, ...lab.actions.flatMap(a => a.steps ?? [])]) if (!["exec", "service", "file"].includes(s.kind)) bad.push(`lab.json: unknown step kind ${JSON.stringify(s)}`);
    for (const f of ["tutor/cause.md", "tutor/solution.md"]) if (!fs.existsSync(path.join(this.bundle, f))) bad.push(`missing ${f}`);
    if (bad.length) throw new Error(bad.join("\n"));
    return lab;
  }
  async guard(lab) {
    const bad = [], raw = fs.readFileSync(path.join(this.ws, "compose.yaml"), "utf8");
    if (/^\s*(include|extends|env_file|ports|container_name|network_mode|privileged|devices|configs|secrets)\s*:/m.test(raw)) bad.push("compose.yaml uses a forbidden key (include, extends, env_file, ports, container_name, network_mode, privileged, devices, configs, secrets)");
    if (/^networks\s*:/m.test(raw)) bad.push("compose.yaml must not define networks");
    if (raw.replace(/\$\$/g, "").includes("$")) bad.push("compose.yaml: escape every $ as $$");
    if (bad.length) throw new Error(bad.join("\n"));
    const r = await this.compose(["-f", "compose.yaml", "config", "--format", "json"]);
    if (r.code !== 0) throw new Error(`docker compose config failed:\n${r.err.slice(-3000)}`);
    const cfg = JSON.parse(r.out); let mem = 0; const ws = fs.realpathSync(this.ws);
    for (const [name, s] of Object.entries(cfg.services ?? {})) {
      for (const k of Object.keys(s)) if (!PER_SERVICE.has(k)) bad.push(`service ${name}: key ${k} is not allowed`);
      if (s.restart && s.restart !== "no") bad.push(`service ${name}: restart must be omitted`);
      for (const c of s.cap_add ?? []) if (c !== "NET_ADMIN") bad.push(`service ${name}: cap_add ${c} is not allowed`);
      if (!s.mem_limit) bad.push(`service ${name}: mem_limit is required`); mem += Number(s.mem_limit ?? 0);
      if (s.image && !s.build && (!/:[^/]+$/.test(s.image) || s.image.endsWith(":latest"))) bad.push(`service ${name}: pin the image tag`);
      if (s.build) { for (const k of Object.keys(s.build)) if (!["context", "dockerfile", "args", "target"].includes(k)) bad.push(`service ${name}: build.${k} is not allowed`); if (!(s.build.context + path.sep).startsWith(ws + path.sep)) bad.push(`service ${name}: build context outside the lab`); }
      for (const v of s.volumes ?? []) if (v.type === "bind" ? !(fs.existsSync(v.source) ? fs.realpathSync(v.source) : v.source).startsWith(ws + path.sep) : !["volume", "tmpfs"].includes(v.type)) bad.push(`service ${name}: mount ${v.source} is not allowed`);
    }
    for (const [n, v] of Object.entries(cfg.volumes ?? {})) if (v?.driver_opts || v?.external || (v?.driver && v.driver !== "local")) bad.push(`volume ${n}: options are not allowed`);
    if (mem > 2560 * 1048576) bad.push(`memory limits add up to ${Math.round(mem / 1048576)} MiB; the maximum is 2560`);
    for (const x of [...lab.ports, ...lab.ready, ...lab.checks, ...lab.observations]) if (!cfg.services?.[x.service]) bad.push(`lab.json refers to unknown service ${x.service}`);
    if (bad.length) throw new Error(bad.join("\n"));
    return Object.keys(cfg.services);
  }
  async fresh(lab, signal) {
    if (fs.existsSync(path.join(this.ws, "compose.yaml"))) await this.down();
    fs.rmSync(this.ws, { recursive: true, force: true }); fs.mkdirSync(this.ws, { recursive: true });
    fs.copyFileSync(path.join(this.bundle, "compose.yaml"), path.join(this.ws, "compose.yaml"));
    if (fs.existsSync(path.join(this.bundle, "files"))) fs.cpSync(path.join(this.bundle, "files"), path.join(this.ws, "files"), { recursive: true });
    const names = await this.guard(lab), labels = { "io.lhlab.id": this.id, "io.lhlab.plugin": "labs-spike" };
    const over = { name: this.project, services: Object.fromEntries(names.map(n => [n, { labels }])), networks: { default: { internal: true, labels }, edge: { labels } } };
    this.ports = {};
    for (const p of lab.ports) { const host = this.ports[p.name] = await freePort();
      over.services[`lhlab-gw-${p.name}`] = { image: "busybox:1.37", init: true, mem_limit: "16m", labels, networks: ["default", "edge"], command: ["nc", "-lk", "-p", String(p.containerPort), "-e", "nc", p.service, String(p.containerPort)], ports: [`127.0.0.1:${host}:${p.containerPort}`] }; }
    fs.writeFileSync(path.join(this.ws, "compose.override.yaml"), JSON.stringify(over, null, 1));
    const up = await this.compose(["up", "-d", "--build", "--quiet-pull"], { timeoutMs: 420000, signal });
    if (up.code !== 0) throw new Error(`docker compose up failed:\n${up.err.slice(-4000)}`);
    const t = Date.now(), ready = await this.checks(lab.ready, signal); this.readyMs = Date.now() - t;
    if (ready.some(c => c.status !== "passed")) throw new Error(`Not ready:\n${JSON.stringify(ready, null, 1)}`);
  }
  async steps(steps, signal) {
    for (const s of steps) {
      let r = { code: 0 };
      if (s.kind === "file") { const to = inside(this.ws, s.to); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(inside(this.bundle, s.from), to); }
      else if (s.kind === "exec") r = await this.compose(["exec", "-T", s.service, ...s.argv], { timeoutMs: (s.timeoutSec ?? 60) * 1000, signal });
      else { const ops = { start: ["start"], stop: ["stop", "-t", "5"], restart: ["restart", "-t", "5"], pause: ["pause"], unpause: ["unpause"], recreate: ["up", "-d", "--no-deps", "--force-recreate"] }; if (!ops[s.op]) throw new Error(`unknown op ${s.op}`); r = await this.compose([...ops[s.op], s.service], { timeoutMs: 120000, signal }); }
      if (r.code !== 0) throw new Error(`Step failed ${JSON.stringify(s)}:\n${(r.err + r.out).slice(-2000)}`);
    }
  }
  async checks(list, signal) {
    return Promise.all(list.map(async c => { let last;
      for (let i = 0; i <= Math.min(c.retries ?? 0, 40); i++) { signal?.throwIfAborted();
        const r = await this.compose(["exec", "-T", c.service, ...c.argv], { timeoutMs: (c.timeoutSec ?? 10) * 1000, signal });
        const ok = r.code === (c.exitCode ?? 0) && (!c.stdoutMatches || new RegExp(c.stdoutMatches).test(r.out));
        last = { id: c.id, status: ok ? "passed" : r.timedOut ? "error" : "failed", exit: r.code, output: (r.out + r.err).slice(-400) };
        if (ok) return last; await new Promise(x => setTimeout(x, 1500)); }
      return last; }));
  }
  // The fault must hold without a break: at least 3 failed runs in a row over holdMs. A restart also fails for a moment, so a short failure proves nothing.
  // The failing stretch must begin within 40 s, because evidence of the healthy run can outlive the fault for a while.
  async broken(list, signal, holdMs = 30000) {
    const once = list.map(c => ({ ...c, retries: 0 })), begin = Date.now(); let since = 0, runs = 0, r;
    for (;;) { const at = Date.now(); r = await this.checks(once, signal);
      if (r.some(c => c.status === "failed")) { since ||= at; if (++runs >= 3 && Date.now() - since >= holdMs) return; }
      else { since = runs = 0; if (Date.now() - begin > 40000) throw new Error(`After the fault at least one check must keep failing, but all of them pass:\n${JSON.stringify(r, null, 1)}`); }
      await new Promise(x => setTimeout(x, 1500)); }
  }
  // The learner may stop the lab and come back: neither the fault nor the repair may depend on a running process.
  async restartAll(signal) { for (const a of [["stop", "-t", "5"], ["start"]]) { const r = await this.compose(a, { timeoutMs: 120000, signal }); if (r.code !== 0) throw new Error(`docker compose ${a[0]} failed:\n${r.err.slice(-2000)}`); } }
  async proof(signal) {
    let stage = "validate"; const t0 = Date.now();
    const done = r => { this.proofs.push({ stage, ok: r.ok, sec: Math.round((Date.now() - t0) / 1000) }); return r; };
    try {
      const h = hash(this.bundle), lab = this.lab(), all = (rs, s) => rs.every(r => r.status === s), show = rs => JSON.stringify(rs, null, 1);
      stage = "healthy"; await this.fresh(lab, signal); let r = await this.checks(lab.checks, signal); if (!all(r, "passed")) throw new Error(`Checks must pass on the healthy lab:\n${show(r)}`);
      stage = "fault"; await this.steps(lab.fault, signal);
      await this.broken(lab.checks, signal);
      stage = "solution"; await this.steps(lab.solution, signal); r = await this.checks(lab.checks, signal); if (!all(r, "passed")) throw new Error(`Checks must pass after the solution:\n${show(r)}`);
      stage = "solution-restart"; await this.restartAll(signal); r = await this.checks([...lab.ready, ...lab.checks], signal); if (!all(r, "passed")) throw new Error(`The repaired lab must still pass after docker compose stop and start:\n${show(r)}`);
      stage = "actions"; for (const o of lab.observations) { const x = await this.compose(["exec", "-T", o.service, ...o.argv], { signal }); if (x.code !== 0) throw new Error(`Observation ${o.id} failed:\n${(x.err + x.out).slice(-1500)}`); }
      for (const a of lab.actions) await this.steps(a.steps, signal);
      stage = "handoff"; await this.fresh(lab, signal); await this.steps(lab.fault, signal); await this.broken(lab.checks, signal);
      stage = "fault-restart"; await this.restartAll(signal);
      try { await this.broken(lab.checks, signal, Math.max(30000, 2 * this.readyMs)); } catch (e) { throw new Error(`The fault must survive docker compose stop and start; keep it in a file, a volume or the data, not in a running process.\n${e.message}`); }
      this.proven = h; return done({ ok: true, ports: this.ports });
    } catch (e) { const l = await this.compose(["logs", "--no-color", "--tail", "40"]).catch(() => ({ out: "" })); return done({ ok: false, stage, report: `${e.message}\n--- recent logs ---\n${(l.out ?? "").slice(-5000)}` }); }
  }
  down() { return this.compose(["down", "-v", "--remove-orphans", "--rmi", "local", "-t", "2"], { timeoutMs: 120000 }); }
}

const text = v => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 1) }], details: {} });
const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const str = { type: "string", minLength: 1 };
function tools(box) {
  const tool = (name, description, parameters, run) => ({ name, label: name, description, parameters, execute: async (_id, input, signal) => text(await run(input, signal)) });
  return [
    // One call for many files: LearnHarness drops the model's reasoning between turns, so one file per turn makes it redesign the lab every time.
    tool("write_files", "Write UTF-8 files of the lab, all of them in ONE call. Replaces files with the same path. Allowed paths: lab.json, compose.yaml, files/**, tutor/**.", obj({ files: { type: "array", minItems: 1, maxItems: 60, items: obj({ path: str, content: { type: "string", maxLength: 262144 } }) } }), i => {
      const targets = i.files.map(f => { if (!/^(lab\.json|compose\.yaml|files\/.+|tutor\/.+)$/.test(f.path) || /(^|\/)\.env/.test(f.path)) throw new Error(`Path not allowed: ${f.path}. Nothing was written.`); return [inside(box.bundle, f.path), f.content]; });
      for (const [p, content] of targets) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); }
      return `Written. The lab now has: ${walk(box.bundle).join(", ")}`; }),
    tool("read_file", "Read one lab file.", obj({ path: str }), i => fs.readFileSync(inside(box.bundle, i.path), "utf8")),
    tool("list_files", "List lab files.", obj({}), () => walk(box.bundle)),
    tool("run_proof", "Prove the lab: healthy, fault, solution, actions, clean hand-off. Takes minutes. Returns ok or the failing stage with a report.", obj({}), (_i, signal) => box.proof(signal)),
    tool("service_logs", "Last log lines of one service from the latest run.", obj({ service: str }), async i => (await box.compose(["logs", "--no-color", "--tail", "120", i.service])).out.slice(-8000)),
  ];
}
module.exports.LabBox = LabBox; module.exports.tools = tools;

module.exports.activate = ctx => {
  const root = path.join(ctx.dataDirectory, "labs"), queue = path.join(ctx.dataDirectory, "queue.json"), boxes = new Map(); fs.mkdirSync(root, { recursive: true });
  const boxFor = id => { const k = crypto.createHash("sha256").update(id).digest("hex").slice(0, 8); if (!boxes.has(k)) boxes.set(k, new LabBox(root, k)); return boxes.get(k); };
  ctx.workers.register({ id: "spike-builder", instructions: fs.readFileSync(path.join(ctx.directory, "builder.md"), "utf8"),
    resultSchema: obj({ symptom: str }), tools: c => tools(boxFor(c.taskId)),
    validateResult: (_r, c) => { const b = boxFor(c.taskId); if (!b.proven || b.proven !== hash(b.bundle)) throw new Error("run_proof has not succeeded for the current files. Fix the lab and run it again."); } });
  const model = async () => { const s = (await ctx.inference.catalog()).slots.strong; if (!s) throw new Error("Configure the strong model slot."); return { ...s.model, ...(s.thinkingLevel ? { thinkingLevel: s.thinkingLevel } : {}) }; };
  const limits = { maxTurns: 60, timeoutMs: 1800000 };
  // Measured runs: queue.json = [{ "id": "kafka-1", "prompt": "..." }], one at a time, each id once.
  let busy = false;
  const tick = async () => { if (busy || ctx.signal.aborted || !fs.existsSync(queue)) return; busy = true;
    try { for (const job of JSON.parse(fs.readFileSync(queue, "utf8"))) { const report = path.join(ctx.dataDirectory, `report-${job.id}.json`); if (fs.existsSync(report) || ctx.signal.aborted) continue;
        const t0 = Date.now(), m = await model(), task = ctx.workers.start("spike-builder", { requestId: `spike-${job.id}`, input: job, prompt: job.prompt, model: m, purpose: "user", ...limits });
        const outcome = await ctx.workers.wait(task.id, ctx.signal), rec = ctx.workers.get(task.id), b = boxFor(task.id);
        await b.down(); fs.writeFileSync(report, JSON.stringify({ job, model: m, status: outcome.status, error: outcome.error, turns: rec.turns, sec: Math.round((Date.now() - t0) / 1000), usage: rec.usage, proofs: b.proofs, lab: b.id }, null, 2)); } }
    catch (e) { if (!ctx.signal.aborted) fs.appendFileSync(path.join(ctx.dataDirectory, "errors.log"), `${new Date().toISOString()} ${e.stack}\n`); } finally { busy = false; } };
  const timer = setInterval(tick, 3000); ctx.cleanup(() => clearInterval(timer));
  // Visibility test inside a lesson.
  ctx.registerInstructions({ agents: ["teacher"], text: "A temporary lab-building test is enabled. Only when the learner explicitly asks for the lab spike, call lab_build_spike with the topic and the symptom. It costs model usage. The result arrives later; never guess the root cause." });
  ctx.registerTools({ agents: ["teacher"], create: c => [ctx.createBackgroundTool(c, { name: "lab_build_spike", label: "Build a lab", description: "Build a broken Docker lab in the background. Only on explicit learner request.", parameters: obj({ topic: str, symptom: str }), workerId: "spike-builder",
    prepare: async i => ({ input: i, prompt: `Topic: ${i.topic}\nSymptom the learner sees: ${i.symptom}\nLearner language: ru`, model: await model(), ...limits }),
    format: o => ({ text: o.status === "succeeded" ? `Lab lhlab-${boxFor(o.id).id} is running. Symptom: ${o.result.symptom} Ports: ${JSON.stringify(boxFor(o.id).ports)}` : `Lab build ${o.status}: ${o.error.code}` }) })] });
};
