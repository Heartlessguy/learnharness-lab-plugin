import type { PluginFrontendContext, PluginQuestionRenderer } from "learnharness-plugin-api";
import type { LabPlan, LabPlanAnswer } from "../agent/plan.ts";
import type { Budget } from "../manager.ts";
import type { Api } from "./api.ts";
import { el, redrawer } from "./dom.ts";
import { t } from "./i18n.ts";

export function planRows(plan: LabPlan, budget: Budget | null): { label: string; value: string }[] {
  const { kind, description } = plan.visualization, memory = { needed: plan.memoryMiB, limit: budget?.limitMiB ?? 0 };
  return [
    { label: t("plan.teaches"), value: plan.teaches.join(", ") },
    { label: t("plan.symptom"), value: plan.symptom },
    { label: t("plan.services"), value: plan.services.map(s => `${s.name}: ${s.purpose}`).join("\n") },
    { label: t("plan.watch"), value: kind === "custom" ? t("plan.custom", { description }) : kind === "none" ? t("plan.none") : description },
    { label: t("plan.memory"), value: t(budget ? "plan.memoryValue" : "plan.memoryUnknown", memory) },
    { label: t("plan.download"), value: t("plan.downloadValue") },
    { label: t("plan.internet"), value: plan.internet ? t("plan.internetYes", { reason: plan.internetReason ?? "" }) : t("plan.internetNo") },
  ];
}
export function canApprove(budget: Budget | null, plan: LabPlan): { ok: true } | { ok: false; reason: string } {
  if (!budget) return { ok: false, reason: t("plan.checking") };
  if (budget.engine !== "ok") return { ok: false, reason: t(`docker.${budget.engine.problem}`) };
  if (plan.memoryMiB > budget.limitMiB) return { ok: false, reason: t("plan.memoryShort", { needed: plan.memoryMiB, limit: budget.limitMiB }) };
  if (budget.activeLab) return { ok: false, reason: t("plan.otherLab", { title: budget.activeLab.title }) };
  return { ok: true };
}
function table(plan: LabPlan, budget: Budget | null): HTMLElement {
  return el("div", "plan", el("div", "title", plan.title), el("dl", "rows", ...planRows(plan, budget).flatMap(r => [el("dt", "", r.label), el("dd", "", r.value)])));
}

export function planCard(ctx: PluginFrontendContext, api: Api): PluginQuestionRenderer<LabPlan, LabPlanAnswer> {
  return {
    id: "lab-plan", supportedContractVersions: [1],
    mountAnswerEditor(container, props) {
      const plan = props.input.payload, root = el("div", "card"), { signal } = props;
      container.append(root);
      let answer = props.answer, active = props.active, budget: Budget | null = null, problem = "", field: { focus(): void } | undefined;
      const value = () => answer.status === "empty" ? null : answer.value as LabPlanAnswer;
      const publish = (next: LabPlanAnswer) => { answer = { status: next.decision === "change" && !next.text.trim() ? "unready" : "ready", value: next }; props.onChange(answer); };
      const refresh = async () => { try { budget = await api.budget(); problem = ""; } catch (e) { problem = (e as Error).message; } draw(); };
      const draw = redrawer(root, signal, s => {
        const verdict = canApprove(budget, plan), chosen = value();
        root.append(table(plan, budget));
        if (!verdict.ok || problem) {
          const warning = el("div", "warning", el("span", "", problem || (verdict.ok ? "" : verdict.reason))); root.append(warning);
          const other = budget?.activeLab;
          if (other) ctx.ui.mountButton(warning, { label: t(other.building ? "action.cancelBuild" : "plan.stopOther"), size: "sm", variant: "outline", onClick: async () => { try { await api.run(other.building ? "cancelBuild" : "stop", other.id); } catch (e) { problem = (e as Error).message; draw(); return; } await refresh(); } }, { signal: s });
          else if (budget || problem) ctx.ui.mountButton(warning, { label: t("plan.retry"), size: "sm", variant: "outline", onClick: refresh }, { signal: s });
        }
        const options = el("div"); root.append(options);
        field = ctx.ui.mountOptionList(options, { label: t("plan.group"), mode: "single", selected: chosen ? [chosen.decision] : [],
          options: [{ key: "approve", label: t("plan.approve"), disabled: !verdict.ok }, { key: "change", label: t("plan.change") }, { key: "decline", label: t("plan.decline") }],
          onChange: ([key]) => { if (key === "approve" || key === "decline") publish({ decision: key }); else if (key === "change") publish({ decision: "change", text: "" }); else { answer = { status: "empty" }; props.onChange(answer); } draw(); } }, { signal: s });
        if (chosen?.decision === "change") {
          const area = ctx.ui.mountTextarea(root, { label: t("plan.changeHint"), placeholder: t("plan.changeHint"), rows: 3, value: chosen.text, onChange: text => { publish({ decision: "change", text }); area.update({ value: text }); } }, { signal: s });
          field = area;
        }
        root.append(el("div", "note", t("plan.note")));
      });
      draw();
      void refresh();
      return {
        update(next) {
          const changed = JSON.stringify(next.answer) !== JSON.stringify(answer);
          answer = next.answer; active = next.active;
          if (changed) draw();
        },
        focus() { if (active) field?.focus(); },
        appendTranscript(text) { const now = value(); publish({ decision: "change", text: [now?.decision === "change" ? now.text : "", text].filter(Boolean).join(" ") }); draw(); },
        dispose() { root.remove(); },
      };
    },
    mountAnswered(container, { input, answer }) {
      const decision = answer.decision === "approve" ? t("plan.approved") : answer.decision === "decline" ? t("plan.declined") : `${t("plan.changed")}: ${answer.text}`;
      const root = el("div", "card", table(input.payload, null), el("div", "decision", decision));
      container.append(root);
      return () => root.remove();
    },
  };
}
