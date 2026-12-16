import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  estimate,
  metrics,
  reliabilitySeries,
} from "../extension/lib/reliability.js";
import { htmlReport, summaryCSV } from "../extension/lib/report.js";
import {
  resultView,
  casesHTML,
  conversationHTML,
} from "../extension/ui/views.js";
import { initializeLanguage } from "../extension/ui/i18n.js";
import { readFileSync } from "node:fs";
const rows = (id, statuses) =>
  statuses.map((status, index) => ({
    id: id + index,
    caseId: id,
    index: index + 1,
    status,
    mode: "live",
    name: id,
    events: [],
  }));
test("every estimator matches complete subset enumeration through 9 trials", () => {
  for (let n = 1; n <= 9; n++)
    for (let c = 0; c <= n; c++)
      for (let k = 1; k <= n; k++) {
        let count = 0,
          any = 0,
          all = 0;
        for (let mask = 1; mask < 2 ** n; mask++) {
          const chosen = Array.from({ length: n }, (_, i) => i).filter(
            (i) => mask & (1 << i),
          );
          if (chosen.length !== k) continue;
          count++;
          any += chosen.some((i) => i < c);
          all += chosen.every((i) => i < c);
        }
        const m = estimate(n, c, k);
        assert.ok(Math.abs(m.passAtK - any / count) < 1e-12);
        assert.ok(Math.abs(m.passPowerK - all / count) < 1e-12);
      }
});
test("unrun, demo, unverified and short samples never inflate repeated scores", () => {
  const trials = [
    ...rows("a", ["pass", "pass", "fail", "pass", "fail"]),
    ...rows("b", ["fail", "inconclusive"]),
    { caseId: "a", status: "pass", execution: "not_run", mode: "live" },
    { caseId: "a", status: "pass", mode: "demo" },
  ];
  const m = metrics(trials, ["a", "b", "b"], 3);
  assert.equal(m.pass1, 0.3);
  assert.equal(m.matchedPass1, 0.6);
  assert.equal(m.passAtK, 1);
  assert.equal(m.passPowerK, 0.1);
  assert.equal(m.unrun, 1);
  assert.equal(m.eligibleCases, 1);
  assert.equal(m.totalCases, 2);
  assert.equal(m.byCase[1].passPowerK, null);
  assert.equal(metrics([], ["a"], 2).matchedPass1, null);
  for (const bad of [0, -1, 1.5, NaN])
    assert.throws(() => metrics([], [], bad), RangeError);
});
test("panel, HTML and CSV report the same repeated results", () => {
  const run = {
    mode: "live",
    status: "completed",
    cases: [{ id: "a", name: "<a>" }],
    trials: rows("a", ["pass", "pass", "fail", "pass", "fail"]),
    config: { k: 3, trials: 5 },
  };
  for (const html of [htmlReport(run), resultView(run).meta]) {
    for (const value of ["60.0%", "100.0%", "10.0%", "&lt;a&gt;"])
      assert.ok(html.includes(value));
  }
  assert.match(htmlReport(run, "zh-CN"), /对话评测/);
  assert.match(htmlReport(run, "ja"), /会話の評価/);
  assert.match(summaryCSV(run), /"case_pass_at_5","case_pass_power_5"/);
  assert.match(
    summaryCSV(run),
    /"5","3","0.6","0.6","0.9","0.3","1","0.1","1","0","1","0"/,
  );
  assert.match(htmlReport(run, "zh-CN"), /全部通过/);
  assert.match(htmlReport(run, "ja"), /全回成功/);
});
test("changing interface language preserves drafts, evidence, test names and raw model text", async () => {
  const w = new JSDOM(readFileSync("extension/index.html", "utf8"), {
    url: "https://panel.test",
  }).window;
  try {
    const d = w.document,
      q = (s) => d.querySelector(s);
    const ui = initializeLanguage(w, d);
    const c = {
      id: "case",
      name: "Tests",
      scenario: "Pass",
      expected: "Settings",
    };
    q("#case-scenario").value = "My own text";
    q("#case-list").innerHTML = casesHTML([c], {}, () => false);
    q("#live-feed").innerHTML = conversationHTML([
      {
        kind: "action",
        executed: true,
        action: { type: "send_message", text: "Results" },
      },
    ]);
    for (const [locale, name] of [
      ["zh-CN", "设置"],
      ["ja", "設定"],
      ["en", "Settings"],
    ]) {
      ui.set(locale);
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(q("#settings-shortcut").title, name);
      assert.equal(q("#case-scenario").value, "My own text");
      assert.equal(q(".case-name").textContent, "Tests");
      assert.equal(q(".live-event p").textContent, "Results");
      assert.ok(q(".case-card").textContent.includes("Settings"));
      assert.equal(w.localStorage.getItem("evowl.displayLanguage"), locale);
    }
  } finally {
    w.close();
  }
});

