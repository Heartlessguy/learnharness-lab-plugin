import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSettings } from "../src/settings.ts";
import { tempDir } from "./helpers.ts";

test("defaults, saving and reading back", t => {
  const dir = tempDir(t), s = createSettings(dir);
  assert.deepEqual(s.get(), { memoryLimitMiB: 4096, language: "auto" });
  const next = { memoryLimitMiB: 8192, language: "ru", builderModel: { provider: "p", id: "m" } } as const;
  s.save(next); assert.deepEqual(s.get(), next); assert.deepEqual(createSettings(dir).get(), next);
});
test("wrong values are refused and nothing changes", t => {
  const dir = tempDir(t), s = createSettings(dir); s.save({ memoryLimitMiB: 2048, language: "en" }); const before = readFileSync(join(dir, "settings.json"), "utf8");
  for (const bad of [null, {}, { memoryLimitMiB: 100, language: "ru" }, { memoryLimitMiB: 4096, language: "de" }, { memoryLimitMiB: 4096, language: "ru", x: 1 }, { memoryLimitMiB: 4096, language: "ru", builderModel: { id: "m" } }]) assert.throws(() => s.save(bad), /settings/i);
  assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), before);
});
test("a damaged file gives defaults", t => { const dir = tempDir(t); writeFileSync(join(dir, "settings.json"), "{"); assert.equal(createSettings(dir).get().memoryLimitMiB, 4096); });
