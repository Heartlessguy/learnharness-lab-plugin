import type { PluginFrontendContext, PluginSidePanelRegistration } from "learnharness-plugin-api";
import type { LabView } from "../manager.ts";
import type { Api, LabOperation } from "./api.ts";
import { el, redrawer } from "./dom.ts";
import { reason, t, type MessageKey } from "./i18n.ts";
import { indicatorModel } from "./indicator.ts";
import type { Live } from "./live.ts";
import { checkList, confirm } from "./tool-cards.ts";

type ActionId = Exclude<LabOperation, "removeOrphan">;
const BY_STATUS: Record<LabView["status"], ActionId[]> = { building: ["cancelBuild"], running: ["check", "stop", "reset", "remove"], stopped: ["start", "reset", "remove"], error: ["rebuild", "remove"], "docker-unavailable": [] };
/** Without Docker the usual buttons stay visible but off. */
export function panelActions(view: LabView): { id: ActionId; enabled: boolean }[] {
  if (view.status === "docker-unavailable") return BY_STATUS.running.map(id => ({ id, enabled: false }));
  return BY_STATUS[view.status].map(id => ({ id, enabled: true }));
}

/** Buttons of one lab. `busy` lives outside, because the lab is drawn again on every change. */
export interface Busy { operation?: LabOperation; error?: string }
export function labButtons(ctx: PluginFrontendContext, api: Api, root: HTMLElement, view: LabView, busy: Busy, screen: AbortSignal, drawing: AbortSignal, redraw: () => void, refresh: () => Promise<void>): void {
  const bar = el("div", "buttons"); root.append(bar);
  const run = async (id: ActionId) => {
    if (busy.operation) return;
    busy.operation = id; delete busy.error; redraw();
    try { await api.run(id, view.id); } catch (e) { busy.error = (e as Error).message; }
    delete busy.operation;
    redraw();
    await refresh();
  };
  for (const { id, enabled } of panelActions(view)) ctx.ui.mountButton(bar, {
    label: t(`action.${id}`), size: "sm", disabled: !enabled || !!busy.operation, variant: id === "check" || id === "start" || id === "rebuild" ? "default" : id === "remove" ? "ghost" : "outline",
    onClick: () => id === "reset" || id === "remove" ? confirm(ctx, screen, t(`action.${id}`), t(`confirm.${id}`, { title: view.title }), t(`action.${id}`), () => void run(id)) : run(id),
  }, { signal: drawing });
  if (busy.operation) root.append(el("div", "note", t(`busy.${busy.operation}` as MessageKey)));
  if (busy.error) root.append(el("div", "warning", busy.error));
}

function copyable(ctx: PluginFrontendContext, text: string, signal: AbortSignal): HTMLElement {
  const row = el("div", "copy", el("code", "", text));
  const button = ctx.ui.mountButton(row, { label: t("action.copy"), size: "xs", variant: "outline", onClick: async () => { await navigator.clipboard.writeText(text); button.update({ label: t("action.copied") }); } }, { signal });
  return row;
}
function status(view: LabView): HTMLElement { const model = indicatorModel(view)!; return el("span", `badge tone-${model.tone}`, el("span", "dot"), t(`status.${view.status}`)); }
const section = (title: string, ...children: (Node | string)[]) => el("section", "", el("div", "section", title), ...children);

export function registerPanel(ctx: PluginFrontendContext, api: Api, live: Live): PluginSidePanelRegistration {
  return ctx.registerSidePanel({ id: "lab", title: t("plugin.lab"), mount(container, context) {
    const root = el("div", "panel"); container.append(root);
    let view: LabView | null | undefined, failure = "";
    const busy: Busy = {};
    const draw = redrawer(root, context.signal, signal => {
      if (failure) { root.append(el("div", "warning", failure)); return; }
      if (view === undefined) return;
      if (view === null) { root.append(el("p", "note", t("panel.none"))); return; }
      root.append(el("div", "head", el("div", "title", view.title), status(view)));
      if (view.status === "building") root.append(el("p", "note", t("panel.building")));
      if (view.status === "docker-unavailable") root.append(el("p", "warning", t("docker.not-running")));
      if (view.status === "error") root.append(el("p", "warning", t("card.failed", { reason: reason(view.error) })));
      labButtons(ctx, api, root, view, busy, context.signal, signal, draw, refresh);
      if (view.lastChecks) {
        const { results, at } = view.lastChecks, worst = results.some(r => r.status === "failed") ? "panel.notYet" : results.some(r => r.status === "error") ? "panel.checkError" : "panel.allPassed";
        root.append(section(`${t("panel.checks")}, ${new Date(at).toLocaleTimeString()}`, checkList(results), el("p", worst === "panel.allPassed" ? "good" : "note", t(worst))));
      }
      root.append(section(t("panel.symptom"), el("p", "", view.symptom)));
      if (view.goal) root.append(section(t("panel.goal"), el("p", "", view.goal)));
      if (view.connect.length) root.append(section(t("panel.connect"), ...view.connect.map(c => {
        const item = el("div", "connect", el("div", "", c.title));
        if (c.url) { const link = el("a", "", c.url); link.setAttribute("href", c.url); link.setAttribute("target", "_blank"); link.setAttribute("rel", "noreferrer"); item.append(link); }
        if (c.command) item.append(copyable(ctx, c.command, signal));
        return item;
      }), el("p", "note", t("panel.terminalHint"))));
      if (view.goal) root.append(section(t("panel.files"), copyable(ctx, view.workspace, signal)));
    });
    let shown = "";
    const refresh = live(context.signal, async () => context.surface === "session" ? api.forChat(context.sessionId) : null, next => {
      const now = JSON.stringify(next);
      if (now === shown && !failure) return; // do not disturb a selection every 10 seconds
      shown = now; view = next; failure = ""; draw();
    }, message => { failure = message; draw(); });
    return () => root.remove();
  } });
}
