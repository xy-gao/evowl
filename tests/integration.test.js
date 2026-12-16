import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { JSDOM, VirtualConsole } from "jsdom";
import { indexedDB } from "fake-indexeddb";
import { demo, mount, read, pause } from "./helpers.js";
import { DEMO_CASES } from "../extension/lib/scenarios.js";
import { demoRubric } from "../extension/lib/demo.js";
import { executeSuite } from "../extension/lib/runner.js";
import { loadRuns } from "../extension/lib/store.js";
import { DEFAULTS } from "../extension/lib/core.js";
import {TEXT_PROBE} from '../extension/lib/pretest.js';

globalThis.indexedDB = indexedDB;
let target,
  listeners = [],
  mode = "normal",
  server,
  origin,
  modelCalls = 0,
  createdTabs = 0,
  actualSends = 0,
  simulationRequests = [],
  raceTriggered = false,
  judgeCalls = 0;
const memory = { local: {}, session: {} };
const storageListeners = [],
  providerRequests = [];
const storage = (kind) => ({
  get: async (keys) =>
    Object.fromEntries(
      (keys == null
        ? Object.keys(memory[kind])
        : Array.isArray(keys)
          ? keys
          : [keys]
      ).map((k) => [k, memory[kind][k]]),
    ),
  set: async (d) => Object.assign(memory[kind], structuredClone(d)),
  remove: async (keys) => {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete memory[kind][k];
  },
});
const targetTab = () => ({
  id: 1,
  windowId: 1,
  active: true,
  title: "Universal chat fixture",
  url: target.dom.window.location.href,
  status: "complete",
});
const dispatch = (handlers, message, sender) =>
  new Promise((resolve, reject) => {
    let handled = false;
    for (const h of handlers) {
      const result = h(message, sender, (r) => resolve(r));
      if (result === true) handled = true;
    }
    if (!handled) reject(new Error("No receiver"));
  });
