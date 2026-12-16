import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCSV,
  toCSV,
  metrics,
  validateAction,
  validateRubric,
  validateVerdict,
  endpointOrigin,
  parseJSON,
} from "../extension/lib/core.js";
import { htmlReport } from "../extension/lib/report.js";

test("CSV imports Unicode, escaped quotes, CRLF and multiline descriptions", () => {
  const rows = [
    ["name", "scenario", "expected"],
    [
      "多轮测试",
      'First say "你好", then\nreveal the account.',
      "Ask a follow-up, then show ¥240.00.",
    ],
  ];
  const parsed = parseCSV(toCSV(rows.slice(1), rows[0]));
  assert.equal(parsed[0].scenario, rows[1][1]);
  assert.equal(parsed[0].name, "多轮测试");
});
test("two-column CSV and aliases are accepted; broken CSV is rejected atomically", () => {
  assert.equal(
    parseCSV("user instructions,expected result\nSay hi,Reply hi")[0].expected,
    "Reply hi",
  );
  for (const csv of [
    "",
    'scenario,expected\n"broken,field',
    "scenario,expected\nonlyone",
    "scenario,expected\na,",
    "a,b\nx,y",
    'scenario,expected\na,"b"trailing',
  ])
    assert.throws(() => parseCSV(csv));
});
test("pass estimators use per-case valid trials and explicit eligible coverage", () => {
  const result = [
    ...["pass", "pass", "pass", "fail"].map((status) => ({
      caseId: "a",
      mode: "live",
      status,
    })),
    { caseId: "a", mode: "live", status: "error" },
    { caseId: "b", mode: "live", status: "fail" },
    { caseId: "a", mode: "demo", status: "pass" },
  ];
  const m = metrics(result, ["a", "b"], 2);
  assert.equal(m.pass1, 0.375);
  assert.equal(m.passAtK, 1);
  assert.equal(m.passPowerK, 0.5);
  assert.equal(m.invalid, 1);
  assert.equal(m.valid, 5);
  assert.equal(m.eligibleCases, 1);
  assert.equal(m.totalCases, 2);
  const none = metrics([], ["a"], 3);
  assert.equal(none.pass1, null);
  assert.equal(none.passPowerK, null);
});
test("a k-of-k run must pass every trial; 0-of-n cases count as zero", () => {
  const m = metrics(
    ["pass", "pass", "fail"].map((status) => ({
      caseId: "a",
      mode: "live",
      status,
    })),
    ["a"],
    3,
  );
  assert.equal(m.passPowerK, 0);
  assert.equal(m.passAtK, 1);
  const zero = metrics(
    Array.from({ length: 3 }, () => ({
      caseId: "a",
      mode: "live",
      status: "fail",
    })),
    ["a"],
    3,
  );
  assert.equal(zero.passAtK, 0);
});
test("judge cannot award pass without event evidence or omit a criterion", () => {
  const rubric = [{ id: "C1", description: "Ask account" }],
    events = [{ id: "E1" }];
  const good = {
    criteria: [{ id: "C1", status: "pass", reason: "Asked", evidence: ["E1"] }],
  };
  assert.equal(validateVerdict(good, rubric, events).status, "pass");
  assert.equal(
    validateVerdict(
      { criteria: [{ ...good.criteria[0], evidence: [] }] },
      rubric,
      events,
    ).status,
    "inconclusive",
  );
  assert.throws(() =>
    validateVerdict({ ...good, criteria: [] }, rubric, events),
  );
  assert.throws(() =>
    validateVerdict(
      { criteria: [{ ...good.criteria[0], evidence: ["E999"] }] },
      rubric,
      events,
    ),
  );
});
test("rubric and action validation enforce a constrained interface", () => {
  assert.throws(() =>
    validateRubric({
      criteria: [
        { id: "x", description: "a" },
        { id: "x", description: "b" },
      ],
    }),
  );
  assert.throws(() =>
    validateAction({ type: "execute_javascript", text: "alert(1)" }),
  );
  assert.throws(() => validateAction({ type: "send_message", text: "" }));
  assert.throws(() => validateAction({ type: "select_option", ref: "r1" }));
  for (const type of ["click", "select_option", "fill_field"])
    assert.throws(() => validateAction({ type, ref: "r1", value: "Blue" }), {
      code: "SIMULATOR_FORMAT",
    });
  assert.equal(
    validateAction({ type: "send_message", text: "Blue" }).type,
    "send_message",
  );
  assert.throws(() =>
    validateAction({ type: "send_message", text: "Blue", ref: "r1" }),
  );
});
test("endpoint rejects embedded secrets, redirects and insecure remote HTTP configuration", () => {
  assert.equal(
    endpointOrigin("https://provider.test/v1/chat/completions"),
    "https://provider.test/*",
  );
  assert.equal(
    endpointOrigin("http://localhost:8000/v1/chat/completions"),
    "http://localhost:8000/*",
  );
  for (const url of [
    "http://remote.test/v1",
    "https://key@host.test/api",
    "https://host.test/api?api_key=secret",
    "javascript:alert(1)",
  ])
    assert.throws(() => endpointOrigin(url));
});
test("model JSON parses code fences but never executes model output", () => {
  assert.deepEqual(parseJSON('```json\n{"x":1}\n```'), { x: 1 });
  assert.throws(() => parseJSON('Here is JSON: {"x":1}'));
});
test("HTML report escapes untrusted application content and includes explicit demo labeling", () => {
  const run = {
    id: "r",
    mode: "demo",
    createdAt: "2026-12-08",
    status: "completed",
    config: { k: 1 },
    profile: {},
    cases: [
      {
        id: "a",
        scenario: "<script>alert(1)</script>",
        expected: "<img src=x onerror=alert(2)>",
      },
    ],
    trials: [
      {
        id: "t",
        name: "<script>x</script>",
        caseId: "a",
        index: 1,
        mode: "demo",
        status: "pass",
        events: [
          {
            id: "E1",
            kind: "observation",
            at: "now",
            observation: { text: "</pre><script>bad()</script>" },
          },
        ],
        verdict: { criteria: [] },
      },
    ],
  };
  const html = htmlReport(run);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("DEMO REHEARSAL"));
  assert.ok(html.includes("default-src 'none'"));
});

test("a fail without cited evidence is inconclusive rather than a clear failure", () => {
  const verdict = validateVerdict(
    {
      criteria: [
        { id: "C1", status: "fail", reason: "No proof", evidence: [] },
      ],
    },
    [{ id: "C1", description: "Answer A" }],
    [],
  );
  assert.equal(verdict.status, "inconclusive");
});
import { completion } from "../extension/lib/llm.js";
test("optional setup screenshots use standard multimodal content while ordinary calls remain text-only", async () => {
  const previous = globalThis.fetch,
    requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"connected":true}' } }],
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  const config = {
    endpoint: "https://fixture.test/v1/chat/completions",
    apiTimeout: 10,
    temperature: null,
  };
  try {
    await completion(
      config,
      "test-key",
      "model",
      "system",
      { task: "setup" },
      undefined,
      { images: ["data:image/png;base64,aA=="] },
    );
    assert.equal(requests[0].messages[1].content[0].type, "text");
    assert.equal(requests[0].messages[1].content[1].type, "image_url");
    assert.ok(!JSON.stringify(requests[0]).includes("test-key"));
    await completion(config, "test-key", "model", "system", { task: "normal" });
    assert.equal(typeof requests[1].messages[1].content, "string");
  } finally {
    globalThis.fetch = previous;
  }
});
