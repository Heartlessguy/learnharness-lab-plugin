import assert from "node:assert/strict";
import { test } from "node:test";
import type { Budget } from "../src/manager.ts";
import { setLanguage } from "../src/ui/i18n.ts";
import { canApprove, planCard, planRows } from "../src/ui/plan-card.ts";
import { registerToolCards } from "../src/ui/tool-cards.ts";
import { api } from "../src/ui/api.ts";
import { button, fakeWindow } from "./dom.ts";
import { plan } from "./session.ts";

setLanguage("ru", "");
const ok: Budget = { engine: "ok", limitMiB: 4096 }, busy: Budget = { ...ok, activeLab: { id: "aaaaaaaa", title: "Старая" } };
test("rows in the order of the design", () => {
  const rows = planRows(plan(), ok); assert.deepEqual(rows.map(r => r.label), ["Чему учит", "Симптом", "Сервисы", "Наблюдение", "Память", "Скачать", "Интернет"]);
  assert.match(rows[4]!.value, /2000.*4096/); assert.equal(rows[2]!.value, "kafka: брокер");
  assert.match(planRows(plan({ internet: true, internetReason: "Скачивает пакеты" }), ok).at(-1)!.value, /Скачивает пакеты/);
  assert.match(planRows(plan({ visualization: { kind: "custom", description: "График" } }), null)[3]!.value, /График.*напишет/);
});
test("canApprove names the reason", () => {
  assert.deepEqual(canApprove(ok, plan()), { ok: true });
  for (const [b, mention] of [[{ engine: { problem: "not-running", detail: "" }, limitMiB: 4096 }, /Docker/], [{ engine: { problem: "not-installed", detail: "" }, limitMiB: 4096 }, /установ/], [{ engine: "ok", limitMiB: 1000 }, /1000/], [busy, /Старая/]] as [Budget, RegExp][]) { const r = canApprove(b, plan()); assert.ok(!r.ok); assert.match(r.reason, mention); }
  assert.equal(canApprove(null, plan()).ok, false, "not known yet");
});

function mount(budget: () => Budget) {
  const w = fakeWindow({ budget, stop: () => null }), published: any[] = [], root = w.root(), a = new AbortController();
  const handle: any = planCard(w.ctx, api(w.ctx)).mountAnswerEditor(root, { input: { type: "predict", nodeId: "n", question: "?", payload: plan() }, chatId: "c", questionId: "q", contractVersion: 1, variant: "teach", signal: a.signal, active: true, answer: { status: "empty" }, onChange: x => published.push(x) });
  return { ...w, root, handle, published, a };
}
test("approve, decline and change", async () => {
  const m = mount(() => ok); await m.settle(); assert.match(m.root.textContent, /Память/);
  await m.click(m.root, "Запустить"); assert.deepEqual(m.published.at(-1), { status: "ready", value: { decision: "approve" } });
  await m.click(m.root, "Не нужно"); assert.deepEqual(m.published.at(-1), { status: "ready", value: { decision: "decline" } });
  await m.click(m.root, "Изменить…"); assert.equal(m.published.at(-1).status, "unready"); m.handle.update({ answer: m.published.at(-1), active: true });
  m.root.querySelector("textarea").oninput("Без UI"); assert.deepEqual(m.published.at(-1), { status: "ready", value: { decision: "change", text: "Без UI" } }); m.a.abort();
});
test("no Docker: launch is off with a reason and comes back when Docker does", async () => {
  let b: Budget = { engine: { problem: "not-running", detail: "" }, limitMiB: 4096 }; const m = mount(() => b); await m.settle();
  assert.equal(button(m.root, "Запустить").disabled, true); assert.equal(button(m.root, "Не нужно").disabled, false); assert.match(m.root.textContent, /Docker/); b = ok; await m.click(m.root, "Проверить снова"); assert.equal(button(m.root, "Запустить").disabled, false); m.a.abort();
});
test("a running lab can be stopped right in the card", async () => {
  let b = busy; const m = mount(() => b); await m.settle(); assert.equal(button(m.root, "Запустить").disabled, true); b = ok; await m.click(m.root, "Остановить её"); assert.deepEqual(m.calls.find(c => c[0] === "stop"), ["stop", { id: "aaaaaaaa" }]); assert.equal(button(m.root, "Запустить").disabled, false); m.a.abort();
});
test("a lab that is still being built is stopped as a build", async () => {
  const m = mount(() => ({ ...ok, activeLab: { id: "aaaaaaaa", title: "Старая", building: true } })); await m.settle(); await m.click(m.root, "Остановить сборку"); assert.ok(m.calls.some(c => c[0] === "cancelBuild" && c[1].id === "aaaaaaaa")); assert.ok(!m.calls.some(c => c[0] === "stop")); m.a.abort();
});
test("a restored answer is shown again", async () => { const m = mount(() => ok); await m.settle(); m.handle.update({ answer: { status: "ready", value: { decision: "change", text: "Меньше" } }, active: true }); assert.equal(m.root.querySelector("textarea").value, "Меньше"); m.a.abort(); });

