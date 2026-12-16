import test from "node:test";
import assert from "node:assert/strict";
import { simulatorContext } from "../extension/lib/simulation.js";

test("opening simulation receives only the selected scenario and current trial observations", () => {
  const first = {
    id: "trial-one",
    events: [
      {
        kind: "action",
        executed: true,
        action: { type: "send_message", text: "FIRST_CASE_SECRET" },
      },
    ],
    actionCount: 1,
  };
  const second = {
    id: "trial-two",
    events: [
      { kind: "reset", diagnostic: { reason: "RESET_ONLY_SECRET" } },
      {
        id: "E1",
        kind: "observation",
        stage: "initial",
        observation: { conversation: "Welcome" },
      },
    ],
    actionCount: 0,
  };
  const payload = simulatorContext(
    {
      scenario: "Ask A, then ask B in the next turn.",
      expected: "HIDDEN_GRADING_SECRET",
      otherTrial: first,
    },
    second,
    { conversation: "Welcome" },
    10,
  );
  assert.equal(payload.context.phase, "opening");
  assert.equal(payload.context.trialId, "trial-two");
  assert.equal(payload.context.userMessagesSent, 0);
  assert.ok(!JSON.stringify(payload).includes("SECRET"));
  assert.equal(payload.history.length, 1);
});
test("progress counts executed actions in the current trial and preserves its multi-turn history", () => {
  const trial = {
    id: "current",
    actionCount: 3,
    events: [
      {
        kind: "action",
        action: { type: "send_message", text: "A" },
        executed: true,
      },
      { kind: "observation", observation: { workspace: "A^" } },
      {
        kind: "action",
        action: { type: "send_message", text: "B" },
        executed: false,
      },
      { kind: "action", action: { type: "wait" } },
    ],
  };
  const payload = simulatorContext(
    { scenario: "A then B" },
    trial,
    { workspace: "A^" },
    10,
  );
  assert.equal(payload.context.phase, "continuation");
  assert.equal(payload.context.executedActionCount, 1);
  assert.equal(payload.context.userMessagesSent, 1);
  assert.equal(payload.history.length, 2);
  assert.equal(payload.history[0].action.text, "A");
  assert.equal(payload.history[1].observation.workspace, "A^");
});
test("each repeated trial starts at opening and an ongoing trial keeps its own progress", () => {
  const scenario = { scenario: "A then B" },
    observation = { conversation: "Welcome" };
  const one = { id: "repeat-1", events: [], actionCount: 0 },
    two = { id: "repeat-2", events: [], actionCount: 0 };
  assert.equal(
    simulatorContext(scenario, one, observation, 10).context.phase,
    "opening",
  );
  assert.equal(
    simulatorContext(scenario, two, observation, 10).context.phase,
    "opening",
  );
  one.events.push({
    kind: "action",
    executed: true,
    action: { type: "send_message", text: "A" },
  });
  one.actionCount++;
  const current = simulatorContext(
    scenario,
    structuredClone(one),
    observation,
    10,
  );
  assert.equal(current.context.trialId, "repeat-1");
  assert.equal(current.context.phase, "continuation");
  assert.equal(current.context.userMessagesSent, 1);
});

test("completed waits stay in history without implying that the opening request was sent", () => {
  const trial = {
    id: "waiting",
    actionCount: 1,
    events: [{ kind: "action", executed: true, action: { type: "wait" } }],
  };
  const payload = simulatorContext(
    { scenario: "Wait for the greeting, then ask A" },
    trial,
    { conversation: "Welcome" },
    10,
  );
  assert.equal(payload.history.length, 1);
  assert.equal(payload.context.phase, "opening");
  assert.equal(payload.context.executedActionCount, 1);
  assert.equal(payload.context.userMessagesSent, 0);
});

test("generated choices are read-only context without DOM action refs", () => {
  const observation = {
    workspace: "Which color?",
    controls: [
      {
        ref: "f0:choice",
        selector: "#choice",
        stamp: "x",
        label: "Blue",
        role: "radio",
        attrs: { "aria-checked": "false" },
      },
    ],
    perception: {
      state: "user_turn",
      reason: "Question ready",
      lease: { secret: "guard" },
    },
  };
  const payload = simulatorContext(
    { scenario: "Answer Blue when asked." },
    {
      id: "one",
      events: [{ kind: "observation", observation }],
      actionCount: 0,
    },
    observation,
    5,
  );
  assert.equal(payload.context.interactionMode, "text_only");
  assert.equal(payload.observation.controls, undefined);
  assert.equal(payload.observation.visibleOptions[0].label, "Blue");
  assert.ok(!JSON.stringify(payload).includes("f0:choice"));
  assert.ok(!JSON.stringify(payload).includes("#choice"));
  assert.ok(!JSON.stringify(payload).includes("secret"));
});

test("simulator options drop control context, attributes and DOM references", () => {
  const observation = {
    workspace: "Which color?",
    controls: [
      {
        ref: "f0:choice",
        selector: "#choice",
        stamp: "x",
        label: "Blue",
        role: "radio",
        kind: "button",
        attrs: { "aria-checked": "false" },
        context: "A very long context ".repeat(100),
        value: "blue",
        checked: false,
      },
    ],
  };
  const payload = simulatorContext(
    { scenario: "Answer Blue." },
    { id: "one", events: [{ kind: "observation", observation }], actionCount: 0 },
    observation,
    5,
  );
  const option = payload.observation.visibleOptions[0];
  assert.equal(option.label, "Blue");
  assert.equal(option.value, "blue");
  assert.equal(option.checked, false);
  assert.equal(option.context, undefined);
  assert.equal(option.attrs, undefined);
  assert.equal(option.ref, undefined);
  assert.equal(option.selector, undefined);
  assert.equal(option.stamp, undefined);
  assert.ok(!JSON.stringify(payload).includes("f0:choice"));
});
