import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  owlComment,
  createOwlCommentary,
} from "../extension/ui/owl-commentary.js";
import { createOwlMessages } from "../extension/ui/owl-messages.js";
import { judgingEvidence } from "../extension/lib/evidence.js";
import { validateVerdict } from "../extension/lib/core.js";
import { read } from "./helpers.js";
const time = Date.parse("2026-12-13T14:00:00Z"),
  at = new Date(time).toISOString();
const live = (reason) => ({
  id: "run",
  status: "running",
  pretest: { status: "ready" },
  trials: [
    {
      id: "trial",
      status: "running",
      phase: "waiting",
      events: [],
      pending: { observer: { decisions: [{ state: "working", reason, at }] } },
    },
  ],
});
test("Owl speech uses concise current model explanations and suppresses technical/provisional verdicts", () => {
  const r = live(
    "The assistant is preparing the report. A longer detail follows.",
  );
  assert.equal(
    owlComment(r, time).text,
    "I’m watching: The assistant is preparing the report.",
  );
  for (const text of [
    "The editor stamp f0:n24 changed.",
    "This test has passed.",
    '{"state":"working"}',
    "Use Bearer SECRET_VALUE",
    "The API is at https://provider.test/",
  ])
    assert.equal(owlComment(live(text), time), null, text);
  assert.equal(owlComment(r, time + 21000), null);
  r.trials[0].pending.observer.decisions = [
    { state: "user_turn", reason: "The reply appears complete.", at },
  ];
  assert.equal(owlComment(r, time), null);
});
test("Starting a warm-up without a model explanation produces no commentary", () => {
  assert.equal(
    owlComment(
      {
        id: "new",
        status: "running",
        trials: [],
        pretest: { status: "running" },
      },
      time,
    ),
    null,
  );
});
test("A commentary rendering failure cannot escape into the evaluation lifecycle", () => {
  const run = live("The report is still being prepared."),
    before = JSON.stringify(run);
  const m = {
    clear() {},
    say() {
      throw new Error("Renderer unavailable");
    },
  };
  assert.doesNotThrow(() =>
    createOwlCommentary(m, { now: () => time }).sync(run),
  );
  assert.equal(JSON.stringify(run), before);
});
test("Result comments follow the validated status and cited criterion, not a conflicting free-form summary", () => {
  const r = live("Waiting");
  const t = r.trials[0];
  t.status = "fail";
  t.phase = "done";
  t.verdict = {
    summary: "All tests passed.",
    criteria: [
      {
        status: "pass",
        reason: "The first condition matched.",
        evidence: ["E1"],
      },
      {
        status: "fail",
        reason: "The reply used TEST_BAD instead of TEST_OK.",
        evidence: ["E2"],
      },
    ],
  };
  r.presentation = { kind: "trial_result", trialId: t.id };
  const text = owlComment(r, time).text;
  assert.ok(text.startsWith("I found a mismatch:"));
  assert.ok(text.includes("TEST_BAD instead of TEST_OK"));
  assert.ok(!text.includes("All tests passed"));
  t.status = "inconclusive";
  t.verdict.criteria = [
    {
      status: "insufficient_evidence",
      reason: "The final reply was not observed.",
      evidence: [],
    },
  ];
  assert.match(owlComment(r, time).text, /couldn’t verify.*not observed/);
  t.status = "pass";
  t.verdict.criteria = [
    {
      status: "pass",
      reason: "A claimed success with no cited reply.",
      evidence: [],
    },
  ];
  assert.equal(owlComment(r, time), null);
});
test("Speech extraction leaves the evaluator verdict and evidence byte-for-byte unchanged", () => {
  const events = [
      {
        id: "E1",
        kind: "action",
        executed: true,
        action: { type: "send_message", text: "Return TEST_OK" },
      },
      {
        id: "E2",
        kind: "observation",
        stage: "turn",
        observation: { assistant: ["TEST_BAD"], workspace: "TEST_BAD" },
      },
    ],
    rubric = [{ id: "C1", description: "Return TEST_OK" }],
    raw = {
      criteria: [
        {
          id: "C1",
          status: "fail",
          reason: "The response was TEST_BAD instead of TEST_OK.",
          evidence: ["E2"],
        },
      ],
    };
  const evidence = judgingEvidence(events),
    verdict = validateVerdict(raw, rubric, evidence),
    r = live("Watching");
  r.trials[0] = {
    ...r.trials[0],
    phase: "done",
    status: verdict.status,
    events,
    verdict,
  };
  r.presentation = { kind: "trial_result", trialId: "trial" };
  const before = JSON.stringify(r);
  const freeze = (o) => {
    Object.freeze(o);
    for (const v of Object.values(o))
      if (v && typeof v === "object" && !Object.isFrozen(v)) freeze(v);
  };
  freeze(r);
  assert.ok(owlComment(r, time).text.includes("TEST_BAD"));
  assert.equal(JSON.stringify(r), before);
  assert.deepEqual(judgingEvidence(events), evidence);
  assert.deepEqual(validateVerdict(raw, rubric, evidence), verdict);
});
test("Commentary deduplicates, expires in place and leaves Undo/errors in control", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const w = new JSDOM(read("index.html")).window,
    root = w.document.querySelector("#owl-nest"),
    messages = createOwlMessages(root);
  let clock = time;
  const speech = createOwlCommentary(messages, { now: () => clock }),
    r = live("The report is still being prepared.");
  try {
    speech.sync(r);
    assert.equal(messages.channel, "commentary");
    assert.match(messages.message, /report/);
    t.mock.timers.tick(4500);
    assert.equal(root.querySelector("#owl-message").hidden, true);
    speech.sync(r);
    assert.equal(root.querySelector("#owl-message").hidden, true);
    messages.say("Deleted tests. Undo?", {
      channel: "info",
      duration: 12000,
      onAction() {},
      actionLabel: "Undo",
    });
    clock += 7000;
    r.trials[0].pending.observer.decisions.push({
      state: "working",
      reason: "A second update has arrived.",
      at: new Date(clock).toISOString(),
    });
    speech.sync(r);
    assert.equal(messages.message, "Deleted tests. Undo?");
    messages.clear();
    speech.sync(r);
    assert.equal(
      root.querySelector("#owl-message").hidden,
      true,
      "A dropped old comment does not reappear after the notice",
    );
    r.status = "stopped";
    speech.sync(r);
    assert.equal(root.querySelector("#owl-message").hidden, true);
  } finally {
    messages.destroy();
    w.close();
  }
});
test("Warm-up commentary belongs only to the current phase and recovery reasons are intentions", () => {
  const r = {
    id: "run",
    status: "running",
    trials: [],
    pretest: {
      status: "running",
      phase: "cleanup",
      comment: {
        source: "observer",
        phase: "reply",
        state: "working",
        text: "The reply is still arriving.",
        at,
      },
    },
  };
  assert.equal(owlComment(r, time), null);
  r.pretest.comment.phase = "cleanup";
  assert.match(owlComment(r, time).text, /Quick chat check/);
  const t = live("old");
  t.trials[0].phase = "sending";
  t.trials[0].recoveries = [
    {
      at,
      detail: {
        action: {
          type: "rewrite",
          reason: "Browser input can register this draft.",
        },
      },
    },
  ];
  assert.match(owlComment(t, time).text, /I’m adjusting the chat/);
  assert.equal(t.trials[0].status, "running");
});

test("Model comments follow the page owl and fall back to the nest when the owl stays there", () => {
  const spoken = [],
    sidebar = [],
    cleared = [];
  let onPage = true;
  const messages = {
    clear: (c) => cleared.push(c),
    say: (t) => sidebar.push(t),
  };
  const owl = {
    clearSpeech() {},
    say(text, options) {
      if (!onPage) return false;
      spoken.push({ text, options });
      return true;
    },
  };
  const speech = createOwlCommentary(messages, { now: () => time, owl });
  const run = live("The report is still being prepared.");
  speech.sync(run);
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].options.duration, 4500);
  assert.equal(sidebar.length, 0);
  speech.sync(run);
  assert.equal(spoken.length, 1);
  onPage = false;
  speech.sync({ ...run, id: "next" });
  assert.equal(sidebar.length, 1);
});
