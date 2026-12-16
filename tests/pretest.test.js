import test from "node:test";
import assert from "node:assert/strict";
import {
  runPretest,
  TEXT_PROBE,
  WARMUP_QUESTIONS,
  pickWarmupQuestion,
} from "../extension/lib/pretest.js";
import {
  warmupKey,
  rememberedWarmup,
  forgetWarmup,
} from "../extension/lib/warmup-memory.js";
import { observeUntilUserTurn } from "../extension/lib/perception.js";
import { qualifyFrame, entries } from "../extension/lib/page-state.js";
import { mount } from "./helpers.js";

function fixture() {
  const p = mount(
    '<nav><button id="new" aria-label="New chat">New chat</button></nav><main><section id="log"></section><form><div contenteditable="true" id="editor" aria-label="Message"></div><button aria-label="Send message" type="submit">Send</button></form></main>',
  );
  const doc = p.dom.window.document;
  let sends = 0,
    resets = 0,
    choices = 0;
  doc.querySelector("#new").onclick = () => {
    resets++;
    doc.querySelector("#log").replaceChildren();
    doc.querySelector("#editor").replaceChildren();
  };
  doc.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    sends++;
    doc.querySelector("#editor").replaceChildren();
    doc.querySelector("#log").innerHTML =
      "<p>This target only accepts support questions.</p>";
  };
  const browser = {
    async command(op, extra = {}) {
      const action = extra.action?.ref
        ? { ...extra.action, ref: extra.action.ref.replace(/^f0:/, "") }
        : extra.action;
      return p.command({
        op,
        ...extra,
        action,
        profile: {
          input: "#editor",
          send: 'button[type="submit"]',
          newChat: "#new",
        },
        guard: extra.lease?.frames[0],
      });
    },
    async observe() {
      const frame = qualifyFrame(await p.command({ op: "observe" }), 0);
      return {
        url: frame.url,
        at: frame.at,
        frames: [frame],
        controls: frame.actions,
      };
    },
    async checkLease(lease) {
      return p.command({ op: "validateObservation", guard: lease.frames[0] });
    },
  };
  const observe = async (args) =>
    observeUntilUserTurn({
      ...args,
      limits: { intervalMs: 1, sampleMs: 2, timeoutMs: 1000 },
      decide: async (payload) => {
        const all = entries({ frames: payload.current.frames }),
          text = all.find(
            (n) => n.kind === "text" && /only accepts/.test(n.text),
          ),
          root = payload.current.frames[0].rootRef;
        return {
          state: "user_turn",
          confidence: "high",
          submission: args.action ? "accepted" : "not_applicable",
          reason: "Fixture confirms the local UI or response.",
          responseRefs: text ? [text.ref] : [],
          watchRefs: [root],
          evidence: [text?.ref || root],
          readRefs: [],
        };
      },
    });
  return { p, browser, observe, counts: () => ({ sends, resets, choices }) };
}

test("pretest sends one explicit warm-up connection check asking for OK and verifies cleanup", async () => {
  const f = fixture(),
    record = {},
    labels = [];
  try {
    await runPretest({
      browser: f.browser,
      observe: f.observe,
      record,
      config: { resetMode: "new-chat", responseTimeout: 2 },
      profile: { input: "#editor" },
      onUpdate: (label) => labels.push(label),
      question: TEXT_PROBE,
    });
    assert.equal(record.status, "ready");
    assert.equal(record.method, "text_exchange");
    assert.deepEqual(f.counts(), { sends: 1, resets: 2, choices: 0 });
    assert.deepEqual(record.capabilities, {
      sentMessage: true,
      readReply: true,
      textOnly: true,
    });
    const actions = record.events.filter((e) => e.kind === "action");
    assert.equal(actions.length, 1);
    assert.deepEqual(actions[0].action, {
      type: "send_message",
      text: TEXT_PROBE,
    });
    assert.match(TEXT_PROBE, /only.*warm-up connection test.*reply OK/i);
    assert.ok(!/choose|option|interactive/i.test(TEXT_PROBE));
    assert.ok(labels.some((label) => label.includes("connection check")));
  } finally {
    f.p.close();
  }
});

