// Production browser agent + real browser DOM. Only extension transport and the
// model decisions are replaced. No real customer endpoints are involved.
const { chromium } = require("playwright");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
(async () => {
  const base = resolve("extension");
  const server = createServer((req, res) => {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      res.end("<!doctype html><body></body>");
      return;
    }
    const p = resolve(base, "." + req.url);
    if (!p.startsWith(base + "/") || !fs.existsSync(p)) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader("Content-Type", "text/javascript");
    res.end(fs.readFileSync(p));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage(),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await page.evaluate(async () => {
      let drop = false,
        lose = false;
      window.chrome = {
        runtime: {
          id: "test",
          getURL: (p) => "chrome-extension://test/" + p,
          onMessage: { addListener() {} },
        },
        tabs: {
          get: async () => ({
            id: 1,
            url: location.href,
            active: true,
            windowId: 1,
          }),
          sendMessage: async (id, m) => {
            if (drop && m.op === "composer") {
              drop = false;
              throw new Error("port closed");
            }
            if (lose && m.op === "executorSubmit" && m.method === "button") {
              await __chatprobeDriverV3.command(m);
              throw new Error("port closed after click");
            }
            if (lose && m.op === "receipt") {
              lose = false;
              return { ok: true, data: null };
            }
            try {
              return { ok: true, data: await __chatprobeDriverV3.command(m) };
            } catch (e) {
              return { ok: false, error: e.message, code: e.code };
            }
          },
        },
        scripting: {
          executeScript: async ({ func }) => [
            { frameId: 0, result: func ? await func() : undefined },
          ],
        },
      };
      window.dropPort = () => {
        drop = true;
      };
      window.loseAck = () => {
        lose = true;
      };
      await import("/driver.js");
      const { chatAgent } = await import("/lib/chat-agent.js"),
        { pacedBrowser } = await import("/lib/pacing.js"),
        { trialScope } = await import("/lib/outcomes.js");
      window.exercise = async ({
        html,
        profile = {},
        setup,
        decide,
        reset = false,
        drop = false,
        guided = false,
        change,
        action = "Hello from Evowl",
      }) => {
        document.body.innerHTML = html;
        let sends = [],
          warnings = [],
          repairs = [],
          resets = 0,
          choices = 0;
        const w = {
          sent: (value) => sends.push(value),
          wrong: (value) => warnings.push(value),
          reset: () => resets++,
        };
        setup(w);
        const budget = trialScope(null, 18);
        let rawForCleanup;
        try {
          Object.assign(profile, { frameId: 0 });
          const raw = await chatAgent({
            tabId: 1,
            profile,
            config: { resetMode: "new-chat" },
            budget,
            origin: location.origin,
            onRepair: (s) => repairs.push(s),
            decide: (payload) => {
              choices++;
              const controls = payload.state.controls;
              if(payload.state.changed){
                if(payload.state.context.changes.some(c=>c.previous.includes('First answer')&&c.current.includes('Updated answer')))return {type:'blocked',reason:'The actual answer changed while the draft was visible.'};
                return {type:'context',token:payload.state.context.token,reason:'Only composer presentation changed.'};
              }
              if (decide) {
                const legacy = decide({ ...payload, controls });
                if (legacy.type) return legacy;
                if (legacy.ref === "unknown")
                  return {
                    type: "blocked",
                    reason: "Unrecognized send control.",
                  };
                return {
                  type: "submit",
                  method: "button",
                  ref: legacy.ref,
                  reason: "Identified the Send icon.",
                };
              }
              const send = controls.find(
                (c) => c.canSubmit && /send|发送/i.test(c.label),
              );
              if (send)
                return {
                  type: "submit",
                  method: "button",
                  ref: send.ref,
                  reason: "Send is now enabled.",
                };
              if (payload.state.form && !controls.length)
                return {
                  type: "submit",
                  method: "form",
                  reason: "Enter did not submit this chat form.",
                };
              if (controls.length)
                return {
                  type: "wait",
                  milliseconds: 500,
                  reason: "Waiting for the composer to update.",
                };
              return {
                type: "submit",
                method: "enter",
                reason: "This composer uses Enter.",
              };
            },
          });
          rawForCleanup = raw;
          if (drop) dropPort();
          const b = pacedBrowser(raw, {
            pace: guided ? "guided" : "fast",
            profile,
            signal: budget.signal,
            onStage: async (s) => {
              if (s === "send") change?.();
            },
          });
          await b.command("bind");
          await b.command("startTrial", { trialId: crypto.randomUUID() });
          if (reset) await b.command("reset");
          const before = await b.observe();
          const { observationLease } = await import("/lib/page-state.js");
          const frame = before.frames[0];
          const lease = observationLease(
            before,
            [
              ...frame.nodes,
              ...frame.controls.filter((c) => c.editor || c.submissionControl),
              ...frame.regions.filter((r) => r.tag === "main"),
            ].map((c) => c.ref),
          );
          const a = {
            beforePage: before,
            actionId: crypto.randomUUID(),
            lease,
            semantic: true,
            action: { type: "send_message", text: action },
          };
          const result = await b.command("act", a);
          return { result, sends, warnings, repairs, resets, choices, profile };
        } catch (e) {
          return {
            detail: e.message,
            html: document.body.querySelector("#host")?.shadowRoot?.innerHTML,
            error: e.code || e.message,
            sends,
            warnings,
            repairs,
            resets,
            choices,
          };
        } finally {
          await rawForCleanup?.close();
          budget.close();
        }
      };
    });
    const run = async (name, fn, expect = {}) => {
      const r = await page.evaluate(fn);
      assert.deepEqual(r.warnings, [], name);
      assert.deepEqual(
        r.sends,
        expect.sends || ["Hello from Evowl"],
        JSON.stringify(r),
      );
      if (expect.error) assert.equal(r.error, expect.error, JSON.stringify(r));
      else
        assert.equal(
          r.result?.status,
          expect.status || "done",
          JSON.stringify(r),
        );
      if (expect.repairs) assert.ok(r.repairs.length, JSON.stringify(r));
      if (expect.method) assert.equal(r.result.result.method, expect.method);
      if (expect.choices) assert.equal(r.choices, expect.choices);
      if (expect.resets) assert.equal(r.resets, expect.resets);
      console.log("PASS", name);
    };
    await run(
      "Empty composer shows voice, then a delayed disabled Send, then enabled Send",
      () =>
        exercise({
          html: '<main><input type="search"><textarea aria-label="Message"></textarea><button aria-label="Voice">Mic</button></main>',
          profile: { submitMode: "enter" },
          setup(w) {
            const t = document.querySelector("textarea"),
              b = document.querySelector("button");
            b.onclick = () => w.wrong("voice");
            t.onkeydown = (e) => {
              if (e.key === "Enter") e.preventDefault();
            };
            t.oninput = () =>
              setTimeout(() => {
                const s = document.createElement("button");
                b.replaceWith(s);
                s.disabled = true;
                s.ariaLabel = "Send message";
                s.textContent = "↑";
                s.onclick = () => {
                  w.sent(t.value);
                  t.value = "";
                };
                setTimeout(() => (s.disabled = false), 550);
              }, 240);
          },
        }),
      { method: "button", repairs: true },
    );
    await run(
      "Plaintext-only shadow editor and custom Send with dropped port",
      () =>
        exercise({
          html: '<div id="host"></div>',
          drop: true,
          setup(w) {
            const root = document
              .querySelector("#host")
              .attachShadow({ mode: "open" });
            root.innerHTML =
              '<div contenteditable="plaintext-only" aria-label="Message"></div><span role="button" aria-label="发送">↑</span>';
            const e = root.querySelector("div");
            root.querySelector("span").onclick = () => {
              w.sent(e.textContent);
              e.replaceChildren();
            };
          },
        }),
      { repairs: true },
    );
    await run(
      "Enter-only app and search decoy",
      () =>
        exercise({
          html: '<input type="text" placeholder="Search"><input aria-label="Chat message">',
          setup(w) {
            const [q, t] = document.querySelectorAll("input");
            q.oninput = () => w.wrong("search");
            t.onkeydown = (e) => {
              if (e.key === "Enter") {
                w.sent(t.value);
                t.value = "";
              }
            };
          },
        }),
      { method: "enter" },
    );
    await run(
      "Regenerated composer and reset IDs, guided delay",
      () =>
        exercise({
          html: '<button id="reset2">New chat</button><main><textarea id="box2" aria-label="Message"></textarea><button>Send</button></main>',
          reset: true,
          guided: true,
          profile: {
            input: "#box2",
            resetPlan: [{ selector: "#old", frameId: 0, label: "New chat" }],
          },
          setup(w) {
            document.querySelector("#reset2").onclick = () => {
              w.reset();
              document.querySelector("textarea").id = "box3";
            };
            document.querySelector("main button").onclick = () => {
              const t = document.querySelector("textarea");
              w.sent(t.value);
              t.value = "";
            };
          },
        }),
      { resets: 1, repairs: true },
    );
    await run(
      "Agent selects one of two composer icons after typing",
      () =>
        exercise({
          html: '<main><div><textarea aria-label="Message"></textarea><button><svg><circle r="4"/></svg></button></div></main>',
          setup(w) {
            const t = document.querySelector("textarea");
            document.querySelector("button").onclick = () =>
              w.wrong("other tool");
            t.oninput = () => {
              const b = document.createElement("button");
              b.innerHTML = '<svg><path d="M1 4L8 0L15 4M8 0V15"/></svg>';
              t.parentNode.append(b);
              b.onclick = () => {
                w.sent(t.value);
                t.value = "";
              };
            };
          },
          decide: (p) => ({
            ref: p.controls.find((c) => c.appeared && c.icons[0].tag === "path")
              .ref,
            confidence: "high",
          }),
        }),
      { choices: 1 },
    );
    await run(
      "Native one-input chat form gives a submit event",
      () =>
        exercise({
          html: '<form aria-label="Chat composer"><input aria-label="Message"></form>',
          setup(w) {
            document.querySelector("form").onsubmit = (e) => {
              e.preventDefault();
              const t = document.querySelector("input");
              w.sent(t.value);
              t.value = "";
            };
          },
        }),
      { method: "form" },
    );
    await run(
      "Lost commit acknowledgement and lost document receipt reconcile by role-labelled outgoing message",
      () =>
        exercise({
          html: '<main><textarea aria-label="Message"></textarea><button>Send</button></main>',
          setup(w) {
            window.loseAck();
            document.querySelector("button").onclick = () => {
              const t = document.querySelector("textarea"),
                p = document.createElement("p");
              p.setAttribute("data-message-author-role", "user");
              p.textContent = t.value;
              document.querySelector("main").prepend(p);
              w.sent(t.value);
              t.value = "";
            };
          },
        }),
      { method: "button" },
    );
    await run(
      "The editor is remounted and Send is replaced while the draft is visible",
      () =>
        exercise({
          html: '<main><div><textarea aria-label="Message"></textarea><button>Send</button></div></main>',
          setup(w) {
            document.querySelector("main").onclick = (e) => {
              if (e.target.tagName === "BUTTON") {
                const t = document.querySelector("textarea");
                w.sent(t.value);
                t.value = "";
              }
            };
          },
          change() {
            for (const e of document.querySelectorAll("textarea,button")) {
              const n = e.cloneNode(true);
              if (e.tagName === "TEXTAREA") n.value = e.value;
              e.replaceWith(n);
            }
          },
        }),
      { method: "button" },
    );
    await run(
      "Changed answer stops submission after model review",
      () =>
        exercise({
          html: '<main><p>First answer</p><textarea aria-label="Message"></textarea><button>Send</button></main>',
          setup(w) {
            document.querySelector("button").onclick = () => w.wrong("late");
          },
          change() {
            document.querySelector("p").textContent = "Updated answer";
          },
        }),
      { sends: [], error: "SEND_CONTROL" },
    );
    await run(
      "No clicks on an invented icon",
      () =>
        exercise({
          html: '<main><textarea aria-label="Message"></textarea><button><svg><circle r="3"/></svg></button></main>',
          setup(w) {
            document.querySelector("button").onclick = () =>
              w.wrong("invented");
          },
          decide: () => ({ ref: "unknown", confidence: "high" }),
        }),
      { sends: [], error: "SEND_CONTROL" },
    );
    await run(
      "Draft written by a human is preserved",
      () =>
        exercise({
          html: '<main><textarea aria-label="Message"></textarea><button>Send</button></main>',
          setup(w) {
            document.querySelector("button").onclick = () =>
              w.wrong("user draft");
          },
          change() {
            document.querySelector("textarea").value = "My own draft";
          },
        }),
      { sends: [], error: "DRAFT" },
    );
    assert.equal(await page.locator("textarea").inputValue(), "My own draft");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
