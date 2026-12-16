import test from "node:test";
import assert from "node:assert/strict";
import {
  observeUntilUserTurn,
  validatePerception,
} from "../extension/lib/perception.js";
import {
  entries,
  observationLease,
  qualifyFrame,
} from "../extension/lib/page-state.js";
import { mount, pause } from "./helpers.js";
const config = { responseTimeout: 2, simulatorModel: "stub" };
const limits = { timeoutMs: 500, intervalMs: 1, sampleMs: 5 };
function page(answer = "Complete answer", status = "", clock = "0") {
  const node = (ref, text) => ({
    ref: "f0:" + ref,
    kind: "text",
    text,
    tag: "p",
    parents: ["f0:conversation"],
    attrs: {},
    stamp: text,
    truncated: false,
  });
  return {
    url: "https://chat.test/",
    at: new Date().toISOString(),
    partial: false,
    truncated: false,
    controls: [],
    frames: [
      {
        frameId: 0,
        documentId: "doc",
        trialId: "trial",
        url: "https://chat.test/",
        editor: { found: true, ready: true, draft: false },
        nodes: [
          node("answer", answer),
          node("status", status),
          { ...node("clock", clock), parents: ["f0:nav"] },
        ],
        regions: [
          {
            ref: "f0:conversation",
            kind: "scope",
            text: answer + " " + status,
            stamp: answer + "|" + status,
          },
          { ref: "f0:nav", kind: "scope", text: clock, stamp: clock },
        ],
        controls: [],
        actions: [],
        truncated: false,
      },
    ],
  };
}
function harness(initial) {
  const h = { current: initial, reads: 0 };
  h.browser = {
    tabId: 1,
    observe: async () => {
      h.reads++;
      return structuredClone(h.current);
    },
    checkLease: async (lease) => ({
      valid: lease.frames.every(
        (f) =>
          f.documentId === h.current.frames[0].documentId &&
          f.refs.every((r) =>
            entries(h.current).some(
              (n) => n.ref === "f0:" + r.ref && n.stamp === r.stamp,
            ),
          ),
      ),
    }),
  };
  return h;
}
const verdict = (state = "user_turn", extra = {}) => ({
  state,
  submission: "accepted",
  confidence: "high",
  reason:
    state === "working"
      ? "The active response is still being produced."
      : "The target has completed its reply and handed control back.",
  responseRefs: state === "user_turn" ? ["f0:answer"] : [],
  watchRefs: ["f0:conversation"],
  evidence: [state === "user_turn" ? "f0:answer" : "f0:status"],
  readRefs: [],
  retryAfterMs: 1,
  ...extra,
});
const run = (h, decide, options = {}) =>
  observeUntilUserTurn({
    browser: h.browser,
    before: page("Previous answer"),
    action: { type: "send_message", text: "A" },
    receipt: { status: "done" },
    config,
    limits,
    decide,
    ...options,
  });

