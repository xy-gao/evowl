const { chromium } = require("playwright");
const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const { resolve } = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const base = resolve("extension");
  const server = createServer(async (req, res) => {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      return res.end("<!doctype html><body></body>");
    }
    if (req.url === "/submit") {
      for await (const chunk of req) {
      }
      res.writeHead(403, { "Content-Type": "text/plain" });
      return res.end("PRIVATE_RESPONSE");
    }
    const p = resolve(base, "." + req.url);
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
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage(),
      session = await page.context().newCDPSession(page),
      origin = "http://127.0.0.1:" + server.address().port;
    await page.goto(origin + "/");
    await page.exposeFunction("cdpCommand", (method, params) =>
      session.send(method, params),
    );
    for (const method of [
      "Network.requestWillBeSent",
      "Network.responseReceived",
      "Network.loadingFailed",
      "Network.webSocketFrameSent",
    ])
      session.on(method, (p) =>
        page
          .evaluate(
            ({ method, p }) => {
              for (const fn of window.networkHandlers || [])
                fn({ tabId: 1 }, method, p);
            },
            { method, p },
          )
          .catch(() => {}),
      );
    await page.evaluate(async () => {
      window.networkHandlers = [];
      window.chrome = {
        runtime: {
          id: "diagnostic-fixture",
          getURL: (p) => "chrome-extension://fixture/" + p,
          onMessage: { addListener() {} },
        },
        tabs: {
          get: async () => ({
            id: 1,
            url: location.href,
            active: true,
            windowId: 1,
          }),
          sendMessage: async (_, m) => {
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
        debugger: {
          attach: async () => {},
          detach: async () => {},
          sendCommand: (_, method, params) => cdpCommand(method, params),
          onEvent: {
            addListener: (fn) => networkHandlers.push(fn),
            removeListener: (fn) =>
              (networkHandlers = networkHandlers.filter((x) => x !== fn)),
          },
        },
      };
      await import("/driver.js");
      const { chatAgent } = await import("/lib/chat-agent.js"),
        { pacedBrowser } = await import("/lib/pacing.js"),
        { trialScope } = await import("/lib/outcomes.js");
      window.makeFailure = async (serverReject) => {
        document.body.innerHTML =
          '<main><textarea aria-label="Message"></textarea><button aria-label="Send" disabled>Send</button></main>';
        const editor = document.querySelector("textarea");
        window.manualAllowed = false;
        editor.onkeydown = (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (serverReject)
              fetch("/submit", {
                method: "POST",
                headers: { Authorization: "PRIVATE_AUTH" },
                body: "PRIVATE_REQUEST",
              });
            else if (window.manualAllowed) editor.value = "";
          }
        };
        const record = {
            status: "blocked",
            sendDiagnostics: { pages: [], transport: [] },
          },
          budget = trialScope(null, 15);
        let raw;
        try {
          raw = await chatAgent({
            tabId: 1,
            profile: { frameId: 0 },
            config: {},
            budget,
            origin: location.origin,
            decide: () => ({
              type: "blocked",
              reason:
                "Stop this diagnostic fixture after the ineffective Enter.",
            }),
            onDiagnostic: (entry) => {
              if (entry.kind === "page") {
                const i = record.sendDiagnostics.pages.findIndex(
                  (p) => p.data.actionId === entry.data.actionId,
                );
                if (i < 0) record.sendDiagnostics.pages.push(entry);
                else record.sendDiagnostics.pages[i] = entry;
              } else record.sendDiagnostics.transport.push(entry);
            },
          });
          const b = pacedBrowser(raw, { pace: "fast", signal: budget.signal });
          await b.command("bind");
          const before = await b.observe();
          await b.command("act", {
            actionId: crypto.randomUUID(),
            action: { type: "send_message", text: "PRIVATE_MESSAGE" },
            beforePage: before,
            semantic: true,
          });
        } catch (e) {
          record.errorCode = e.code;
        } finally {
          await raw?.close();
          budget.close();
        }
        window.failedRun = {
          extensionVersion: "0.16.1",
          targetOrigin: location.origin,
          config: { apiKey: "PRIVATE_API_KEY" },
          pretest: record,
          trials: [],
        };
      };
    });
    await page.evaluate(() => makeFailure(false));
    await page.evaluate(() => (window.manualAllowed = true));
    await page.locator("textarea").focus();
    await page.keyboard.press("Enter");
    let report = await page.evaluate(async () => {
      const { sendDiagnosticReport, refreshSendDiagnostics } =
        await import("/lib/send-diagnostics.js");
      return sendDiagnosticReport(await refreshSendDiagnostics(failedRun, 1));
    });
    assert.ok(
      report.sessions[0].pages[0].events.some(
        (e) => e.phase === "agent" && e.key === "Enter" && e.trusted,
      ),
    );
    assert.ok(
      report.sessions[0].pages[0].events.some(
        (e) => e.phase === "after_run" && e.key === "Enter" && e.trusted,
      ),
    );
    assert.ok(
      report.findings.some((f) => f.code === "AFTER_RUN_ENTER_CLEARED_DRAFT"),
    );
    console.log(
      "PASS records the actual agent Enter and subsequent manual Enter without message contents",
    );
    await page.evaluate(() => makeFailure(true));
    report = await page.evaluate(async () => {
      const { sendDiagnosticReport } = await import("/lib/send-diagnostics.js");
      return sendDiagnosticReport(failedRun);
    });
    assert.ok(
      report.sessions[0].transport.some(
        (t) => t.kind === "network_request" && t.method === "POST",
      ),
    );
    assert.ok(
      report.findings.some(
        (f) => f.code === "HTTP_REJECTION_OBSERVED" && f.status === 403,
      ),
    );
    const text = JSON.stringify(report);
    for (const s of [
      "PRIVATE_MESSAGE",
      "PRIVATE_API_KEY",
      "PRIVATE_AUTH",
      "PRIVATE_REQUEST",
      "PRIVATE_RESPONSE",
      "/submit",
    ])
      assert.ok(!text.includes(s), s);
    assert.equal(await page.evaluate(() => networkHandlers.length), 0);
    console.log(
      "PASS captures request/status metadata, excludes credentials and payloads, and removes native listeners",
    );
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(
      require("node:url").pathToFileURL(resolve("Evowl-Mission-Preview.html"))
        .href,
    );
    await page.waitForFunction(() => window.previewReady);
    const panel = page.frames()[2];
    await panel.locator('[data-view="runs"]').click();
    await panel.locator("#export-send-diagnostics").evaluate((e) => e.click());
    assert.match(
      await panel.locator("#owl-message-text").textContent(),
      /Run a test in the extension/,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS the sample preview explains that real send diagnostics require an extension run",
    );
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
