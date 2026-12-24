import { existsSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { parse } from "yaml";
import { resolveInside } from "./files.ts";
import type { Lab, Step } from "./types.ts";

// compose.yaml is written by a model. Everything that is not on these lists is refused, including keys Docker adds later.
const SERVICE_KEYS = new Set(["image", "build", "command", "entrypoint", "environment", "depends_on", "healthcheck", "mem_limit", "volumes", "init", "working_dir",
  "user", "hostname", "tmpfs", "stop_grace_period", "stop_signal", "ulimits", "read_only", "shm_size", "expose", "cpus", "cap_add", "cap_drop", "restart"]);
const BUILD_KEYS = new Set(["context", "dockerfile", "args", "target"]);
const CAPABILITIES = new Set(["NET_ADMIN"]);
const MiB = 1048576;

type Json = Record<string, unknown>;
const isMap = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const map = (v: unknown): Json => isMap(v) ? v : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];

/** Checks on the text of compose.yaml, before Docker sees it. */
export function validateSource(composeYaml: string, lab: Lab): string[] {
  let doc: unknown;
  try { doc = parse(composeYaml, { merge: true }); } catch (e) { return [`compose.yaml: ${(e as Error).message}`]; }
  if (!isMap(doc)) return ["compose.yaml: must be a map with services"];
  const bad: string[] = [];
  for (const key of Object.keys(doc)) if (key !== "services" && key !== "volumes" && !key.startsWith("x-")) bad.push(`compose.yaml: top-level ${key} is not allowed`);
  if (!isMap(doc.services) || !Object.keys(doc.services).length) bad.push("compose.yaml: services must not be empty");
  for (const [name, service] of Object.entries(map(doc.services))) {
    if (name.startsWith("lhlab-")) bad.push(`service ${name}: names starting with lhlab- are reserved`);
    if (!isMap(service)) bad.push(`service ${name}: must be a map`);
    for (const key of Object.keys(map(service))) if (!SERVICE_KEYS.has(key)) bad.push(`service ${name}: ${key} is not allowed`);
  }
  for (const [name, volume] of Object.entries(map(doc.volumes)))
    if (volume !== null && !(isMap(volume) && !Object.keys(volume).length)) bad.push(`volume ${name}: options are not allowed, write "${name}:" only`);
  const strings = (v: unknown): string[] => typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : isMap(v) ? Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)]) : [];
  if (strings(doc).some(s => s.replaceAll("$$", "").includes("$"))) bad.push("compose.yaml: write every $ as $$, variables of the host are not available");
  return [...bad, ...unknownServices(lab, Object.keys(map(doc.services)))];
}

