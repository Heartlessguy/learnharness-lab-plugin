import type { PluginFrontendContext, PluginSettingsRow } from "learnharness-plugin-api";
import type { Settings } from "../settings.ts";
import type { Api } from "./api.ts";
import { el, redrawer } from "./dom.ts";
import { setLanguage, t } from "./i18n.ts";

export function registerSettingsPage(ctx: PluginFrontendContext, api: Api): void {
  ctx.registerSettings(async (container, signal) => {
    const root = el("div", "settings"); container.append(root);
    let settings = await api.getSettings();
    if (signal.aborted) return;
    const save = async (change: Partial<Settings>) => {
      const next = { ...settings, ...change };
      if (!next.builderModel) delete next.builderModel;
      settings = await api.saveSettings(next);
      setLanguage(settings.language, navigator.language);
      draw();
    };
    const draw = redrawer(root, signal, s => {
      const rows: PluginSettingsRow[] = [
        { key: "memory", type: "number", label: t("settings.memory"), description: t("settings.memoryHint"), value: settings.memoryLimitMiB, min: 512, max: 65536, step: 256, onChange: memoryLimitMiB => save({ memoryLimitMiB: Math.round(memoryLimitMiB) }) },
        { key: "language", type: "dropdown", label: t("settings.language"), description: t("settings.languageHint"), value: settings.language, options: [{ value: "auto", label: t("settings.auto") }, { value: "ru", label: "Russian" }, { value: "en", label: "English" }], onChange: language => save({ language: language as Settings["language"] }) },
      ];
      ctx.ui.mountSettingsRows(root, { rows }, { signal: s });
      const picker = el("div", "model"), hint = el("div", "note", settings.builderModel ? t("settings.modelHint") : t("settings.modelCurrent"));
      root.append(el("div", "", el("div", "", t("settings.model")), hint, picker));
      ctx.ui.mountModelPicker(picker, { value: settings.builderModel, onChange: builderModel => save({ builderModel: { provider: builderModel.provider, id: builderModel.id } }) }, { signal: s });
      if (settings.builderModel) ctx.ui.mountButton(picker, { label: t("settings.modelDefault"), size: "sm", variant: "outline", onClick: () => { const { builderModel: _drop, ...rest } = settings; settings = rest; return save({}); } }, { signal: s });
    });
    draw();
    return () => root.remove();
  });
}