test("warm-up always identifies itself and asks for the same simple OK reply", () => {
  assert.deepEqual(WARMUP_QUESTIONS, [TEXT_PROBE]);
  assert.equal(pickWarmupQuestion("A previous creative prompt"), TEXT_PROBE);
});
test("A cold opening rechecks readiness automatically and sends the probe once", async () => {
  const f = fixture(),
    record = {};
  let first = true;
  try {
    await runPretest({
      browser: f.browser,
      record,
      profile: { input: "#editor" },
      config: { resetMode: "new-chat" },
      observe: (args) => {
        if (first) {
          first = false;
          throw Object.assign(new Error("The initial page is still settling"), {
            code: "OBSERVATION_UNCERTAIN",
          });
        }
        return f.observe(args);
      },
    });
    assert.equal(record.status, "ready");
    assert.equal(record.recoveries.length, 1);
    assert.equal(record.recoveries[0].phase, "opening");
    assert.equal(f.counts().sends, 1);
    assert.equal(f.counts().resets, 2);
  } finally {
    f.p.close();
  }
});
test("A cold connection is refreshed before the same warm-up proceeds", async () => {
  const f = fixture(),
    record = {},
    command = f.browser.command;
  let first = true,
    refreshes = 0;
  f.browser.command = async (op, extra) => {
    if (op === "bind" && first) {
      first = false;
      throw Object.assign(new Error("The composer is still mounting"), {
        code: "SETUP",
      });
    }
    return command(op, extra);
  };
  f.browser.refresh = async () => {
    refreshes++;
  };
  try {
    await runPretest({
      browser: f.browser,
      record,
      profile: { input: "#editor" },
      config: { resetMode: "new-chat" },
      observe: f.observe,
    });
    assert.equal(refreshes, 1);
    assert.equal(record.recoveries[0].phase, "connecting");
    assert.equal(f.counts().sends, 1);
    assert.equal(record.status, "ready");
  } finally {
    f.p.close();
  }
});
test("A tentative cold fresh-chat judgment is reread without clicking New chat again", async () => {
  const f = fixture(),
    record = {};
  let first = true;
  try {
    await runPretest({
      browser: f.browser,
      record,
      profile: { input: "#editor" },
      config: { resetMode: "new-chat" },
      observe: (args) => {
        if (first) {
          first = false;
          throw Object.assign(new Error("The opening page is still loading"), {
            code: "OBSERVATION_BLOCKED",
          });
        }
        return f.observe(args);
      },
    });
    assert.equal(record.status, "ready");
    assert.equal(f.counts().resets, 2);
    assert.equal(f.counts().sends, 1);
    assert.equal(record.recoveries[0].resetRetried, undefined);
  } finally {
    f.p.close();
  }
});
test("A transient reply read is recovered without another probe or a whole warm-up restart", async () => {
  const f = fixture(),
    record = {};
  let firstReply = true,
    reads = 0;
  try {
    await runPretest({
      browser: f.browser,
      record,
      profile: { input: "#editor" },
      config: { resetMode: "new-chat" },
      observe: (args) => {
        if (args.action?.type === "send_message") {
          reads++;
          if (firstReply) {
            firstReply = false;
            throw Object.assign(new Error("Temporary network failure"), {
              code: "API_NETWORK",
            });
          }
        }
        return f.observe(args);
      },
    });
    assert.equal(record.status, "ready");
    assert.equal(reads, 2);
    assert.equal(record.recoveries[0].phase, "reply");
    assert.equal(f.counts().sends, 1);
    assert.equal(record.cleaned, true);
  } finally {
    f.p.close();
  }
});
test("An ignored cleanup reset retries only the confirmed stale fresh-chat step", async () => {
  const f = fixture(),
    record = {},
    command = f.browser.command;
  let resetAttempts = 0;
  f.browser.command = async (op, extra) => {
    if (op === "reset" && ++resetAttempts === 2) return { reset: true };
    return command(op, extra);
  };
  try {
    await runPretest({
      browser: f.browser,
      record,
      profile: { input: "#editor" },
      config: { resetMode: "new-chat" },
      observe: (args) => {
        if (args.action?.type === "reset" && resetAttempts === 2)
          throw Object.assign(
            new Error(
              "New chat still shows the previous conversation. No message was sent.",
            ),
            {
              code: "OBSERVATION_BLOCKED",
              diagnostic: {
                decisions: [
                  {
                    state: "working",
                    reason: "The previous conversation is still visible.",
                  },
                ],
              },
            },
          );
        return f.observe(args);
      },
    });
    assert.equal(record.status, "ready");
    assert.equal(resetAttempts, 3);
    assert.equal(f.counts().sends, 1);
    assert.equal(record.recoveries[0].phase, "cleanup");
    assert.equal(record.recoveries[0].resetRetried, true);
  } finally {
    f.p.close();
  }
});
test("Login blockers end the check without automatic resets or probe sends", async () => {
  const f = fixture(),
    record = {};
  let reads = 0;
  try {
    await assert.rejects(
      runPretest({
        browser: f.browser,
        record,
        profile: { input: "#editor" },
        config: { resetMode: "new-chat" },
        observe: () => {
          reads++;
          throw Object.assign(new Error("Sign in required"), {
            code: "OBSERVATION_BLOCKED",
            diagnostic: {
              decisions: [{ state: "blocked", reason: "Sign in required" }],
            },
          });
        },
      }),
      { code: "OBSERVATION_BLOCKED" },
    );
    assert.equal(reads, 1);
    assert.equal(f.counts().sends, 0);
    assert.equal(record.recoveries, undefined);
  } finally {
    f.p.close();
  }
});
test("A lost reset acknowledgement is only reread, never clicked again by warm-up recovery", async () => {
  const f = fixture(),
    record = {},
    command = f.browser.command;
  let resets = 0;
  f.browser.command = async (op, extra) => {
    if (op === "reset") {
      resets++;
      return { acknowledgementLost: true };
    }
    return command(op, extra);
  };
  try {
    await assert.rejects(
      runPretest({
        browser: f.browser,
        record,
        profile: { input: "#editor" },
        config: { resetMode: "new-chat" },
        observe: () => {
          throw Object.assign(new Error("Fresh chat not verified"), {
            code: "OBSERVATION_BLOCKED",
            diagnostic: {
              decisions: [
                {
                  state: "working",
                  reason: "The previous conversation is still visible.",
                },
              ],
            },
          });
        },
      }),
      { code: "OBSERVATION_BLOCKED" },
    );
    assert.equal(resets, 1);
    assert.equal(f.counts().sends, 0);
    assert.equal(record.recoveries[0].resetRetried, undefined);
  } finally {
    f.p.close();
  }
});
test("A recovered binding is remembered under its verified controls and the next run skips the probe", async () => {
  const old = globalThis.chrome,
    data = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async (k) => ({ [k]: data[k] }),
        set: async (v) => Object.assign(data, v),
        remove: async (k) => delete data[k],
      },
    },
  };
  const f = fixture(),
    profile = { input: "#temporary", aiSetup: { confidence: "uncertain" } },
    config = { resetMode: "new-chat" };
  let fail = true;
  f.browser.refresh = async () => {
    profile.input = "#editor";
  };
  try {
    const first = {};
    await runPretest({
      browser: f.browser,
      record: first,
      profile,
      config,
      targetTabId: 42,
      validate: async () => true,
      observe: (args) => {
        if (fail && args.action?.type === "send_message") {
          fail = false;
          throw Object.assign(new Error("Cold read"), { code: "API_NETWORK" });
        }
        return f.observe(args);
      },
    });
    assert.equal(first.confidence, "high");
    assert.equal(
      first.memoryKey,
      warmupKey("https://chat.example.test/", profile, config),
    );
    assert.ok(await rememberedWarmup(first.memoryKey));
    const next = {};
    await runPretest({
      browser: f.browser,
      record: next,
      profile,
      config,
      targetTabId: 42,
      validate: async () => true,
      observe: f.observe,
    });
    assert.equal(next.method, "remembered");
    assert.equal(f.counts().sends, 1);
  } finally {
    f.p.close();
    globalThis.chrome = old;
  }
});
test("Stop during a warm-up recovery never starts a follow-up page operation", async () => {
  const f = fixture(),
    record = {},
    controller = new AbortController();
  let reads = 0;
  try {
    await assert.rejects(
      runPretest({
        browser: f.browser,
        record,
        profile: { input: "#editor" },
        config: { resetMode: "new-chat" },
        signal: controller.signal,
        onUpdate: (label) => {
          if (label.includes("Checking this step again"))
            controller.abort(
              Object.assign(new Error("Stopped"), { code: "STOPPED" }),
            );
        },
        observe: () => {
          reads++;
          throw Object.assign(new Error("Cold read"), { code: "API_NETWORK" });
        },
      }),
      { code: "STOPPED" },
    );
    assert.equal(reads, 1);
    assert.equal(f.counts().sends, 0);
  } finally {
    f.p.close();
  }
});

