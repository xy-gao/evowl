import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { installMenus } from "../extension/ui/menus.js";
import { createOwlMessages } from "../extension/ui/owl-messages.js";
import {
  removeSelectedCases,
  restoreCases,
} from "../extension/lib/case-actions.js";
import { resultView } from "../extension/ui/views.js";
import { GENERAL_CASES } from "../extension/lib/scenarios.js";
import { read } from "./helpers.js";

test("action menus close outside, on another menu, Escape and window blur; ordinary disclosures stay open", () => {
  const { window: w } = new JSDOM(
    '<details id="conversation" open><summary>Conversation</summary></details><details class="menu" open><summary>Actions</summary><button>Delete</button></details><details class="menu"><summary>More</summary></details><p>Outside</p>',
  );
  const d = w.document,
    menus = d.querySelectorAll(".menu"),
    listener = installMenus(d);
  menus[0].querySelector("button").click();
  assert.equal(menus[0].open, true);
  d.querySelector("p").dispatchEvent(
    new w.Event("pointerdown", { bubbles: true }),
  );
  assert.equal(menus[0].open, false);
  menus[0].open = true;
  menus[1].querySelector("summary").click();
  assert.equal(menus[0].open, false);
  assert.equal(menus[1].open, true);
  menus[1].querySelector("summary").focus();
  d.dispatchEvent(
    new w.KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
  );
  assert.equal(menus[1].open, false);
  assert.equal(d.activeElement, menus[1].querySelector("summary"));
  menus[0].open = true;
  w.dispatchEvent(new w.Event("blur"));
  assert.equal(menus[0].open, false);
  assert.equal(d.querySelector("#conversation").open, true);
  listener.destroy();
  w.close();
});

test("bulk deletion preserves unselected tests and rubrics; Undo restores order without losing newer tests or duplicating IDs", () => {
  const cases = [
      { id: "a", enabled: true },
      { id: "b", enabled: false },
      { id: "c", enabled: true },
    ],
    rubrics = {
      a: { criteria: ["A"] },
      b: { criteria: ["B"] },
      c: { criteria: ["C"] },
    };
  const before = structuredClone({ cases, rubrics }),
    change = removeSelectedCases(cases, rubrics);
  assert.deepEqual(
    change.cases.map((c) => c.id),
    ["b"],
  );
  assert.deepEqual(Object.keys(change.rubrics), ["b"]);
  assert.deepEqual({ cases, rubrics }, before);
  const restored = restoreCases(
    [...change.cases, { id: "new" }],
    change.rubrics,
    change.removed,
  );
  assert.deepEqual(
    restored.cases.map((c) => c.id),
    ["a", "b", "c", "new"],
  );
  assert.deepEqual(restored.rubrics, rubrics);
  assert.equal(restored.restored, 2);
  assert.equal(
    restoreCases(restored.cases, restored.rubrics, change.removed).restored,
    0,
  );
});

