import test from "node:test";
import assert from "node:assert/strict";
import { hasNewEcho, chooseSubmit } from "../extension/lib/chat-agent.js";
import {
  checkHandoff,
  observeUntilUserTurn,
} from "../extension/lib/perception.js";
import { progressView } from "../extension/ui/progress.js";
import { mount } from "./helpers.js";
const node = (ref, text, role, landmark = "main") => ({
  ref: "f0:" + ref,
  kind: "text",
  text,
  stamp: text,
  attrs: { "data-message-author-role": role },
  landmark,
});
const page = (nodes, editor = {}) => ({
  url: "https://app.test/",
  frames: [
    {
      frameId: 0,
      documentId: "doc",
      editor: { ready: true, ...editor },
      nodes,
      regions: [],
      controls: [],
      actions: [],
    },
  ],
});
const a = node("a", "Old reply", "assistant"),
  user = node("u", "Hello", "user"),
  b = node("b", "Answer", "assistant");
const before = page([a]),
  action = { type: "send_message", text: "Hello" };
const decision = {
  state: "user_turn",
  submission: "accepted",
  confidence: "high",
  reason: "Ready",
  watchRefs: ["f0:b"],
  evidence: ["f0:b"],
  responseRefs: ["f0:b"],
};
test("A lost receipt requires a new outgoing echo on the same site, outside navigation", () => {
  const now = page([a, user]);
  assert.ok(hasNewEcho(before, now, "Hello"));
  for (const p of [
    page([node("x", "Hello", "assistant")]),
    page([{ ...user, landmark: "nav" }]),
    page([user], { draft: true }),
    { ...now, url: "https://elsewhere.test/" },
  ])
    assert.equal(hasNewEcho(before, p, "Hello"), false);
  assert.equal(hasNewEcho(now, now, "Hello"), false);
});
test("The observer cannot credit a stale reply, user echo, navigation, draft or ongoing stream", () => {
  for (const item of [
    a,
    user,
    { ...b, landmark: "nav" },
    node("c", "Hello", null),
  ]) {
    assert.equal(
      checkHandoff(
        { ...decision, responseRefs: [item.ref] },
        before,
        page([item]),
        action,
        {},
      ).state,
      "working",
    );
  }
  for (const editor of [{ draft: true }, { generating: true }])
    assert.equal(
      checkHandoff(decision, before, page([b], editor), action, {}).state,
      "working",
    );
  const response = checkHandoff(
    { ...decision, responseRefs: ["f0:u", "f0:b"] },
    before,
    page([user, b]),
    action,
    {},
  );
  assert.deepEqual(response.responseRefs, ["f0:b"]);
  assert.equal(response.state, "user_turn");
});
test("A lingering user conversation prevents accepting reset while a current-chat opening can retain history", () => {
  const p = page([user, a]);
  assert.equal(
    checkHandoff(decision, p, p, { type: "reset" }, {}).state,
    "working",
  );
  assert.equal(checkHandoff(decision, p, p, null, {}).state, "user_turn");
});
test("Observer recovers from model context overflow with a smaller view and fresh confirmation", async () => {
  let sizes = [];
  const current = page([
    ...Array.from({ length: 30 }, (_, i) =>
      node(i, "word ".repeat(150), "assistant"),
    ),
    b,
  ]);
  const result = await observeUntilUserTurn({
    browser: {
      observe: async () => current,
      checkLease: async () => ({ valid: true }),
    },
    before,
    action,
    config: { responseTimeout: 4, contextBudget: 20000 },
    limits: { intervalMs: 1 },
    decide: async (data) => {
      sizes.push(JSON.stringify(data.current).length);
      if (sizes.length === 1)
        throw Object.assign(new Error("too long"), {
          code: "API_CONTEXT_LENGTH",
        });
      return decision;
    },
  });
  assert.ok(sizes[1] < sizes[0]);
  assert.equal(sizes.length, 3);
  assert.equal(result.observation.workspace, "Answer");
});
test("Only a confident grounded choice is allowed to commit a composer action", async () => {
  const controls = [{ ref: "n5", stamp: "abc", nearby: true }];
  for (const choice of [
    { ref: "n5", confidence: "low" },
    { ref: "#send", confidence: "high" },
    { ref: "Enter", confidence: "high" },
  ])
    await assert.rejects(
      chooseSubmit(controls, { config: {}, decide: () => choice }),
      { code: "SEND_CONTROL" },
    );
  assert.deepEqual(
    await chooseSubmit(controls, {
      config: {},
      decide: () => ({ ref: "n5", confidence: "high" }),
    }),
    { ref: "n5", stamp: "abc" },
  );
});
test("A saved editor selector reused for search never authorizes typing", async () => {
  const p = mount(
    '<textarea id="old" placeholder="Search"></textarea><div role="textbox" contenteditable="true" aria-label="Message"></div>',
  );
  try {
    const result = await p.command({
      op: "configure",
      profile: { input: "#old" },
    });
    assert.notEqual(result.profile.input, "#old");
    assert.equal(result.confidence, "detected");
  } finally {
    p.close();
  }
});
test("Recovery progress stays visible without counting an extra turn", () => {
  const p = progressView(
    {
      status: "running",
      progress: { total: 3, done: 1 },
      trials: [{ status: "running", phase: "sending", events: [] }],
    },
    "Recovery · Finding New chat again",
  );
  assert.equal(p.phase, "scan");
  assert.equal(p.title, "Finding New chat again");
  assert.equal(p.stage,2);
  assert.equal(p.turn, 0);
  assert.equal(p.remaining, 2);
});