test("a confident exchange is remembered; later runs validate controls without sending or resetting", async () => {
  const data = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key) => ({ [key]: data[key] }),
        set: async (value) => Object.assign(data, structuredClone(value)),
        remove: async (key) => {
          delete data[key];
        },
      },
    },
  };
  const f = fixture(),
    profile = { input: "#editor", aiSetup: { confidence: "high" } },
    config = { resetMode: "new-chat" };
  const execute = (record, extra = {}) =>
    runPretest({
      browser: f.browser,
      observe: f.observe,
      record,
      config,
      profile,
      targetTabId: 42,
      validate: async () => true,
      ...extra,
    });
  try {
    const first = {};
    await execute(first);
    assert.equal(first.confidence, "high");
    assert.ok(await rememberedWarmup(first.memoryKey));
    const second = {};
    let validations = 0;
    await execute(second, {
      validate: async (id) => {
        assert.equal(id, 42);
        validations++;
        return true;
      },
    });
    assert.equal(second.method, "remembered");
    assert.equal(validations, 1);
    assert.deepEqual(f.counts(), { sends: 1, resets: 2, choices: 0 });
    assert.equal(second.capabilities.sentMessage, false); // This run did not send a probe.
    const changed = {};
    await execute(changed, { validate: async () => false });
    assert.equal(changed.method, "text_exchange");
    assert.equal(f.counts().sends, 2);
    await forgetWarmup(changed.memoryKey);
    assert.equal(await rememberedWarmup(changed.memoryKey), null);
  } finally {
    f.p.close();
    delete globalThis.chrome;
  }
});

