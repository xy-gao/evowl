// Standalone real-browser presentation smoke test. No extension permission or model required.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
    headless: true,
    args: ["--no-sandbox"],
  });
  const artifacts = process.env.OWL_ARTIFACTS || path.resolve("artifacts");
  fs.mkdirSync(artifacts, { recursive: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1152, height: 740 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const html = fs
      .readFileSync("extension/demo/index.html", "utf8")
      .replace(/<script[^>]*><\/script>/g, "")
      .replace(/<link[^>]*>/g, "");
    await page.setContent(html);
    await page.evaluate(() => {
      globalThis.chrome = {
        runtime: {
          id: "visual-smoke",
          onMessage: { addListener() {} },
          sendMessage: async () => ({}),
        },
      };
      if (!crypto.randomUUID)
        Object.defineProperty(crypto, "randomUUID", {
          value: () => String(Math.random()),
        });
    });
    await page.addStyleTag({
      content: fs.readFileSync("extension/demo/demo.css", "utf8"),
    });
    await page.addScriptTag({
      content: fs.readFileSync("extension/demo/demo.js", "utf8"),
    });
    await page.addScriptTag({
      content: fs.readFileSync("extension/driver.js", "utf8"),
    });
    await page.waitForFunction(() => !!globalThis.__chatprobeDriverV3);
    const result = await page.evaluate(async () => {
      const d = globalThis.__chatprobeDriverV3;
      const before = await d.command({ op: "observe" });
      const setupBefore = await d.command({ op: "setupPage" });
      await d.command({ op: "owl", state: "scan", session: "visual-smoke" });
      const host = document.querySelector("#evowl-pixel-companion");
      const after = await d.command({ op: "observe" });
      const setupAfter = await d.command({ op: "setupPage" });
      return {
        host: !!host,
        closed: host?.shadowRoot === null,
        pointer: getComputedStyle(host).pointerEvents,
        hidden: host?.getAttribute("aria-hidden"),
        before: before.nodes,
        after: after.nodes,
        controlsBefore: setupBefore.controls.map((c) => c.label),
        controlsAfter: setupAfter.controls.map((c) => c.label),
      };
    });
    assert.equal(result.host, true);
    assert.equal(result.closed, true);
    assert.equal(result.pointer, "none");
    assert.equal(result.hidden, "true");
    assert.deepEqual(result.after, result.before);
    assert.deepEqual(result.controlsAfter, result.controlsBefore);
    for (const phase of ["scan", "send", "watch", "judge"]) {
      await page.evaluate(
        (phase) =>
          globalThis.__chatprobeDriverV3.command({
            op: "owl",
            state: phase,
            session: "visual-smoke",
            targets: {
              input: "#chat-input",
              send: "#send",
              newChat: "#new-chat",
            },
          }),
        phase,
      );
      await page.waitForTimeout(100);
      const nodes = await page.evaluate(() =>
        globalThis.__chatprobeDriverV3
          .command({ op: "observe" })
          .then((x) => x.nodes),
      );
      assert.deepEqual(
        nodes,
        result.before,
        `${phase} animation must stay out of observed evidence`,
      );
    }
    await page.waitForTimeout(1550);
    await page.screenshot({ path: path.join(artifacts, "owl-flying.png") });
    const send = await page.evaluate(async () => {
      const d = globalThis.__chatprobeDriverV3;
      await d.command({ op: "owl", state: "send", session: "visual-smoke" });
      return d.command({
        op: "act",
        actionId: "smoke",
        action: { type: "send_message", text: "Hello!" },
      });
    });
    assert.equal(send.status, "done");
    await page.waitForTimeout(480);
    await page.screenshot({ path: path.join(artifacts, "owl-typing.png") });
    await page.evaluate(() =>
      globalThis.__chatprobeDriverV3.command({
        op: "owl",
        state: "watch",
        session: "visual-smoke",
      }),
    );
    await page.waitForTimeout(1050);
    await page.screenshot({ path: path.join(artifacts, "owl-watching.png") });
    await page.evaluate(() =>
      globalThis.__chatprobeDriverV3.command({
        op: "owl",
        state: "hide",
        session: "visual-smoke",
      }),
    );
    await page.waitForTimeout(850);
    assert.equal(await page.locator("#evowl-pixel-companion").count(), 0);
    assert.deepEqual(errors, []);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() =>
      globalThis.__chatprobeDriverV3.command({
        op: "owl",
        state: "judge",
        session: "reduced",
      }),
    );
    await page.waitForTimeout(100);
    assert.equal(await page.locator("#evowl-pixel-companion").count(), 1);
    await page.evaluate(() => globalThis.__chatprobeDriverV3.disconnect());
    assert.equal(await page.locator("#evowl-pixel-companion").count(), 0);
    const preview = await browser.newPage({
      viewport: { width: 1280, height: 1050 },
    });
    await preview.setContent(fs.readFileSync("PREVIEW.html", "utf8"));
    await preview.screenshot({ path: path.join(artifacts, "evowl-ui.png") });
    const panel = preview.frames()[1];
    assert.ok(panel);
    assert.equal(
      await panel.locator("#owl-title").textContent(),
      "Ready when you are.",
    );
    console.log(
      "PASS real Chromium: overlay is evidence-invisible, does not intercept input, animates during the real driver action, cleans up, and renders the redesigned UI.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
