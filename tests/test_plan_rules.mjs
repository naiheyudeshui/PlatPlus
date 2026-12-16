// The web copy of the plan rules against the shared cases (ADR 0010).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkPlan, checkDeadline } from "../platform/web/study/studyPlanRules.mjs";

const { cases } = JSON.parse(readFileSync(new URL("./fixtures/plan-rules.json", import.meta.url), "utf8"));

test("web plan rules decide every shared case like the server", () => {
  for (const item of cases) {
    const decide = () => checkPlan(item);
    if (item.ok) assert.doesNotThrow(decide, item.why);
    else assert.throws(decide, /晚于|1–10080/, item.why);
  }
});

test("a write that leaves the plan alone is not judged again", () => {
  const stale = { start_at: "2026-11-27", due_at: "2026-11-26", duration_min: 20000 };
  assert.doesNotThrow(() => checkPlan(stale, ["title"]));
  assert.throws(() => checkPlan(stale, ["due_at"]), /1–10080/);
  assert.throws(() => checkDeadline("2026-02-30", null), /无效/);
});
