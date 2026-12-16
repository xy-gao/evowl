import test from "node:test";
import assert from "node:assert/strict";
import {
  validateComposer,
  composerLoop,
} from "../extension/lib/composer-loop.js";
import { nativeInput } from "../extension/lib/native-input.js";
import { mount } from "./helpers.js";
const state = {
  controls: [
    { ref: "n1", disabled: true, canSubmit: false },
    { ref: "n2", canSubmit: true },
  ],
  form: false,
};
test("Setup inventories actual editing hosts rather than textbox wrappers or inherited labels", async () => {
  const p = mount(
    '<div role="textbox" aria-label="Decorative wrapper">Ask anything</div><div contenteditable="true" aria-label="Message"><span role="textbox">Editable leaf</span></div>',
  );
  try {
    const page = await p.command({ op: "setupPage" }),
      editors = page.controls.filter((c) => c.kind === "editor");
    assert.equal(editors.length, 1);
    assert.equal(editors[0].label, "Message");
  } finally {
    p.close();
  }
});
test("The draft content cannot turn a pinned rich editor into a search or business field", async () => {
  const p = mount(
    '<div id="prompt" contenteditable="true"></div><input aria-label="Search">',
  );
  try {
    await p.command({ op: "configure", profile: { input: "#prompt" } });
    await p.command({
      op: "prepareMessage",
      actionId: "search-message",
      action: {
        type: "send_message",
        text: "Search for a transfer payment receipt",
      },
      semantic: true,
    });
    const state = await p.command({
      op: "draftState",
      actionId: "search-message",
    });
    assert.equal(state.editor.owned, true);
    assert.equal(state.editors.find((e) => e.current)?.tag, "div");
  } finally {
    p.close();
  }
});
test("A field choice is checked again before clearing the owned draft and never overwrites another draft", async () => {
  const p = mount(
    '<textarea id="first" aria-label="Message"></textarea><textarea id="second" aria-label="Compose here"></textarea>',
  );
  try {
    await p.command({
      op: "prepareMessage",
      actionId: "move",
      action: { type: "send_message", text: "Hello" },
      semantic: true,
    });
    const s = await p.command({ op: "draftState", actionId: "move" }),
      candidate = s.editors.find((e) => e.label === "Compose here");
    assert.equal(candidate.canRetarget, true);
    p.dom.window.document.querySelector("#second").value = "My own draft";
    const r = await p.command({
      op: "retargetDraft",
      actionId: "move",
      ref: candidate.ref,
      stamp: candidate.stamp,
    });
    assert.equal(r.status, "changed");
    assert.equal(p.dom.window.document.querySelector("#first").value, "Hello");
    assert.equal(
      p.dom.window.document.querySelector("#second").value,
      "My own draft",
    );
    const latest = await p.command({ op: "draftState", actionId: "move" });
    assert.throws(
      () =>
        validateComposer(
          { type: "editor", ref: candidate.ref, reason: "Use another field" },
          latest,
          {},
        ),
      { code: "EXECUTOR_FORMAT" },
    );
  } finally {
    p.close();
  }
});
test("Ignored initial typing remains recoverable without submitting an empty field", async () => {
  const p = mount(
    '<div contenteditable="true" aria-label="Message"></div><textarea aria-label="Compose here"></textarea>',
  );
  try {
    const target = await p.command({
      op: "prepareMessage",
      actionId: "empty",
      action: { type: "send_message", text: "Hello" },
      semantic: true,
      native: true,
    });
    assert.equal(target.status, "native_ready");
    assert.equal(
      (await p.command({ op: "finishPreparedMessage", actionId: "empty" }))
        .status,
      "prepared",
    );
    const s = await p.command({ op: "draftState", actionId: "empty" });
    assert.equal(s.editor.unregistered, true);
    assert.throws(
      () =>
        validateComposer(
          { type: "submit", method: "enter", reason: "Send" },
          s,
          {},
        ),
      { code: "EXECUTOR_FORMAT" },
    );
    const candidate = s.editors.find((e) => e.label === "Compose here");
    assert.equal(
      (
        await p.command({
          op: "retargetDraft",
          actionId: "empty",
          ref: candidate.ref,
          stamp: candidate.stamp,
        })
      ).status,
      "prepared",
    );
    assert.equal(
      p.dom.window.document.querySelector("textarea").value,
      "Hello",
    );
    assert.equal(
      (await p.command({ op: "draftState", actionId: "empty" })).editor.owned,
      true,
    );
  } finally {
    p.close();
  }
});
test("Composer presentation changes require a grounded model review; real replies and stale review tokens stay protected", async () => {
  const p = mount(
    '<main><article data-message-author-role="assistant">Welcome</article><section><div contenteditable="true" aria-label="Message"></div><span id="hint">Type here</span><button aria-label="Send">Send</button></section></main>',
  );
  try {
    const before = await p.command({ op: "observe" });
    const refs = [
      ...new Map(
        [...before.nodes, ...before.regions, ...before.controls].map((n) => [
          n.ref,
          { ref: n.ref, stamp: n.stamp },
        ]),
      ).values(),
    ];
    await p.command({
      op: "prepareMessage",
      actionId: "review",
      action: { type: "send_message", text: "Hello" },
      semantic: true,
      guard: { documentId: before.documentId, refs },
    });
    const hint = p.dom.window.document.querySelector("#hint");
    hint.textContent = "Ready";
    const changed = await p.command({ op: "draftState", actionId: "review" });
    assert.equal(changed.changed, true);
    assert.equal(changed.context.protectedChanged, false);
    assert.throws(
      () =>
        validateComposer(
          { type: "submit", method: "enter", reason: "Try Enter" },
          changed,
          {},
        ),
      { code: "EXECUTOR_FORMAT" },
    );
    assert.throws(
      () =>
        validateComposer(
          { type: "context", token: "invented", reason: "Ignore changes" },
          changed,
          {},
        ),
      { code: "EXECUTOR_FORMAT" },
    );
    const choice = validateComposer(
      {
        type: "context",
        token: changed.context.token,
        reason: "Only the composer hint changed",
      },
      changed,
      {},
    );
    hint.textContent = "Ready now";
    assert.equal(
      (
        await p.command({
          op: "acceptDraftContext",
          actionId: "review",
          token: choice.token,
        })
      ).status,
      "changed",
    );
    const current = await p.command({ op: "draftState", actionId: "review" });
    assert.equal(
      (
        await p.command({
          op: "acceptDraftContext",
          actionId: "review",
          token: current.context.token,
        })
      ).status,
      "context_checked",
    );
    assert.equal(
      (await p.command({ op: "draftState", actionId: "review" })).changed,
      false,
    );
    p.dom.window.document.querySelector("article").textContent =
      "A new assistant reply";
    const reply = await p.command({ op: "draftState", actionId: "review" });
    assert.equal(reply.context.protectedChanged, true);
    assert.equal(
      (
        await p.command({
          op: "acceptDraftContext",
          actionId: "review",
          token: reply.context.token,
        })
      ).status,
      "changed",
    );
    assert.equal(
      p.dom.window.document.querySelector("[contenteditable]").textContent,
      "Hello",
    );
  } finally {
    p.close();
  }
});
test("Composer-only context reviews are bounded to two and never dispatch a message", async () => {
  const p = mount(
    '<main><textarea aria-label="Message"></textarea><span id="hint">Type here</span><button aria-label="Send">Send</button></main>',
  );
  try {
    const before = await p.command({ op: "observe" }),
      n = before.nodes.find((n) => n.text === "Type here");
    await p.command({
      op: "prepareMessage",
      actionId: "bounded",
      action: { type: "send_message", text: "Hello" },
      semantic: true,
      guard: {
        documentId: before.documentId,
        refs: [{ ref: n.ref, stamp: n.stamp }],
      },
    });
    for (let i = 0; i < 3; i++) {
      p.dom.window.document.querySelector("#hint").textContent = "Ready " + i;
      const state = await p.command({ op: "draftState", actionId: "bounded" });
      const r = await p.command({
        op: "acceptDraftContext",
        actionId: "bounded",
        token: state.context.token,
      });
      assert.equal(r.status, i < 2 ? "context_checked" : "blocked");
    }
    assert.equal(
      (await p.command({ op: "receipt", actionId: "bounded" })).status,
      "prepared",
    );
  } finally {
    p.close();
  }
});
test("Rich-editor rendering markers retain ownership while real text edits are preserved", async () => {
  const p = mount('<div contenteditable="true" aria-label="Message"></div>');
  try {
    await p.command({
      op: "prepareMessage",
      actionId: "markers",
      action: { type: "send_message", text: "Hello" },
      semantic: true,
    });
    const e = p.dom.window.document.querySelector("[contenteditable]");
    e.append("\ufeff");
    assert.equal(
      (await p.command({ op: "draftState", actionId: "markers" })).editor.owned,
      true,
    );
    e.append(" from me");
    assert.equal(
      (await p.command({ op: "draftState", actionId: "markers" })).editor.owned,
      false,
    );
    await p.command({ op: "cancelPrepared", actionId: "markers" });
    assert.equal(e.textContent, "Hello\ufeff from me");
  } finally {
    p.close();
  }
});
test("Executor actions require grounded available controls and supported capabilities", () => {
  for (const v of [
    { type: "submit", method: "button", ref: "n1" },
    { type: "submit", method: "button", ref: "#send" },
    { type: "submit", method: "form" },
    { type: "rewrite", method: "native" },
    { type: "key", key: "F5" },
    { type: "focus", code: "alert(1)" },
  ])
    assert.throws(
      () =>
        validateComposer({ ...v, reason: "test" }, state, { native: false }),
      { code: "EXECUTOR_FORMAT" },
    );
  assert.equal(
    validateComposer(
      { type: "submit", method: "button", ref: "n2", reason: "Observed Send" },
      state,
      {},
    ).ref,
    "n2",
  );
});
test("An editor with hidden descendants and ordinary search words remains in the neutral setup inventory", async () => {
  const p = mount(
    '<button>New chat</button><div contenteditable="true" aria-label="Ask me to find a book"><input type="hidden" value="secret"><p><br></p></div>',
  );
  try {
    const r = await p.command({ op: "setupPage" });
    assert.equal(r.controls.filter((c) => c.kind === "editor").length, 1);
    assert.ok(r.documentId);
    assert.ok(!JSON.stringify(r).includes("secret"));
  } finally {
    p.close();
  }
});
test("Setup resolution rejects a reference from a replaced document", async () => {
  const p = mount('<textarea aria-label="Message"></textarea>');
  try {
    const r = await p.command({ op: "setupPage" });
    await assert.rejects(
      p.command({
        op: "setupResolve",
        ref: r.controls[0].ref,
        role: "input",
        documentId: "previous-document",
      }),
      { code: "STALE_CONTROL" },
    );
  } finally {
    p.close();
  }
});
test("An attach failure is local to its tab, and every successful native session detaches", async () => {
  const calls = [],
    previous = globalThis.chrome;
  globalThis.chrome = {
    tabs: { get: async (id) => ({ url: "https://" + id + ".test/" }) },
    debugger: {
      attach: async (target) => {
        calls.push(["attach", target.tabId]);
        if (target.tabId === 1) throw Error("busy");
      },
      sendCommand: async (target, m) => calls.push([m, target.tabId]),
      detach: async (target) => calls.push(["detach", target.tabId]),
    },
  };
  const a = nativeInput({ tabId: 1, origin: "https://1.test" }),
    b = nativeInput({ tabId: 2, origin: "https://2.test" });
  try {
    await assert.rejects(
      a.insert(
        "A",
        async () => ({ status: "ready" }),
        async () => ({ valid: true }),
      ),
      { code: "NATIVE_INPUT" },
    );
    await b.insert(
      "B",
      async () => ({ status: "ready" }),
      async () => ({ valid: true }),
    );
    await b.close();
    assert.ok(calls.some((c) => c[0] === "Input.insertText" && c[1] === 2));
    assert.ok(calls.some((c) => c[0] === "detach" && c[1] === 2));
    assert.ok(!calls.some((c) => c[0] === "Input.insertText" && c[1] === 1));
  } finally {
    await a.close();
    await b.close();
    globalThis.chrome = previous;
  }
});
test("Stop during a pending native attachment prevents a late input", async () => {
  let release,
    prepare = 0,
    commands = 0,
    detached = 0;
  const previous = globalThis.chrome,
    controller = new AbortController();
  globalThis.chrome = {
    tabs: { get: async () => ({ url: "https://chat.test/" }) },
    debugger: {
      attach: () => new Promise((r) => (release = r)),
      sendCommand: async () => commands++,
      detach: async () => detached++,
    },
  };
  const input = nativeInput({
    tabId: 3,
    origin: "https://chat.test",
    signal: controller.signal,
  });
  try {
    const result = input.insert(
      "Hello",
      async () => {
        prepare++;
        return { status: "ready" };
      },
      async () => ({ valid: true }),
    );
    while (!release) await new Promise((r) => setTimeout(r, 1));
    controller.abort("stop");
    release();
    await assert.rejects(result, { code: "STOPPED" });
    await input.close();
    assert.equal(prepare, 0);
    assert.equal(commands, 0);
    assert.equal(detached, 1);
  } finally {
    await input.close();
    globalThis.chrome = previous;
  }
});
test("Production model transport receives fresh state and prior tool results throughout repair", async () => {
  const previous = globalThis.fetch,
    calls = [];
  let registered = false,
    cleared = false;
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(init.body),
      payload = JSON.parse(body.messages[1].content);
    calls.push(payload);
    const result =
      calls.length === 1
        ? {
            type: "rewrite",
            method: "events",
            reason: "Notify application of input.",
          }
        : {
            type: "submit",
            method: "button",
            ref: "n2",
            reason: "Send is now enabled.",
          };
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(result) } }],
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  const current = () => ({
    documentId: "doc",
    editor: { owned: true, empty: cleared, ready: true },
    changed: false,
    generating: false,
    form: false,
    controls: [
      {
        ref: "n2",
        stamp: registered ? "enabled" : "disabled",
        disabled: !registered,
        canSubmit: registered,
      },
    ],
  });
  const browser = {
    tabId: 1,
    command: async (op, extra = {}) => {
      if (op === "draftState") return current();
      if (op === "inspectDraft") return { status: "pending" };
      if (op === "repairDraft") {
        registered = true;
        return { status: "typed" };
      }
      if (op === "settleEnter") return { status: "unchanged" };
      if (op === "executorSubmit") {
        if (extra.method === "enter")
          return { status: "dispatched", attempts: 1 };
        cleared = true;
        return { status: "dispatched", attempts: 1 };
      }
      if (op === "confirmMessage") return { status: "done" };
      throw Error(op);
    },
    observe: async () => ({ url: "https://chat.test/", frames: [] }),
  };
  try {
    const r = await composerLoop({
      actionId: "a",
      action: { type: "send_message", text: "Hello" },
      before: { url: "https://chat.test/" },
      raw: browser,
      owner: async () => {},
      profile: {},
      config: {
        endpoint: "https://provider.test/chat",
        simulatorModel: "test",
        repairAttempts: 0,
      },
      onProgress: async () => {},
      hasEcho: () => false,
    });
    assert.equal(r.status, "done");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].history.length, 1);
    assert.equal(calls[0].history[0].action.method, "enter");
    assert.equal(calls[1].history.at(-1).result.status, "typed");
    assert.equal(calls[1].state.controls[0].canSubmit, true);
  } finally {
    globalThis.fetch = previous;
  }
});

test("A browser attachment that never responds still releases the trial on Stop", async () => {
  const old = globalThis.chrome,
    controller = new AbortController();
  let started = false;
  globalThis.chrome = {
    tabs: { get: async () => ({ url: "https://chat.test/" }) },
    debugger: {
      attach: () => {
        started = true;
        return new Promise(() => {});
      },
      detach: async () => {},
    },
  };
  const input = nativeInput({
    tabId: 1,
    origin: "https://chat.test",
    signal: controller.signal,
  });
  try {
    const work = input.insert(
      "Hello",
      async () => ({ status: "ready" }),
      async () => ({ valid: true }),
    );
    while (!started) await new Promise((r) => setTimeout(r, 1));
    const at = Date.now();
    controller.abort("stop");
    await assert.rejects(work, { code: "STOPPED" });
    await input.close();
    assert.ok(Date.now() - at < 250);
  } finally {
    await input.close();
    globalThis.chrome = old;
  }
});
