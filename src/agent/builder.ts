import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PluginBackendContext, PluginModelSpec, PluginToolContext } from "learnharness-plugin-api";
import { Type, type Static, type TProperties, type TSchema } from "typebox";
import { listFiles, resolveInside } from "../lab/files.ts";
import { LabError, type LabManager, type LabView } from "../manager.ts";
import type { SettingsStore } from "../settings.ts";
import { findApprovedPlan, type LabPlan } from "./plan.ts";
import { BUILDER, builderPrompt } from "./prompts.ts";

const WORKER = "lab-builder", LIMITS = { maxTurns: 60, timeoutMs: 1_800_000 }, MAX_FILE = 256 * 1024;
const object = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
export function tool<P extends TSchema>(name: string, label: string, description: string, parameters: P, run: (input: Static<P>, signal?: AbortSignal) => Promise<string | { text: string; details: unknown }>): AgentTool<any> {
  return { name, label, description, parameters, execute: async (_id: string, input: unknown, signal?: AbortSignal) => {
    const r = await run(input as Static<P>, signal);
    return typeof r === "string" ? { content: [{ type: "text", text: r }], details: {} } : { content: [{ type: "text", text: r.text }], details: r.details };
  } } as AgentTool<any>;
}

interface Job { chatId: string; questionId: string; plan: LabPlan; labId?: string }
type Outcome = { view: LabView } | { error: string };
interface Build { lab: Promise<string>; outcome: Promise<Outcome> }
export interface Builder { tool(context: PluginToolContext): AgentTool<any>; rebuild(labId: string): Promise<void>; cancel(labId: string): Promise<void> }