test("readiness requires a grounded candidate and a fresh semantic confirmation", async () => {
  const h = harness(page());
  let calls = 0;
  const r = await run(h, async (p) => {
    assert.equal(p.confirmation, calls > 0);
    calls++;
    assert.equal(p.action.text, "A");
    assert.ok(!("expected" in p));
    return verdict();
  });
  assert.equal(calls, 2);
  assert.equal(r.observation.workspace, "Complete answer");
  assert.equal(r.observation.perception.state, "user_turn");
});
test("thinking and partial streaming are observed, even when the editor is enabled and DOM is quiet", async () => {
  const h = harness(
    page("A plausible partial sentence", "Searching documents…"),
  );
  let calls = 0;
  const r = await run(h, async (p) => {
    calls++;
    const status = p.current.frames[0].nodes.find(
      (n) => n.ref === "f0:status",
    ).text;
    if (status) {
      h.current = page("The completed result with all values.");
      return verdict("working");
    }
    return verdict();
  });
  assert.equal(calls, 3);
  assert.equal(
    r.observation.workspace,
    "The completed result with all values.",
  );
  assert.ok(!r.observation.workspace.includes("partial"));
  assert.ok(r.state.decisions.some((d) => d.state === "working"));
});
test("unrelated perpetual page changes do not block a semantic handoff", async () => {
  const h = harness(page());
  const original = h.browser.observe;
  h.browser.observe = async () => {
    h.current = page("Complete answer", "", String(h.reads + 1));
    return original();
  };
  const r = await run(h, async () => verdict());
  assert.equal(r.state.calls, 2);
  assert.ok(h.reads >= 4);
});
test("a response changing during model inference invalidates the proposed handoff", async () => {
  const h = harness(page("First fragment"));
  let calls = 0;
  const r = await run(h, async () => {
    if (++calls === 1) {
      h.current = page("A later complete answer");
      return verdict();
    }
    return verdict();
  });
  assert.equal(calls, 3);
  assert.equal(r.observation.workspace, "A later complete answer");
});
test("temporal samples continue during slow inference and preserve intermediate work", async () => {
  const h = harness(page("", "Thinking…"));
  let calls = 0;
  const r = await run(h, async () => {
    if (++calls === 1) {
      setTimeout(() => {
        h.current = page("Draft data", "Filling result card…");
      }, 8);
      setTimeout(() => {
        h.current = page("Final data");
      }, 18);
      await pause(28);
      return verdict("working");
    }
    return verdict();
  });
  assert.ok(
    r.state.samples.some((s) =>
      s.changes.some(
        (c) => c.text?.includes("Draft data") || c.text?.includes("Final data"),
      ),
    ),
  );
  assert.equal(r.observation.workspace, "Final data");
});
test("a stable generated UI question can hand control to the user without waiting for global silence", async () => {
  const h = harness(page("Choose a destination"));
  h.current.controls = [{ ref: "f0:choice", kind: "button", label: "Tokyo" }];
  const r = await run(h, async () => verdict());
  assert.equal(r.observation.controls[0].label, "Tokyo");
  assert.ok(r.observation.workspace.includes("Choose a destination"));
});
test("uncertainty and unrelated updates never become a completed response on timeout", async () => {
  const h = harness(page("No target reply", ""));
  let calls = 0;
  await assert.rejects(
    () =>
      run(
        h,
        async () => {
          calls++;
          return verdict("uncertain", {
            submission: "unknown",
            confidence: "low",
            reason: "Only unrelated content is visible.",
          });
        },
        { limits: { ...limits, maxCalls: 3 } },
      ),
    (e) => {
      assert.equal(e.code, "OBSERVATION_UNCERTAIN");
      assert.equal(e.diagnostic.modelCalls, 3);
      assert.ok(e.message.includes("inconclusive"));
      return true;
    },
  );
  assert.equal(calls, 3);
});
test("invented refs are dropped and cannot ground a handoff; free-text evidence is accepted", async () => {
  const h = harness(page());
  let calls = 0;
  const r = await run(h, async (p) => {
    if (++calls === 1)
      return verdict("user_turn", {
        responseRefs: ["invented"],
        watchRefs: ["f0:conversation", "invented"],
      });
    return verdict();
  });
  // The ungrounded first candidate is downgraded to uncertain, then confirmed.
  assert.equal(r.state.calls, 3);
  assert.ok(r.state.decisions.some((d) => d.state === "uncertain"));

  // A watch area invented wholesale is self-corrected up to the repair budget.
  calls = 0;
  await assert.rejects(
    () =>
      run(h, async () => {
        calls++;
        return verdict("user_turn", { watchRefs: ["invented"] });
      }),
    { code: "OBSERVATION_UNCERTAIN" },
  );
  assert.equal(calls, 3);

  // evidence accepts free-text descriptions, not just refs.
  const accepted = validatePerception(
    verdict("user_turn", {
      evidence: ["the reply text changed and the editor is ready"],
    }),
    page(),
    { type: "send_message", text: "A" },
  );
  assert.equal(accepted.state, "user_turn");
});
test("inspection expands truncated evidence instead of accepting a clipped answer", async () => {
  const h = harness(page("Truncated…"));
  h.current.frames[0].nodes[0].truncated = true;
  const original = h.browser.observe;
  h.browser.observe = async (refs) => {
    if (refs?.includes("f0:answer"))
      h.current = page("The complete expanded result.");
    return original();
  };
  const r = await run(h, async () => verdict());
  assert.equal(r.observation.workspace, "The complete expanded result.");
  assert.ok(r.state.decisions.some((d) => d.state === "inspect"));
});
test("missing action acceptance, low confidence, or missing response cannot hand over the turn", () => {
  const p = page();
  for (const extra of [
    { submission: "unknown" },
    { confidence: "low" },
    { responseRefs: [] },
  ])
    assert.equal(
      validatePerception(verdict("user_turn", extra), p, {
        type: "send_message",
        text: "A",
      }).state,
      "uncertain",
    );
});
test("document replacement invalidates a lease even with identical node IDs and text", async () => {
  const h = harness(page()),
    lease = observationLease(h.current, ["f0:answer"]);
  h.current.frames[0].documentId = "new-doc";
  assert.equal((await h.browser.checkLease(lease)).valid, false);
});
test("neutral page collection captures arbitrary reply markup, work signals and user echoes without role selectors", async () => {
  const p = mount(
    '<nav><p>Old chat title</p></nav><main><section id="work"><div class="random"><span>Submitted A</span></div><div class="different"><span>Final result</span></div><div aria-busy="true">Running tool</div><table><tr><td>42</td></tr></table></section><textarea aria-label="Message"></textarea><input type="password" value="SECRET"><script>HIDDEN_SECRET</script></main>',
  );
  try {
    const raw = await p.command({ op: "observe" }),
      f = qualifyFrame(raw, 0);
    const content = JSON.stringify(f);
    assert.ok(content.includes("Submitted A"));
    assert.ok(content.includes("Final result"));
    assert.ok(content.includes("Running tool"));
    assert.ok(content.includes("42"));
    assert.ok(content.includes("Old chat title"));
    assert.ok(!content.includes("SECRET"));
    const n = raw.nodes.find((n) => n.text === "Final result");
    const guard = {
      documentId: raw.documentId,
      refs: [{ ref: n.ref, stamp: n.stamp }],
    };
    assert.equal(
      (await p.command({ op: "validateObservation", guard })).valid,
      true,
    );
    p.dom.window.document.querySelector(".different span").textContent =
      "Still streaming";
    assert.equal(
      (await p.command({ op: "validateObservation", guard })).valid,
      false,
    );
  } finally {
    p.close();
  }
});
test("neutral evidence includes icon/control state and visible form values, and their changes invalidate a watch", async () => {
  const p = mount(
    '<main id="area"><input id="budget" type="number" value="10"><textarea aria-label="Message"></textarea><button id="state"><svg><rect width="10" height="10"/></svg></button></main>',
  );
  try {
    const raw = await p.command({ op: "observe" });
    const field = raw.controls.find((c) => c.value === "10");
    assert.ok(field);
    assert.ok(raw.controls.some((c) => c.icons.some((i) => i.tag === "rect")));
    const area = raw.regions.find((r) => r.tag === "main"),
      guard = {
        documentId: raw.documentId,
        refs: [{ ref: area.ref, stamp: area.stamp }],
      };
    p.dom.window.document.querySelector("#budget").value = "20";
    assert.equal(
      (await p.command({ op: "validateObservation", guard })).valid,
      false,
    );
    const next = await p.command({ op: "observe" }),
      watch = next.regions.find((r) => r.tag === "main");
    p.dom.window.document.querySelector("svg").innerHTML =
      '<path d="M1 1L8 8"/>';
    assert.equal(
      (
        await p.command({
          op: "validateObservation",
          guard: {
            documentId: next.documentId,
            refs: [{ ref: watch.ref, stamp: watch.stamp }],
          },
        })
      ).valid,
      false,
    );
  } finally {
    p.close();
  }
});
test("parent-frame replies and generated UI are observed and guarded even with a child-frame editor", async () => {
  const parent = mount(
    '<main><div id="reply"><p>Parent-frame result</p></div><button id="choice">Choose account</button></main>',
    "https://chat.test/",
  );
  const child = mount(
    '<textarea id="message" aria-label="Message"></textarea><button aria-label="Send">Send</button>',
    "https://widget.test/",
  );
  const previous = globalThis.chrome,
    frames = [parent, child];
  let clicks = 0;
  parent.dom.window.document.querySelector("#choice").onclick = () => clicks++;
  globalThis.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (p) => "chrome-extension://test-extension/" + p,
    },
    tabs: { get: async () => ({ id: 1, url: "https://chat.test/" }) },
    scripting: {
      executeScript: async ({ target, files, func }) => {
        const result = [];
        for (const frameId of target.frameIds || [0, 1]) {
          const f = frames[frameId];
          if (files)
            f.dom.window.eval((await import("./helpers.js")).read("driver.js"));
          result.push({
            frameId,
            result: func
              ? await f.dom.window.eval("(" + func.toString() + ")()")
              : undefined,
          });
        }
        return result;
      },
    },
  };
  globalThis.chrome.tabs.sendMessage = async (id, message, { frameId }) =>
    new Promise((resolve, reject) => {
      let handled = false;
      for (const listener of frames[frameId].listeners)
        if (listener(message, { id: "test-extension" }, resolve) === true)
          handled = true;
      if (!handled) reject(new Error("No receiver"));
    });
  try {
    const { connectTarget } = await import("../extension/lib/browser.js");
    const browser = await connectTarget(1, { frameId: 1, input: "#message" });
    await browser.command("configure");
    const page = await browser.observe();
    assert.equal(page.frames.length, 2);
    const reply = entries(page).find(
      (n) => n.text === "Parent-frame result" && n.kind === "text",
    );
    assert.ok(reply.ref.startsWith("f0:"));
    const choice = page.controls.find((c) => c.label === "Choose account");
    assert.ok(choice.ref.startsWith("f0:"));
    const lease = observationLease(page, [reply.ref]);
    await assert.rejects(
      browser.command("act", {
        action: { type: "click", ref: choice.ref },
        actionId: "parent-action",
        lease,
      }),
      { code: "SIMULATOR_FORMAT" },
    );
    assert.equal(clicks, 0);
    let sent = 0;
    child.dom.window.document.querySelector("button").onclick = () => {
      sent++;
      child.dom.window.document.querySelector("textarea").value = "";
    };
    const result = await browser.command("act", {
      action: { type: "send_message", text: "Account A" },
      actionId: "child-text",
      lease,
      semantic: true,
    });
    assert.equal(result.status, "done");
    assert.equal(sent, 1);
    parent.dom.window.document.querySelector("#reply p").textContent =
      "New result";
    const stale = await browser.command("act", {
      action: { type: "send_message", text: "Account B" },
      actionId: "stale-text",
      lease,
      semantic: true,
    });
    assert.equal(stale.status, "stale");
    assert.equal(sent, 1);
  } finally {
    globalThis.chrome = previous;
    parent.close();
    child.close();
  }
});
test("reset verification accepts an unchanged long welcome page but never treats remaining dialogue as fresh", async () => {
  const h = harness(page("Welcome and suggested prompts. ".repeat(50)));
  const before = structuredClone(h.current);
  let calls = 0;
  const r = await run(
    h,
    async (p) => {
      calls++;
      assert.equal(p.stage, "reset");
      assert.equal(
        p.current.frames[0].nodes[0].text,
        before.frames[0].nodes[0].text,
      );
      return verdict("user_turn", { responseRefs: [] });
    },
    { before, action: { type: "reset" } },
  );
  assert.equal(calls, 2);
  assert.equal(r.decision.state, "user_turn");
  h.current = page("Previous customer request and previous reply");
  await assert.rejects(
    () =>
      run(
        h,
        async () =>
          verdict("blocked", {
            reason:
              "The previous exchange remains visible. New chat did not establish a fresh conversation.",
            responseRefs: [],
          }),
        { before: h.current, action: { type: "reset" } },
      ),
    { code: "OBSERVATION_BLOCKED" },
  );
});
test("large pages are budgeted and clipped response previews must be inspected before handoff", async () => {
  const { perceptionView } = await import("../extension/lib/perception.js");
  const p = page("ANSWER ".repeat(500));
  p.frames[0].nodes.push(
    ...Array.from({ length: 120 }, (_, i) => ({
      ref: "f0:old-" + i,
      kind: "text",
      tag: "p",
      text: "Old context ".repeat(300),
      parents: ["f0:conversation"],
      attrs: {},
      stamp: String(i),
    })),
  );
  const view = perceptionView(p, { changedRefs: ["f0:answer"] });
  assert.ok(JSON.stringify(view).length <= 42000);
  assert.equal(view.frames[0].nodes[0].ref, "f0:answer");
  const clipped = validatePerception(
    verdict(),
    p,
    { type: "send_message", text: "A" },
    view,
  );
  assert.equal(clipped.state, "inspect");
  assert.ok(clipped.readRefs.includes("f0:answer"));
  const expanded = perceptionView(p, { expand: ["f0:answer"] });
  assert.equal(
    validatePerception(
      verdict(),
      p,
      { type: "send_message", text: "A" },
      expanded,
    ).state,
    "user_turn",
  );
});

