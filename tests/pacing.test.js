import test from "node:test";
import assert from "node:assert/strict";
import { pacedBrowser } from "../extension/lib/pacing.js";
import { EvalError } from "../extension/lib/core.js";
import { mount, pause } from "./helpers.js";
function fixture() {
  const page = mount(
    '<main><div id="log"></div><form><textarea id="editor" aria-label="Message"></textarea><button type="submit" id="send" aria-label="Send message">Send</button></form></main>',
  );
  const doc = page.dom.window.document;
  let sends = 0;
  doc.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    sends++;
    doc.querySelector("#editor").value = "";
  };
  const profile = { input: "#editor", send: "#send" };
  const browser = {
    command: (op, extra = {}) => page.command({ op, ...extra, profile }),
    checkLease: async () => ({ valid: true }),
  };
  return { page, doc, profile, browser, sends: () => sends };
}
const action = { type: "send_message", text: "A message we can watch." };
test("guided sending exposes the real draft before exactly one commit", async () => {
  const f = fixture(),
    stages = [],
    waits = [];
  try {
    const b = pacedBrowser(f.browser, {
      profile: f.profile,
      onStage: (s) => stages.push(s),
      wait: async (ms) => {
        waits.push(ms);
        if (ms === 1250) {
          assert.equal(f.doc.querySelector("#editor").value, action.text);
          assert.equal(f.sends(), 0);
        }
      },
    });
    const r = await b.command("act", {
      action,
      actionId: "visible",
      semantic: true,
    });
    assert.equal(r.status, "done");
    assert.equal(f.sends(), 1);
    assert.deepEqual(stages, ["approach", "compose", "send"]);
    assert.deepEqual(waits, [650, 1250, 350]);
    const repeat = await b.command("act", {
      action,
      actionId: "visible",
      semantic: true,
    });
    assert.equal(repeat.status, "done");
    assert.equal(f.sends(), 1);
  } finally {
    f.page.close();
  }
});
test("Stop during the visible draft clears only our draft and never submits later", async () => {
  const f = fixture(),
    controller = new AbortController();
  try {
    const b = pacedBrowser(f.browser, {
      profile: f.profile,
      signal: controller.signal,
      wait: async (ms) => {
        if (ms === 1250) {
          controller.abort(new EvalError("STOPPED", "Stopped by you."));
          throw controller.signal.reason;
        }
      },
    });
    await assert.rejects(
      b.command("act", { action, actionId: "stop-draft", semantic: true }),
      { code: "STOPPED" },
    );
    assert.equal(f.doc.querySelector("#editor").value, "");
    assert.equal(f.sends(), 0);
    await pause(150);
    assert.equal(f.sends(), 0);
    await assert.rejects(
      f.browser.command("commitMessage", { actionId: "stop-draft" }),
    );
  } finally {
    f.page.close();
  }
});
test("Stop while the page is still preparing cannot turn into a late send", async () => {
  const f = fixture(),
    controller = new AbortController();
  try {
    f.doc.querySelector("#editor").addEventListener("input", () => {
      if (f.doc.querySelector("#editor").value === action.text)
        controller.abort(new EvalError("STOPPED", "Stop during input"));
    });
    const b = pacedBrowser(f.browser, {
      profile: f.profile,
      signal: controller.signal,
      wait: async () => {},
    });
    await assert.rejects(
      b.command("act", { action, actionId: "stop-input", semantic: true }),
      { code: "STOPPED" },
    );
    assert.equal(f.sends(), 0);
    assert.equal(f.doc.querySelector("#editor").value, "");
    assert.equal(
      (await f.browser.command("receipt", { actionId: "stop-input" })).status,
      "cancelled",
    );
  } finally {
    f.page.close();
  }
});
test("edits made by the user during the pause are preserved and not submitted", async () => {
  const f = fixture();
  try {
    const b = pacedBrowser(f.browser, {
      profile: f.profile,
      wait: async (ms) => {
        if (ms === 1250) f.doc.querySelector("#editor").value = "My own draft";
      },
    });
    await assert.rejects(
      b.command("act", { action, actionId: "user-edit", semantic: true }),
      /draft changed/i,
    );
    assert.equal(f.sends(), 0);
    assert.equal(f.doc.querySelector("#editor").value, "My own draft");
  } finally {
    f.page.close();
  }
});
test("stale state before typing is re-observed, and fast mode keeps the ordinary route", async () => {
  let calls = [];
  const b = {
    command: async (op) => {
      calls.push(op);
      return { status: "done" };
    },
    checkLease: async () => ({ valid: false }),
  };
  const r = await pacedBrowser(b, { wait: async () => {} }).command("act", {
    action,
    actionId: "stale",
    lease: { frames: [] },
  });
  assert.equal(r.status, "stale");
  assert.deepEqual(calls, []);
  await pacedBrowser(b, { pace: "fast" }).command("act", { action });
  assert.deepEqual(calls, ["act"]);
});
test("a framework may replace its composer after input without losing the staged draft", async () => {
  const f = fixture();
  try {
    const original = f.doc.querySelector("#editor");
    original.addEventListener(
      "input",
      () => {
        const next = original.cloneNode(true);
        next.value = original.value;
        original.replaceWith(next);
      },
      { once: true },
    );
    const before = await f.page.command({ op: "observe" }),
      nodes = [...before.nodes, ...before.actions];
    const guard = {
      documentId: before.documentId,
      refs: nodes
        .filter((n) => n.stamp)
        .map((n) => ({ ref: n.ref, stamp: n.stamp })),
    };
    const b = pacedBrowser(f.browser, {
      profile: f.profile,
      wait: async () => {},
    });
    const result = await b.command("act", {
      action,
      actionId: "remount",
      semantic: true,
      lease: { frames: [{ ...guard, frameId: 0 }] },
    });
    assert.equal(result.status, "done");
    assert.equal(f.sends(), 1);
    assert.notEqual(f.doc.querySelector("#editor"), original);
  } finally {
    f.page.close();
  }
});
