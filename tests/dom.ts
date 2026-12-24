import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";

/** A window and the host widgets the plugin uses, as plain elements. */
export function fakeWindow(answers: Record<string, (input: any) => unknown> = {}) {
  const { document, window } = parseHTML("<html><body></body></html>"); Object.assign(globalThis, { document, window, HTMLElement: window.HTMLElement });
  const calls: [string, any][] = [], resync: (() => void)[] = [], notifications: ((e: any) => void)[] = [], reg: Record<string, any[]> = {}, abort = new AbortController(), opened: string[] = [], dialogs: { root: any; dispose(): void }[] = [];
  const widget = (tag: string, apply: (el: any, p: any) => void) => (container: any, props: any, o: { signal: AbortSignal }) => {
    const el = document.createElement(tag); let p = { ...props }; apply(el, p); if (!o.signal.aborted) container.append(el);
    const dispose = () => el.remove(); o.signal.addEventListener("abort", dispose, { once: true });
    return { update(n: any) { p = { ...p, ...n }; apply(el, p); }, dispose, focus() {} };
  };
  const add = (name: string) => (x: any) => { (reg[name] ??= []).push(x); return Object.assign(() => {}, { open: () => { opened.push(x.id); return { dispose() {} }; }, update(n: any) { Object.assign(x, n); }, dispose() {} }); };
  const ctx = {
    signal: abort.signal, cleanup() {},
    async call(name: string, input: any) { calls.push([name, input]); const a = answers[name]; if (!a) return { value: null }; try { return { value: await a(input) }; } catch (e: any) { return { error: { message: e.message, code: e.code, params: e.params } }; } },
    onNotification(f: any) { notifications.push(f); return () => {}; }, onResync(f: any) { resync.push(f); return () => {}; },
    registerQuestionRenderer: add("question"), registerToolRenderer: add("tool"), registerTopBarItem: add("topbar"), registerSidePanel: add("panel"), registerView: add("view"), registerAction: add("action"), placeAction: add("place"), registerSettings: add("settings"),
    app: { openSession(id: string) { opened.push(`session:${id}`); }, openView(id: string) { opened.push(`view:${id}`); }, openSettings() { opened.push("settings"); } },
    ui: {
      mountButton: widget("button", (el, p) => { el.textContent = p.label; el.disabled = !!p.disabled; el.onclick = () => p.disabled ? undefined : p.onClick(); }),
      mountBadge: widget("span", (el, p) => { el.textContent = p.text; el.setAttribute("data-color", p.color ?? ""); }),
      mountTextarea: widget("textarea", (el, p) => { el.value = p.value; el.oninput = (v: string) => p.onChange(v); }),
      mountOptionList: widget("div", (el, p) => { el.className = "options"; el.replaceChildren(...p.options.map((o: any) => { const b = document.createElement("button"); b.textContent = o.label; b.disabled = !!(p.disabled || o.disabled); b.onclick = () => p.onChange([o.key]); if (p.selected.includes(o.key)) b.className = "selected"; return b; })); }),
      mountMarkdown: widget("div", (el, p) => { el.textContent = p.text; }),
      mountModelPicker: widget("div", () => {}), mountSettingsRows: widget("div", (el, p) => { el.rows = p.rows; }),
      openDialog(p: any) { const root = document.createElement("div"), a = new AbortController(); document.body.append(root); typeof p.content === "function" ? p.content(root, a.signal) : root.append(p.content); const d = { root, dispose() { a.abort(); root.remove(); } }; dialogs.push(d); return { ...d, update() {} }; },
    },
  } as unknown as PluginFrontendContext;
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };
  const click = async (root: any, label: string) => { const b = [...root.querySelectorAll("button")].find((b: any) => b.textContent === label); if (!b) throw new Error(`no button ${label} in ${root.textContent}`); await b.onclick(); await settle(); };
  return { ctx, document, calls, reg, opened, dialogs, abort, settle, click, notify: async () => { for (const f of notifications) f({ pluginId: "labs-on-the-fly", topic: "labs-changed" }); await settle(); }, root: () => { const d = document.createElement("div"); document.body.append(d); return d as any; } };
}
export const button = (root: any, label: string): any => [...root.querySelectorAll("button")].find((b: any) => b.textContent === label);