test("perception view strips bulky icon geometry from the model payload", async () => {
  const { perceptionView } = await import("../extension/lib/perception.js");
  const p = page();
  // A control with the kind of raw SVG path geometry the driver captures for
  // icon buttons; it is change-detection data, not model-readable evidence.
  p.frames[0].controls = [
    {
      ref: "f0:icon",
      kind: "control",
      tag: "a",
      label: "Suggestion",
      icons: [
        { tag: "path", text: "", geometry: { d: "M0 0 L100 0".repeat(20) } },
        { tag: "path", text: "Open menu", geometry: { d: "M0 1 L9 1" } },
      ],
      attrs: {},
      disabled: false,
      checked: null,
      editor: false,
      submissionControl: false,
      parents: [],
      stamp: "stamp-with-geometry",
    },
  ];
  const view = perceptionView(p);
  const serialized = JSON.stringify(view);
  assert.ok(serialized.includes("Open menu"));
  assert.ok(!serialized.includes("geometry"));
  assert.ok(!serialized.includes("M0 0 L100 0"));
});

test("generated form fields and buttons remain read-only", async () => {
  const p = mount(
    '<main><textarea aria-label="Message"></textarea><div><input id="amount" type="number" aria-label="Amount" value="10"><input id="confirm" type="button" value="Confirm amount"></div></main>',
  );
  try {
    let confirmed = 0;
    p.dom.window.document.querySelector("#confirm").onclick = () => confirmed++;
    for (const action of [
      { type: "click", ref: "anything" },
      { type: "fill_field", ref: "anything", value: "20" },
      { type: "select_option", ref: "anything", value: "Blue" },
    ])
      await assert.rejects(
        p.command({ op: "act", action, actionId: action.type }),
        /UI actions are disabled/,
      );
    assert.equal(confirmed, 0);
    assert.equal(p.dom.window.document.querySelector("#amount").value, "10");
  } finally {
    p.close();
  }
});

