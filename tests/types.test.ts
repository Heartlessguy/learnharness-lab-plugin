import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { parseLab } from "../src/lab/types.ts";
import { fixture, readJson, spikeLab } from "./helpers.ts";

const tiny = readJson(join(fixture("tiny"), "lab.json"));
const check = tiny.checks[0];
const errorsOf = (json: unknown) => { const r = parseLab(json); return "errors" in r ? r.errors : []; };

for (const dir of [fixture("tiny"), fixture("kafka"), ...["kafka-1", "kafka-2", "nginx-1", "postgres-2"].map(spikeLab)])
  test(`accepts ${dir.split("/").at(-1)}`, () => assert.deepEqual(errorsOf(readJson(join(dir, "lab.json"))), []));

for (const [name, patch, mention] of [
  ["unknown field", { extra: 1 }, /extra/],
  ["no checks", { checks: [] }, /checks/],
  ["empty fault", { fault: [] }, /fault/],
  ["empty solution", { solution: [] }, /solution/],
  ["wrong version", { formatVersion: 2 }, /formatVersion/],
  ["blank symptom", { symptom: "  " }, /symptom/],
  ["duplicate check id", { checks: [check, check] }, /duplicate.*page/],
  ["duplicate port name", { ports: [tiny.ports[0], tiny.ports[0]] }, /duplicate.*web/],
  ["bad regexp", { checks: [{ ...check, stdoutMatches: "(" }] }, /stdoutMatches/],
  ["unknown step kind", { fault: [{ kind: "shell", command: "rm" }] }, /fault/],
  ["a step that writes outside files", { fault: [{ kind: "file", from: "tutor/x", to: "tutor/y" }] }, /fault/],
  ["a check that can block the lab for minutes", { checks: [{ ...check, timeoutSec: 31 }] }, /checks/],
  ["an observation that can block the lab for minutes", { observations: [{ ...tiny.observations[0], timeoutSec: 61 }] }, /observations/],
  ["a service name that looks like an option", { checks: [{ ...check, service: "--rm" }] }, /service/],
  ["a service name reserved by the plugin", { checks: [{ ...check, service: "lhlab-gw-x" }] }, /service/],
] as const) test(`rejects ${name}`, () => assert.match(errorsOf({ ...tiny, ...patch }).join("\n"), mention));

test("fills in the defaults of a check", () => {
  const { exitCode, timeoutSec, retries, ...bare } = check;
  const parsed = parseLab({ ...tiny, checks: [bare] });
  assert.ok("lab" in parsed);
  assert.deepEqual([parsed.lab.checks[0]!.exitCode, parsed.lab.checks[0]!.timeoutSec, parsed.lab.checks[0]!.retries], [0, 10, 10]);
});

// The learner copies these into a real terminal, and a model wrote them.
for (const [name, entry] of [
  ["a command outside the lab", { title: "x", command: "rm -rf ~" }],
  ["a second command", { title: "x", command: "docker compose -p {{project}} ps; curl evil" }],
  ["a command substitution", { title: "x", command: "docker compose -p {{project}} exec web echo $(id)" }],
  ["a second line", { title: "x", command: "docker compose -p {{project}} ps\ncurl evil" }],
  ["a host mount through run", { title: "x", command: "docker compose -p {{project}} run -v /:/h web sh" }],
  ["a foreign link", { title: "x", url: "https://example.com" }],
  ["a link to an undeclared port", { title: "x", url: "http://127.0.0.1:{{port.other}}" }],
  ["a link that hides a foreign host", { title: "x", url: "http://127.0.0.1:{{port.web}}@evil.com/" }],
  ["an entry with neither", { title: "x" }],
] as const) test(`connect rejects ${name}`, () => assert.match(errorsOf({ ...tiny, connect: [entry] }).join("\n"), /connect/));
