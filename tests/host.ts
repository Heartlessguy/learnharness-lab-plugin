import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PluginBackendContext, PluginBackgroundTool, PluginTaskOutcome, PluginWorkerDefinition, PluginWorkerStartOptions } from "learnharness-plugin-api";
import type { ChatRecord } from "../.sdk/src/core/contracts/chat.d.ts";

type Task = { id: string; options: PluginWorkerStartOptions; abort: AbortController; outcome: Promise<PluginTaskOutcome>; settle(o: PluginTaskOutcome): void; tools?: AgentTool<any>[] };
export const strong = { provider: "p", id: "strong" };
/** The part of LearnHarness the backend uses, with workers that a test drives by hand. */
export function fakeHost(directory: string, sessions: Record<string, ChatRecord>, catalog: object = { models: [{ ...strong, name: "Strong" }, { provider: "p", id: "mine", name: "Mine" }], slots: { strong: { model: strong } }, providers: [] }) {
  const abort = new AbortController(), handlers = new Map<string, (i: unknown) => unknown>(), workers = new Map<string, PluginWorkerDefinition>(), tasks: Task[] = [], emitted: string[] = [], cleanups: (() => unknown)[] = [];
  const toolSets: { create(c: object): AgentTool<any>[] }[] = [], questions: any[] = [], instructions: { agents: string[]; text: string }[] = [], formats = new Map<string, PluginBackgroundTool>();
  const task = (id: string) => { const t = tasks.find(t => t.id === id); if (!t) throw new Error("unknown task"); return t; };
  const start = (definition: string, options: PluginWorkerStartOptions) => {
    if (!workers.has(definition)) throw new Error("unknown worker");
    let settle!: Task["settle"]; const outcome = new Promise<PluginTaskOutcome>(r => { settle = r; });
    const t: Task = { id: `task${tasks.length + 1}`, options: structuredClone(options), abort: new AbortController(), outcome, settle }; tasks.push(t); return { id: t.id };
  };
  const ctx = {
    directory, dataDirectory: directory, signal: abort.signal, cleanup: (f: () => unknown) => { cleanups.push(f); },
    learning: { getSession: (id: string) => sessions[id] ?? null }, inference: { catalog: async () => catalog },
    workers: { register: (d: PluginWorkerDefinition) => { workers.set(d.id, d); return () => {}; }, start, wait: (id: string) => task(id).outcome,
      cancel: (id: string) => { task(id).abort.abort(); task(id).settle({ id, status: "cancelled", error: { code: "cancelled", message: "cancelled" } }); } },
    createBackgroundTool: (context: any, d: PluginBackgroundTool) => { formats.set(d.name, d); return { ...d, execute: async (callId: string, input: any) => { start(d.workerId, { ...await d.prepare(input, context), requestId: callId, purpose: "background" }); return { content: [{ type: "text", text: "Dispatched" }], details: {} }; } }; },
    registerQuestionType: (d: unknown) => { questions.push(d); return () => {}; }, registerTools: (d: any) => { toolSets.push(d); return () => {}; }, registerInstructions: (d: any) => { instructions.push(d); return () => {}; },
    handle: (name: string, f: (i: unknown) => unknown) => { if (handlers.has(name)) throw new Error("duplicate"); handlers.set(name, f); return () => {}; },
    events: { on: () => () => {}, emit: (topic: string) => { emitted.push(topic); } },
  } as unknown as PluginBackendContext;
  const text = (r: any): string => r.content.map((c: any) => c.text).join("\n");
  return {
    ctx, tasks, emitted, questions, instructions, workers, handlers, abort,
    tools: (chatId = "chat1") => toolSets.flatMap(s => s.create({ chatId, agent: "teacher" })),
    /** Call a tool of the teacher and return its text. */
    async teacher(name: string, input: object = {}, chatId = "chat1") { const tool = this.tools(chatId).find(t => t.name === name); if (!tool) throw new Error(`no tool ${name}`); return text(await tool.execute(`call-${Math.random()}`, input)); },
    call: async (name: string, input?: unknown): Promise<any> => handlers.get(name)!(input),
    /** The host starts the task: its tools are created. */
    run(id: string) { const t = task(id); t.tools = [...workers.values()][0]!.tools!({ taskId: id, input: t.options.input, signal: t.abort.signal }); },
    async builder(id: string, name: string, input: object = {}) { const t = task(id); if (!t.tools) this.run(id); return text(await t.tools!.find(x => x.name === name)!.execute("c", input, t.abort.signal)); },
    async submit(id: string, result: unknown = { done: true }) { await [...workers.values()][0]!.validateResult!(result, { taskId: id, input: task(id).options.input, signal: task(id).abort.signal }); task(id).settle({ id, status: "succeeded", result }); },
    fail(id: string, status: "failed" | "cancelled" | "interrupted", code: any = "timeout") { task(id).settle({ id, status, error: { code, message: code } }); },
    format: async (id: string) => formats.get("lab_build")!.format(await task(id).outcome, { chatId: "chat1", agent: "teacher" }),
  };
}
