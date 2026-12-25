import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export interface RunResult { code: number | null; stdout: string; stderr: string; truncated: boolean; timedOut: boolean }
export type EngineProblem = { problem: "not-installed" | "not-running" | "remote" | "no-compose"; detail: string };
export interface Engine { memTotalMiB: number; docker(args: string[], o: { timeoutMs: number; signal?: AbortSignal; cwd?: string }): Promise<RunResult> }

const LIMIT = 65536;

/** Run a program without a shell. A non-zero exit resolves; an abort or a program that cannot start rejects. */
export function runProcess(file: string, args: string[], o: { env: NodeJS.ProcessEnv; timeoutMs: number; graceMs?: number; signal?: AbortSignal; cwd?: string }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(o.signal.reason);
    const child = spawn(file, args, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let head = Buffer.alloc(0), tail = Buffer.alloc(0), truncated = false, timedOut = false, force: NodeJS.Timeout | undefined;
    child.stdout.on("data", (d: Buffer) => { if (head.length + d.length > LIMIT) truncated = true; if (head.length < LIMIT) head = Buffer.concat([head, d]).subarray(0, LIMIT); });
    child.stderr.on("data", (d: Buffer) => { tail = Buffer.concat([tail, d]); if (tail.length > LIMIT) { truncated = true; tail = tail.subarray(-LIMIT); } });
    // Polite first: docker passes the signal on to its compose plugin, a hard kill would leave that running.
    const kill = () => { child.kill("SIGTERM"); force ??= setTimeout(() => { child.kill("SIGKILL"); child.stdout.destroy(); child.stderr.destroy(); }, o.graceMs ?? 3000); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
    o.signal?.addEventListener("abort", kill, { once: true });
    const finish = () => { clearTimeout(timer); clearTimeout(force); o.signal?.removeEventListener("abort", kill); };
    child.on("error", e => { finish(); reject(e); });
    child.on("close", code => { finish(); if (o.signal?.aborted) reject(o.signal.reason); else resolve({ code, stdout: head.toString("utf8"), stderr: tail.toString("utf8"), truncated, timedOut }); });
  });
}

const variable = (env: NodeJS.ProcessEnv, name: string) => env[Object.keys(env).find(k => k.toUpperCase() === name.toUpperCase()) ?? name];

function usualFolders(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === "win32") return [win32.join(variable(env, "ProgramFiles") ?? "C:\\Program Files", "Docker", "Docker", "resources", "bin")];
  const home = env.HOME ?? homedir();
  return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", ...(platform === "darwin" ? ["/Applications/Docker.app/Contents/Resources/bin"] : ["/snap/bin"]), posix.join(home, ".orbstack/bin"), posix.join(home, ".rd/bin")];
}

/** An app started from the desktop often has a short PATH, so the usual install folders follow it. */
export function candidateBinaries(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, folders = usualFolders(platform, env)): string[] {
  const p = platform === "win32" ? win32 : posix;
  return [...new Set([...(variable(env, "PATH") ?? "").split(p.delimiter), ...folders])].filter(d => p.isAbsolute(d)).map(d => p.join(d, platform === "win32" ? "docker.exe" : "docker"));
}

export const isLocalEndpoint = (host: string): boolean => /^unix:\/\/\/./.test(host) || /^npipe:\/\/\/\/\.\/pipe\/./.test(host);

export async function connectEngine(env: NodeJS.ProcessEnv = process.env, folders = usualFolders(process.platform, env)): Promise<Engine | EngineProblem> {
  const p = process.platform === "win32" ? win32 : posix, candidates = candidateBinaries(process.platform, env, folders);
  const binary = candidates.find(f => statSync(f, { throwIfNoEntry: false })?.isFile());
  if (!binary) return { problem: "not-installed", detail: "docker was not found" };
  // Credential helpers and the compose plugin are looked up next to docker. Nothing else of the host reaches the containers.
  const clean: NodeJS.ProcessEnv = { HOME: homedir(), PATH: [...new Set([binary, ...candidates].map(f => p.dirname(f)))].join(p.delimiter), COMPOSE_DISABLE_ENV_FILE: "1", DOCKER_CLI_HINTS: "false" };
  for (const name of ["HOME", "USERPROFILE", "SystemRoot", "TEMP", "TMP", "TMPDIR", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"]) { const value = variable(env, name); if (value) clean[name] = value; }
  const run = (args: string[], o: Parameters<Engine["docker"]>[1]) => runProcess(binary, args, { ...o, env: clean });
  const failed = (r: RunResult) => (r.timedOut ? "docker did not answer in time" : r.stderr.trim() || r.stdout.trim()).slice(-500);

  let host = env.DOCKER_HOST ?? "";
  if (!host) {
    const context = await run(["context", "inspect", ...(env.DOCKER_CONTEXT ? [env.DOCKER_CONTEXT] : [])], { timeoutMs: 15000 });
    try { host = String(JSON.parse(context.stdout)[0].Endpoints.docker.Host); } catch { return { problem: "not-running", detail: failed(context) }; }
  }
  if (!isLocalEndpoint(host)) return { problem: "remote", detail: `Docker points to ${host.replace(/\/\/[^@/]*@/, "//")}` };
  const docker: Engine["docker"] = (args, o) => run(["-H", host, ...args], o);
  const [info, compose] = await Promise.all([docker(["info", "--format", "{{json .}}"], { timeoutMs: 15000 }), docker(["compose", "version", "--short"], { timeoutMs: 15000 })]);
  let memory = 0;
  try { memory = Number(JSON.parse(info.stdout).MemTotal); } catch { /* reported below */ }
  if (info.code !== 0 || !(memory > 0)) return { problem: "not-running", detail: failed(info) };
  if (compose.code !== 0 || Number(/^v?(\d+)/.exec(compose.stdout.trim())?.[1] ?? 0) < 2) return { problem: "no-compose", detail: failed(compose) };
  return { memTotalMiB: Math.floor(memory / 1048576), docker };
}