test("inactivity interrupts a never-returning observer before the response budget", async () => {
  const h = harness(page("Partial reply"));
  const start = Date.now();
  await assert.rejects(
    run(h, async () => new Promise(() => {}), {
      limits: { timeoutMs: 500, sampleMs: 3, idleMs: 35 },
    }),
    { code: "OBSERVATION_IDLE" },
  );
  assert.ok(Date.now() - start < 350);
});

test("visible changes reset the inactivity deadline during a pending model request", async () => {
  const h = harness(page("Streaming 0"));
  const start = Date.now();
  const timers = [15, 35, 55].map((ms, i) =>
    setTimeout(() => {
      h.current = page("Streaming " + (i + 1));
    }, ms),
  );
  try {
    await assert.rejects(
      run(h, async () => new Promise(() => {}), {
        limits: { timeoutMs: 500, sampleMs: 3, idleMs: 40 },
      }),
      { code: "OBSERVATION_IDLE" },
    );
    assert.ok(Date.now() - start >= 85);
  } finally {
    timers.forEach(clearTimeout);
  }
});

test("active model decisions keep a stable page from being declared idle", async () => {
  const h = harness(page("Complete answer"));
  let calls = 0;
  await assert.rejects(
    run(
      h,
      async () => {
        calls++;
        return verdict("working");
      },
      {
        limits: {
          timeoutMs: 500,
          intervalMs: 1,
          sampleMs: 3,
          idleMs: 50,
          maxCalls: 20,
        },
      },
    ),
    (e) => {
      // The page never changes, but the observer keeps deciding; the idle
      // watchdog must not fire. The observation ends at its call budget instead.
      assert.equal(e.code, "OBSERVATION_UNCERTAIN");
      return true;
    },
  );
  assert.equal(calls, 20);
});

