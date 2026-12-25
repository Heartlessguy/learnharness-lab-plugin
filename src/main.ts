import type { PluginFrontendContext } from "learnharness-plugin-api";
import { api as connect } from "./ui/api.ts";
import { setLanguage } from "./ui/i18n.ts";
import { registerIndicator } from "./ui/indicator.ts";
import { registerLabsView } from "./ui/labs-view.ts";
import { createLive } from "./ui/live.ts";
import { registerPanel } from "./ui/panel.ts";
import { planCard } from "./ui/plan-card.ts";
import { registerSettingsPage } from "./ui/settings-page.ts";
import { registerToolCards } from "./ui/tool-cards.ts";

export async function activate(ctx: PluginFrontendContext): Promise<void> {
  const api = connect(ctx), system = navigator.language;
  try { setLanguage((await api.getSettings()).language, system); } catch { setLanguage("auto", system); }
  if (ctx.signal.aborted) return;
  const live = createLive(ctx), panel = registerPanel(ctx, api, live), openPanel = () => { panel.open(); };
  ctx.registerQuestionRenderer(planCard(ctx, api) as never);
  registerToolCards(ctx, api, openPanel);
  registerIndicator(ctx, api, live, openPanel);
  registerLabsView(ctx, api, live);
  registerSettingsPage(ctx, api);
}
