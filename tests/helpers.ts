import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLab, type Lab } from "../src/lab/types.ts";

export const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
export const spikeLab = (name: string) => fileURLToPath(new URL(`../spike/labs/${name}`, import.meta.url));
export const readJson = (path: string): any => JSON.parse(readFileSync(path, "utf8"));

export function labOf(dir: string): Lab {
  const parsed = parseLab(readJson(join(dir, "lab.json")));
  if ("errors" in parsed) throw new Error(parsed.errors.join("\n"));
  return parsed.lab;
}

/** A temporary folder with a space and Cyrillic letters in its name, like many real data folders. */
export function tempDir(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "lh тест "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function labDir(t: { after(fn: () => void): void }, name: string): string {
  const dir = tempDir(t);
  mkdirSync(join(dir, "bundle"));
  cpSync(fixture(name), join(dir, "bundle"), { recursive: true });
  return dir;
}