test("confirmed complete replies return immediately without waiting for inactivity", async () => {
  const h = harness(page());
  const result = await run(h, async () => verdict(), {
    limits: { timeoutMs: 500, sampleMs: 2, intervalMs: 1, idleMs: 100 },
  });
  assert.equal(result.observation.workspace, "Complete answer");
});

test("text replies preserve a noneditable choice widget inside the composer", async () => {
  const p = mount(
    '<form><div id="editor" contenteditable="true" aria-label="Message"><div contenteditable="false" role="group"><p>Which color?</p><div role="radio" aria-checked="false">Blue</div><div role="radio" aria-checked="false">Red</div></div></div><button type="submit" aria-label="Send">Send</button></form>',
  );
  try {
    const doc = p.dom.window.document,
      editor = doc.querySelector("#editor"),
      widget = editor.firstElementChild;
    let clicks = 0,
      submitted;
    widget.querySelector('[role="radio"]').onclick = () => clicks++;
    doc.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      assert.equal(
        editor.firstElementChild,
        widget,
        "The question widget must not be overwritten",
      );
      const clone = editor.cloneNode(true);
      clone.querySelector('[contenteditable="false"]').remove();
      submitted = clone.textContent;
      [...editor.childNodes]
        .filter((n) => n !== widget)
        .forEach((n) => n.remove());
    };
    await p.command({
      op: "configure",
      profile: { input: "#editor", send: 'button[type="submit"]' },
    });
    const before = await p.command({ op: "observe" });
    assert.equal(before.editor.draft, false);
    assert.ok(before.nodes.some((n) => n.text === "Which color?"));
    const action = { type: "send_message", text: "Blue" },
      actionId = "text-in-widget";
    const r = await p.command({ op: "act", action, actionId, semantic: true });
    assert.equal(r.status, "done");
    assert.equal(submitted, "Blue");
    assert.equal(clicks, 0);
    assert.equal(
      widget.querySelector('[role="radio"]').getAttribute("aria-checked"),
      "false",
    );
    assert.equal((await p.command({ op: "observe" })).editor.draft, false);
  } finally {
    p.close();
  }
});

