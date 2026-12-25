import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listFiles } from "../src/lab/files.ts";
import { validateFiles, validateResolved, validateSource } from "../src/lab/validate.ts";
import { fixture, labOf, spikeLab, tempDir } from "./helpers.ts";

const lab = labOf(fixture("tiny"));
const good = ["tiny", "kafka"].map(fixture).concat(["kafka-1", "kafka-2", "nginx-1", "postgres-2"].map(spikeLab));
for (const dir of good) test(`source and files of ${dir.split("/").at(-1)} are fine`, async () => {
  assert.deepEqual(validateSource(readFileSync(join(dir, "compose.yaml"), "utf8"), labOf(dir)), []);
  assert.deepEqual(validateFiles(await listFiles(dir), labOf(dir)), []);
});

const source = (service: string, top = "") => `services:\n  web:\n    image: busybox:1.37\n    mem_limit: 32m\n    ${service}\n${top}`;
for (const [name, yaml, mention] of [
  ["include", source("", "include: [other.yaml]"), /include/],
  ["top-level networks", source("", "networks: { x: { external: true } }"), /networks/],
  ["top-level secrets", source("", "secrets: { x: { file: /etc/passwd } }"), /secrets/],
  ["a project name", source("", "name: other"), /name/],
  ["extends", source("extends: { file: other.yaml, service: x }"), /web.*extends/],
  ["env_file", source("env_file: /etc/environment"), /web.*env_file/],
  ["ports", source('ports: ["80:80"]'), /web.*ports/],
  ["container_name", source("container_name: x"), /web.*container_name/],
  ["labels", source("labels: { a: b }"), /web.*labels/],
  ["service networks", source("networks: [default]"), /web.*networks/],
  ["a host variable", source("command: echo ${HOME}"), /\$\$/],
  ["a short host variable", source("command: echo $HOME"), /\$\$/],
  ["somebody else's volume by name", source("", "volumes: { data: { name: other_db } }"), /volume data/],
  ["an external volume", source("", "volumes: { data: { external: true } }"), /volume data/],
  ["volume driver options", source("", "volumes: { data: { driver_opts: { type: none, o: bind, device: / } } }"), /volume data/],
  ["a reserved service name", "services:\n  lhlab-gw-x: { image: 'busybox:1.37', mem_limit: 32m }", /lhlab-gw-x/],
  ["broken yaml", "services: [", /compose\.yaml/],
  ["no services", "volumes: {}", /services/],
  ["a list instead of a map", "- a", /compose\.yaml/],
] as const) test(`source: refuses ${name}`, () => assert.match(validateSource(yaml, lab).join("\n"), mention));

test("source: a merged key does not hide a forbidden one", () =>
  assert.match(validateSource("x-a: &a { privileged: true }\nservices:\n  web:\n    <<: *a\n    image: busybox:1.37\n    mem_limit: 32m\n", lab).join("\n"), /privileged/));
test("source: an escaped dollar is fine", () => assert.deepEqual(validateSource(source('command: ["sh", "-c", "echo $$HOME"]'), lab), []));
test("source: a dollar in a comment is fine", () => assert.deepEqual(validateSource(source("# costs $5"), lab), []));

const MiB = 1048576;
function resolved(t: Parameters<typeof tempDir>[0], service: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  const ws = tempDir(t); mkdirSync(join(ws, "files/app"), { recursive: true });
  // A real config never contains undefined: overriding with undefined removes the key.
  const web = JSON.parse(JSON.stringify({ command: null, entrypoint: null, image: "busybox:1.37", mem_limit: String(32 * MiB), networks: { default: null }, ...service }));
  return { ws, config: { name: "lhlab-x", services: { web }, networks: { default: { name: "lhlab-x_default", ipam: {} } }, ...top } };
}
const violations = (r: ReturnType<typeof resolved>, l = lab) => validateResolved(r.config, l, r.ws).join("\n");