test("tool cards: the solution stays hidden until asked for twice", async () => {
  const w = fakeWindow(); registerToolCards(w.ctx, api(w.ctx), () => {}); const cards = Object.fromEntries(w.reg.tool!.map(r => [r.toolName, r])); assert.deepEqual(Object.keys(cards).sort(), ["lab_action", "lab_build", "lab_check", "lab_solution", "lab_status"]);
  const root = w.root(), s = new AbortController().signal; cards.lab_solution.mount(root, { state: "output-available", output: { cause: "SECRET", solution: "FIX" }, signal: s });
  assert.doesNotMatch(root.textContent, /SECRET|FIX/); assert.match(root.textContent, /Учитель посмотрел решение/); await w.click(root, "Показать"); assert.doesNotMatch(root.textContent, /SECRET/); await w.click(w.dialogs[0]!.root, "Показать"); assert.match(root.textContent, /SECRET[\s\S]*FIX/);
});
test("tool cards: checks, a build in progress, done and failed, an error", async () => {
  const w = fakeWindow(), panels: string[] = []; registerToolCards(w.ctx, api(w.ctx), () => { panels.push("open"); }); const cards = Object.fromEntries(w.reg.tool!.map(r => [r.toolName, r])), s = new AbortController().signal, show = (name: string, p: object) => { const root = w.root(); cards[name].mount(root, { toolName: name, input: {}, signal: s, ...p }); return root; };
  assert.match(show("lab_check", { state: "output-available", output: { results: [{ id: "a", title: "Сообщение дошло", status: "failed", detail: "RAW" }] } }).textContent, /Сообщение дошло.*не прошла/);
  assert.match(show("lab_build", { state: "output-available", output: { dispatched: true } }).textContent, /собирается/); const background = { pluginId: "p", taskId: "t", status: "succeeded" };
  const done = show("lab_build", { state: "output-available", output: { labId: "aaaaaaaa" }, background }); assert.match(done.textContent, /готова/); await w.click(done, "Открыть панель"); assert.deepEqual(panels, ["open"]);
  assert.match(show("lab_build", { state: "output-error", errorText: "raw", output: { error: "timeout" }, background: { ...background, status: "failed" } }).textContent, /не вышло за отведённое время/);
  assert.match(show("lab_build", { state: "output-error", errorText: "raw", output: { id: "t", status: "interrupted", error: { code: "interrupted", message: "raw" } }, background: { ...background, status: "interrupted" } }).textContent, /приложение закрыли/, "without our data the host passes the outcome");
  assert.match(show("lab_build", { state: "output-available", output: { error: "Docker did not answer" }, background }).textContent, /Docker did not answer/);
  assert.match(show("lab_action", { state: "output-error", errorText: "Unknown action" }).textContent, /Unknown action/); assert.doesNotMatch(show("lab_solution", { state: "output-error", errorText: "x" }).textContent, /undefined/);
});