test("the overall observation budget interrupts inference even while the page keeps changing", async () => {
  const h = harness(page("Streaming 0"));
  let tick = 0;
  const timer = setInterval(() => {
    h.current = page("Streaming " + ++tick);
  }, 8);
  try {
    await assert.rejects(
      run(h, async () => new Promise(() => {}), {
        limits: { timeoutMs: 55, sampleMs: 2, idleMs: 100 },
      }),
      { code: "OBSERVATION_UNCERTAIN" },
    );
    assert.ok(tick > 1);
  } finally {
    clearInterval(timer);
  }
});

test("schema and action guard reject UI operations even if a model invents one", async () => {
  const { schemas } = await import("../src/agent-contracts.js");
  const { guardAction } = await import("../extension/lib/page-state.js");
  for (const type of ["click", "fill_field", "select_option"]) {
    const action = { type, ref: "f0:choice", value: "Blue" };
    assert.equal(schemas.simulator.safeParse(action).success, false);
    assert.throws(() => guardAction({ frames: [] }, action), {
      code: "SIMULATOR_FORMAT",
    });
  }
  const action = { type: "send_message", text: "Blue" };
  assert.equal(schemas.simulator.safeParse(action).success, true);
  assert.deepEqual(
    guardAction({ frames: [] }, action, {
      controls: [{ embeddedInEditor: true }],
    }),
    { frames: [] },
  );
});

