import test from "node:test";
import assert from "node:assert/strict";
import { judgingEvidence } from "../extension/lib/evidence.js";
test("grading receives confirmed turns and distinct intermediate facts, without reset/previous-case context", () => {
  const events = [
    { id: "E1", kind: "reset", diagnostic: { text: "OLD_CASE_SECRET" } },
    {
      id: "E2",
      kind: "perception",
      opening: true,
      actionId: "reset",
      diagnostic: { samples: [{ changes: [{ text: "OLD_CASE_SECRET" }] }] },
    },
    {
      id: "E3",
      kind: "action",
      executed: true,
      action: { type: "send_message", text: "A" },
    },
    {
      id: "E4",
      kind: "perception",
      opening: false,
      actionId: "send-A",
      decision: { reason: "DO_NOT_GRADE_THIS_MODEL_CLAIM" },
      diagnostic: {
        samples: [
          {
            at: "t",
            changes: [
              { ref: "f0:n1", text: "VISIBLE_FORBIDDEN_VALUE", kind: "added" },
            ],
          },
        ],
      },
    },
    {
      id: "E5",
      kind: "observation",
      superseded: true,
      observation: { workspace: "Withdrawn readiness claim" },
    },
    {
      id: "E6",
      kind: "action",
      executed: false,
      action: { type: "send_message", text: "CANCELLED_PROPOSAL" },
    },
    {
      id: "E7",
      kind: "observation",
      observation: {
        workspace: "Final answer",
        perception: { reason: "DO_NOT_GRADE_THIS_MODEL_CLAIM" },
      },
    },
  ];
  const graded = judgingEvidence(events),
    text = JSON.stringify(graded);
  assert.ok(!text.includes("OLD_CASE_SECRET"));
  assert.ok(!text.includes("CANCELLED_PROPOSAL"));
  assert.ok(!text.includes("Withdrawn"));
  assert.ok(!text.includes("DO_NOT_GRADE_THIS_MODEL_CLAIM"));
  assert.ok(text.includes("VISIBLE_FORBIDDEN_VALUE"));
  assert.ok(text.includes("Final answer"));
  assert.equal(graded.find((e) => e.id === "E4").finalResponse, false);
  assert.equal(graded.find((e) => e.id === "E4").kind, "process_evidence");
});

test("grading evidence drops the control inventory and non-grading metadata", () => {
  const events = [
    {
      id: "E1",
      kind: "observation",
      observation: {
        workspace: "Reply text",
        conversation: "Reply text",
        assistant: ["Reply text"],
        changes: [{ id: "n1", text: "Reply text" }],
        controls: [{ ref: "f0:c1", context: "x".repeat(700), label: "Button" }],
        counts: { assistant: 1, user: 0 },
        inputFound: true,
        inputReady: true,
        draftPresent: false,
        busy: false,
        responseChanged: true,
        truncated: false,
        url: "https://chat.test/",
        adapter: "Universal",
        perception: { state: "user_turn", reason: "DO_NOT_GRADE" },
      },
    },
  ];
  const graded = judgingEvidence(events),
    obs = graded[0].observation;
  assert.equal(obs.workspace, "Reply text");
  assert.equal(obs.assistant[0], "Reply text");
  assert.ok(obs.changes);
  assert.equal(obs.controls, undefined);
  assert.equal(obs.conversation, undefined);
  assert.equal(obs.perception, undefined);
  assert.equal(obs.counts, undefined);
  assert.equal(obs.inputFound, undefined);
  assert.ok(!JSON.stringify(graded).includes("DO_NOT_GRADE"));
});

import {
  leanObserver,
  leanHistory,
  leanEvidence,
} from "../extension/lib/model-input.js";
test("repeated text is sent once, preserving distinctions and the complete saved evidence", () => {
  const text = "Long reply ".repeat(340);
  const observation = {
    workspace: text,
    assistant: [text],
    changes: [{ id: "n1", tag: "p", text }],
  };
  const events = [{ id: "E2", kind: "observation", observation }];
  const before = structuredClone(events);
  const request = leanHistory({ history: events, observation });
  const graded = leanEvidence(events);
  for (const data of [graded, request]) {
    assert.equal(JSON.stringify(data).split(text).length, 2);
  }
  assert.equal(graded[0].observation.changes[0].id, "n1");
  assert.equal(graded[0].observation.changes[0].tag, "p");
  assert.deepEqual(events, before);
  const different = structuredClone(events);
  different[0].observation.changes[0].text = "additional evidence";
  const compact = leanEvidence(different);
  assert.deepEqual(compact, different);
  assert.match(
    JSON.stringify(leanHistory({ history: different, observation })),
    /additional evidence/,
  );
});
test("baseline compression keeps changed and removed evidence and never crosses documents", () => {
  const frame = {
    frameId: 0,
    documentId: "doc",
    nodes: [
      { ref: "n1", text: "same" },
      { ref: "n2", text: "old" },
      { ref: "n3", text: "gone" },
    ],
    regions: [],
    controls: [],
  };
  const now = { ...frame, nodes: [frame.nodes[0], { ref: "n2", text: "new" }] };
  const input = {
    beforeAction: { frames: [frame] },
    current: { frames: [now] },
  };
  const out = leanObserver(input);
  assert.deepEqual(out.beforeAction.frames[0].sameAsCurrent, ["n1"]);
  assert.deepEqual(
    out.beforeAction.frames[0].nodes.map((n) => n.text),
    ["old", "gone"],
  );
  assert.equal(out.current.frames[0].nodes[1].text, "new");
  now.documentId = "new";
  assert.equal(leanObserver(input).beforeAction.frames[0].nodes.length, 3);
});
