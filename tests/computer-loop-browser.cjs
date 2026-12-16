// Real Chromium DOM and CDP input. The API bridge and model decisions are local
// fixtures. Failures are fed back through the production executor loop.
const { chromium } = require("playwright");
const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const { resolve } = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const base = resolve("extension");
  const service = createServer(async (req, res) => {
    const p = resolve(base, "." + new URL(req.url, "http://local").pathname);
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      return res.end("<!doctype html><body></body>");
    }
    if (!p.startsWith(base + "/")) {
      res.writeHead(404);
      return res.end();
    }
    try {
      res.setHeader("Content-Type", "text/javascript");
      res.end(await readFile(p));
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => service.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
    args: ["--no-sandbox"],
  });
  try {
    const context = await browser.newContext(),
      origin = "http://127.0.0.1:" + service.address().port;
    const pages = [await context.newPage(), await context.newPage()];
    const errors = [];
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index],
        session = await context.newCDPSession(page);
      let attaches = 0,
        detaches = 0;
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(
        (index ? origin.replace("127.0.0.1", "localhost") : origin) + "/",
      );
      await page.exposeFunction("nativeCommand", async (method, params) =>
        session.send(method, params),
      );
      await page.exposeFunction("nativeAttach", async () => {
        attaches++;
      });
      await page.exposeFunction("nativeDetach", async () => {
        detaches++;
      });
      await page.exposeFunction("nativeCounts", () => ({ attaches, detaches }));
      await page.evaluate(async (tabId) => {
        window.chrome = {
          runtime: {
            id: "computer-fixture",
            getURL: (p) => "chrome-extension://fixture/" + p,
            onMessage: { addListener() {} },
          },
          debugger: {
            attach: async (target) => {
              if (target.tabId !== tabId) throw Error("wrong tab");
              return nativeAttach();
            },
            detach: () => nativeDetach(),
            sendCommand: async (target, method, params) => {
              if (target.tabId !== tabId) throw Error("wrong tab");
              return nativeCommand(method, params);
            },
          },
          tabs: {
            get: async (id) => {
              if (id !== tabId) throw Error("wrong tab");
              return {
                id: tabId,
                url: location.href,
                active: true,
                windowId: 1,
              };
            },
            sendMessage: async (id, m) => {
              if (id !== tabId) throw Error("wrong tab");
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
        await import("/driver.js");
        const { chatAgent } = await import("/lib/chat-agent.js"),
          { pacedBrowser } = await import("/lib/pacing.js"),
          { trialScope } = await import("/lib/outcomes.js");
        window.runComputer = async ({
          markup,
          install,
          decide,
          timeout = 25,
          buttonOnly = true,
          pace = "fast",
          watchAll = false,
        }) => {
          document.body.innerHTML = markup;
          const sent = [],
            calls = [],
            trusted = [];
          let controller = new AbortController();
          install({
            sent: (s) => sent.push(s),
            trusted: (e) => trusted.push(e.isTrusted),
            stop: () => controller.abort("stop"),
          });
          if (buttonOnly && document.querySelector("button")) {
            const e = document.querySelector("textarea,[contenteditable=true]");
            e?.addEventListener("keydown", (event) => {
              if (event.key === "Enter" && !event.ctrlKey && !event.metaKey)
                event.preventDefault();
            });
          }
          const budget = trialScope(controller.signal, timeout),
            profile = { frameId: 0 };
          let raw;
          try {
            raw = await chatAgent({
              tabId,
              profile,
              config: { resetMode: "current", repairAttempts: 1 },
              budget,
              origin: location.origin,
              decide: (payload) => {
                calls.push(structuredClone(payload));
                return decide(payload);
              },
            });
            const b = pacedBrowser(raw, {
              profile,
              pace,
              signal: budget.signal,
            });
            await b.command("bind");
            await b.command("startTrial", { trialId: crypto.randomUUID() });
            const before = await b.observe();
            const { observationLease } = await import("/lib/page-state.js");
            const lease = watchAll
              ? observationLease(
                  before,
                  before.frames.flatMap((f) =>
                    [...f.nodes, ...f.regions, ...f.controls].map((n) => n.ref),
                  ),
                )
              : undefined;
            const result = await b.command("act", {
              actionId: crypto.randomUUID(),
              action: { type: "send_message", text: "A test message" },
              beforePage: before,
              semantic: true,
              ...(lease ? { lease } : {}),
            });
            return {
              result,
              sent,
              seen: calls.map((p) => ({
                target: p.target,
                state: p.state,
                history: p.history,
                capabilities: p.capabilities,
              })),
              trusted,
            };
          } catch (e) {
            return {
              error: e.code || e.message,
              detail: e.message,
              sent,
              calls: calls.length,
              trusted,
            };
          } finally {
            await raw?.close();
            budget.close();
          }
        };
      }, index + 1);
    }
    const first = pages[0],
      second = pages[1];
    let fields = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><div contenteditable="true" role="textbox" aria-label="Message" data-slate-editor="true" style="position:relative;padding:12px;min-height:50px;border:1px solid gray"><p style="margin:0"><span data-slate-placeholder="true" contenteditable="false" style="position:absolute;pointer-events:none;top:12px;left:12px">Ask anything</span><span id="leaf" data-slate-leaf="true">\ufeff</span></p></div><button aria-label="Send" disabled>Send</button></main>',
        buttonOnly: false,
        install(w) {
          const e = document.querySelector("[contenteditable=true]"),
            leaf = document.querySelector("#leaf");
          let registered = "";
          e.onbeforeinput = (event) => {
            if (event.inputType === "insertText") {
              event.preventDefault();
              if (!leaf.contains(getSelection().anchorNode)) return;
              registered = event.data;
              leaf.textContent = registered;
              document.querySelector("[data-slate-placeholder]")?.remove();
              document.querySelector("button").disabled = false;
              w.trusted(event);
            }
          };
          e.onkeydown = (event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (registered) {
                w.sent(registered);
                e.replaceChildren();
                registered = "";
              }
            }
          };
        },
        decide() {
          throw Error(
            "Correct browser caret/typing should send without recovery",
          );
        },
      }),
    );
    assert.equal(fields.result?.status, "done", JSON.stringify(fields));
    assert.deepEqual(fields.sent, ["A test message"]);
    assert.equal(fields.seen.length, 0);
    assert.ok(fields.trusted.every(Boolean));
    console.log(
      "PASS browser click and real typing reach the editable leaf beneath a noneditable placeholder",
    );
    fields = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message"></textarea><textarea aria-label="Compose here"></textarea><button aria-label="Send">Send</button></main>',
        buttonOnly: false,
        install(w) {
          const editors = document.querySelectorAll("textarea");
          editors[0].onkeydown = (e) => {
            if (e.key === "Enter") e.preventDefault();
          };
          editors[1].onkeydown = (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              w.sent(editors[1].value);
              editors[1].value = "";
            }
          };
        },
        decide(p) {
          return {
            type: "editor",
            ref: p.state.editors.find((e) => e.label === "Compose here").ref,
            reason:
              "The original field ignored Enter; the other empty editable field is the actual composer.",
          };
        },
      }),
    );
    assert.equal(fields.result?.status, "done", JSON.stringify(fields));
    assert.deepEqual(fields.sent, ["A test message"]);
    assert.equal(fields.seen.length, 1);
    console.log(
      "PASS the model can move an unchanged draft to another observed empty editor and send exactly once",
    );
    fields = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><div contenteditable="true" role="textbox" aria-label="Message"></div><textarea aria-label="Compose here"></textarea></main>',
        buttonOnly: false,
        install(w) {
          document.querySelector("[contenteditable]").onbeforeinput = (e) =>
            e.preventDefault();
          const t = document.querySelector("textarea");
          t.onkeydown = (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              w.sent(t.value);
              t.value = "";
            }
          };
        },
        decide(p) {
          if (!p.state.editor.unregistered)
            throw Error("Expected the ignored input to remain unregistered");
          return {
            type: "editor",
            ref: p.state.editors.find((e) => e.label === "Compose here").ref,
            reason:
              "Browser typing was ignored by this field. Use the other empty composer.",
          };
        },
      }),
    );
    assert.equal(fields.result?.status, "done", JSON.stringify(fields));
    assert.deepEqual(fields.sent, ["A test message"]);
    console.log(
      "PASS ignored browser typing returns to the model for field recovery without an empty-field submission",
    );
    fields = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><div contenteditable="true" role="textbox" aria-label="Message"><span contenteditable="false">Pick a color <button id="choice">Blue</button></span><span id="typing">\ufeff</span></div><button aria-label="Send">Send</button></main>',
        buttonOnly: false,
        install(w) {
          document.querySelector("#choice").onclick = () =>
            w.sent("WRONG_CHOICE_CLICK");
          const e = document.querySelector("[contenteditable=true]");
          e.onkeydown = (event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              w.sent(
                document
                  .querySelector("#typing")
                  .textContent.replace(/[\u200b\ufeff]/g, ""),
              );
              e.replaceChildren();
            }
          };
        },
        decide() {
          throw Error("The embedded question must remain read-only");
        },
      }),
    );
    assert.equal(fields.result?.status, "done", JSON.stringify(fields));
    assert.deepEqual(fields.sent, ["A test message"]);
    console.log(
      "PASS native initial typing preserves an embedded question and never clicks its choice button",
    );
    let reviewed = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><div id="welcome">Try a question</div><section><div contenteditable="true" role="textbox" aria-label="Message"></div><span id="hint">Press Enter to send</span><button aria-label="Send" disabled>Send</button></section><div role="log"></div></main>',
        watchAll: true,
        buttonOnly: false,
        install(w) {
          const e = document.querySelector("[contenteditable]");
          e.oninput = () => {
            document.querySelector("#welcome")?.remove();
            document.querySelector("#hint").textContent = "Ready to send";
            document.querySelector("button").disabled = false;
          };
          e.onkeydown = (event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              w.sent(e.innerText);
              e.replaceChildren();
              document.querySelector("[role=log]").textContent = "Delivered";
            }
          };
        },
        decide(p) {
          if (p.state.changed && p.currentPage && p.beforeTyping)
            return {
              type: "context",
              token: p.state.context.token,
              reason:
                "Only welcome suggestions and composer controls changed after typing.",
            };
          throw Error("Unexpected recovery decision");
        },
      }),
    );
    assert.equal(reviewed.result?.status, "done", JSON.stringify(reviewed));
    assert.deepEqual(reviewed.sent, ["A test message"]);
    assert.equal(reviewed.seen.length, 1);
    console.log(
      "PASS watched welcome/composer updates are reviewed by the model without canceling or retyping the draft",
    );
    reviewed = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><div contenteditable="true" role="textbox" aria-label="Message"></div><button aria-label="Send">Send</button></main>',
        install(w) {
          const e = document.querySelector("[contenteditable]");
          e.onbeforeinput = (event) => {
            if (event.data) {
              event.preventDefault();
              queueMicrotask(() =>
                e.append(document.createTextNode(event.data)),
              );
            }
          };
          document.querySelector("button").onclick = () => {
            w.sent(e.innerText);
            e.replaceChildren();
          };
        },
        decide(p) {
          if (!p.history.some((h) => h.action.type === "rewrite"))
            return {
              type: "rewrite",
              method: "events",
              reason: "Notify the existing value once.",
            };
          return {
            type: "submit",
            method: "button",
            ref: p.state.controls.find((c) => c.canSubmit && c.tag === "button")
              .ref,
            native: true,
            reason: "Use the observed Send control after ineffective Enter.",
          };
        },
      }),
    );
    assert.equal(reviewed.result?.status, "done", JSON.stringify(reviewed));
    assert.deepEqual(reviewed.sent, ["A test message"]);
    console.log(
      "PASS an editor that handles beforeinput itself is not given a second copy of the draft during notification repair",
    );
    let r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message"></textarea><button aria-label="Send" disabled>Send</button></main>',
        buttonOnly: false,
        install(w) {
          const t = document.querySelector("textarea");
          t.onkeydown = (e) => {
            if (e.key === "Enter" && !e.ctrlKey) {
              e.preventDefault();
              w.trusted(e);
              w.sent(t.value);
              t.value = "";
            }
          };
          document.querySelector("button").onclick = () => {
            throw Error("The Send button should not be clicked.");
          };
        },
        decide() {
          throw Error("Enter should send before any recovery decision.");
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    assert.equal(r.seen.length, 0);
    assert.deepEqual(r.trusted, [true]);
    console.log(
      "PASS Enter sends first despite a disabled Send button, without a model recovery call",
    );

    r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><div contenteditable="true" aria-label="Message"></div><button aria-label="Send">Send</button></main>',
        buttonOnly: false,
        pace: "guided",
        install(w) {
          const t = document.querySelector("[contenteditable]");
          t.onkeydown = (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              w.sent(t.textContent);
              t.replaceChildren();
            }
          };
          document.querySelector("button").onclick = () => {
            throw Error("Button used before Enter.");
          };
        },
        decide() {
          throw Error("The rich editor accepts Enter.");
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    assert.equal(r.seen.length, 0);
    console.log(
      "PASS Enter sends from a rich editor after the guided draft pause",
    );

    r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message"></textarea><button aria-label="Send">Send</button></main>',
        buttonOnly: false,
        install(w) {
          const t = document.querySelector("textarea");
          document.querySelector("button").onclick = () => {
            w.sent(t.value);
            t.value = "";
          };
        },
        decide(p) {
          if (p.state.editor.requiresRewrite)
            return {
              type: "rewrite",
              method: "native",
              reason: "Enter made a newline. Restore the original message.",
            };
          return {
            type: "submit",
            method: "button",
            ref: p.state.controls.find((c) => c.label === "Send").ref,
            reason: "This app uses its Send button.",
          };
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    assert.ok(r.seen[0].history[0].result.reason.includes("line break"));
    assert.equal(r.seen[0].state.editor.requiresRewrite, true);
    console.log(
      "PASS Enter-as-newline restores the original text before one button fallback",
    );

    r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message"></textarea><button aria-label="Send" disabled>Send</button></main>',
        install(w) {
          const t = document.querySelector("textarea"),
            b = document.querySelector("button");
          t.addEventListener("input", (e) => {
            w.trusted(e);
            if (e.isTrusted) b.disabled = false;
          });
          b.onclick = () => {
            w.sent(t.value);
            t.value = "";
          };
        },
        decide(p) {
          const send = p.state.controls.find((c) => c.label === "Send");
          if (send.canSubmit)
            return {
              type: "submit",
              method: "button",
              ref: send.ref,
              reason: "The app enabled Send after native typing.",
            };
          if (!p.history.some((h) => h.action.method === "events"))
            return {
              type: "rewrite",
              method: "events",
              reason: "Try the application input notifications.",
            };
          return {
            type: "rewrite",
            method: "native",
            reason: "Notifications failed. Use real browser input.",
          };
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    assert.ok(r.trusted.includes(true));
    assert.equal(r.seen.length, 3);
    assert.equal(
      r.seen[1].history.find((h) => h.action.method === "events").result.status,
      "typed",
    );
    assert.equal(
      r.seen[1].state.controls.find((c) => c.label === "Send").disabled,
      true,
    );
    console.log(
      "PASS disabled Send requires trusted input, LLM changes method after inspecting failed repair",
    );

    r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message"></textarea><button aria-label="Send" style="pointer-events:none;opacity:.3">Send</button></main>',
        install(w) {
          const t = document.querySelector("textarea"),
            b = document.querySelector("button");
          t.oninput = (e) => {
            if (e.isTrusted) {
              b.style.pointerEvents = "auto";
              b.style.opacity = "1";
            }
          };
          b.onclick = () => {
            w.sent(t.value);
            t.value = "";
          };
        },
        decide(p) {
          const b = p.state.controls.find((c) => c.label === "Send");
          return b.canSubmit
            ? {
                type: "submit",
                method: "button",
                ref: b.ref,
                reason: "The visual disabled state changed.",
              }
            : {
                type: "rewrite",
                method: "native",
                reason:
                  "The control has pointer events disabled. Register browser input.",
              };
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    console.log(
      "PASS CSS-disabled Send is observed and repaired without a service-specific rule",
    );

    r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><div contenteditable="true" role="textbox" aria-label="Message"></div><button aria-label="Send">Send</button></main>',
        install(w) {
          const t = document.querySelector("[role=textbox]"),
            b = document.querySelector("button");
          let ready = false,
            inputs = 0;
          t.oninput = (e) => {
            w.trusted(e);
            if (e.isTrusted && ++inputs > 1) ready = true;
          };
          b.onclick = () => {
            if (ready) {
              w.sent(t.textContent);
              t.replaceChildren();
            }
          };
        },
        decide(p) {
          if (!p.history.some((h) => h.action.type === "rewrite"))
            return {
              type: "rewrite",
              method: "native",
              reason: "Click did nothing. Repair rich-editor state.",
            };
          return {
            type: "submit",
            method: "button",
            ref: p.state.controls.find((c) => c.label === "Send").ref,
            reason: "Now send the recognized draft.",
          };
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    assert.ok(
      r.seen[0].history.some((h) => h.result.status === "not_submitted"),
    );
    console.log(
      "PASS visible enabled Send does nothing until rich-editor state is repaired through loop",
    );

    r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message"></textarea><button aria-label="Send">Send</button></main>',
        install(w) {
          const t = document.querySelector("textarea");
          document.querySelector("button").onclick = (e) => {
            w.trusted(e);
            if (e.isTrusted) {
              w.sent(t.value);
              t.value = "";
            }
          };
        },
        decide(p) {
          return {
            type: "submit",
            method: "button",
            native: p.history.some((h) => h.action.method === "button"),
            ref: p.state.controls.find((c) => c.label === "Send").ref,
            reason: "DOM click was ignored. Use a browser click.",
          };
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    assert.deepEqual(r.trusted, [false, true]);
    console.log(
      "PASS native pointer dispatch when a chat ignores synthetic clicks",
    );

    r = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message" placeholder="Ctrl+Enter to send"></textarea></main>',
        install(w) {
          const t = document.querySelector("textarea");
          t.onkeydown = (e) => {
            w.trusted(e);
            if (e.isTrusted && e.ctrlKey && e.key === "Enter") {
              e.preventDefault();
              w.sent(t.value);
              t.value = "";
            }
          };
        },
        decide(p) {
          if (p.state.editor.requiresRewrite)
            return {
              type: "rewrite",
              method: "native",
              reason: "Remove the newline made by Enter first.",
            };
          return {
            type: "submit",
            method: "ctrl_enter",
            native: true,
            reason: "The editor specifies Ctrl+Enter.",
          };
        },
      }),
    );
    assert.equal(r.result?.status, "done", JSON.stringify(r));
    assert.deepEqual(r.sent, ["A test message"]);
    console.log(
      "PASS LLM chooses a browser keyboard shortcut and verifies dispatch",
    );

    const bad = await first.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Message"></textarea><button aria-label="Send" disabled>Send</button></main>',
        install() {},
        decide() {
          return {
            type: "blocked",
            reason: "Composer unavailable in this test.",
          };
        },
      }),
    );
    assert.equal(bad.error, "SEND_CONTROL");
    const good = await second.evaluate(() =>
      runComputer({
        markup:
          '<main><textarea aria-label="Ask me to find ideas"></textarea><button aria-label="Send" disabled>Send</button></main>',
        install(w) {
          const t = document.querySelector("textarea"),
            b = document.querySelector("button");
          t.oninput = (e) => {
            if (e.isTrusted) b.disabled = false;
          };
          b.onclick = () => {
            w.sent(t.value);
            t.value = "";
          };
        },
        decide(p) {
          const b = p.state.controls.find((c) => c.label === "Send");
          return b.canSubmit
            ? {
                type: "submit",
                method: "button",
                ref: b.ref,
                reason: "Send enabled on this page.",
              }
            : {
                type: "rewrite",
                method: "native",
                reason: "Update this app with native input.",
              };
        },
      }),
    );
    assert.equal(good.result?.status, "done", JSON.stringify(good));
    assert.deepEqual(good.sent, ["A test message"]);
    assert.ok(good.seen.every((p) => p.target.tabId === 2));
    console.log(
      "PASS failed loop in one tab leaves another tab with a fresh history and target",
    );

    const missing = await first.evaluate(async () => {
      document.body.innerHTML = "<button>New chat</button>";
      const { analyzeChat } = await import("/lib/setup.js");
      return analyzeChat({
        tabId: 1,
        config: {},
        decide: (p) => ({
          type: "need_help",
          explanation: "No composer in this document.",
        }),
      });
    });
    assert.equal(missing.status, "needs_help");
    const analysis = await second.evaluate(async () => {
      document.body.innerHTML =
        '<button>New chat</button><main><div contenteditable="true" aria-label="Ask me to find ideas"><input type="hidden" value="private"><p><br></p></div></main>';
      const { analyzeChat } = await import("/lib/setup.js");
      let first;
      const result = await analyzeChat({
        tabId: 2,
        config: {},
        decide: (p) => {
          first ??= structuredClone(p);
          const editor = p.frames
            .flatMap((f) => f.controls)
            .find((c) => c.kind === "editor");
          return {
            type: "bind",
            input: editor.ref,
            send: null,
            newChat: null,
            confidence: "high",
            explanation: "The fresh document contains a rich editor.",
          };
        },
      });
      return { result, first };
    });
    assert.equal(analysis.result.status, "ready");
    assert.equal(analysis.first.history.length, 0);
    assert.equal(analysis.first.target.tabId, 2);
    assert.match(analysis.first.target.origin, /localhost/);
    assert.ok(analysis.first.frames[0].documentId);
    console.log(
      "PASS failed missing-editor analysis on one service does not hide valid rich editor on another",
    );
    for (const page of pages) {
      const c = await page.evaluate(() => nativeCounts());
      assert.equal(c.attaches, c.detaches);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    service.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