test("a delayed SDK response can outlast page silence without losing the second review", async (t) => {
  const h = harness(page());
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const body = JSON.parse(init.body);
    requests.push(JSON.parse(body.messages[1].content));
    await pause(115);
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: JSON.stringify(verdict()) },
            finish_reason: "stop",
          },
        ],
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  const r = await run(h, undefined, {
    config: {
      ...config,
      endpoint: "https://fixture.test/v1/chat/completions",
      apiTimeout: 1,
    },
    limits: { timeoutMs: 1700, idleMs: 48, sampleMs: 10, intervalMs: 1 },
  });
  assert.equal(r.observation.workspace, "Complete answer");
  assert.deepEqual(
    requests.map((r) => r.confirmation),
    [false, true],
  );
  assert.ok(h.reads > 4);
});

test("page silence cannot mask API, overall deadline or Stop while the SDK is waiting", async (t) => {
  let aborted = 0;
  t.mock.method(
    globalThis,
    "fetch",
    (_, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener(
          "abort",
          () => {
            aborted++;
            reject(init.signal.reason);
          },
          { once: true },
        );
      }),
  );
  for (const code of ["API_TIMEOUT", "OBSERVATION_UNCERTAIN", "STOPPED"]) {
    const c = new AbortController();
    const t =
      code === "STOPPED" ? setTimeout(() => c.abort("stop"), 100) : null;
    try {
      await assert.rejects(
        run(harness(page()), undefined, {
          signal: c.signal,
          config: {
            ...config,
            endpoint: "https://fixture.test/v1/chat/completions",
            apiTimeout: code === "API_TIMEOUT" ? 0.14 : 2,
          },
          limits: {
            timeoutMs: code === "OBSERVATION_UNCERTAIN" ? 145 : 1200,
            idleMs: 45,
            sampleMs: 10,
            intervalMs: 1,
          },
        }),
        { code },
      );
    } finally {
      clearTimeout(t);
    }
  }
  assert.equal(aborted, 3);
});

test("an active generation control cannot trigger paid decisions about partial drafts", async () => {
  const h = harness(page("partial"));
  h.browser.adaptive = true;
  h.current.frames[0].editor.generating = true;
  let calls = 0;
  const timer = setTimeout(() => {
    h.current = page();
  }, 420);
  try {
    const result = await run(
      h,
      async () => {
        calls++;
        assert.equal(h.current.frames[0].editor.generating, undefined);
        return verdict();
      },
      {
        state: { activeMs: 9000 },
        limits: { timeoutMs: 12000, intervalMs: 1, idleMs: 1500 },
      },
    );
    assert.equal(result.observation.workspace, "Complete answer");
    assert.equal(calls, 2);
  } finally {
    clearTimeout(timer);
  }
});
