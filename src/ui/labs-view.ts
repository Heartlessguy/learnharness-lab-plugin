import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Api, LabList } from "./api.ts";
import { el, redrawer } from "./dom.ts";
import { reason, t } from "./i18n.ts";
import { indicatorModel } from "./indicator.ts";
import type { Live } from "./live.ts";
import { labButtons, type Busy } from "./panel.ts";
import { confirm } from "./tool-cards.ts";

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3M7.5 15h9"/></svg>';

export function registerLabsView(ctx: PluginFrontendContext, api: Api, live: Live): void {
  ctx.registerView({ id: "labs", name: t("plugin.labs"), mount(container, screen) {
    const root = el("div", "list"); container.append(root);
    const busy = new Map<string, Busy>(), orphan: Busy = {};
    let list: LabList | undefined, failure = "", shown = "";
    const draw = redrawer(root, screen, signal => {
      if (failure) root.append(el("div", "warning", failure));
      if (!list) return;
      if (list.labs.some(l => l.status === "docker-unavailable")) root.append(el("div", "warning", t("list.docker")));
      if (!list.labs.length) root.append(el("p", "note", t("list.empty")));
      for (const lab of list.labs) {
        const model = indicatorModel(lab)!, row = el("article", "lab");
        const facts = [new Date(lab.createdAt).toLocaleDateString(), t("list.memory", { memory: lab.memoryMiB }), ...(lab.diskMiB ? [t("list.disk", { disk: lab.diskMiB })] : [])];
        row.append(el("div", "head", el("div", "title", lab.title), el("span", `badge tone-${model.tone}`, el("span", "dot"), t(`status.${lab.status}`))), el("div", "note", facts.join(" · ")), el("div", "", lab.status === "error" ? reason(lab.error) : lab.symptom));
        if (!busy.has(lab.id)) busy.set(lab.id, {});
        labButtons(ctx, api, row, lab, busy.get(lab.id)!, screen, signal, draw, refresh);
        ctx.ui.mountButton(row.querySelector<HTMLElement>(".lhlab-buttons")!, { label: t("action.open"), size: "sm", variant: "link", onClick: () => ctx.app.openSession(lab.chatId) }, { signal });
        root.append(row);
      }
      if (!list.orphans.length) return;
      root.append(el("div", "section", t("list.orphans")), el("p", "note", t("list.orphansHint")));
      for (const { id, containers } of list.orphans) {
        const row = el("div", "copy", el("span", "", t("list.orphan", { id, count: containers }))); root.append(row);
        ctx.ui.mountButton(row, { label: t("action.remove"), size: "sm", variant: "outline", disabled: !!orphan.operation, onClick: () => confirm(ctx, screen, t("action.remove"), t("confirm.orphan", { id }), t("action.remove"), async () => {
          orphan.operation = "removeOrphan"; delete orphan.error; draw();
          try { await api.run("removeOrphan", id); } catch (e) { orphan.error = (e as Error).message; }
          delete orphan.operation; draw(); await refresh();
        }) }, { signal });
      }
      if (orphan.error) root.append(el("div", "warning", orphan.error));
    });
    const refresh = live(screen, () => api.list(), next => {
      const now = JSON.stringify(next);
      if (now === shown && !failure) return;
      shown = now; list = next; failure = ""; draw();
    }, message => { failure = message; draw(); });
    return () => root.remove();
  } });
  ctx.registerAction({ id: "open-labs", name: t("plugin.labs"), icon: ICON, run: () => ctx.app.openView("labs") });
  ctx.placeAction({ id: "labs-sidebar", actionId: "open-labs", location: "sidebar" });
}