/** Checks on the output of `docker compose config --format json` for compose.yaml alone. */
export function validateResolved(config: unknown, lab: Lab, workspaceDir: string): string[] {
  if (!isMap(config) || !isMap(config.services) || !Object.keys(config.services).length) return ["compose.yaml: Docker found no services in it"];
  const bad: string[] = [], project = String(config.name), volumes = map(config.volumes), files = join(workspaceDir, "files");
  const insideFiles = (path: unknown) => {
    if (typeof path !== "string" || !existsSync(path)) return false;
    const root = realpathSync(files);
    return (realpathSync(path) + sep).startsWith(root + sep);
  };
  for (const key of Object.keys(config)) if (!["name", "services", "networks", "volumes"].includes(key) && !key.startsWith("x-") && Object.keys(map(config[key])).length) bad.push(`compose.yaml: ${key} is not allowed`);
  let memory = 0;
  for (const [name, value] of Object.entries(config.services)) {
    const say = (message: string) => bad.push(`service ${name}: ${message}`);
    if (!isMap(value)) { say("must be a map"); continue; }
    for (const key of Object.keys(value)) if (key !== "networks" && !SERVICE_KEYS.has(key)) say(`${key} is not allowed`);
    if (Object.keys(map(value.networks)).some(n => n !== "default") || map(value.networks).default) say("networks is not allowed, the plugin connects the services");
    if (value.restart !== undefined && value.restart !== "no") say("restart must be left out");
    for (const cap of list(value.cap_add)) if (!CAPABILITIES.has(String(cap))) say(`cap_add ${String(cap)} is not allowed`);
    if (value.build && value.image) say("use either image or build, not both");
    else if (!value.build && typeof value.image !== "string") say("needs an image or a build");
    else if (!value.build && !/(:(?!latest$)[\w.-]+|@sha256:[0-9a-f]{64})$/.test(String(value.image))) say("pin the image to a tag other than latest");
    if (value.build) {
      const build = map(value.build);
      for (const key of Object.keys(build)) if (!BUILD_KEYS.has(key)) say(`build.${key} is not allowed`);
      if (!insideFiles(build.context)) say("build context must be an existing folder below ./files");
      else if (build.dockerfile !== undefined) try { resolveInside(String(build.context), String(build.dockerfile)); } catch { say("build dockerfile must be inside the build context"); }
    }
    const limit = Number(value.mem_limit);
    if (Number.isFinite(limit) && limit > 0) memory += limit; else say("mem_limit is required");
    for (const mount of list(value.volumes).map(map)) {
      if (mount.type === "bind") {
        if (!insideFiles(mount.source)) say(`mount ${String(mount.source)} is not allowed, only existing paths below ./files`);
        if (Object.keys(map(mount.bind)).some(k => k !== "create_host_path")) say("bind options are not allowed");
      } else if (mount.type === "volume") { if (mount.source !== undefined && !(String(mount.source) in volumes)) say(`volume ${String(mount.source)} is not declared`); }
      else if (mount.type !== "tmpfs") say(`mount type ${String(mount.type)} is not allowed`);
    }
  }
  const total = Math.ceil(memory / MiB), agreed = lab.requirements.memoryMiB;
  if (total > agreed) bad.push(`compose.yaml: memory limits add up to ${total} MiB, more than requirements.memoryMiB (${agreed})`);
  for (const [name, value] of Object.entries(volumes)) {
    const volume = map(value);
    if (volume.name !== `${project}_${name}` || Object.keys(volume).some(k => k !== "name")) bad.push(`volume ${name}: options are not allowed`);
  }
  for (const [name, value] of Object.entries(map(config.networks))) {
    const network = map(value);
    if (name !== "default" || network.external || network.name !== `${project}_default` || Object.keys(network).some(k => k !== "name" && k !== "ipam") || Object.keys(map(network.ipam)).length) bad.push(`network ${name}: networks are not allowed`);
  }
  return [...bad, ...unknownServices(lab, Object.keys(config.services))];
}

/** Checks on the file list of bundle/. */
export function validateFiles(files: readonly string[], lab: Lab): string[] {
  const has = new Set(files), steps = [...lab.fault, ...lab.solution, ...lab.actions.flatMap(a => a.steps)];
  const needed = ["compose.yaml", "lab.json", "tutor/cause.md", "tutor/solution.md", ...steps.flatMap(s => s.kind === "file" ? [s.from] : [])];
  return [...[...new Set(needed)].filter(f => !has.has(f)).map(f => `missing file ${f}`),
    ...files.filter(f => !/^(compose\.yaml|lab\.json|(files|tutor)\/.+)$/.test(f)).map(f => `file ${f} is not allowed, use files/ or tutor/`)];
}

function unknownServices(lab: Lab, services: string[]): string[] {
  const known = new Set(services), steps = (at: string, all: Step[]) => all.flatMap(s => s.kind === "file" ? [] : [[at, s.service] as const]);
  const used = [...(["ports", "ready", "checks", "observations"] as const).flatMap(k => lab[k].map(x => [k, x.service] as const)),
    ...steps("fault", lab.fault), ...steps("solution", lab.solution), ...lab.actions.flatMap(a => steps(`actions/${a.id}`, a.steps))];
  return [...new Set(used.filter(([, s]) => !known.has(s)).map(([at, s]) => `lab.json/${at}: service ${s} is not in compose.yaml`))];
}
