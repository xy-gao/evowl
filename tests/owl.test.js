import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createOwlController, phaseForRun } from "../extension/ui/owl.js";
const running = (phase, pretest = "ready") => ({
  status: "running",
  pretest: { status: pretest },
  trials: [{ status: "running", phase }],
});
test("mascot maps evaluation lifecycle without inventing a verdict", () => {
  for (const [phase, state] of Object.entries({
    preparing: "think",
    new: "reset",
    resetting: "reset",
    opening: "watch",
    planning: "think",
    acting: "send",
    waiting: "watch",
    judging: "judge",
  }))
    assert.equal(phaseForRun(running(phase)), state);
  assert.equal(phaseForRun(running("new", "pending")), "warmup");
  assert.equal(
    phaseForRun(running("new"), "Starting a fresh conversation…"),
    "reset",
  );
  assert.equal(
    phaseForRun(running("planning"), "Acting on the chat page…"),
    "send",
  );
  assert.equal(
    phaseForRun({ status: "completed", completionReason: "finished" }),
    "done",
  );
  assert.equal(
    phaseForRun({ status: "completed", completionReason: "SETUP" }),
    "stop",
  );
  assert.equal(phaseForRun({ status: "stopped" }), "stop");
});
test("visual messages stay on the owning tab; stop clears the page; vision remains sidebar-only", async () => {
  const dom = new JSDOM(
    '<section id="nest"><b id="owl-title"></b><p id="owl-detail"></p></section>',
  );
  const root = dom.window.document.querySelector("#nest"),
    messages = [];
  const owl = createOwlController({
    root,
    target: () => 42,
    send: async (...args) => {
      messages.push(args);
    },
  });
  const flush = () => new Promise((r) => setImmediate(r));
  try {
    owl.start("scan");
    await flush();
    owl.update("send");
    await flush();
    owl.end("rest", true);
    await flush();
    assert.deepEqual(
      messages.map((m) => [m[0], m[1], m[2], m[3].state]),
      [
        [42, 0, "owl", "scan"],
        [42, 0, "owl", "send"],
        [42, 0, "owl", "hide"],
      ],
    );
    assert.equal(new Set(messages.map((m) => m[3].session)).size, 1);
    assert.equal(root.dataset.away, "false");
    owl.start("scan", { vision: true });
    await flush();
    owl.update("watch");
    await flush();
    owl.end();
    await flush();
    assert.equal(messages.length, 3);
    owl.react("click");
    assert.equal(root.dataset.reaction, "click");
  } finally {
    owl.end();
    dom.window.close();
  }
});
test("result reactions and final summaries use real outcomes, including inconclusive", async () => {
  const dom = new JSDOM(
    '<section id="nest"><span id="owl-context"></span><b id="owl-title"></b><p id="owl-detail"></p></section>',
  );
  const root = dom.window.document.querySelector("#nest"),
    messages = [];
  const owl = createOwlController({
    root,
    target: () => 42,
    send: async (...args) => messages.push(args),
  });
  try {
    owl.start("watch");
    for (const status of ["pass", "fail", "inconclusive"]) {
      const run = {
        status: "running",
        presentation: { kind: "trial_result", status, name: "A sample test" },
        progress: { done: 1, total: 3 },
        cases: [{}, {}, {}],
        config: { trials: 1 },
        trials: [{ status }],
      };
      owl.sync(run);
      assert.equal(root.dataset.phase, status);
      assert.match(root.querySelector("#owl-title").textContent, /2 left/);
      assert.equal(phaseForRun(run), status);
    }
    owl.finish({
      status: "completed",
      progress: { total: 3 },
      trials: [
        { status: "pass" },
        { status: "fail" },
        { status: "inconclusive" },
      ],
    });
    assert.equal(root.dataset.phase, "fail");
    assert.equal(root.querySelector("#owl-title").textContent, "1 failed");
    assert.equal(root.querySelector("#owl-detail").textContent, "1 passed · 1 inconclusive");
    owl.finish({status: "completed", trials: []});
    assert.equal(root.querySelector("#owl-title").textContent, "No results yet");
    owl.finish({
      status: "stopped",
      progress: { total: 3 },
      trials: [{ status: "pass" }, { status: "inconclusive" }],
    });
    assert.equal(root.dataset.phase, "stop");
  } finally {
    owl.end("rest", true);
    dom.window.close();
  }
});

test("comments travel with the owning owl and retain their original expiry across phase updates", async () => {
  const dom = new JSDOM(
    '<section><b id="owl-title"></b><p id="owl-detail"></p></section>',
  );
  const packets = [];
  const owl = createOwlController({
    root: dom.window.document.querySelector("section"),
    target: () => 42,
    send: async (...args) => packets.push(args[3]),
  });
  const flush = () => new Promise((r) => setImmediate(r));
  try {
    assert.equal(owl.say("At rest"), false);
    owl.start("watch");
    assert.equal(owl.say("The report is being prepared."), true);
    await flush();
    const speech = packets.at(-1).speech;
    assert.equal(speech.text, "The report is being prepared.");
    assert.ok(speech.until > Date.now());
    owl.update("compose");
    await flush();
    assert.deepEqual(packets.at(-1).speech, speech);
    owl.clearSpeech();
    await flush();
    assert.equal(packets.at(-1).speech, null);
    owl.end("rest", true);
    await flush();
    owl.start("watch", { vision: true });
    assert.equal(owl.say("Keep screenshots clear"), false);
  } finally {
    owl.end("rest", true);
    dom.window.close();
  }
});
