import assert from "node:assert/strict";
import { test } from "node:test";
import type { LabView } from "../src/manager.ts";
import { activate } from "../src/main.ts";
import { setLanguage } from "../src/ui/i18n.ts";
import { indicatorModel } from "../src/ui/indicator.ts";
import { panelActions } from "../src/ui/panel.ts";
import { button, fakeWindow } from "./dom.ts";

setLanguage("ru", "");
const view = (o: Partial<LabView> = {}): LabView => ({ id: "abcd1234", chatId: "chat1", planQuestionId: "q", title: "Kafka", symptom: "Тихо", goal: "Чтобы дошло", status: "running", ports: {}, memoryMiB: 2000, internet: false, createdAt: "2026-12-24T00:00:00Z", workspace: "/data/ws",
  connect: [{ title: "UI", url: "http://127.0.0.1:5000/" }, { title: "Консоль", command: "docker compose -p lhlab-abcd1234 exec kafka sh" }], ...o });
const statuses = ["building", "running", "stopped", "error", "docker-unavailable"] as const;

test("the indicator has a text and a tone for every state", () => {
  assert.equal(indicatorModel(null), null); assert.equal(new Set(statuses.map(s => indicatorModel(view({ status: s }))!.text)).size, 5);
  assert.deepEqual(statuses.map(s => indicatorModel(view({ status: s }))!.tone), ["warn", "ok", "idle", "error", "error"]);
});
test("buttons fit the state", () => {
  const on = (s: LabView["status"]) => panelActions(view({ status: s })).filter(a => a.enabled).map(a => a.id);
  assert.deepEqual(on("building"), ["cancelBuild"]); assert.deepEqual(on("running"), ["check", "stop", "reset", "remove"]); assert.deepEqual(on("stopped"), ["start", "reset", "remove"]); assert.deepEqual(on("error"), ["rebuild", "remove"]); assert.deepEqual(on("docker-unavailable"), []);
});

