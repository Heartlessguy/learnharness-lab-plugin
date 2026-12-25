import type { ChatRecord } from "../.sdk/src/core/contracts/chat.d.ts";
import type { LabPlan } from "../src/agent/plan.ts";

export const plan = (o: Partial<LabPlan> = {}): LabPlan => ({ title: "Сообщения не доходят", symptom: "Консюмер молчит", teaches: ["группы"], targetNodeId: "groups", learnerLevel: "Знает топики",
  services: [{ name: "kafka", purpose: "брокер" }], memoryMiB: 2000, internet: false, visualization: { kind: "ready", description: "Kafbat UI" }, ...o });

export interface Posed { id: string; plan?: LabPlan; answer?: unknown; pluginId?: string; typeId?: string; dismissed?: boolean; isError?: boolean }
/** A saved session as LearnHarness writes it: the question is annotated on the assistant message, the answer is a tool result. */
export function session(posed: Posed[], o: Partial<ChatRecord> = {}): ChatRecord {
  const messages = posed.flatMap((q, i) => {
    const occurrence = { messageId: `m${i}`, contentIndex: 0, toolCallId: `call${i}`, toolName: "lab_plan" }, pluginId = q.pluginId ?? "labs-on-the-fly", typeId = q.typeId ?? "lab-plan";
    const input = { type: "predict", nodeId: "topics", question: "Запустить?", payload: q.plan ?? plan() };
    const call = { id: `m${i}`, role: "assistant", content: [{ type: "toolCall", id: `call${i}`, name: "lab_plan", arguments: input }], timestamp: i,
      lhQuestions: { 0: { protocolVersion: 1, pluginId, typeId, label: "Lab", variant: "teach", questionId: q.id, occurrence, contractVersion: 1, input, questionSchema: {}, answerSchema: {}, showThinking: false, requiresAnswerRefinement: true } } };
    const details = q.dismissed ? { kind: "plugin-question-cancelled", questionId: q.id, occurrence, reason: "dismissed" }
      : { kind: "plugin-question", questionId: q.id, pluginId, typeId, contractVersion: 1, answer: q.answer, answeredAt: "2026-12-24T00:00:00.000Z" };
    return q.answer === undefined && !q.dismissed ? [call] : [call, { id: `r${i}`, role: "toolResult", toolCallId: `call${i}`, toolName: "lab_plan", lhQuestionOccurrence: occurrence, details, content: [], isError: q.isError ?? false, timestamp: i }];
  });
  return { id: "chat1", title: "Kafka", createdAt: "", updatedAt: "", messages: messages as unknown as ChatRecord["messages"],
    tree: { version: 1, nodes: [{ id: "topics", title: "Топики" }, { id: "groups", title: "Группы" }], edges: [] }, ...o };
}
