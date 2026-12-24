import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

const Schema = Type.Object({
  memoryLimitMiB: Type.Integer({ minimum: 512, maximum: 65536 }),
  builderModel: Type.Optional(Type.Object({ provider: Type.String({ minLength: 1 }), id: Type.String({ minLength: 1 }) }, { additionalProperties: false })),
  language: Type.Union([Type.Literal("auto"), Type.Literal("ru"), Type.Literal("en")]),
}, { additionalProperties: false });
export type Settings = Static<typeof Schema>;
export interface SettingsStore { get(): Settings; save(input: unknown): Settings }

export function createSettings(directory: string): SettingsStore {
  const file = join(directory, "settings.json");
  let current: Settings = { memoryLimitMiB: 4096, language: "auto" };
  try { const saved: unknown = JSON.parse(readFileSync(file, "utf8")); if (Check(Schema, saved)) current = saved; } catch { /* first start or a damaged file */ }
  return {
    get: () => current,
    save(input) {
      if (!Check(Schema, input)) throw new Error("Invalid settings");
      mkdirSync(directory, { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(input, null, 2));
      renameSync(`${file}.tmp`, file);
      return current = input;
    },
  };
}
