import { join } from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { createBuilder } from "./agent/builder.ts";
import { planQuestion } from "./agent/plan.ts";
import { registerTeacher } from "./agent/tools.ts";
import { createManager, type Budget, type LabManager } from "./manager.ts";
import { createSettings } from "./settings.ts";

export function activate(ctx: PluginBackendContext, o: { manager?: LabManager } = {}): void {
  const settings = createSettings(ctx.dataDirectory);
  const manager = o.manager ?? createManager({ root: join(ctx.dataDirectory, "labs"), limitMiB: () => settings.get().memoryLimitMiB });
  // The host asks synchronously whether an answer is acceptable, so the last known budget is kept until something changes.
  let budget: Budget | null = null;
  const freshBudget = async () => budget = await manager.budget();
  ctx.cleanup(manager.subscribe(() => { budget = null; if (!ctx.signal.aborted) ctx.events.emit("labs-changed"); }));

  ctx.registerQuestionType(planQuestion({ limitMiB: () => settings.get().memoryLimitMiB, knownBudget: () => budget, session: id => ctx.learning.getSession(id) }));
  registerTeacher(ctx, manager, settings, createBuilder(ctx, manager, settings), freshBudget);
  void manager.reconcile().catch(e => console.error("[labs-on-the-fly] could not compare the labs with Docker:", e));
}
