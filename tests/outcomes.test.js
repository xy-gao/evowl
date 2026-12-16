import test from "node:test";
import assert from "node:assert/strict";
import {
  plannedTrials,
  completeTrial,
  finishRun,
  closeInterruptedRun,
  outcomeReason,
  trialScope,
  blocksRemaining,
} from "../extension/lib/outcomes.js";
const cases = [
  { id: "a", name: "A" },
  { id: "b", name: "B" },
];
const plan = () => ({
  cases,
  config: { trials: 2 },
  mode: "live",
  status: "running",
  trials: plannedTrials(cases, 2, "live"),
  progress: { done: 0, total: 4 },
});
test("every planned trial gets a final outcome and finished run has no continuation state", () => {
  const r = plan();
  r.trials[0].status = "pass";
  r.trials[0].phase = "done";
  r.trials[0].finishedAt = "earlier";
  r.trials[1].execution = "attempted";
  r.trials[1].pending = { secret: "live continuation" };
  finishRun(r, { reason: outcomeReason({ code: "API_ERROR" }) });
  assert.deepEqual(
    r.trials.map((t) => t.status),
    ["pass", "inconclusive", "inconclusive", "inconclusive"],
  );
  assert.equal(r.trials[0].finishedAt, "earlier");
  assert.equal(r.trials[1].pending, undefined);
  assert.equal(r.progress.done, 4);
  assert.ok(r.finishedAt);
  assert.match(r.trials[2].stopReason, /Not run/);
  assert.equal(r.status, "completed");
});
test("legacy interrupted runs become historical final results without replaying completed work", () => {
  const r = plan();
  r.status = "paused";
  r.trials = r.trials.slice(0, 2);
  r.trials[0].status = "pass";
  r.trials[0].phase = "done";
  r.trials[0].finishedAt = "old";
  r.trials[1].status = "paused";
  r.trials[1].startedAt = "started";
  r.needsReview = true;
  const done = closeInterruptedRun(r);
  assert.equal(done.trials.length, 4);
  assert.deepEqual(
    done.trials.map((t) => t.status),
    ["pass", "inconclusive", "inconclusive", "inconclusive"],
  );
  assert.equal(done.needsReview, undefined);
  assert.equal(done.status, "completed");
  assert.equal(r.status, "paused");
});
test("incomplete judgment has a readable inconclusive reason without becoming a target failure", () => {
  const t = plan().trials[0];
  t.status = "inconclusive";
  t.verdict = {
    summary: "The displayed amount could not be verified.",
    criteria: [],
  };
  completeTrial(t);
  assert.equal(t.status, "inconclusive");
  assert.match(t.stopReason, /could not be verified/);
  assert.equal(t.outcome.category, "judging");
  assert.equal(t.phase, "done");
});
test("trial-specific uncertainty can continue while shared blockers and uncertain actions end remaining work", () => {
  for (const code of [
    "OBSERVATION_UNCERTAIN",
    "JUDGE_FORMAT",
    "MODEL_FORMAT",
    "ACTION_LIMIT",
    "TRIAL_TIMEOUT",
  ])
    assert.equal(blocksRemaining({ code }, { phase: "planning" }), false, code);
  for (const code of [
    "API_ERROR",
    "PAGE_CHANGED",
    "PAGE",
    "OBSERVATION_BLOCKED",
    "ACTION_UNCERTAIN",
    "BROWSER_TIMEOUT",
  ])
    assert.equal(blocksRemaining({ code }, { phase: "planning" }), true, code);
  assert.equal(
    blocksRemaining({ code: "TRIAL_TIMEOUT" }, { phase: "acting" }),
    true,
  );
});
test("a whole-trial deadline ends a never-resolving task and stops pending model requests", async () => {
  const scope = trialScope(null, 0.025);
  try {
    await assert.rejects(
      scope.run(() => new Promise(() => {})),
      { code: "TRIAL_TIMEOUT" },
    );
    assert.equal(scope.signal.aborted, true);
  } finally {
    scope.close();
  }
});
test("a single stuck browser operation is bounded independently of the trial limit", async () => {
  const scope = trialScope(null, 2);
  try {
    await assert.rejects(
      scope.run(() => new Promise(() => {}), 20),
      { code: "BROWSER_TIMEOUT" },
    );
  } finally {
    scope.close();
  }
});
test("Stop cancels in-flight work and disposes the scope without starting another operation", async () => {
  const controller = new AbortController(),
    scope = trialScope(controller.signal, 1);
  let issued = 0;
  try {
    const task = scope.run(() => new Promise(() => {}));
    controller.abort("stop");
    await assert.rejects(task, { code: "STOPPED" });
    await assert.rejects(
      scope.run(() => issued++),
      { code: "STOPPED" },
    );
    assert.equal(issued, 0);
  } finally {
    scope.close();
  }
});

test("deadline still wins when a busy event loop delays its timer callback", async () => {
  const scope = trialScope(null, 0.01);
  try {
    await assert.rejects(
      scope.run(() => {
        const until = Date.now() + 25;
        while (Date.now() < until) {}
        return "late result";
      }),
      { code: "TRIAL_TIMEOUT" },
    );
  } finally {
    scope.close();
  }
});

test("orphan cleanup covers old workspaces, protects active owners and re-reads records under the lock", async () => {
  const { indexedDB } = await import("fake-indexeddb");
  globalThis.indexedDB = indexedDB;
  const { saveRun, loadRuns } = await import("../extension/lib/store.js");
  const { finalizeOrphanedRuns } =
    await import("../extension/lib/lifecycle.js");
  const a = {
      ...plan(),
      id: "orphan",
      targetTabId: 1,
      workspaceId: "old-workspace",
      createdAt: "2026-12-09",
    },
    b = { ...plan(), id: "active", targetTabId: 2, createdAt: "2026-12-09" },
    c = {
      ...plan(),
      id: "just-finished",
      targetTabId: 3,
      createdAt: "2026-12-09",
    };
  await saveRun(a);
  await saveRun(b);
  await saveRun(c);
  const closed = await finalizeOrphanedRuns({
    request: async (name, options, fn) => {
      assert.equal(options.ifAvailable, true);
      if (name.endsWith(":2")) return fn(null);
      if (name.endsWith(":3")) {
        c.trials.forEach((t) => {
          t.status = "pass";
          t.phase = "done";
          t.finishedAt = "finished";
        });
        finishRun(c);
        await saveRun(c);
      }
      return fn({ name });
    },
  });
  assert.deepEqual(closed, ["orphan"]);
  const runs = await loadRuns();
  assert.equal(runs.find((r) => r.id === "active").status, "running");
  assert.ok(
    runs
      .find((r) => r.id === "orphan")
      .trials.every((t) => t.status === "inconclusive"),
  );
  assert.ok(
    runs
      .find((r) => r.id === "just-finished")
      .trials.every((t) => t.status === "pass"),
  );
});
