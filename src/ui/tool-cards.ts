import type { PluginFrontendContext, PluginToolRenderer, PluginToolRenderProps } from "learnharness-plugin-api";
import type { CheckResult } from "../docker/runner.ts";
import type { Api } from "./api.ts";
import { el, redrawer } from "./dom.ts";
import { reason, t } from "./i18n.ts";

/** Title and result of each check, without raw output: the learner looks for that in the lab. */
export const checkList = (results: Pick<CheckResult, "title" | "status">[]) => el("ul", "checks", ...results.map(r => el("li", `check ${r.status}`, `${r.title}: ${t(`check.${r.status}`)}`)));

export function confirm(ctx: PluginFrontendContext, signal: AbortSignal, title: string, question: string, action: string, run: () => void): void {
  const dialog = ctx.ui.openDialog({ title, content: (container, s) => {
    const buttons = el("div", "buttons"); container.append(el("div", "dialog", el("p", "", question), buttons));
    ctx.ui.mountButton(buttons, { label: t("action.cancel"), variant: "outline", onClick: () => dialog.dispose() }, { signal: s });
    ctx.ui.mountButton(buttons, { label: action, variant: "destructive", onClick: () => { dialog.dispose(); run(); } }, { signal: s });
  } }, { signal });
}

/** openPanel must be called from a click: it opens the panel in the current view. */
export function registerToolCards(ctx: PluginFrontendContext, _api: Api, openPanel: () => void): void {
  const card = (toolName: string, draw: (root: HTMLElement, tool: PluginToolRenderProps) => void, extra: Partial<PluginToolRenderer> = {}) => ctx.registerToolRenderer({ ...extra, toolName, mount(container, tool) {
    const root = el("div", "card tool"); container.append(root);
    if (tool.state === "output-error" && !tool.background) root.append(t("card.toolError", { message: tool.errorText ?? "" })); else draw(root, tool);
    return () => root.remove();
  } });
  const done = (tool: PluginToolRenderProps) => tool.state === "output-available";

  card("lab_build", (root, tool) => {
    if (!tool.background) { root.append(t("card.building")); return; }
    // The host passes the data of format(), or the bare outcome of the task when there is none.
    const { labId, error } = (tool.output ?? {}) as { labId?: string; error?: string | { code: string } };
    if (!labId) { root.append(t("card.failed", { reason: reason(typeof error === "object" ? error.code : error) })); return; }
    root.append(el("span", "", t("card.ready")));
    ctx.ui.mountButton(root, { label: t("card.openPanel"), size: "sm", variant: "outline", onClick: openPanel }, { signal: tool.signal });
  }, { backgroundPresentation: "card" });
  card("lab_status", root => { root.append(t("card.looked")); });
  card("lab_check", (root, tool) => {
    if (!done(tool)) { root.append(t("card.checking")); return; }
    root.append(t("card.checked"), checkList((tool.output as { results?: CheckResult[] }).results ?? []));
  });
  card("lab_action", (root, tool) => { root.append(done(tool) ? t("card.acted", { action: (tool.output as { actionId?: string }).actionId ?? "" }) : t("card.acting")); });
  card("lab_solution", (root, tool) => {
    let shown = false;
    const draw = redrawer(root, tool.signal, signal => {
      root.append(el("span", "", t("card.solution")));
      if (!done(tool)) return;
      const { cause, solution } = tool.output as { cause: string; solution: string };
      ctx.ui.mountButton(root, { label: t(shown ? "card.hide" : "card.show"), size: "sm", variant: "ghost", onClick: () => {
        if (shown) { shown = false; draw(); } else confirm(ctx, tool.signal, t("card.solution"), t("card.spoiler"), t("card.show"), () => { shown = true; draw(); });
      } }, { signal });
      if (shown) for (const [title, text] of [[t("card.cause"), cause], [t("card.repair"), solution]] as const) { const body = el("div"); root.append(el("div", "section", title), body); ctx.ui.mountMarkdown(body, { text }, { signal }); }
    });
    draw();
  });
}
