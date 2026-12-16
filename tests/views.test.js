import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  casesHTML,
  resultView,
  conversationHTML,
} from "../extension/ui/views.js";
import { read } from "./helpers.js";
test("the normal workflow has two views, two required case fields, and no tab switcher", () => {
  const d = new JSDOM(read("index.html")).window.document;
  assert.equal(d.querySelectorAll(".tabs button").length, 2);
  assert.ok(d.querySelector("#owl-nest .app-header #settings-shortcut"));
  assert.equal(d.querySelector(".brand-mark"), null);
  assert.equal(d.querySelector("#setup-explanation"), null);
  assert.equal(d.querySelector("#setup-reason"), null);
  assert.equal(d.querySelector("#ai-setup"), null);
  assert.equal(d.querySelector("#target-tabs"), null);
  for (const id of ["resume-run", "pause-run", "skip-trial"])
    assert.equal(d.getElementById(id), null);
  assert.ok(d.getElementById("stop-run"));
  assert.ok(d.getElementById("trial-timeout"));
  assert.equal(d.getElementById("idle-timeout").value, "60");
  assert.equal(d.querySelector("#connect-current"), null);
  assert.equal(d.querySelectorAll("#case-form textarea[required]").length, 2);
  assert.equal(d.querySelector("#connection-options"), null);
  assert.ok(d.getElementById("teach-input"));
  assert.ok(d.getElementById("frame-select"));
  assert.equal(d.querySelector(".setup-privacy"), null);
  assert.equal(d.querySelector(".intro"), null);
});
test("case text is escaped and secondary actions are progressively disclosed", () => {
  const c = {
    id: "case",
    name: "<script>BAD</script>",
    scenario: "Ask A",
    expected: "A^",
    enabled: true,
  };
  const html = casesHTML([c], {}, () => false),
    d = new JSDOM(html).window.document;
  assert.equal(d.querySelector("script"), null);
  assert.equal(d.querySelector(".case-name").textContent, c.name);
  assert.equal(
    d.querySelectorAll(".case-actions .menu-items button").length,
    3,
  );
  assert.ok(!d.querySelector(".menu").open);
  assert.ok(!html.includes("ADAPTIVE USER"));
});
test("results show verdicts and conversations before raw evidence; initial page context is excluded", () => {
  const events = [
    {
      kind: "observation",
      stage: "initial",
      observation: { assistant: ["OLD_WELCOME"], workspace: "OLD_CONTEXT" },
    },
    {
      kind: "action",
      executed: true,
      action: { type: "send_message", text: "A" },
    },
    { kind: "observation", observation: { assistant: ["A^"], workspace: "" } },
  ];
  assert.ok(!conversationHTML(events).includes("OLD_CONTEXT"));
  assert.ok(!conversationHTML(events).includes("OLD_WELCOME"));
  assert.ok(conversationHTML(events).includes("A^"));
  const run = {
    mode: "live",
    status: "completed",
    config: { k: 1 },
    cases: [{ id: "c", scenario: "A", expected: "A^" }],
    trials: [
      {
        id: "t",
        caseId: "c",
        name: "A",
        index: 1,
        status: "pass",
        events,
        verdict: { criteria: [] },
      },
    ],
  };
  const d = new JSDOM(resultView(run).trials).window.document;
  assert.ok(!d.querySelector(".debug-evidence").open);
  assert.ok(!d.querySelector(".trial").open);
});
test("historical evidence stays escaped in result rendering", () => {
  const r = {
    status: "completed",
    mode: "live",
    config: { k: 1 },
    cases: [{ id: "c", scenario: "<img src=x onerror=bad()>", expected: "ok" }],
    trials: [
      {
        id: "t",
        caseId: "c",
        name: "<script>bad()</script>",
        status: "fail",
        index: 1,
        events: [{ id: "E1", kind: "note", message: "<svg onload=bad()>" }],
        verdict: { criteria: [] },
      },
    ],
  };
  const d = new JSDOM(resultView(r).trials).window.document;
  assert.equal(d.querySelectorAll("script,img,svg").length, 0);
  assert.equal(d.querySelector(".trial").tagName, "ARTICLE");
});

test("semantic conversation shows all confirmed reply parts and omits withdrawn observations", () => {
  const events = [
    {
      kind: "observation",
      observation: {
        assistant: ["First part", "Second part"],
        workspace: "First part\n\nSecond part\n\nTable: 42",
        perception: { state: "user_turn" },
      },
    },
    {
      kind: "observation",
      superseded: true,
      observation: { assistant: ["WITHDRAWN"], workspace: "WITHDRAWN" },
    },
  ];
  const html = conversationHTML(events);
  assert.ok(html.includes("First part"));
  assert.ok(html.includes("Second part"));
  assert.ok(html.includes("Table: 42"));
  assert.ok(!html.includes("WITHDRAWN"));
});

test("finished results show Pass, Fail and Inconclusive counts with a readable reason and coverage", () => {
  const r = {
    status: "completed",
    mode: "live",
    config: { k: 1 },
    cases: [{ id: "c", scenario: "A", expected: "A^" }],
    trials: ["pass", "fail", "inconclusive"].map((status, index) => ({
      id: String(index),
      caseId: "c",
      name: "A",
      index: index + 1,
      status,
      mode: "live",
      events: [],
      stopReason:
        status === "inconclusive"
          ? "The reply could not be reliably confirmed."
          : "",
    })),
  };
  const view = resultView(r),
    d = new JSDOM(view.stats + view.trials).window.document;
  assert.deepEqual(
    [...d.querySelectorAll(".stat small")].map((e) => e.textContent),
    ["Passed", "Failed", "Couldn’t verify"],
  );
  assert.ok(view.meta.includes("Finished"));
  assert.ok(d.body.textContent.includes("2/3 conclusive"));
  assert.ok(
    d.body.textContent.includes("The reply could not be reliably confirmed."),
  );
  assert.match(
    d.querySelectorAll(".result-reason")[2].textContent,
    /could not be reliably confirmed/,
  );
  assert.equal(d.querySelector(".run-details").open, false);
  assert.ok(!d.body.textContent.includes("Resume"));
});

test("pretest outcome is separate from scores, with blocked details visible", () => {
  const run = {
    mode: "live",
    status: "completed",
    cases: [],
    trials: [],
    config: { k: 1 },
    pretest: {
      status: "blocked",
      reason: { detail: "Generated question is unanswered." },
      events: [],
    },
  };
  const view = resultView(run),
    d = new JSDOM(view.trials).window.document;
  assert.ok(d.querySelector(".pretest-result").open);
  assert.match(d.body.textContent, /Generated question is unanswered/);
  assert.match(d.body.textContent, /separate from your scores/);
  assert.equal(
    new JSDOM(view.trials).window.document.querySelector(".trial"),
    null,
  );
});