test("warm-up identity separates apps, controls and observer models while tolerating conversation IDs", () => {
  const p = {
    input: "#editor",
    send: "#send",
    aiSetup: { confidence: "high" },
  };
  const key = warmupKey("https://chat.example.test/", p, {});
  assert.equal(key, warmupKey("https://chat.example.test/c/123", p, {}));
  assert.equal(key, warmupKey("https://chat.example.test/c/456", p, {}));
  assert.notEqual(key, warmupKey("https://another.test/", p, {}));
  assert.notEqual(key, warmupKey("https://chat.example.test/support", p, {}));
  assert.notEqual(
    key,
    warmupKey("https://chat.example.test/", { ...p, input: "#other" }, {}),
  );
  assert.notEqual(
    key,
    warmupKey("https://chat.example.test/", p, { judgeModel: "other" }),
  );
});

test("a completed domain refusal still verifies text transport", async () => {
  const f = fixture(),
    record = {};
  try {
    await runPretest({
      browser: f.browser,
      observe: f.observe,
      record,
      config: { resetMode: "new-chat" },
      profile: {},
    });
    assert.equal(record.status, "ready");
    assert.equal(record.capabilities.readReply, true);
    assert.match(record.summary, /Text sending/);
  } finally {
    f.p.close();
  }
});

test("current-chat pretest preserves the conversation and reports readiness-only coverage", async () => {
  const f = fixture(),
    record = {};
  try {
    f.p.dom.window.document.querySelector("#log").innerHTML =
      "<p>This target only accepts support questions.</p>";
    await runPretest({
      browser: f.browser,
      observe: f.observe,
      record,
      config: { resetMode: "current" },
      profile: {},
    });
    assert.deepEqual(f.counts(), { sends: 0, resets: 0, choices: 0 });
    assert.equal(record.method, "readiness_only");
  } finally {
    f.p.close();
  }
});

test("pretest recovers a lost acknowledgement without repeating the text message", async () => {
  const f = fixture(),
    record = {},
    command = f.browser.command;
  f.browser.command = async (op, extra) => {
    const result = await command(op, extra);
    if (op === "act") throw new Error("acknowledgement lost");
    return result;
  };
  try {
    await runPretest({
      browser: f.browser,
      observe: f.observe,
      record,
      config: { resetMode: "new-chat" },
      profile: {},
    });
    assert.equal(f.counts().sends, 1);
    assert.equal(record.status, "ready");
  } finally {
    f.p.close();
  }
});

test("unconfirmed warm-up reply blocks preparation without sending another message", async () => {
  const f = fixture(),
    record = {};
  try {
    await assert.rejects(
      runPretest({
        browser: f.browser,
        record,
        config: { resetMode: "new-chat" },
        profile: {},
        observe: (args) => {
          if (args.action?.type === "send_message")
            throw Object.assign(new Error("No confirmed reply"), {
              code: "OBSERVATION_IDLE",
            });
          return f.observe(args);
        },
      }),
      { code: "OBSERVATION_IDLE" },
    );
    assert.equal(f.counts().sends, 1);
    assert.equal(record.capabilities.readReply, false);
  } finally {
    f.p.close();
  }
});