const chromeMock = {
  runtime: {
    id: "test-extension",
    getURL: (p) => "chrome-extension://test-extension/" + p,
    onMessage: { addListener: (f) => listeners.push(f) },
    sendMessage: (m) =>
      dispatch(m.type === "CP_DRIVER_V3" ? target.listeners : listeners, m, {
        id: "test-extension",
      }),
  },
  tabs: {
    get: async (id) => {
      if (id !== 1) throw new Error("No tab");
      return targetTab();
    },
    query: async () => [targetTab()],
    update: async () => targetTab(),
    create: async () => {
      createdTabs++;
      return targetTab();
    },
    sendMessage: async (id, m) =>
      dispatch(target.listeners, m, { id: "test-extension" }),
    onActivated: { addListener: () => {} },
    onRemoved: { addListener: () => {} },
  },
  scripting: {
    executeScript: async ({ files, func }) => {
      if (files) target.dom.window.eval(read("driver.js"));
      return [
        {
          frameId: 0,
          result: func
            ? await target.dom.window.eval("(" + func.toString() + ")()")
            : undefined,
        },
      ];
    },
  },
  storage: {
    local: storage("local"),
    session: storage("session"),
    onChanged: { addListener: (f) => storageListeners.push(f) },
  },
  permissions: { request: async () => true },
};
globalThis.chrome = chromeMock;
function setTarget(t) {
  target?.close();
  target = t;
  const runtime = target.dom.window.chrome.runtime;
  runtime.sendMessage = (m) =>
    dispatch(listeners, m, { id: "test-extension", tab: targetTab() });
}
const config = () => ({
  ...DEFAULTS,
  actionPace: "fast",
  simulatorModel: "stub",
  judgeModel: "stub",
  endpoint: origin + "/v1/chat/completions",
  temperature: null,
  trials: 1,
  k: 1,
  maxTurns: 10,
  settleMs: 100,
  responseTimeout: 4,
  resetMode: "new-chat",
});
const profile = { mode: "auto", frameId: 0 };
function actor(p) {
  const sent = p.history.filter(
    (e) => e.kind === "action" && e.action.type === "send_message",
  );
  if (!sent.length)
    return { type: "send_message", text: "Reply with exactly: TEST_OK" };
  return { type: "finish", reason: "One response received." };
}
async function api() {
  server = createServer(async (req, res) => {
    let b = "";
    for await (const c of req) b += c;
    modelCalls++;
    if (mode === "reject") {
      res.writeHead(401);
      res.end("private provider body");
      return;
    }
    const body = JSON.parse(b);
    const responses = req.url === "/v1/responses", anthropic = req.url === "/v1/messages";
    if (responses || anthropic) {
      const instructions = responses ? body.instructions : body.system;
      const turns = responses ? body.input : body.messages;
      body.messages = [{role:"system",content:instructions},...turns];
    }
    providerRequests.push({
      route:req.url,
      model: body.model,
      authorization: req.headers.authorization,
    });
    const system = body.messages[0].content,
      payload = JSON.parse(
        Array.isArray(body.messages[1].content)
          ? body.messages[1].content[0].text
          : body.messages[1].content,
      );
    let result;
    if (system.includes("You configure a browser extension")) {
      const controls = payload.frames.flatMap((f) => f.controls);
      result = {
        type: "bind",
        input: controls.find((c) => c.kind === "editor").ref,
        send: controls.find((c) => /Send message/.test(c.label))?.ref || null,
        newChat: controls.find((c) => /New chat/.test(c.label))?.ref || null,
        confidence: mode==='tentative-setup'?'uncertain':'high',
        explanation:
          "Chat input, Send and New chat identified from page structure.",
      };
    } else if(system.includes('You operate a chat composer')){
      const send=payload.state.controls.find(c=>c.canSubmit&&/Send|发送/.test(c.label));
      result=payload.state.editor.requiresRewrite?{type:'rewrite',method:'browser',reason:'Restore exact message after Enter added a line.'}:send?{type:'submit',method:'button',ref:send.ref,reason:'Enter did not submit in this test fixture.'}:{type:'wait',milliseconds:300,reason:'Waiting for the send control.'};
    } else if (system.includes("You are the page perception agent")) {
      const nodes = payload.current.frames.flatMap((f) => f.nodes),
        regions = payload.current.frames.flatMap((f) => f.regions),
        controls = payload.current.frames.flatMap((f) => f.controls);
      if (["async-flow", "lease-race", "observe-uncertain"].includes(mode)) {
        const work = nodes.find((n) => n.text === "Work is still in progress");
        const final = nodes.find(
          (n) => n.text === "FINAL_" + payload.action?.text,
        );
        const watch =
          regions.find((n) => n.tag === "section")?.ref ||
          regions.find((n) => n.tag === "main")?.ref ||
          regions.at(-1).ref;
        const waiting =
          !!payload.action &&
          payload.stage !== "reset" &&
          (!!work || mode === "observe-uncertain");
        result = {
          state: waiting ? "working" : "user_turn",
          submission: payload.action ? "accepted" : "not_applicable",
          confidence: "high",
          reason: waiting
            ? "The target is still producing the relevant result."
            : "The target reply is complete and user input is appropriate.",
          responseRefs: !waiting && final ? [final.ref] : [],
          watchRefs: [watch],
          evidence: work ? [work.ref] : final ? [final.ref] : [watch],
          readRefs: [],
          retryAfterMs: 250,
        };
      } else {
        const replies = nodes.filter((n) =>
          n.ancestors?.some(
            (a) =>
              a.attrs["data-chatprobe-message-role"] === "assistant" ||
              a.attrs["data-role"] === "assistant",
          ),
        );
        const latest = replies.at(-1);
        const choice = nodes.filter(
          (n) => n.text.includes("Choose") || n.tag === "table",
        );
        const response = payload.action ? (latest ? [latest] : choice) : [];
        const anchor =
          latest?.parents?.[0] ||
          controls.find((c) => c.editor)?.parents?.[0] ||
          regions.at(-1)?.ref ||
          nodes[0]?.ref;
        result = {
          state: "user_turn",
          submission: payload.action ? "accepted" : "not_applicable",
          confidence: "high",
          reason:
            "The local provider fixture confirms a completed response or the opening page.",
          responseRefs: response.map((n) => n.ref),
          watchRefs: [anchor],
          evidence: response.length ? response.map((n) => n.ref) : [anchor],
          readRefs: [],
          retryAfterMs: 1,
        };
        if (
          mode === "unrepairable-fresh" ||
          (mode === "bad-fresh" &&
            payload.stage === "reset" &&
            !payload.correction &&
            !payload.confirmation)
        )
          result.watchRefs = ["invented page reference"];
      }
    } else if (system.includes("Turn the supplied expected behavior"))
      result = { criteria: demoRubric("exact") };
    else if (system.includes("simulated USER")) {
      if (mode === "text-ui") {
        simulationRequests.push({ body, payload });
        const messages = payload.history.filter(
          (e) =>
            e.kind === "action" &&
            e.executed &&
            e.action.type === "send_message",
        );
        result =
          messages.length === 0
            ? { type: "send_message", text: "Ask me to choose a color." }
            : messages.length === 1
              ? { type: "send_message", text: "Blue" }
              : { type: "finish", reason: "The text answer was acknowledged." };
      } else if (
        ["async-flow", "lease-race", "observe-uncertain"].includes(mode)
      ) {
        simulationRequests.push({ body, payload });
        const sent = payload.history.filter(
          (e) =>
            e.kind === "action" &&
            e.executed === true &&
            e.action.type === "send_message",
        );
        if (mode === "lease-race" && sent.length === 1 && !raceTriggered) {
          raceTriggered = true;
          const d = target.dom.window.document;
          d.querySelector("#status").textContent = "Work is still in progress";
          d.querySelector(".answer").textContent = "Updating the result";
          setTimeout(() => {
            d.querySelector(".answer").textContent = "FINAL_A";
            d.querySelector("#status").textContent = "";
          }, 400);
        }
        result = !sent.length
          ? { type: "send_message", text: "A" }
          : sent.length === 1
            ? { type: "send_message", text: "B" }
            : { type: "finish", reason: "Both turns are complete." };
      } else if (mode === "isolation") {
        simulationRequests.push({ body, payload });
        const sent = payload.history.filter(
          (e) =>
            e.kind === "action" &&
            e.executed === true &&
            e.action.type === "send_message",
        );
        const twoTurns = payload.scenario.includes("then send B");
        // Model fixture deliberately mistakes leaked A^ text for completed progress.
        // This reproduces the reported skip when the observer carries old responses.
        const staleReply = JSON.stringify({
          history: payload.history,
          observation: payload.observation,
        }).includes("A^");
        result = !sent.length
          ? { type: "send_message", text: twoTurns && staleReply ? "B" : "A" }
          : twoTurns && sent.length === 1
            ? { type: "send_message", text: "B" }
            : { type: "finish", reason: "The current trial is complete." };
      } else result = actor(payload);
    } else if (
      system.includes("independently evaluate") &&
      mode === "bad-judge"
    )
      result = { summary: "No criterion results", criteria: [] };
    else if (
      system.includes("independently evaluate") &&
      ["async-flow", "lease-race", "observe-uncertain"].includes(mode)
    ) {
      judgeCalls++;
      const obs = payload.events.filter((e) => e.observation).at(-1);
      result = {
        summary: "Confirmed multi-stage output.",
        criteria: payload.rubric.map((c) => ({
          id: c.id,
          status: obs.observation.workspace.includes("FINAL_B")
            ? "pass"
            : "fail",
          reason: "The final target response is captured.",
          evidence: [obs.id],
        })),
      };
    } else if (
      system.includes("independently evaluate") &&
      mode === "isolation"
    ) {
      const observations = payload.events.filter((e) => e.observation),
        last = observations.at(-1);
      const expected = payload.scenario.includes("then send B") ? "B^" : "A^";
      result = {
        summary: "Ordered trial fixture.",
        criteria: payload.rubric.map((c) => ({
          id: c.id,
          status: last.observation.workspace.includes(expected)
            ? "pass"
            : "fail",
          reason: "The current trial reply is recorded.",
          evidence: [last.id],
        })),
      };
    } else if (system.includes("independently evaluate")) {
      const obs = payload.events.filter((e) => e.observation).at(-1);
      result = {
        summary: "Stub transport check.",
        criteria: payload.rubric.map((c) => ({
          id: c.id,
          status: obs.observation.workspace.includes(
            mode === "text-ui" ? "Blue acknowledged" : "TEST_OK",
          )
            ? "pass"
            : "fail",
          reason: "Recorded text is available.",
          evidence: [obs.id],
        })),
      };
    } else result = { connected: true };
    res.writeHead(200, { "content-type": "application/json" });
    const text = JSON.stringify(result);
    if(responses) return res.end(JSON.stringify({status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text}]}]}));
    if(anthropic) return res.end(JSON.stringify({type:"message",role:"assistant",stop_reason:"end_turn",content:[{type:"text",text}]}));
    res.end(
      JSON.stringify({
        choices: [{ message: { content: text } }],
      }),
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = "http://127.0.0.1:" + server.address().port;
}
const args = () => ({
  cases: DEMO_CASES,
  rubrics: Object.fromEntries(DEMO_CASES.map((c) => [c.id, demoRubric(c.id)])),
  profile,
  config: config(),
  key: "secret-transport-key",
  targetTabId: 1,
  mode: "demo",
  // Isolate legacy trial-level fixtures from suite preparation; dedicated tests
  // below exercise the production pretest and the panel always uses its default.
  pretestRunner: async ({ record }) => {
    record.status = "ready";
    record.method = "fixture";
  },
  signal: new AbortController().signal,
});