test("resolved: a normal service is fine", t => {
  const r = resolved(t, { cap_add: ["NET_ADMIN"], restart: "no", init: true, healthcheck: { test: ["CMD", "true"] } });
  (r.config.services.web as any).volumes = [{ type: "bind", source: join(r.ws, "files"), target: "/www", read_only: true, bind: { create_host_path: true } }, { type: "volume", source: "data", target: "/data", volume: {} }];
  (r.config as any).volumes = { data: { name: "lhlab-x_data" } };
  assert.equal(violations(r), "");
});
test("resolved: a build inside the lab is fine", t => {
  const r = resolved(t, { image: undefined }); delete (r.config.services.web as any).image;
  (r.config.services.web as any).build = { context: join(r.ws, "files/app"), dockerfile: "Dockerfile", args: { A: "1" } };
  assert.equal(violations(r), "");
});

for (const [name, service, mention] of [
  ["privileged", { privileged: true }, /web.*privileged/], ["cap_add ALL", { cap_add: ["ALL"] }, /web.*cap_add.*ALL/],
  ["devices", { devices: [{ source: "/dev/sda" }] }, /web.*devices/], ["security_opt", { security_opt: ["seccomp:unconfined"] }, /web.*security_opt/],
  ["network_mode", { network_mode: "host" }, /web.*network_mode/], ["pid", { pid: "host" }, /web.*pid/], ["ipc", { ipc: "host" }, /web.*ipc/],
  ["userns_mode", { userns_mode: "host" }, /web.*userns_mode/], ["volumes_from", { volumes_from: ["container:x"] }, /web.*volumes_from/],
  ["cgroup_parent", { cgroup_parent: "/" }, /web.*cgroup_parent/], ["extra_hosts", { extra_hosts: ["host.docker.internal=host-gateway"] }, /web.*extra_hosts/],
  ["restart always", { restart: "always" }, /web.*restart/], ["an unknown key", { future_key: 1 }, /web.*future_key/],
  ["an image without a tag", { image: "busybox" }, /web.*tag/], ["an image with latest", { image: "reg:5000/busybox:latest" }, /web.*tag/],
  ["a registry port taken for a tag", { image: "reg:5000/busybox" }, /web.*tag/],
  ["no memory limit", { mem_limit: undefined }, /web.*mem_limit/], ["too much memory", { mem_limit: String(65 * MiB) }, /65 MiB.*64/],
  ["the Docker socket", { volumes: [{ type: "bind", source: "/var/run/docker.sock", target: "/s" }] }, /web.*docker\.sock/],
  ["the root folder", { volumes: [{ type: "bind", source: "/", target: "/h" }] }, /web.*mount/],
  ["the home folder", { volumes: [{ type: "bind", source: homedir(), target: "/h" }] }, /web.*mount/],
  ["a named pipe", { volumes: [{ type: "npipe", source: "\\\\.\\pipe\\docker_engine", target: "/h" }] }, /web.*npipe/],
  ["an undeclared volume", { volumes: [{ type: "volume", source: "ghost", target: "/h" }] }, /web.*ghost/],
  ["another network", { networks: { other: null } }, /web.*networks/],
  ["a build outside the lab", { image: undefined, build: { context: "/", dockerfile: "Dockerfile" } }, /web.*build/],
  ["build secrets", { image: undefined, build: { context: ".", secrets: [{ source: "x" }] } }, /web.*build\.secrets/],
  ["an image name for a build", { build: { context: "." } }, /web.*image/],
  ["neither image nor build", { image: undefined }, /web.*image/],
] as const) test(`resolved: refuses ${name}`, t => assert.match(violations(resolved(t, service)) , mention));

