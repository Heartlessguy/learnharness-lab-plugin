import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { LabView } from "../manager.ts";
import type { Api } from "./api.ts";
import { el } from "./dom.ts";
import { t } from "./i18n.ts";
import type { Live } from "./live.ts";

export type Tone = "ok" | "warn" | "error" | "idle";
const TONES: Record<LabView["status"], Tone> = { building: "warn", running: "ok", stopped: "idle", error: "error", "docker-unavailable": "error" };
export function indicatorModel(view: LabView | null): { text: string; tone: Tone } | null {
  return view && { text: t("indicator", { status: t(`status.${view.status}`) }), tone: TONES[view.status] };
}

export function registerIndicator(ctx: PluginFrontendContext, api: Api, live: Live, openPanel: () => void): void {
  ctx.registerTopBarItem({ id: "lab", label: t("plugin.lab"), sessions: ["teaching"], width: 190, mount(container, { signal, readContext }) {
    const root = el("div", "indicator"), context = readContext();
    container.append(root);
    if (context?.surface !== "session") return;
    const { sessionId } = context;
    live(signal, () => api.forChat(sessionId), view => {
      const model = indicatorModel(view);
      root.replaceChildren();
      if (!model) return;
      const button = el("button", `badge tone-${model.tone}`, el("span", "dot"), model.text);
      button.type = "button"; button.title = model.text;
      button.onclick = openPanel;
      root.append(button);
    }, () => root.replaceChildren());
  } });
}
