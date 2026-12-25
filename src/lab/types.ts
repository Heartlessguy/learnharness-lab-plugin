import { Type, type Static, type TProperties } from "typebox";
import { Errors } from "typebox/value";

const object = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const text = (maxLength: number) => Type.String({ pattern: "\\S", maxLength });
const id = Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,39}$" });
// Never an option of the docker command line, never one of the plugin's own gateway services.
const service = Type.String({ pattern: "^(?!lhlab-)[a-z0-9][a-z0-9_-]{0,39}$" });
const argv = Type.Array(Type.String({ maxLength: 16384 }), { minItems: 1, maxItems: 64 });
const seconds = (maximum: number) => Type.Optional(Type.Integer({ minimum: 1, maximum }));
const timeoutSec = seconds(600); // of a step. Checks and observations run while a person waits, so they get less.

const StepSchema = Type.Union([
  object({ kind: Type.Literal("exec"), service, argv, timeoutSec }),
  object({ kind: Type.Literal("service"), service, op: Type.Union((["start", "stop", "restart", "pause", "unpause", "recreate"] as const).map(op => Type.Literal(op))) }),
  object({ kind: Type.Literal("file"), from: Type.String({ pattern: "^(tutor|files)/." }), to: Type.String({ pattern: "^(files/.|compose\\.yaml$)" }) }),
]);
const CheckSchema = object({ id, title: text(200), service, argv, exitCode: Type.Optional(Type.Integer()), stdoutMatches: Type.Optional(Type.String({ maxLength: 500 })),
  timeoutSec: seconds(30), retries: Type.Optional(Type.Integer({ minimum: 0, maximum: 240 })) });
const ObservationSchema = object({ id, title: text(200), service, argv, timeoutSec: seconds(60) });
const ActionSchema = object({ id, title: text(200), description: text(1000), steps: Type.Array(StepSchema, { minItems: 1, maxItems: 20 }) });
const LabSchema = object({
  formatVersion: Type.Literal(1), title: text(200), topic: text(200), goal: text(1000), symptom: text(1000), language: Type.String({ pattern: "^[A-Za-z-]{2,20}$" }),
  requirements: object({ memoryMiB: Type.Integer({ minimum: 16, maximum: 65536 }), internet: Type.Boolean() }),
  ports: Type.Array(object({ name: id, service, containerPort: Type.Integer({ minimum: 1, maximum: 65535 }) }), { maxItems: 8 }),
  connect: Type.Array(object({ title: text(200), command: Type.Optional(text(1000)), url: Type.Optional(text(1000)) }), { maxItems: 12 }),
  ready: Type.Array(CheckSchema, { minItems: 1, maxItems: 10 }), checks: Type.Array(CheckSchema, { minItems: 1, maxItems: 10 }),
  observations: Type.Array(ObservationSchema, { maxItems: 10 }), actions: Type.Array(ActionSchema, { maxItems: 10 }),
  fault: Type.Array(StepSchema, { minItems: 1, maxItems: 20 }), solution: Type.Array(StepSchema, { minItems: 1, maxItems: 20 }),
});

export type Step =
  | { kind: "exec"; service: string; argv: string[]; timeoutSec?: number }
  | { kind: "service"; service: string; op: "start" | "stop" | "restart" | "pause" | "unpause" | "recreate" }
  | { kind: "file"; from: string; to: string }; // from: bundle/, to: workspace/
export interface Check { id: string; title: string; service: string; argv: string[]; exitCode: number; stdoutMatches?: string; timeoutSec: number; retries: number }
export type Observation = Static<typeof ObservationSchema>;
export interface LabAction { id: string; title: string; description: string; steps: Step[] }
export interface LabPort { name: string; service: string; containerPort: number }
export interface Lab extends Omit<Static<typeof LabSchema>, "ready" | "checks" | "actions" | "fault" | "solution"> {
  ready: Check[]; checks: Check[]; actions: LabAction[]; fault: Step[]; solution: Step[];
}

// The learner pastes these into a real terminal: only commands that stay inside the lab, and no shell syntax.
const COMMAND = /^docker compose -p \{\{project\}\} (exec|logs|ps|top|restart|start|stop)( [^;&|<>$`\\\r\n]*)?$/;
const URL_TEMPLATE = /^http:\/\/127\.0\.0\.1:\{\{port\.([a-z0-9_-]+)\}\}(\/[^\s]*)?$/;

export function parseLab(json: unknown): { lab: Lab } | { errors: string[] } {
  const shape = Errors(LabSchema, json).map(e => `lab.json${e.instancePath || "/"}: ${e.message}${"additionalProperties" in e.params ? ` (${String(e.params.additionalProperties)})` : ""}`);
  if (shape.length) return { errors: [...new Set(shape)].slice(0, 30) };
  const raw = json as Static<typeof LabSchema>, errors: string[] = [];
  const unique = (field: string, names: string[]) => {
    for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i))) errors.push(`lab.json/${field}: duplicate ${name}`);
  };
  unique("ports", raw.ports.map(p => p.name));
  for (const key of ["ready", "checks", "observations", "actions"] as const) unique(key, raw[key].map(x => x.id));
  for (const key of ["ready", "checks"] as const) for (const c of raw[key])
    if (c.stdoutMatches !== undefined) try { new RegExp(c.stdoutMatches); } catch (e) { errors.push(`lab.json/${key}/${c.id}/stdoutMatches: ${(e as Error).message}`); }
  raw.connect.forEach((c, i) => {
    const at = `lab.json/connect/${i}`;
    if (!c.command && !c.url) errors.push(`${at}: needs a command or a url`);
    if (c.command && (!COMMAND.test(c.command) || c.command.includes("--privileged"))) errors.push(`${at}/command: must be "docker compose -p {{project}} exec|logs|ps|top|restart|start|stop ..." without shell operators`);
    const port = c.url && URL_TEMPLATE.exec(c.url)?.[1];
    if (c.url && !raw.ports.some(p => p.name === port)) errors.push(`${at}/url: must be http://127.0.0.1:{{port.NAME}}/... with a NAME from ports`);
  });
  if (errors.length) return { errors };
  const check = (c: Static<typeof CheckSchema>): Check => ({ ...c, exitCode: c.exitCode ?? 0, timeoutSec: c.timeoutSec ?? 10, retries: c.retries ?? 10 });
  return { lab: { ...(raw as unknown as Lab), ready: raw.ready.map(check), checks: raw.checks.map(check) } };
}
