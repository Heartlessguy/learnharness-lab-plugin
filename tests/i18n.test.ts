import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { MESSAGES, setLanguage, t } from "../src/ui/i18n.ts";

const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
test("Russian and English have the same messages with the same parameters", () => {
  assert.deepEqual(Object.keys(MESSAGES.ru).sort(), Object.keys(MESSAGES.en).sort());
  for (const key of Object.keys(MESSAGES.en) as (keyof typeof MESSAGES.en)[]) { assert.ok(MESSAGES.ru[key].trim() && MESSAGES.en[key].trim(), key); assert.deepEqual(params(MESSAGES.ru[key]), params(MESSAGES.en[key]), key); }
});
test("language: chosen or from the system", () => {
  setLanguage("ru", "en-US"); assert.equal(t("status.running"), "работает"); setLanguage("en", "ru-RU"); assert.equal(t("status.running"), "running");
  setLanguage("auto", "ru-RU"); assert.equal(t("status.running"), "работает"); setLanguage("auto", "de-DE"); assert.equal(t("status.running"), "running");
});
test("parameters are filled in", () => { setLanguage("en", ""); assert.match(t("error.port", { port: 5000 }), /5000/); });
test("no visible text outside i18n.ts", () => {
  for (const f of readdirSync(new URL("../src/ui/", import.meta.url))) if (f.endsWith(".ts") && f !== "i18n.ts") assert.doesNotMatch(readFileSync(new URL(`../src/ui/${f}`, import.meta.url), "utf8").replace(/\/\/.*$/gm, ""), /[а-яё]/i, f);
});
