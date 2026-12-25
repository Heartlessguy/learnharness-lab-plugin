import assert from "node:assert/strict";
import { test } from "node:test";
import { Check } from "typebox/value";
import { findApprovedPlan, planQuestion, type LabPlan } from "../src/agent/plan.ts";
import type { Budget } from "../src/manager.ts";
import { plan, session } from "./session.ts";

const ok: Budget = { engine: "ok", limitMiB: 4096 };
const definition = (o: { budget?: Budget | null; limit?: number } = {}) => planQuestion({ limitMiB: () => o.limit ?? 4096, knownBudget: () => o.budget === undefined ? ok : o.budget, session: () => session([]) });
const ask = (p: LabPlan, o = {}) => definition(o).validateQuestion!({ chatId: "chat1", variant: "teach", contractVersion: 1, input: { type: "predict", nodeId: "topics", question: "?", payload: p } }) ?? [];
const answer = (a: unknown, o = {}, p = plan()) => definition(o).validateAnswer!({ chatId: "chat1", questionId: "q", variant: "teach", contractVersion: 1, input: { type: "predict", nodeId: "topics", question: "?", payload: p }, answer: a as never }) ?? [];

test("an approved plan is found", () => assert.deepEqual(findApprovedPlan(session([{ id: "q1", answer: { decision: "approve" } }]), "q1"), { plan: plan() }));
test("the plan belongs to the question that was asked for", () => {
  const s = session([{ id: "q1", plan: plan({ title: "Первая" }), answer: { decision: "approve" } }, { id: "q2", plan: plan({ title: "Вторая" }), answer: { decision: "approve" } }]);
  const r = findApprovedPlan(s, "q1"); assert.ok("plan" in r); assert.equal(r.plan.title, "Первая");
});
for (const [name, posed, mention] of [
  ["declined", { answer: { decision: "decline" } }, /declined/], ["asked to change", { answer: { decision: "change", text: "Без UI" } }, /change/],
  ["not answered", {}, /not answered/], ["dismissed", { dismissed: true }, /dismissed/], ["of another plugin", { pluginId: "other", answer: { decision: "approve" } }, /No lab plan/],
  ["another question type", { typeId: "other", answer: { decision: "approve" } }, /No lab plan/], ["a failed result", { answer: { decision: "approve" }, isError: true }, /not answered/],
  ["a malformed answer", { answer: "approve" }, /not answered/],
] as const) test(`no consent: ${name}`, () => {
  const r = findApprovedPlan(session([{ id: "q1", ...posed }]), "q1"); assert.ok("refusal" in r); assert.match(r.refusal, mention);
});
test("no consent: unknown question, and the refusal names the approved ones", () => {
  const r = findApprovedPlan(session([{ id: "q1", answer: { decision: "approve" } }]), "nope"); assert.ok("refusal" in r); assert.match(r.refusal, /No lab plan/); assert.match(r.refusal, /q1/);
});

test("a good plan is accepted", () => assert.deepEqual(ask(plan()), []));
test("a plan over the memory limit is refused with the limit", () => assert.match(ask(plan({ memoryMiB: 5000 })).join(), /4096/));
test("internet needs a reason", () => { assert.match(ask(plan({ internet: true })).join(), /internetReason/); assert.deepEqual(ask(plan({ internet: true, internetReason: "Скачивает пакеты" })), []); });
test("the target node must be in the learning plan", () => assert.match(ask(plan({ targetNodeId: "nope" })).join(), /targetNodeId.*topics, groups/));
test("the schema refuses incomplete plans and unknown fields", () => {
  const { questionSchema: s } = definition(); assert.ok(Check(s, plan()));
  for (const bad of [{ ...plan(), title: " " }, { ...plan(), services: [] }, { ...plan(), cause: "x" }, { ...plan(), memoryMiB: 1.5 }]) assert.equal(Check(s, bad), false, JSON.stringify(bad));
});
test("answers: approve, decline, change with a text", () => {
  const { answerSchema: s } = definition();
  for (const good of [{ decision: "approve" }, { decision: "decline" }, { decision: "change", text: "Без UI" }]) assert.ok(Check(s, good));
  for (const bad of [{ decision: "change" }, { decision: "change", text: "  " }, { decision: "yes" }, { decision: "approve", text: "x" }]) assert.equal(Check(s, bad), false, JSON.stringify(bad));
});
test("approve is not accepted when the lab cannot start, other answers are", () => {
  const cases: [Budget, RegExp][] = [[{ engine: { problem: "not-running", detail: "" }, limitMiB: 4096 }, /Docker/], [{ engine: "ok", limitMiB: 1000 }, /1000/], [{ ...ok, activeLab: { id: "a", title: "Старая" } }, /Старая/]];
  for (const [budget, mention] of cases) { assert.match(answer({ decision: "approve" }, { budget }).join(), mention); assert.deepEqual(answer({ decision: "decline" }, { budget }), []); }
  assert.deepEqual(answer({ decision: "approve" }), []); assert.deepEqual(answer({ decision: "approve" }, { budget: null }), [], "unknown budget: lab_build checks again");
});
