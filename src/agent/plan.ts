import type { ChatRecord } from "../../.sdk/src/core/contracts/chat.d.ts";
import type { PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { Type, type Static, type TProperties } from "typebox";
import { Check } from "typebox/value";
import { PLUGIN_ID } from "../docker/override.ts";
import type { Budget } from "../manager.ts";

const object = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const text = (maxLength: number, description: string) => Type.String({ pattern: "\\S", maxLength, description });

export const PLAN_TYPE = "lab-plan";
const PlanSchema = object({
  title: text(120, "Short name of the lab"),
  symptom: text(600, "What the learner will notice, as a user would describe it. Never name or guess the root cause."),
  teaches: Type.Array(text(200, "Topic"), { minItems: 1, maxItems: 8, description: "General skills the learner practises. The learner reads this before the lab: do not name the metric, setting or mechanism the search could end at." }),
  targetNodeId: text(200, "Node of the learning plan this lab belongs to. It may be a later node than nodeId."),
  learnerLevel: text(1000, "What the learner already knows and struggles with. The builder uses it to pick the difficulty. The learner can read it: no hints about the cause."),
  services: Type.Array(object({ name: text(60, "Service"), purpose: text(200, "Why it is needed") }), { minItems: 1, maxItems: 10 }),
  memoryMiB: Type.Integer({ minimum: 64, maximum: 65536, description: "Memory for all services together" }),
  internet: Type.Boolean({ description: "Do running services need the internet? Downloading images and building never counts. Almost always false." }),
  internetReason: Type.Optional(text(300, "Required when internet is true")),
  visualization: object({ kind: Type.Union([Type.Literal("ready"), Type.Literal("custom"), Type.Literal("none")], { description: "ready: an existing open-source UI. custom: none exists, the builder writes a small page." }), description: text(300, "What the learner will watch") }),
});
const AnswerSchema = Type.Union([object({ decision: Type.Literal("approve") }), object({ decision: Type.Literal("decline") }), object({ decision: Type.Literal("change"), text: text(4000, "What to change") })]);
export type LabPlan = Static<typeof PlanSchema>;
export type LabPlanAnswer = Static<typeof AnswerSchema>;

/** The launch plan is a question of the host, so its answer is saved in the session and cannot be invented by the model. */
export function planQuestion(o: { limitMiB(): number; knownBudget(): Budget | null; session(chatId: string): ChatRecord | null }): PluginQuestionTypeDefinition<typeof PlanSchema, typeof AnswerSchema> {
  return {
    id: PLAN_TYPE, label: "Lab", contractVersion: 1, showThinking: false, questionSchema: PlanSchema, answerSchema: AnswerSchema,
    teach: { toolName: "lab_plan", description: "Show the learner the launch plan of a hands-on Docker lab and ask for consent. Nothing is started before they approve. Call lab_status first. After approval call lab_build with the questionId from the answer." },
    validateQuestion({ chatId, input: { payload: p } }) {
      const errors: string[] = [], nodes = o.session(chatId)?.tree?.nodes;
      if (p.memoryMiB > o.limitMiB()) errors.push(`memoryMiB is ${p.memoryMiB}, the limit is ${o.limitMiB()}. Plan a smaller lab.`);
      if (p.internet && !p.internetReason) errors.push("internetReason is required when internet is true.");
      if (nodes && !nodes.some(n => n.id === p.targetNodeId)) errors.push(`targetNodeId must be a node of the learning plan: ${nodes.map(n => n.id).join(", ")}`);
      return errors;
    },
    validateAnswer({ answer, input: { payload: p } }) {
      const budget = o.knownBudget();
      if (answer.decision !== "approve" || !budget) return [];
      if (budget.engine !== "ok") return ["Docker is not available."];
      if (p.memoryMiB > budget.limitMiB) return [`The lab needs ${p.memoryMiB} MiB, the limit is ${budget.limitMiB} MiB.`];
      if (budget.activeLab) return [`Stop the other lab first: ${budget.activeLab.title}`];
      return [];
    },
  };
}

/** Consent is read from the saved session, never from what the model says. */
export function findApprovedPlan(session: ChatRecord | null, questionId: string): { plan: LabPlan } | { refusal: string } {
  const posed = new Map<string, LabPlan>(), answers = new Map<string, unknown>(), dismissed = new Set<string>();
  for (const m of session?.messages ?? []) {
    if (m.role === "assistant") for (const q of Object.values(m.lhQuestions ?? {}))
      if ("questionId" in q && q.pluginId === PLUGIN_ID && q.typeId === PLAN_TYPE && q.contractVersion === 1 && Check(PlanSchema, q.input.payload)) posed.set(q.questionId, q.input.payload);
    if (m.role !== "toolResult" || m.isError) continue;
    const d = m.details as { kind?: string; questionId?: string; pluginId?: string; typeId?: string; answer?: unknown } | undefined;
    if (!d?.questionId || !posed.has(d.questionId)) continue;
    if (d.kind === "plugin-question-cancelled") dismissed.add(d.questionId);
    if (d.kind === "plugin-question" && d.pluginId === PLUGIN_ID && d.typeId === PLAN_TYPE) answers.set(d.questionId, d.answer);
  }
  const plan = posed.get(questionId), answer = answers.get(questionId);
  if (!plan) {
    const approved = [...answers].filter(([, a]) => Check(AnswerSchema, a) && a.decision === "approve").map(([id]) => id);
    return { refusal: `No lab plan with questionId ${questionId} in this session. Approved plans: ${approved.join(", ") || "none"}.` };
  }
  if (dismissed.has(questionId)) return { refusal: "The learner dismissed this lab plan. Do not build the lab." };
  if (!Check(AnswerSchema, answer)) return { refusal: "The learner has not answered this lab plan yet." };
  if (answer.decision === "decline") return { refusal: "The learner declined this lab. Continue the lesson without it." };
  if (answer.decision === "change") return { refusal: "The learner asked to change this plan. Show a corrected lab_plan." };
  return { plan };
}
