import test from "node:test";
import assert from "node:assert/strict";
import { progressView } from "../extension/ui/progress.js";
import { invalidatesWarmup } from "../extension/lib/warmup-memory.js";
const run = (phase) => ({
  status: "running",
  createdAt: "2026-12-11T00:00:00Z",
  cursor: 2,
  config: { trials: 2 },
  cases: [{}, {}],
  progress: { done: 2, total: 4 },
  pretest: { status: "ready" },
  trials: [
    { status: "pass" },
    { status: "fail" },
    {
      status: "running",
      phase,
      name: "Remember a name",
      index: 1,
      startedAt: "2026-12-11T00:00:00Z",
      events: [
        { kind: "action", executed: true, action: { type: "send_message" } },
        { kind: "action", executed: false, action: { type: "send_message" } },
      ],
    },
  ],
});
test("progress uses completed trials and actual sent turns, with no invented percentage for model work", () => {
  const now = Date.parse("2026-12-11T00:00:30Z");
  for (const [phase, stage] of [
    ["resetting", 0],
    ["planning", 1],
    ["acting", 2],
    ["waiting", 2],
    ["judging", 3],
  ]) {
    const p = progressView(run(phase), "", now);
    assert.equal(p.stage, stage);
    assert.equal(p.percent, 50);
    assert.equal(p.turn, 1);
    assert.equal(p.context, "Test 2 of 2 · trial 1 of 2");
    assert.equal(p.elapsed, "0:30");
    assert.equal(p.completed, "2 of 4 completed");
  }
});
test("internal observer text does not become the visible progress description", () => {
  const p = progressView(
    run("waiting"),
    "SAMPLE INTERNAL observer stamp n2984",
    Date.parse("2026-12-11T00:00:30Z"),
  );
  assert.ok(!JSON.stringify(p).includes("INTERNAL"));
  assert.match(p.detail, /Still watching/);
});
test("stops and verdict/model failures preserve trust; page and reply failures withdraw it", () => {
  for (const code of [
    "STOPPED",
    "PANEL_CLOSED",
    "ACTION_LIMIT",
    "JUDGE_FORMAT",
    "API_TIMEOUT",
    "INSUFFICIENT_EVIDENCE",
  ])
    assert.equal(invalidatesWarmup(code), false, code);
  for (const code of [
    "PAGE_CHANGED",
    "PAGE_DRIVER",
    "OBSERVATION_IDLE",
    "BROWSER_TIMEOUT",
    "ACTION_UNCERTAIN",
    "RESET",
  ])
    assert.equal(invalidatesWarmup(code), true, code);
});
