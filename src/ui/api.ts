import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { CheckResult } from "../docker/runner.ts";
import type { Budget, LabView } from "../manager.ts";
import type { Settings } from "../settings.ts";
import { isMessage, t, type MessageKey } from "./i18n.ts";

export type LabOperation = "check" | "start" | "stop" | "reset" | "remove" | "removeOrphan" | "rebuild" | "cancelBuild";
export interface LabList { labs: LabView[]; orphans: { id: string; containers: number }[] }
export interface Api {
  list(): Promise<LabList>; forChat(chatId: string): Promise<LabView | null>; budget(): Promise<Budget>;
  run(operation: LabOperation, id: string): Promise<CheckResult[] | null>;
  getSettings(): Promise<Settings>; saveSettings(settings: Settings): Promise<Settings>;
}
interface Failure { message: string; code?: string; params?: Record<string, string | number> }

/** Operations of the backend. An error arrives with a text in the learner's language. */
export function api(ctx: PluginFrontendContext): Api {
  async function call<T>(operation: string, input?: unknown): Promise<T> {
    const reply = await ctx.call<{ value: T } | { error: Failure }>(operation, input);
    if ("error" in reply) throw new Error(explain(reply.error));
    return reply.value;
  }
  return { list: () => call("list"), forChat: chatId => call("forChat", { chatId }), budget: () => call("budget"), run: (operation, id) => call(operation, { id }), getSettings: () => call("getSettings"), saveSettings: s => call("saveSettings", s) };
}
function explain({ message, code, params }: Failure): string {
  const key = code === "docker" ? `docker.${params?.problem}` : `error.${code}`;
  return isMessage(key) ? t(key as MessageKey, params) : message;
}
