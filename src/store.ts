import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckResult } from "./docker/runner.ts";

export type StoredStatus = "building" | "running" | "stopped" | "error";
export interface LabState {
  version: 1; id: string; chatId: string; planQuestionId: string; title: string; symptom: string;
  status: StoredStatus; error?: string; ports: Record<string, number>; memoryMiB: number; internet: boolean;
  createdAt: string; provenHash?: string; lastChecks?: { at: string; results: CheckResult[] };
}
const ID = /^[a-z0-9]{8}$/;

/** One folder per lab: bundle/, workspace/ and state.json. The folder may hold labs of a newer plugin version, they stay untouched. */
export class LabStore {
  root: string;
  constructor(root: string) { this.root = root; }
  dir(id: string): string { if (!ID.test(id)) throw new Error("Invalid lab id"); return join(this.root, id); }
  async ids(): Promise<string[]> {
    try { return (await readdir(this.root, { withFileTypes: true })).filter(e => e.isDirectory() && ID.test(e.name)).map(e => e.name); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  }
  async get(id: string): Promise<LabState | null> {
    if (!ID.test(id)) return null;
    try { const state = JSON.parse(await readFile(join(this.dir(id), "state.json"), "utf8")) as LabState; return state?.version === 1 && state.id === id ? state : null; }
    catch { return null; }
  }
  async all(): Promise<LabState[]> {
    const states = await Promise.all((await this.ids()).map(id => this.get(id)));
    return states.filter(s => s !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async put(state: LabState): Promise<void> {
    const file = join(this.dir(state.id), "state.json");
    await mkdir(join(this.dir(state.id), "bundle"), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(state, null, 2));
    await rename(`${file}.tmp`, file);
  }
  /** Used consents outlive their labs: one empty file each, next to the labs. */
  private consent(chatId: string, planQuestionId: string): string { return join(this.root, "used", createHash("sha256").update(JSON.stringify([chatId, planQuestionId])).digest("hex")); }
  async isUsed(chatId: string, planQuestionId: string): Promise<boolean> {
    try { await access(this.consent(chatId, planQuestionId)); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
  }
  async markUsed(chatId: string, planQuestionId: string): Promise<void> {
    await mkdir(join(this.root, "used"), { recursive: true });
    await writeFile(this.consent(chatId, planQuestionId), "");
  }
  async remove(id: string): Promise<void> { await rm(this.dir(id), { recursive: true, force: true }); }
}