test("all five rows use the same 50 trials, including old runs with a fixed k", () => {
  const counts = [5, 5, 4, 4, 3, 3, 2, 2, 1, 0];
  const run = {
    mode: "live",
    config: { k: 1, trials: 5 },
    cases: counts.map((_, i) => ({ id: String(i) })),
    trials: counts.flatMap((n, i) =>
      rows(
        String(i),
        Array.from({ length: 5 }, (_, j) => (j < n ? "pass" : "fail")),
      ),
    ),
  };
  const snapshot = structuredClone(run);
  const scores = reliabilitySeries(run).rows;
  assert.deepEqual(
    scores.map((r) => [
      r.k,
      Math.round(r.passAtK * 100),
      Math.round(r.passPowerK * 100),
      r.eligibleCases,
    ]),
    [
      [1, 58, 58, 10],
      [2, 76, 40, 10],
      [3, 84, 30, 10],
      [4, 88, 24, 10],
      [5, 90, 20, 10],
    ],
  );
  assert.deepEqual(run, snapshot);
  delete run.config.trials;
  assert.deepEqual(reliabilitySeries(run).rows, scores);
});
test("shrinking coverage, missing rows and a true zero stay distinct", () => {
  const run = {
    mode: "live",
    config: { trials: 5 },
    cases: [{ id: "a" }, { id: "b" }],
    trials: [
      ...rows("a", ["fail", "fail", "fail", "inconclusive", "pending"]),
      ...rows("b", ["pass", "pass"]),
    ],
  };
  assert.deepEqual(
    reliabilitySeries(run).rows.map((r) => [
      r.eligibleCases,
      r.passAtK,
      r.passPowerK,
    ]),
    [
      [2, 0.5, 0.5],
      [2, 0.5, 0.5],
      [1, 0, 0],
      [0, null, null],
      [0, null, null],
    ],
  );
  const d = new JSDOM(resultView(run).meta).window.document;
  assert.equal(d.querySelector('[data-k="4"] td').textContent, "—");
  assert.equal(d.querySelector('[data-k="3"] td').textContent, "0.0%");
  assert.match(summaryCSV(run), /"3","0","0","0","0","0","0","0","","","",""/);
  assert.equal(
    reliabilitySeries({ config: { trials: 30 }, trials: [] }).rows.length,
    30,
  );
  assert.equal(
    reliabilitySeries({ trials: rows("x", ["pass"]) }).rows.length,
    1,
  );
});

test("a single trial shows the same rate in both chart columns in Results and HTML", () => {
  const run = {
    cases: [{ id: "a" }, { id: "b" }, { id: "c" }],
    trials: [
      ...rows("a", ["pass"]),
      ...rows("b", ["fail"]),
      ...rows("c", ["inconclusive"]),
    ],
    mode: "live",
    config: { trials: 1 },
    status: "completed",
  };
  for (const html of [
    resultView(run).meta,
    htmlReport(run),
    htmlReport(run, "zh-CN"),
    htmlReport(run, "ja"),
  ]) {
    const w = new JSDOM(html).window;
    const chart = w.document.querySelector(".scores > .ev-chart");
    assert.match(chart.textContent, /pass@1/);
    assert.match(chart.textContent, /pass\^1/);
    assert.equal(chart.querySelectorAll("tbody tr").length, 1);
    assert.deepEqual(
      [...chart.querySelectorAll("tbody td")].map((c) => c.textContent),
      ["50.0%", "50.0%", "2/3"],
    );
    assert.equal(chart.querySelectorAll("i b").length, 2);
    w.close();
  }
  for (const [status, value] of [
    ["pass", "100.0%"],
    ["fail", "0.0%"],
    ["inconclusive", "—"],
  ]) {
    const w = new JSDOM(
      resultView({ ...run, cases: [{ id: "a" }], trials: rows("a", [status]) })
        .meta,
    ).window;
    assert.deepEqual(
      [
        ...w.document.querySelectorAll(".scores > .ev-chart td:not(.ev-count)"),
      ].map((c) => c.textContent),
      [value, value],
    );
    w.close();
  }
});