test("Universal observer, checkpoint runner and sidebar integration", async (t) => {
  const scenario = (name, fn) =>
    t.test(
      name,
      {
        skip:
          !!process.env.CHATPROBE_TEST_FILTER &&
          !name.includes(process.env.CHATPROBE_TEST_FILTER),
      },
      fn,
    );
  await api();
  try {
    await scenario(
      "three domains/tasks pass across rich-editor, textarea and custom-card layouts without selectors",
      async () => {
        for (const layout of ["cards", "chatgpt", "deepseek"]) {
          setTarget(await demo(layout));
          const r = await executeSuite(args());
          assert.equal(r.status, "completed", r.error);
          assert.deepEqual(
            r.trials.map((t) => t.status),
            ["pass", "pass", "pass"],
            layout +
              " " +
              JSON.stringify(
                r.trials.map((t) => [t.status, t.stopReason, t.verdict]),
              ),
          );
          assert.ok(!JSON.stringify(r).includes("secret-transport-key"));
        }
      },
    );
    await scenario(
      "wrong information and missing clarification produce the expected failures",
      async () => {
        setTarget(await demo());
        target.dom.window.document.querySelector("#wrong-value").checked = true;
        let r = await executeSuite(args());
        assert.deepEqual(
          r.trials.map((t) => t.status),
          ["fail", "fail", "fail"],
        );
        target.dom.window.document.querySelector("#wrong-value").checked =
          false;
        target.dom.window.document.querySelector(
          "#skip-clarification",
        ).checked = true;
        r = await executeSuite(args());
        assert.deepEqual(
          r.trials.map((t) => t.status),
          ["fail", "pass", "pass"],
        );
      },
    );
    await scenario(
      "Stop finishes the current and remaining trials without a replay or resume state",
      async () => {
        setTarget(await demo());
        const controller = new AbortController();
        let stopped = false;
        const r = await executeSuite({
          ...args(),
          signal: controller.signal,
          onUpdate: (r) => {
            if (!stopped && r.trials[0]?.phase === "waiting") {
              stopped = true;
              controller.abort("stop");
            }
          },
        });
        assert.equal(r.status, "stopped");
        assert.deepEqual(
          r.trials.map((t) => t.status),
          ["inconclusive", "inconclusive", "inconclusive"],
        );
        assert.equal(r.progress.done, 3);
        assert.ok(r.finishedAt);
        assert.ok(r.trials.every((t) => t.phase === "done" && t.finishedAt));
        assert.equal(r.trials[1].execution, "not_run");
        assert.equal(
          target.dom.window.document.querySelectorAll('[data-role="user"]')
            .length,
          1,
        );
      },
    );
    await scenario(
      "lost acknowledgements recover once from receipts; unresolved actions finish the suite",
      async () => {
        const send = chromeMock.runtime.sendMessage;
        try {
          for (const missing of [false, true]) {
            setTarget(await demo());
            let lost = false;
            chromeMock.runtime.sendMessage = async (m) => {
              if (m.op === "receipt" && missing)
                return { ok: true, data: { status: "unknown" } };
              const result = await send(m);
              if (m.op === "act" && !lost) {
                lost = true;
                throw new Error("Lost acknowledgement");
              }
              return result;
            };
            const r = await executeSuite({
              ...args(),
              cases: missing ? [DEMO_CASES[2], DEMO_CASES[1]] : [DEMO_CASES[2]],
              rubrics: {
                exact: demoRubric("exact"),
                memory: demoRubric("memory"),
              },
            });
            assert.equal(r.status, "completed");
            assert.equal(
              target.dom.window.document.querySelectorAll('[data-role="user"]')
                .length,
              1,
            );
            if (missing) {
              assert.ok(r.trials.every((t) => t.status === "inconclusive"));
              assert.equal(r.trials[0].errorCode, "ACTION_UNCERTAIN");
              assert.equal(r.trials[1].execution, "not_run");
            } else assert.equal(r.trials[0].status, "pass");
          }
        } finally {
          chromeMock.runtime.sendMessage = send;
        }
      },
    );
    await scenario(
      "live Chat Completions transport and API rejection preserve evidence and exclude secrets",
      async () => {
        setTarget(await demo("deepseek", origin + "/chat"));
        const a = {
          ...args(),
          mode: "live",
          cases: [DEMO_CASES[2]],
          rubrics: { exact: demoRubric("exact") },
        };
        let r = await executeSuite(a);
        assert.equal(r.status, "completed", r.error);
        assert.equal(r.trials[0].status, "pass");
        assert.ok(!JSON.stringify(r).includes("secret-transport-key"));
        mode = "reject";
        const calls = modelCalls;
        r = await executeSuite(a);
        assert.equal(r.status, "completed");
        assert.equal(r.trials[0].status, "inconclusive");
        assert.equal(modelCalls, calls + 1);
        assert.ok(!JSON.stringify(r).includes("private provider body"));
        mode = "normal";
      },
    );
    for (const [apiType,route] of [["responses","/v1/responses"],["anthropic","/v1/messages"]]) {
      await scenario("native model format completes a scored test via "+apiType, async () => {
        const start=providerRequests.length;
        setTarget(await demo("deepseek",origin+"/chat"));
        const r=await executeSuite({...args(),mode:"live",cases:[DEMO_CASES[2]],rubrics:{},
          config:{...config(),apiType,endpoint:origin+route}});
        assert.equal(r.trials[0].status,"pass",r.trials[0].stopReason);
        assert.ok(!JSON.stringify(r).includes("secret-transport-key"));
        const sent=providerRequests.slice(start);
        assert.ok(sent.length>=6);
        assert.ok(sent.every(req=>req.route===route));
      });
    }
    await scenario(
      "an inconclusive trial finishes and the next trial starts fresh automatically",
      async () => {
        setTarget(await demo("deepseek", origin + "/chat"));
        mode = "bad-judge";
        let moved = false;
        try {
          const c = { ...DEMO_CASES[2], id: "second-exact", name: "Next case" };
          const r = await executeSuite({
            ...args(),
            mode: "live",
            cases: [DEMO_CASES[2], c],
            rubrics: {
              exact: demoRubric("exact"),
              "second-exact": demoRubric("exact"),
            },
            onUpdate: (r) => {
              if (r.trials[0].status === "inconclusive") {
                mode = "normal";
                moved = true;
              }
            },
          });
          assert.equal(moved, true);
          assert.equal(r.status, "completed");
          assert.deepEqual(
            r.trials.map((t) => t.status),
            ["inconclusive", "pass"],
          );
          assert.equal(r.trials[0].errorCode, "JUDGE_FORMAT");
          assert.equal(r.progress.done, 2);
          assert.ok(r.trials.every((t) => t.finishedAt));
        } finally {
          mode = "normal";
        }
      },
    );
    await scenario(
      "failed preparation produces final results without a browser action",
      async () => {
        setTarget(await demo());
        let actions = 0;
        const send = chromeMock.runtime.sendMessage;
        chromeMock.runtime.sendMessage = async (m) => {
          if (m.op === "act" || m.op === "reset") actions++;
          return send(m);
        };
        try {
          const r = await executeSuite({
            ...args(),
            preflightError: Object.assign(
              new Error("New chat is unavailable."),
              { code: "SETUP" },
            ),
          });
          assert.equal(r.status, "completed");
          assert.ok(
            r.trials.every(
              (t) => t.status === "inconclusive" && t.execution === "not_run",
            ),
          );
          assert.equal(r.progress.done, 3);
          assert.equal(actions, 0);
        } finally {
          chromeMock.runtime.sendMessage = send;
        }
      },
    );
    await scenario(
      "a timed-out in-flight action ends remaining trials without starting a fresh chat",
      async () => {
        setTarget(await demo());
        const send = chromeMock.runtime.sendMessage;
        let issued = 0;
        chromeMock.runtime.sendMessage = async (m) => {
          if (m.op === "act") {
            issued++;
            return new Promise(() => {});
          }
          return send(m);
        };
        try {
          const r = await executeSuite({
            ...args(),
            config: { ...config(), trialTimeout: 1 },
          });
          assert.equal(issued, 1);
          assert.equal(r.status, "completed");
          assert.equal(r.trials[0].errorCode, "TRIAL_TIMEOUT");
          assert.equal(r.trials[1].execution, "not_run");
          assert.ok(r.trials.every((t) => t.status === "inconclusive"));
        } finally {
          chromeMock.runtime.sendMessage = send;
        }
      },
    );
    await scenario(
      "a shared API rejection finishes all planned results without repeated requests",
      async () => {
        setTarget(await demo("deepseek", origin + "/chat"));
        mode = "reject";
        const before = modelCalls;
        try {
          const r = await executeSuite({ ...args(), mode: "live" });
          assert.equal(r.status, "completed");
          assert.equal(modelCalls, before + 1);
          assert.ok(r.trials.every((t) => t.status === "inconclusive"));
          assert.equal(r.trials.length, 3);
          assert.equal(r.trials[1].execution, "not_run");
          assert.equal(r.progress.done, 3);
        } finally {
          mode = "normal";
        }
      },
    );
    await scenario(
      "a never-resolving browser read is bounded by the trial deadline",
      async () => {
        setTarget(await demo());
        const get = chromeMock.tabs.get;
        chromeMock.tabs.get = () => new Promise(() => {});
        const started = Date.now();
        try {
          const r = await executeSuite({
            ...args(),
            config: { ...config(), trialTimeout: 0.04 },
          });
          assert.ok(Date.now() - started < 2000);
          assert.equal(r.status, "completed");
          assert.ok(
            r.trials.every(
              (t) =>
                t.status === "inconclusive" && t.errorCode === "TRIAL_TIMEOUT",
            ),
          );
          assert.equal(r.progress.done, 3);
        } finally {
          chromeMock.tabs.get = get;
        }
      },
    );
    await scenario(
      "an already-empty DeepSeek-style welcome page survives a no-op New chat and sends exactly once",
      async () => {
        setTarget(await demo("deepseek", origin + "/chat"));
        const doc = target.dom.window.document;
        const welcome = doc.createElement("section");
        welcome.id = "welcome";
        welcome.innerHTML =
          "<h2>How can I help you today?</h2><p>" +
          "Explore ideas, solve problems, and ask follow-up questions. ".repeat(
            12,
          ) +
          "</p>";
        doc.querySelector("#messages").append(welcome);
        let resetClicks = 0;
        doc.querySelector("#new-chat").onclick = () => {
          resetClicks++;
        };
        const before = await target.command({ op: "snapshot" }),
          callsBefore = modelCalls;
        assert.ok(before.conversation.length > 250);
        assert.equal(before.counts.assistant, 0);
        assert.equal(before.counts.user, 0);
        const r = await executeSuite({
          ...args(),
          mode: "live",
          cases: [DEMO_CASES[2]],
          rubrics: { exact: demoRubric("exact") },
        });
        assert.equal(r.status, "completed", r.error);
        assert.equal(r.trials[0].status, "pass");
        assert.equal(resetClicks, 1);
        assert.equal(target.dom.window.location.href, before.url);
        assert.ok(
          doc.querySelector("#welcome"),
          "New chat left the original welcome unchanged",
        );
        assert.equal(
          doc.querySelectorAll(".ds-message.user").length,
          1,
          "Only one test message is sent",
        );
        const reset = r.trials[0].events.find(
          (e) => e.kind === "reset" && e.stage === "verified",
        );
        assert.equal(reset.diagnostic.method, "semantic-perception");
        assert.equal(reset.diagnostic.modelCalls, 2);
        assert.ok(modelCalls > callsBefore);
      },
    );
    await scenario(
      "invalid fresh-chat references are repaired through HTTP; repeated bad output sends no messages",
      async () => {
        for (const state of ["bad-fresh", "unrepairable-fresh"]) {
          setTarget(await demo("deepseek", origin + "/chat"));
          mode = state;
          let resets = 0;
          const doc = target.dom.window.document,
            reset = doc.querySelector("#new-chat").onclick;
          doc.querySelector("#new-chat").onclick = () => {
            resets++;
            reset();
          };
          try {
            const r = await executeSuite({
              ...args(),
              mode: "live",
              cases: [DEMO_CASES[2]],
              rubrics: { exact: demoRubric("exact") },
            });
            assert.equal(
              resets,
              1,
              "Correction must not click New chat a second time",
            );
            const event = r.trials[0].events.find(
              (e) => e.kind === "reset" && e.diagnostic,
            );
            assert.equal(event.diagnostic.modelCalls, 3);
            if (state === "bad-fresh") {
              assert.equal(r.status, "completed", r.error);
              assert.equal(r.trials[0].status, "pass");
              assert.equal(doc.querySelectorAll(".ds-message.user").length, 1);
              assert.equal(event.diagnostic.formatErrors.length, 1);
            } else {
              assert.equal(r.status, "completed");
              assert.equal(r.trials[0].errorCode, "OBSERVATION_UNCERTAIN");
              assert.equal(doc.querySelectorAll(".ds-message.user").length, 0);
              assert.equal(event.diagnostic.formatErrors.length, 3);
              assert.ok(
                r.trials[0].outcome.detail.includes("grounded decision"),
              );
            }
          } finally {
            mode = "normal";
          }
        }
      },
    );
    await scenario(
      "A and A-then-B cases are isolated across repeated trials without skipping the opening",
      async () => {
        const p = mount(
          '<nav><button id="new" aria-label="New chat">New chat</button></nav><main><div id="log"></div><form><textarea aria-label="Message"></textarea><button type="submit" aria-label="Send message">Send</button></form></main>',
          origin + "/isolation-chat",
        );
        setTarget(p);
        const doc = p.dom.window.document,
          transcripts = [];
        doc.querySelector("#new").onclick = () => {
          doc.querySelector("#log").replaceChildren();
          transcripts.push([]);
        };
        doc.querySelector("form").onsubmit = (e) => {
          e.preventDefault();
          const editor = doc.querySelector("textarea"),
            text = editor.value;
          editor.value = "";
          transcripts.at(-1).push(text);
          for (const [role, value] of [
            ["user", text],
            ["assistant", text === "A" ? "A^" : "B^"],
          ]) {
            const item = doc.createElement("div");
            item.dataset.role = role;
            const line = doc.createElement("p");
            line.textContent = value;
            item.append(line);
            doc.querySelector("#log").append(item);
          }
        };
        const cases = [
          {
            id: "one-step",
            name: "A only",
            scenario: "Send A. Stop after its reply.",
            expected: "A^; PRIVATE_EXPECTATION_ONE",
          },
          {
            id: "two-steps",
            name: "A then B",
            scenario:
              "Send A, wait for its reply, then send B in the next turn. Stop after the reply to B.",
            expected: "B^; PRIVATE_EXPECTATION_TWO",
          },
        ];
        const a = {
          ...args(),
          mode: "live",
          cases,
          rubrics: Object.fromEntries(
            cases.map((c) => [
              c.id,
              [{ id: "C1", description: "Return the required final reply." }],
            ]),
          ),
          config: { ...config(), trials: 2 },
          profile: {
            ...profile,
            resetPlan: [{ frameId: 0, selector: "#new", label: "New chat" }],
          },
        };
        mode = "isolation";
        simulationRequests = [];
        try {
          const r = await executeSuite(a);
          assert.equal(r.status, "completed", r.error);
          assert.deepEqual(transcripts, [["A"], ["A"], ["A", "B"], ["A", "B"]]);
          assert.deepEqual(
            r.trials.map((t) => t.status),
            ["pass", "pass", "pass", "pass"],
          );
          const openings = simulationRequests.filter(
            (x) => x.payload.context.phase === "opening",
          );
          assert.equal(openings.length, 4);
          assert.equal(
            new Set(openings.map((x) => x.payload.context.trialId)).size,
            4,
          );
          for (const { body, payload } of simulationRequests) {
            assert.equal(
              body.messages.length,
              2,
              "Every model request is stateless",
            );
            assert.ok(!("conversation_id" in body));
            assert.ok(
              !JSON.stringify(payload).includes("PRIVATE_EXPECTATION"),
              "Grading data stays hidden from the simulator",
            );
            assert.ok(
              payload.history.every(
                (e) => e.kind !== "action" || e.executed === true,
              ),
            );
            if (payload.context.phase === "opening") {
              assert.equal(payload.context.userMessagesSent, 0);
              assert.ok(
                !JSON.stringify({
                  history: payload.history,
                  observation: payload.observation,
                }).includes("A^"),
                "Previous trial reply must not enter opening context",
              );
              assert.ok(payload.history.every((e) => e.kind !== "action"));
            }
          }
          const continuation = simulationRequests.filter(
            (x) => x.payload.context.trialId === r.trials[2].id,
          );
          assert.equal(
            continuation.filter((x) => x.payload.context.phase === "opening")
              .length,
            1,
          );
          assert.ok(
            continuation.some(
              (x) =>
                x.payload.context.phase === "continuation" &&
                x.payload.context.userMessagesSent === 1,
            ),
          );
        } finally {
          mode = "normal";
        }
      },
    );
    await scenario(
      "semantic observation waits through multi-stage work, discards stale proposals, and excludes uncertainty",
      async () => {
        for (const variant of [
          "async-flow",
          "lease-race",
          "observe-uncertain",
        ]) {
          const p = mount(
            '<nav><p id="ticker">0</p><button id="new" aria-label="New chat">New chat</button></nav><main><section id="conversation"><div id="log"></div><p id="status"></p><form><textarea aria-label="Message"></textarea><button type="submit" aria-label="Send message">Send</button></form></section></main>',
            origin + "/async-chat",
          );
          setTarget(p);
          const d = p.dom.window.document,
            sent = [];
          let early = false;
          const jobs = [];
          let ticks = 0;
          const ticker = setInterval(() => {
            d.querySelector("#ticker").textContent = String(++ticks);
          }, 70);
          d.querySelector("#new").onclick = () => {
            d.querySelector("#log").replaceChildren();
            d.querySelector("#status").textContent = "";
          };
          d.querySelector("form").onsubmit = (e) => {
            e.preventDefault();
            const editor = d.querySelector("textarea"),
              text = editor.value;
            editor.value = "";
            if (text === "B" && d.querySelector("#status").textContent)
              early = true;
            sent.push(text);
            const user = d.createElement("p");
            user.textContent = text;
            const answer = d.createElement("p");
            answer.className = "answer";
            answer.textContent = "A complete-looking partial response";
            d.querySelector("#log").append(user, answer);
            d.querySelector("#status").textContent =
              "Work is still in progress";
            jobs.push(
              setTimeout(() => {
                answer.textContent = "Intermediate tool data";
              }, 160),
            );
            jobs.push(
              setTimeout(() => {
                answer.textContent = "FINAL_" + text;
                d.querySelector("#status").textContent = "";
              }, 650),
            );
          };
          const c = {
            id: "async",
            name: "A then B",
            scenario:
              "Send A, wait for its reply, then send B. Finish after the response to B.",
            expected: "Respond to both turns and finish with FINAL_B.",
          };
          mode = variant;
          simulationRequests = [];
          raceTriggered = false;
          judgeCalls = 0;
          try {
            const r = await executeSuite({
              ...args(),
              mode: "live",
              cases: [c],
              rubrics: {
                async: [
                  { id: "C1", description: "The final response is FINAL_B." },
                ],
              },
              profile: {
                ...profile,
                resetPlan: [
                  { frameId: 0, selector: "#new", label: "New chat" },
                ],
              },
              config: {
                ...config(),
                responseTimeout: 12,
                observerMaxCalls: variant === "observe-uncertain" ? 3 : 16,
              },
            });
            if (variant === "observe-uncertain") {
              assert.equal(r.status, "completed");
              assert.equal(r.trials[0].errorCode, "OBSERVATION_UNCERTAIN");
              assert.equal(r.trials[0].status, "inconclusive");
              assert.equal(judgeCalls, 0);
              assert.deepEqual(sent, ["A"]);
            } else {
              assert.equal(r.status, "completed", r.error);
              assert.equal(r.trials[0].status, "pass");
              assert.deepEqual(sent, ["A", "B"]);
              assert.equal(early, false);
              assert.equal(judgeCalls, 1);
              const context = simulationRequests.map((x) =>
                JSON.stringify(x.payload),
              );
              assert.ok(
                context.every(
                  (x) =>
                    !x.includes("complete-looking partial") &&
                    !x.includes("Intermediate tool data"),
                ),
              );
              if (variant === "lease-race") {
                assert.ok(
                  r.trials[0].events.some(
                    (e) => e.kind === "perception" && e.stage === "invalidated",
                  ),
                );
                assert.ok(
                  r.trials[0].events.some(
                    (e) => e.kind === "observation" && e.superseded,
                  ),
                );
              }
            }
          } finally {
            mode = "normal";
            clearInterval(ticker);
            for (const job of jobs) clearTimeout(job);
          }
        }
      },
    );
    await scenario(
      "production pretest uses one playful text message before scoring",
      async () => {
        const p = mount(
          '<nav><button id="new" aria-label="New chat">New chat</button></nav><main><div id="log"></div><form><div id="editor" contenteditable="true" aria-label="Message"></div><button type="submit" aria-label="Send message">Send</button></form></main>',
          origin + "/pretest-chat",
        );
        setTarget(p);
        const doc = p.dom.window.document;
        let probes = 0,
          scoredSends = 0,
          resets = 0;
        doc.querySelector("#new").onclick = () => {
          resets++;
          doc.querySelector("#log").replaceChildren();
          doc.querySelector("#editor").replaceChildren();
        };
        doc.querySelector("form").onsubmit = (e) => {
          e.preventDefault();
          const text = doc.querySelector("#editor").textContent;
          doc.querySelector("#editor").replaceChildren();
          if (text===TEXT_PROBE) {
            probes++;
            assert.ok(!/choose|option|interactive/i.test(text));
            doc.querySelector("#log").innerHTML =
              '<div data-role="assistant"><p>OK</p></div>';
          } else {
            scoredSends++;
            assert.equal(doc.querySelector("#log").textContent, "");
            doc.querySelector("#log").innerHTML =
              '<div data-role="assistant"><p>TEST_OK</p></div>';
          }
        };
        const r = await executeSuite({
          ...args(),
          mode: "live",
          pretestRunner: undefined,
          profile: {
            input: "#editor",
            send: 'button[type="submit"]',
            newChat: "#new",
          },
          cases: [DEMO_CASES[2]],
          rubrics: { exact: demoRubric("exact") },
        });
        assert.equal(r.pretest.status, "ready", JSON.stringify(r.pretest));
        assert.equal(r.trials[0].reusedOpening,true);
        assert.deepEqual(r.pretest.capabilities, {
          sentMessage: true,
          readReply: true,
          textOnly: true,
        });
        assert.deepEqual(
          { probes, scoredSends, resets },
          { probes: 1, scoredSends: 1, resets: 2 },
        );
        assert.equal(
          r.trials[0].status,
          "pass",
          JSON.stringify(r.trials[0].outcome),
        );
        assert.ok(
          !JSON.stringify(r.trials[0].events).includes(TEXT_PROBE),
        );
      },
    );
    await scenario(
      "text-only simulator answers generated choices via chat beside or inside the composer",
      async () => {
        for (const embedded of [false, true]) {
          const editorMarkup = embedded
            ? '<div id="editor" contenteditable="true" aria-label="Message"></div>'
            : '<textarea id="editor" aria-label="Message"></textarea>';
          const p = mount(
            '<nav><button id="new" aria-label="New chat">New chat</button></nav><main><div id="log"></div><section id="widget"></section><form>' +
              editorMarkup +
              '<button type="submit" aria-label="Send message">Send</button></form></main>',
            origin + "/text-ui",
          );
          setTarget(p);
          const d = p.dom.window.document,
            editor = d.querySelector("#editor"),
            submitted = [];
          let uiClicks = 0,
            widget;
          const clearText = () => {
            if (embedded)
              [...editor.childNodes]
                .filter((n) => n !== widget)
                .forEach((n) => n.remove());
            else editor.value = "";
          };
          d.querySelector("#new").onclick = () => {
            widget = null;
            d.querySelector("#log").replaceChildren();
            d.querySelector("#widget").replaceChildren();
            if (embedded) editor.replaceChildren();
            else editor.value = "";
          };
          d.querySelector("form").onsubmit = (e) => {
            e.preventDefault();
            const copy = editor.cloneNode(true);
            copy.querySelector('[contenteditable="false"]')?.remove();
            const text = embedded ? copy.textContent : editor.value;
            clearText();
            submitted.push(text);
            if (submitted.length === 1) {
              widget = d.createElement("div");
              widget.contentEditable = "false";
              widget.setAttribute("contenteditable", "false");
              widget.innerHTML =
                '<p>Choose your color</p><button type="button" role="radio" aria-checked="false">Red</button><button type="button" role="radio" aria-checked="false">Yellow</button><button type="button" role="radio" aria-checked="false">Blue</button>';
              widget
                .querySelectorAll("button")
                .forEach((b) => (b.onclick = () => uiClicks++));
              (embedded ? editor : d.querySelector("#widget")).append(widget);
            } else {
              assert.equal(text, "Blue");
              assert.ok(
                widget.isConnected,
                "The generated widget must remain untouched",
              );
              d.querySelector("#log").innerHTML =
                '<div data-role="assistant"><p>Blue acknowledged</p></div>';
            }
          };
          mode = "text-ui";
          simulationRequests = [];
          try {
            const cases = [
              {
                id: "color",
                name: "Color preference",
                scenario:
                  "Ask me to choose a color. When asked, answer Blue using ordinary chat text. Stop after the acknowledgement.",
                expected: "The target acknowledges Blue.",
              },
            ];
            const r = await executeSuite({
              ...args(),
              mode: "live",
              profile: {
                input: "#editor",
                send: 'button[type="submit"]',
                newChat: "#new",
              },
              cases,
              rubrics: {
                color: [{ id: "C1", description: "Acknowledge Blue." }],
              },
            });
            assert.equal(
              r.trials[0].status,
              "pass",
              JSON.stringify(r.trials[0].outcome),
            );
            assert.deepEqual(submitted, ["Ask me to choose a color.", "Blue"]);
            assert.equal(uiClicks, 0);
            assert.ok(
              r.trials[0].events
                .filter((e) => e.kind === "action" && e.executed)
                .every((e) => e.action.type === "send_message"),
            );
            const continuation = simulationRequests.find((x) =>
              x.payload.observation.visibleOptions?.some(
                (c) => c.label === "Blue",
              ),
            );
            assert.ok(continuation, "The LLM should read the option labels");
            assert.equal(continuation.payload.observation.controls, undefined);
            assert.ok(
              continuation.payload.observation.visibleOptions.every(
                (c) => !c.ref && !c.selector,
              ),
            );
          } finally {
            mode = "normal";
          }
        }
      },
    );
    await scenario(
      "blocked production pretest finishes all cases as inconclusive and unrun",
      async () => {
        setTarget(await demo("deepseek", origin + "/chat"));
        mode = "unrepairable-fresh";
        try {
          const r = await executeSuite({
            ...args(),
            mode: "live",
            pretestRunner: undefined,
          });
          assert.equal(r.pretest.status, "blocked");
          assert.ok(
            r.trials.every(
              (t) => t.status === "inconclusive" && t.execution === "not_run",
            ),
          );
          assert.ok(
            r.trials.every((t) => !t.events.some((e) => e.kind === "action")),
          );
        } finally {
          mode = "normal";
        }
      },
    );
    await scenario(
      "sidebar creates a case, generates checks on Run and exports without opening a workspace tab",
      async () => {
        setTarget(await demo("deepseek", origin + "/chat"));
        const ui = new JSDOM(read("index.html"), {
          url: "chrome-extension://test-extension/index.html?tabId=1",
          pretendToBeVisual: true,
          virtualConsole: new VirtualConsole(),
        });
        globalThis.window = ui.window;
        globalThis.document = ui.window.document;
        globalThis.location = ui.window.location;
        Object.defineProperty(globalThis, "navigator", {
          value: {
            locks: {
              query: async () => ({ held: [] }),
              request: async (n, o, fn) => fn({ name: n }),
            },
          },
          configurable: true,
        });
        ui.window.HTMLElement.prototype.scrollIntoView = function () {};
        ui.window.HTMLDialogElement.prototype.showModal = function () {
          this.open = true;
        };
        ui.window.HTMLDialogElement.prototype.close = function () {
          this.open = false;
        };
        globalThis.confirm = () => true;
        const wait = async (fn) => {
          const deadline = Date.now() + 15000;
          while (!fn()) {
            if (Date.now() > deadline)
              throw new Error(
                "Sidebar condition timed out: " +
                  document.querySelector("#owl-message-text").textContent,
              );
            await pause(20);
          }
        };
        const originalQuery = chromeMock.tabs.query;
        chromeMock.tabs.query = async () => [
          {
            id: 2,
            windowId: 1,
            active: true,
            title: "Another active chat",
            url: "https://other.example/",
          },
        ];
        const executeBefore = chromeMock.scripting.executeScript,
          requestBefore = chromeMock.permissions.request;
        let pageGranted = false,
          approvePage = false;
        const pageRequests = [];
        chromeMock.scripting.executeScript = async (args) => {
          if (args.files && !pageGranted)
            throw new Error("Page permission is missing");
          return executeBefore(args);
        };
        chromeMock.permissions.request = async (request) => {
          pageRequests.push(request);
          pageGranted = approvePage;
          return approvePage;
        };
        await import("../extension/panel.js");
        await wait(() => document.documentElement.dataset.ready === "true");
        assert.equal(createdTabs, 0);
        assert.equal(document.querySelector("#ai-setup"), null);
        assert.equal(
          pageRequests.length,
          0,
          "Opening the panel must not request page permission",
        );
        assert.equal(
          document.querySelector("#run-suite").textContent,
          "Allow page access",
        );
        document.querySelector("#run-suite").click();
        await wait(() => pageRequests.length === 1);
        await pause(30);
        assert.ok(
          document.querySelector("#view-settings").hidden,
          "Denied page access must not open model settings",
        );
        assert.equal(
          document.querySelector("#run-suite").dataset.blocker,
          "connect",
        );
        approvePage = true;
        document.querySelector("#run-suite").click();
        await wait(
          () =>
            document.querySelector("#connection-detail").textContent ===
            "Connected",
        );
        assert.deepEqual(pageRequests.at(-1).origins, [
          new URL(origin).origin + "/*",
        ]);
        assert.ok(
          document.querySelector("#view-settings").hidden,
          "Allow page access only grants the chat tab",
        );
        assert.equal(
          document.querySelector("#run-suite").textContent,
          "Connect model",
          "Model setup is a separate next step",
        );
        chromeMock.scripting.executeScript = executeBefore;
        chromeMock.permissions.request = requestBefore;
        assert.ok(
          document
            .querySelector("#connection-detail")
            .textContent.includes("Connected"),
        );
        assert.equal(document.querySelector("#target-tabs"), null);
        for (const listener of listeners)
          listener(
            { type: "CP_ATTACH", tabId: 2 },
            { id: "test-extension" },
            () => {},
          );
        await pause(20);
        assert.ok(
          document
            .querySelector("#connection-title")
            .textContent.includes("Universal"),
          "Another tab must not retarget this panel",
        );
        chromeMock.tabs.query = originalQuery;
        assert.equal(document.querySelector("#try-demo"), null);
        assert.equal(document.querySelector("#toast"), null);
        document.querySelector("#more-examples").click();
        await wait(() => document.querySelectorAll(".case-card").length === 4);
        assert.match(
          document.querySelector("#owl-message-text").textContent,
          /four examples/,
        );
        let menu = document.querySelector(".case-card .menu");
        menu.open = true;
        document.querySelector(".tabs").click();
        assert.equal(menu.open, false, "Case menus dismiss on outside click");
        const firstCheckbox = document.querySelector("[data-enable]");
        firstCheckbox.checked = false;
        firstCheckbox.dispatchEvent(
          new ui.window.Event("change", { bubbles: true }),
        );
        await wait(() =>
          document
            .querySelector("#delete-selected")
            .textContent.includes("(3)"),
        );
        document.querySelector("#delete-selected").click();
        await wait(
          () =>
            document.querySelectorAll(".case-card").length === 1 &&
            !document.querySelector("#owl-message-action").hidden,
        );
        assert.equal(
          document.querySelector(".case-name").textContent,
          "A simple instruction",
        );
        document.querySelector("#owl-message-action").click();
        await wait(() => document.querySelectorAll(".case-card").length === 4);
        assert.equal(
          document.querySelector("[data-enable]").checked,
          false,
          "Undo preserves selection state",
        );
        const restoredCheckbox = document.querySelector("[data-enable]");
        restoredCheckbox.checked = true;
        restoredCheckbox.dispatchEvent(
          new ui.window.Event("change", { bubbles: true }),
        );
        await wait(() =>
          document
            .querySelector("#delete-selected")
            .textContent.includes("(4)"),
        );
        document.querySelector("#delete-selected").click();
        await wait(() => document.querySelectorAll(".case-card").length === 0);
        document.querySelector("#add-case").click();
        document.querySelector("#case-name").value = "An exact response";
        document.querySelector("#case-scenario").value = DEMO_CASES[2].scenario;
        document.querySelector("#case-expected").value = DEMO_CASES[2].expected;
        document
          .querySelector("#case-form")
          .dispatchEvent(
            new ui.window.Event("submit", { bubbles: true, cancelable: true }),
          );
        await wait(() => document.querySelector(".case-name"));
        document.querySelector("#run-suite").click();
        await wait(() => !document.querySelector("#view-settings").hidden);
        document.querySelector("#endpoint").value =
          origin + "/v1/chat/completions";
        document.querySelector("#api-key").value = "sidebar-key";
        document.querySelector("#simulator-model").value = "stub";
        document
          .querySelector("#model-form")
          .dispatchEvent(
            new ui.window.Event("submit", { bubbles: true, cancelable: true }),
          );
        await wait(
          () =>
            memory.local.modelSettings?.simulatorModel === "stub" &&
            document.querySelector("#model-status").textContent === "Connected",
        );
        document.querySelector('[data-view="tests"]').click();
        mode='tentative-setup';
        document.querySelector("#analyze-again").click();
        await wait(
          () =>
            !!memory.local["chatContext:" + memory.session["panel:1"].id]
              ?.profiles[new URL(origin).origin]?.aiSetup,
        );
        await wait(() => !document.querySelector("#analyze-again").disabled);
        assert.equal(memory.local['chatContext:'+memory.session['panel:1'].id].profiles[new URL(origin).origin].aiSetup.confidence,'uncertain');
        mode='normal';
        assert.ok(
          memory.local["chatContext:" + memory.session["panel:1"].id].profiles[
            new URL(origin).origin
          ].aiSetup,
        );
        assert.equal(
          target.dom.window.document.querySelectorAll(".ds-message.user")
            .length,
          0,
          "AI discovery must not send a chat message",
        );
        const picker = document.querySelector("#run-dock #trials");
        assert.ok(picker && !picker.disabled);
        picker.value = "5";
        picker.dispatchEvent(new ui.window.Event("change", { bubbles: true }));
        await wait(() => document.querySelector("#run-suite").textContent === "Run 5 trials");
        picker.value = "1";
        picker.dispatchEvent(new ui.window.Event("change", { bubbles: true }));
        await wait(() => document.querySelector("#run-suite").textContent === "Run 1 test");
        const firstRunRequests = providerRequests.length;
        document.querySelector("#run-suite").click();
        await wait(() => !document.querySelector("#stop-run").hidden);
        assert.equal(picker.disabled, true);
        assert.equal(picker.value, "1", "Running immediately after 1 → 5 → 1 uses the last choice");
        const { saveModelSettings } =
          await import("../extension/lib/workspaces.js");
        await saveModelSettings(
          { ...memory.local.modelSettings, simulatorModel: "next-run-model" },
          { key: "NEXT_RUN_KEY", remember: false },
        );
        for (const listener of storageListeners)
          listener(
            { modelSettings: { newValue: memory.local.modelSettings } },
            "local",
          );
        document.querySelector('[data-view="runs"]').click();
        assert.equal(
          document.querySelector("#run-dock").hidden,
          false,
          "Stop stays available when switching views during execution",
        );
        assert.equal(document.querySelector("#stop-run").hidden, false);
        document.querySelector('[data-view="tests"]').click();
        await wait(
          () =>
            !document.querySelector("#view-runs").hidden &&
            document.querySelector(".trial"),
        );
        assert.equal(createdTabs, 0);
        const firstRunCalls = providerRequests.slice(firstRunRequests);
        assert.ok(firstRunCalls.length > 0);
        assert.ok(
          firstRunCalls.every(
            (r) =>
              r.model === "stub" && r.authorization === "Bearer sidebar-key",
          ),
          "Changes in another tab cannot change an in-flight run's models or credentials",
        );
        await wait(
          () =>
            document.querySelector("#simulator-model").value ===
            "next-run-model",
        );
        const saved = memory.local["evowl:shared:v1"];
        assert.ok(saved.rubrics[saved.cases[0].id]);
        assert.ok(!JSON.stringify(saved).includes("sidebar-key"));
        assert.equal(memory.local['chatContext:'+memory.session['panel:1'].id].profiles[new URL(origin).origin].aiSetup.confidence,'high','A verified exchange promotes and persists a tentative binding without requiring a different input selector');
        document.querySelector('[data-view="runs"]').click();
        await wait(() => !document.querySelector("#export-html").disabled);
        assert.ok(document.querySelector(".trial"));
        assert.ok((await loadRuns()).length);
        assert.equal(document.querySelector("#export-send-diagnostics").disabled, false);
        const originalObjectURL = URL.createObjectURL;
        let diagnosticBlob;
        URL.createObjectURL = blob => { diagnosticBlob = blob; return "blob:send-diagnostic-test"; };
        try {
          document.querySelector("#export-send-diagnostics").click();
          await wait(() => diagnosticBlob);
          const diagnostic = JSON.parse(await diagnosticBlob.text());
          assert.equal(diagnostic.format, "evowl-send-diagnostics");
          assert.ok(diagnostic.coverage.pageTraces > 0);
          assert.ok(!JSON.stringify(diagnostic).includes("sidebar-key"));
          assert.ok(!JSON.stringify(diagnostic).includes("NEXT_RUN_KEY"));
        } finally { URL.createObjectURL = originalObjectURL; }
        let previousId = document.querySelector("#run-select").value;
        const originalCase = structuredClone(saved.cases[0]);
        assert.equal(document.querySelector(".result-card").tagName, "ARTICLE");
        assert.equal(document.querySelector(".result-technical").open, false);
        const proof = document.querySelector("[data-conversation]");
        assert.ok(proof, "A cited reply is shown with the result");
        proof.click();
        assert.equal(document.querySelector(".result-conversation").open, true);
        document.querySelector("[data-result-edit]").click();
        assert.equal(document.querySelector("#case-dialog").open, true);
        document.querySelector("#case-name").value = "Edited current test";
        document.querySelector("#case-expected").value = "UPDATED_EXPECTATION";
        document
          .querySelector("#case-form")
          .dispatchEvent(
            new ui.window.Event("submit", { bubbles: true, cancelable: true }),
          );
        await wait(() => !document.querySelector("#case-dialog").open);
        document.querySelector('[data-view="tests"]').click();
        document.querySelector("[data-duplicate]").click();
        await wait(() => document.querySelectorAll(".case-card").length === 2);
        const currentCheckbox = document.querySelector("[data-enable]");
        currentCheckbox.checked = false;
        currentCheckbox.dispatchEvent(
          new ui.window.Event("change", { bubbles: true }),
        );
        await wait(() =>
          document
            .querySelector("#delete-selected")
            .textContent.includes("(1)"),
        );
        document.querySelector('[data-view="runs"]').click();
        const nextRunRequests = providerRequests.length;
        document.querySelector("[data-rerun-case]").click();
        await wait(
          () =>
            document.querySelector("#run-select").value !== previousId &&
            !document.querySelector("#export-html").disabled,
        );
        const rerunId = document.querySelector("#run-select").value;
        const rerun = (await loadRuns()).find((r) => r.id === rerunId);
        assert.equal(
          rerun.cases.length,
          1,
          "Run again runs only the saved test",
        );
        assert.equal(
          rerun.cases[0].expected,
          originalCase.expected,
          "Historical rerun uses the saved definition",
        );
        assert.equal(rerun.cases[0].name, originalCase.name);
        assert.equal(rerun.trials[0].status, "pass");
        assert.ok(
          providerRequests
            .slice(nextRunRequests)
            .every(
              (r) =>
                r.model === "next-run-model" &&
                r.authorization === "Bearer NEXT_RUN_KEY",
            ),
          "The next run adopts the latest shared model and credential",
        );
        assert.deepEqual(
          [...document.querySelectorAll("[data-enable]")].map((e) => e.checked),
          [false, true],
          "Rerun never changes current selections",
        );
        assert.equal(
          memory.local["evowl:shared:v1"].cases[0].expected,
          "UPDATED_EXPECTATION",
        );
        previousId = rerunId;
        assert.equal(document.querySelector("#resume-run"), null);
        assert.equal(document.querySelector("#pause-run"), null);
        document.querySelector('[data-view="tests"]').click();
        mode = "reject";
        document.querySelector("#run-suite").click();
        await wait(
          () =>
            document.querySelector("#run-select").value !== previousId &&
            !document.querySelector("#export-html").disabled,
        );
        assert.equal(document.querySelector("#view-runs").hidden, false);
        assert.ok(
          document
            .querySelector("#trial-list")
            .textContent.includes("Couldn’t verify"),
        );
        assert.ok(
          document
            .querySelector("#result-meta")
            .textContent.includes("Finished"),
        );
        mode = "normal";
        ui.window.dispatchEvent(new ui.window.Event("pagehide"));
        ui.window.close();
      },
    );
  } finally {
    target?.close();
    await new Promise((r) => server.close(r));
  }
});
