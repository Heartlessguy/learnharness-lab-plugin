import assert from "node:assert/strict";
import { test } from "node:test";
import { TEACHER } from "../src/agent/prompts.ts";
import { MESSAGES } from "../src/ui/i18n.ts";

test("the tutor knows the lab buttons by the names the learner sees, in every language", () => {
  for (const [language, messages] of Object.entries(MESSAGES))
    for (const key of ["action.check", "action.start", "action.stop", "action.reset"] as const)
      assert.ok(TEACHER.includes(`${key.slice(7)} = "${messages[key]}"`), `${language}: ${messages[key]}`);
});