async function app(t: { after(f: () => void): void }, answers: Record<string, (i: any) => unknown> = {}) {
  let lab: LabView | null = view(); const settings = { memoryLimitMiB: 4096, language: "ru" };
  const w = fakeWindow({ getSettings: () => settings, forChat: () => lab, list: () => ({ labs: lab ? [lab] : [], orphans: [] }), saveSettings: (s: any) => s, ...answers }); await activate(w.ctx);
  const a = new AbortController(); t.after(() => a.abort()); // stops the timers of the screens
  return { ...w, set: (v: LabView | null) => { lab = v; }, a,
    async panel(context: object = { surface: "session", kind: "teaching", sessionId: "chat1" }) { const root = w.root(); w.reg.panel![0].mount(root, { ...context, signal: a.signal }); await w.settle(); return root; },
    async list() { const root = w.root(); w.reg.view![0].mount(root, a.signal); await w.settle(); return root; } };
}
test("registered places", async t => {
  const w = await app(t); assert.equal(w.reg.panel![0].id, "lab"); assert.equal(w.reg.view![0].id, "labs"); assert.deepEqual(w.reg.topbar![0].sessions, ["teaching"]); assert.ok(w.reg.topbar![0].width <= 192); assert.equal(w.reg.place![0].location, "sidebar"); assert.equal(w.reg.question!.length, 1); assert.equal(w.reg.tool!.length, 5); assert.ok(w.reg.settings);
});
test("the panel shows the lab and follows its changes", async t => {
  const w = await app(t), root = await w.panel(); for (const s of ["Kafka", "Тихо", "Чтобы дошло", "docker compose -p lhlab-abcd1234 exec kafka sh", "/data/ws"]) assert.ok(root.textContent.includes(s), s);
  const link = root.querySelector("a"); assert.equal(link.getAttribute("href"), "http://127.0.0.1:5000/"); assert.equal(link.getAttribute("rel"), "noreferrer");
  w.set(view({ status: "stopped" })); await w.notify(); assert.ok(button(root, "Запустить")); w.set(null); await w.notify(); assert.match(root.textContent, /лабы пока нет/);
});
test("a failed action is explained and the buttons work again", async t => {
  const w = await app(t, { stop: () => { throw Object.assign(new Error("raw"), { code: "docker", params: { problem: "not-running" } }); } }), root = await w.panel(); await w.click(root, "Остановить"); assert.match(root.textContent, /Docker не отвечает/); assert.equal(button(root, "Остановить").disabled, false);
});
test("while an action runs, no second one can start", async t => {
  let finish = (_: unknown) => {}; const w = await app(t, { check: () => new Promise(r => { finish = r; }) }), root = await w.panel(); void button(root, "Проверить").onclick(); await w.settle();
  assert.match(root.textContent, /Проверяем/); assert.equal(button(root, "Удалить").disabled, true); await w.notify(); assert.equal(button(root, "Удалить").disabled, true, "an update does not unlock"); finish([]); await w.settle(); assert.equal(button(root, "Удалить").disabled, false);
});
test("check results: solved, not solved, could not check", async t => {
  const w = await app(t), root = await w.panel(), results = (status: any) => view({ lastChecks: { at: "2026-12-24T10:00:00Z", results: [{ id: "a", title: "Дошло", status, detail: "RAW-DETAIL" }] } });
  for (const [s, mention] of [["passed", /Всё работает/], ["failed", /Симптом остался/], ["error", /не запустилась/]] as const) { w.set(results(s)); await w.notify(); assert.match(root.textContent, mention); assert.doesNotMatch(root.textContent, /RAW-DETAIL/); }
});
for (const [label, operation] of [["Сбросить", "reset"], ["Удалить", "remove"]] as const) test(`${operation} asks first`, async t => {
  const w = await app(t), root = await w.panel(), did = () => w.calls.some(c => c[0] === operation); await w.click(root, label); assert.equal(did(), false); await w.click(w.dialogs[0]!.root, "Отмена"); assert.equal(did(), false); await w.click(root, label); await w.click(w.dialogs[1]!.root, label); assert.equal(did(), true);
});
test("a failed build says why and can be repeated", async t => { const w = await app(t), root = await w.panel(); w.set(view({ status: "error", error: "timeout", connect: [] })); await w.notify(); assert.match(root.textContent, /за отведённое время/); await w.click(root, "Собрать заново"); assert.ok(w.calls.some(c => c[0] === "rebuild")); });
test("a panel outside a lesson does not ask for a lab", async t => { const w = await app(t), n = w.calls.length, root = await w.panel({ surface: "home" }); assert.match(root.textContent, /лабы пока нет/); assert.equal(w.calls.slice(n).filter(c => c[0] === "forChat").length, 0); });
test("the indicator appears with a lab and opens the panel", async t => {
  const w = await app(t), root = w.root(); w.reg.topbar![0].mount(root, { signal: w.a.signal, surfaceTarget: {}, readContext: () => ({ surface: "session", sessionId: "chat1" }) }); await w.settle();
  await w.click(root, "Лаба: работает"); assert.deepEqual(w.opened, ["lab"]); w.set(null); await w.notify(); assert.equal(root.textContent, "");
});
test("the list: all labs, going to the lesson, lost containers", async t => {
  const w = await app(t, { list: () => ({ labs: [view({ diskMiB: 700 }), view({ id: "bbbb2222", title: "Nginx", chatId: "chat2", status: "stopped" })], orphans: [{ id: "deadbeef", containers: 3 }] }) }), root = await w.list();
  for (const s of ["Kafka", "Nginx", "700", "2000", "deadbeef", "Потерянные"]) assert.ok(root.textContent.includes(s), s); await w.click(root, "Открыть урок"); assert.deepEqual(w.opened, ["session:chat1"]);
  const orphan = [...root.querySelectorAll("button")].at(-1); orphan.onclick(); await w.settle(); assert.equal(w.calls.some(c => c[0] === "removeOrphan"), false); await w.click(w.dialogs[0]!.root, "Удалить"); assert.deepEqual(w.calls.find(c => c[0] === "removeOrphan"), ["removeOrphan", { id: "deadbeef" }]);
});
test("an empty list and a list without Docker", async t => { const w = await app(t); w.set(null); const root = await w.list(); assert.match(root.textContent, /Лаб пока нет/); w.set(view({ status: "docker-unavailable" })); await w.notify(); assert.match(root.textContent, /Docker не отвечает/); });
test("settings are saved whole", async t => {
  const w = await app(t), root = w.root(); await w.reg.settings![0](root, w.a.signal); await w.settle(); const { rows } = [...root.querySelectorAll("div")].find((d: any) => d.rows) as any;
  await rows.find((r: any) => r.key === "memory").onChange(8192); assert.deepEqual(w.calls.findLast(c => c[0] === "saveSettings")![1], { memoryLimitMiB: 8192, language: "ru" });
});
test("closed screens stop asking", async t => { const w = await app(t); await w.panel(); w.a.abort(); const n = w.calls.length; await w.notify(); assert.equal(w.calls.length, n); });