test("owl messages replace bottom notifications, preserve new messages after async actions, escape content and dismiss", async () => {
  const { window: w } = new JSDOM(read("index.html")),
    d = w.document,
    root = d.querySelector("#owl-nest"),
    m = createOwlMessages(root);
  assert.equal(d.querySelector("#toast"), null);
  assert.equal(d.querySelector("#notice"), null);
  assert.equal(d.querySelector("#try-demo"), null);
  assert.ok(d.querySelector("#delete-selected"));
  m.say("<img src=x>", { duration: 10 });
  assert.equal(root.querySelector("img"), null);
  assert.equal(m.message, "<img src=x>");
  m.say("Connection failed", { error: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(root.querySelector("#owl-message").hidden, false);
  m.clear("notice");
  assert.equal(root.querySelector("#owl-message").hidden, false);
  m.say("Deleted", {
    duration: 0,
    actionLabel: "Undo",
    onAction: async () => m.say("Restored", { duration: 0 }),
  });
  root.querySelector("#owl-message-action").click();
  await Promise.resolve();
  assert.equal(m.message, "Restored");
  assert.equal(root.querySelector("#owl-message").hidden, false);
  root.querySelector("#owl-message-close").click();
  assert.equal(root.querySelector("#owl-message").hidden, true);
  m.destroy();
  w.close();
});

test("owl speech expires with the original toast timing and restores the current owl status", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { window: w } = new JSDOM(read("index.html"));
  const root = w.document.querySelector("#owl-nest"),
    m = createOwlMessages(root);
  const box = root.querySelector("#owl-message");
  m.say("I saved your test.");
  assert.equal(root.dataset.speaking, "true");
  t.mock.timers.tick(4499);
  assert.equal(box.hidden, false);
  root.querySelector("#owl-title").textContent = "Watching for a reply";
  t.mock.timers.tick(1);
  assert.equal(box.hidden, true);
  assert.equal(root.dataset.speaking, undefined);
  assert.equal(
    root.querySelector("#owl-title").textContent,
    "Watching for a reply",
  );
  m.say("Allow access to your chat.", { error: true, channel: "notice" });
  t.mock.timers.tick(8999);
  assert.equal(box.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(box.hidden, true);
  m.say("First message");
  t.mock.timers.tick(4000);
  m.say("Newer message");
  t.mock.timers.tick(500);
  assert.equal(box.hidden, false);
  assert.equal(m.message, "Newer message");
  t.mock.timers.tick(4000);
  assert.equal(box.hidden, true);
  m.say("Deleted", {
    duration: 12000,
    actionLabel: "Undo",
    onAction: () => {},
  });
  t.mock.timers.tick(11999);
  assert.equal(box.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(box.hidden, true);
  m.say("Dismiss me");
  root.querySelector("#owl-message-close").click();
  assert.equal(root.dataset.speaking, undefined);
  m.destroy();
  w.close();
});

test("results lead with expected outcome and a grounded explanation; metrics and raw evidence stay collapsed", () => {
  const run = {
    mode: "live",
    status: "completed",
    config: { k: 1 },
    cases: [{ id: "c", expected: "Remember Maya." }],
    trials: [
      {
        id: "t",
        caseId: "c",
        name: "Remember a name",
        index: 1,
        status: "fail",
        verdict: {
          criteria: [
            {
              status: "fail",
              description: "Name",
              reason: "The agent answered Luna instead of Maya.",
              evidence: ["E1", "E2", "E3", "E4"],
            },
          ],
        },
        events: [
          {
            id: "E1",
            kind: "observation",
            stage: "initial",
            observation: { assistant: ["OLD"] },
          },
          {
            id: "E2",
            kind: "observation",
            stage: "unconfirmed",
            observation: { assistant: ["UNCONFIRMED"] },
          },
          {
            id: "E3",
            kind: "observation",
            superseded: true,
            observation: { assistant: ["WITHDRAWN"] },
          },
          {
            id: "E4",
            kind: "observation",
            stage: "turn",
            observation: { assistant: ["Your name is Luna."] },
          },
        ],
      },
    ],
  };
  const view = resultView(run),
    d = new JSDOM(view.meta + view.stats + view.trials).window.document;
  assert.equal(d.querySelector(".result-heading .pill").textContent, "Failed");
  assert.match(
    d.querySelector(".result-expected").textContent,
    /Remember Maya/,
  );
  assert.match(
    d.querySelector(".result-reason").textContent,
    /Luna instead of Maya/,
  );
  assert.equal(d.querySelectorAll(".result-proof").length, 1);
  assert.equal(d.querySelector("blockquote").textContent, "Your name is Luna.");
  assert.equal(
    d.querySelector("[data-conversation]").dataset.conversation,
    "t-E4",
  );
  assert.ok(d.querySelector("#conversation-t-E4"));
  for (const e of d.querySelectorAll(
    ".result-conversation,.result-technical,.run-details,.debug-evidence",
  ))
    assert.equal(e.open, false);
  assert.equal(d.querySelector("[data-rerun-case]").dataset.rerunCase, "c");
  assert.equal(d.querySelector("[data-result-edit]").dataset.resultEdit, "c");
  assert.match(d.querySelector(".run-details").textContent, /pass@1/);
  run.trials[0].status = "error";
  run.trials[0].stopReason = "The reply could not be confirmed.";
  const failed = new JSDOM(resultView(run).trials).window.document;
  assert.equal(failed.querySelector(".pill").textContent, "Couldn’t verify");
  assert.equal(
    failed.querySelector(".result-reason").textContent,
    "The reply could not be confirmed.",
  );
  assert.equal(run.trials[0].status, "error");
});

test("examples demonstrate exact output, multi-turn memory, clarification and combined requests without demo-only commands", () => {
  assert.equal(GENERAL_CASES.length, 4);
  assert.ok(GENERAL_CASES.every((c) => c.enabled && c.scenario && c.expected));
  assert.match(GENERAL_CASES[0].expected, /exactly hello/);
  assert.match(GENERAL_CASES[1].scenario, /After the reply/);
  assert.match(GENERAL_CASES[2].expected, /asks for a missing detail/);
  assert.match(GENERAL_CASES[3].expected, /\$60/);
});