export function createBuilder(ctx: PluginBackendContext, manager: LabManager, settings: SettingsStore): Builder {
  const builds = new Map<string, Build>(), rebuilding = new Set<string>();

  /** Called when a task really starts, once per task: it is the first moment when side effects are allowed. */
  function open(taskId: string, job: Job): Build {
    const known = builds.get(taskId);
    if (known) return known;
    const lab = job.labId ? Promise.resolve(job.labId) : begin(job);
    const outcome = (async (): Promise<Outcome> => {
      let id: string;
      try { id = await lab; } catch (e) { ctx.workers.cancel(taskId); return { error: (e as Error).message }; }
      const end = await ctx.workers.wait(taskId);
      if (end.status === "succeeded") try { return { view: await manager.finishBuild(id) }; } catch (e) { await manager.failBuild(id, "run_error"); return { error: (e as Error).message }; }
      await manager.failBuild(id, end.error.code);
      return { error: end.error.code };
    })();
    outcome.catch(() => {}); // reported by format()
    const build = { lab, outcome };
    builds.set(taskId, build);
    return build;
  }
  async function begin({ chatId, questionId, plan }: Job): Promise<string> {
    const { id } = await manager.beginBuild({ chatId, planQuestionId: questionId, memoryMiB: plan.memoryMiB, internet: plan.internet, title: plan.title, symptom: plan.symptom });
    // A new attempt replaces the failed ones.
    for (const old of (await manager.list()).labs) if (old.id !== id && old.chatId === chatId && old.planQuestionId === questionId && old.status === "error") await manager.remove(old.id).catch(() => {});
    return id;
  }

  async function model(chatId: string): Promise<PluginModelSpec> {
    const chosen = settings.get().builderModel, catalog = await ctx.inference.catalog();
    if (chosen) {
      if (!catalog.models.some(m => m.provider === chosen.provider && m.id === chosen.id)) throw new Error(`The model chosen for building labs is not available: ${chosen.provider}/${chosen.id}. The learner can choose another one in the settings of the labs plugin.`);
      return { ...chosen };
    }
    const session = ctx.learning.getSession(chatId)?.settings;
    if (session?.model) return { ...session.model, ...(session.thinkingLevel && { thinkingLevel: session.thinkingLevel }) };
    const strong = catalog.slots.strong;
    if (!strong) throw new Error("No model is configured for building labs. The learner can choose one in the settings of the labs plugin.");
    return { ...strong.model, ...(strong.thinkingLevel && { thinkingLevel: strong.thinkingLevel }) };
  }
  /** Everything that can refuse a build without side effects, before any model is paid. */
  async function accept(chatId: string, questionId: string): Promise<{ plan: LabPlan; model: PluginModelSpec }> {
    const found = findApprovedPlan(ctx.learning.getSession(chatId), questionId);
    if ("refusal" in found) throw new Error(found.refusal);
    const existing = await manager.forPlan(chatId, questionId);
    if (existing && existing.status !== "error") throw new Error(`This plan already has a lab: ${existing.id} (${existing.status}). A new lab needs a new lab_plan.`);
    if (await manager.isUsed(chatId, questionId)) throw new LabError("used");
    const { engine, limitMiB, activeLab } = await manager.budget(), needed = found.plan.memoryMiB;
    if (engine !== "ok") throw new LabError("docker", { problem: engine.problem, detail: engine.detail });
    if (needed > limitMiB) throw new LabError("memory", { needed, limit: limitMiB });
    if (activeLab) throw new LabError("active", { id: activeLab.id, title: activeLab.title });
    return { plan: found.plan, model: await model(chatId) };
  }

  const builderTools = (labOf: Promise<string>): AgentTool<any>[] => [
    // One call for many files: LearnHarness drops the model's reasoning between turns, so one file per turn makes it design the lab again every time.
    tool("write_files", "Write files", "Write UTF-8 files of the lab, all of them in ONE call. Replaces files with the same path. Paths: lab.json, compose.yaml, files/**, tutor/**.",
      object({ files: Type.Array(object({ path: Type.String({ minLength: 1, maxLength: 200 }), content: Type.String() }), { minItems: 1, maxItems: 60 }) }), async ({ files }) => {
        const root = manager.bundleDir(await labOf), seen = new Set<string>(), problems: string[] = [];
        const targets = files.map(({ path, content }) => {
          if (!/^(lab\.json|compose\.yaml|(files|tutor)(\/[\w-][\w.-]*|\/\.(?!env)[\w-][\w.-]*)+)$/.test(path) || /\.(\/|$)/.test(path)) { problems.push(`path not allowed: ${path}`); return null; }
          if (seen.has(path.toLowerCase())) problems.push(`the same path twice: ${path}`);
          seen.add(path.toLowerCase());
          if (Buffer.byteLength(content) > MAX_FILE) problems.push(`${path} is larger than 256 KiB`);
          try { return { target: resolveInside(root, path), content }; } catch (e) { problems.push((e as Error).message); return null; }
        });
        if (problems.length) throw new Error(`Nothing was written.\n${problems.join("\n")}`);
        for (const t of targets) { await mkdir(dirname(t!.target), { recursive: true }); await writeFile(t!.target, t!.content); }
        return `Written. The lab now has: ${(await listFiles(root)).join(", ")}`;
      }),
    tool("read_file", "Read file", "Read one file of the lab.", object({ path: Type.String({ minLength: 1 }) }), async ({ path }) => readFile(resolveInside(manager.bundleDir(await labOf), path), "utf8")),
    tool("list_files", "List files", "List the files of the lab.", object({}), async () => (await listFiles(manager.bundleDir(await labOf))).join("\n") || "The lab is empty."),
    tool("run_proof", "Prove the lab", "Check the files, then prove the lab in Docker: healthy, fault, solution, actions, clean hand-over. Takes minutes. Returns ok or the failing stage with a report.", object({}), async (_i, signal) => {
      const r = await manager.prove(await labOf, signal);
      return r.ok ? "ok. Now call submit_result." : `Failed at stage "${r.stage}".\n${r.report}`;
    }),
    tool("service_logs", "Service logs", "Last log lines of one service from the latest proof.", object({ service: Type.String({ minLength: 1 }) }), async ({ service }) => (await manager.buildLogs(await labOf, service)).slice(-8000) || "No output."),
  ];

  ctx.workers.register({
    id: WORKER, instructions: BUILDER, resultSchema: object({ done: Type.Literal(true) }),
    tools: ({ taskId, input }) => builderTools(open(taskId, input as Job).lab),
    async validateResult(_result, { taskId, input }) {
      if (!await manager.isProven(await open(taskId, input as Job).lab)) throw new Error("run_proof has not succeeded for the current files. Fix the lab and call run_proof again.");
    },
  });

  return {
    tool: context => ctx.createBackgroundTool(context, {
      name: "lab_build", label: "Build the lab", workerId: WORKER,
      description: "Build the lab of an approved lab_plan in the background. Takes 5 to 15 minutes and costs model usage; continue the lesson meanwhile. The result arrives separately.",
      parameters: object({ questionId: Type.String({ minLength: 1, description: "questionId from the learner's answer to lab_plan" }) }),
      async prepare({ questionId }, { chatId }) {
        const { plan, model } = await accept(chatId, questionId), job: Job = { chatId, questionId, plan };
        return { input: job, prompt: builderPrompt(plan), model, ...LIMITS };
      },
      async format(end) {
        const outcome: Outcome = await builds.get(end.id)?.outcome ?? { error: end.status === "succeeded" ? "interrupted" : end.error.code };
        if ("error" in outcome) return { text: `The lab could not be built: ${outcome.error}. Nothing is running. Tell the learner honestly and continue the lesson without it. lab_build may be repeated for the same plan if the learner wants to.`, data: { error: outcome.error } };
        const { id, title, symptom, goal, connect } = outcome.view;
        return { text: `The lab is running and broken on purpose. Read the "During a lab" instructions. If the lesson has reached its node, give the learner the symptom, the goal and how to connect. If not, say only that it is ready.\n${JSON.stringify({ labId: id, title, symptom, goal, connect }, null, 2)}`, data: { labId: id } };
      },
    }),
    async rebuild(labId) {
      if (rebuilding.has(labId)) throw new LabError("not-usable");
      rebuilding.add(labId);
      try {
        const old = await manager.get(labId);
        if (old.status !== "error") throw new LabError("not-usable");
        const { plan, model } = await accept(old.chatId, old.planQuestionId), job: Job = { chatId: old.chatId, questionId: old.planQuestionId, plan };
        job.labId = await begin(job);
        try { open(ctx.workers.start(WORKER, { requestId: randomUUID(), input: job, prompt: builderPrompt(plan), model, purpose: "user", ...LIMITS }).id, job); }
        catch (e) { await manager.failBuild(job.labId, "run_error"); throw e; }
      } finally { rebuilding.delete(labId); }
    },
    async cancel(labId) {
      for (const [taskId, build] of builds) if (await build.lab.catch(() => null) === labId) { ctx.workers.cancel(taskId); await build.outcome; return; }
      throw new LabError("not-usable");
    },
  };
}