test("resolved: refuses a mount through a link to the outside", t => {
  const r = resolved(t), out = tempDir(t); symlinkSync(out, join(r.ws, "files/link"), "junction");
  (r.config.services.web as any).volumes = [{ type: "bind", source: join(r.ws, "files/link"), target: "/h" }];
  assert.match(violations(r), /web.*mount/);
});
// Whoever can write to a folder can replace what is inside it by a link to the outside, and the next start of the other mount follows it.
const bind = (source: string, o = {}) => ({ type: "bind", source, target: "/t", ...o });
function two(t: Parameters<typeof tempDir>[0], a: object, b: object) { const r = resolved(t); const web = r.config.services.web as any; web.mem_limit = String(MiB); r.config.services = { a: { ...web, ...a }, b: { ...web, ...b } } as any; return r; }
test("resolved: refuses a writable mount around another mount or a build", t => {
  const at = resolved(t).ws, files = join(at, "files"), app = join(files, "app"), check = (a: object, b: object) => { const r = two(t, a, b); return validateResolved(r.config, { ...lab, ports: [], ready: [], checks: [], observations: [], actions: [], fault: [], solution: [] }, at).join("\n"); };
  assert.match(check({ volumes: [bind(files)] }, { volumes: [bind(app)] }), /service a.*files.*service b/);
  assert.match(check({ volumes: [bind(files)] }, { volumes: [bind(app, { read_only: true })] }), /service a.*service b/);
  assert.match(check({ volumes: [bind(files), bind(app)] }, {}), /service a/);
  assert.match(check({ volumes: [bind(files)] }, { image: undefined, build: { context: app, dockerfile: "Dockerfile" } }), /service a.*service b/);
  assert.equal(check({ volumes: [bind(files, { read_only: true })] }, { volumes: [bind(app)] }), "", "a read-only mount cannot change anything");
  assert.equal(check({ volumes: [bind(app)] }, { volumes: [bind(app)] }), "", "a mount point itself cannot be replaced from inside");
});
test("resolved: refuses to mount the folder with compose.yaml", t => {
  const r = resolved(t); (r.config.services.web as any).volumes = [{ type: "bind", source: r.ws, target: "/h" }];
  assert.match(violations(r), /web.*mount/);
});
test("resolved: refuses a Dockerfile outside the build folder", t => {
  const r = resolved(t); delete (r.config.services.web as any).image;
  (r.config.services.web as any).build = { context: join(r.ws, "files/app"), dockerfile: "../../../x" };
  assert.match(violations(r), /web.*dockerfile/);
});
for (const [name, top, mention] of [
  ["an external volume", { volumes: { d: { name: "lhlab-x_d", external: true } } }, /volume d/],
  ["a volume of another project", { volumes: { d: { name: "other_db" } } }, /volume d/],
  ["volume options", { volumes: { d: { name: "lhlab-x_d", driver_opts: { device: "/" } } } }, /volume d/],
  ["an external network", { networks: { default: { name: "bridge", external: true } } }, /network/],
  ["a second network", { networks: { default: { name: "lhlab-x_default" }, x: {} } }, /network x/],
  ["configs", { configs: {} , secrets: { a: {} } }, /secrets/],
] as const) test(`resolved: refuses ${name}`, t => assert.match(violations(resolved(t, {}, top)), mention));
test("resolved: garbage is refused, not crashed on", t => { for (const x of [null, [], "x", {}, { services: null }, { services: { web: null } }]) assert.notEqual(validateResolved(x, lab, tempDir(t)).length, 0); });

test("references to unknown services are found everywhere", t => {
  const ghost = { ...lab, checks: [{ ...lab.checks[0]!, service: "g1" }], ports: [{ ...lab.ports[0]!, service: "g2" }], fault: [{ kind: "service" as const, service: "g3", op: "stop" as const }],
    actions: [{ ...lab.actions[0]!, steps: [{ kind: "exec" as const, service: "g4", argv: ["x"] }] }] };
  const found = violations(resolved(t), ghost);
  for (const g of ["g1", "g2", "g3", "g4"]) assert.match(found, new RegExp(g));
});

const files = ["compose.yaml", "files/index.html", "lab.json", "tutor/cause.md", "tutor/index.broken.html", "tutor/index.fixed.html", "tutor/solution.md"];
test("files: complete", () => assert.deepEqual(validateFiles(files, lab), []));
for (const [name, list, mention] of [
  ["a missing cause", files.filter(f => f !== "tutor/cause.md"), /tutor\/cause\.md/],
  ["a missing file of a step", files.filter(f => f !== "tutor/index.broken.html"), /tutor\/index\.broken\.html/],
  [".env next to compose.yaml", [...files, ".env"], /\.env/], ["an override file", [...files, "compose.override.yaml"], /compose\.override\.yaml/],
] as const) test(`files: refuses ${name}`, () => assert.match(validateFiles(list, lab).join("\n"), mention));
