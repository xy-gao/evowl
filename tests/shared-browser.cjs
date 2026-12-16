// Two actual panel documents, one extension-storage fixture and real Web Locks.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const { resolve, extname } = require("node:path");
(async () => {
  const memory = { local: {}, session: {} },
    modelCalls = [],
    pages = [];
  const server = createServer(async (req, res) => {
    if(["/v1/messages","/v1/responses"].includes(req.url)){
      let data="";
      for await(const chunk of req)data+=chunk;
      const body=JSON.parse(data);
      modelCalls.push({route:req.url,body,authorization:req.headers.authorization,key:req.headers["x-api-key"]});
      res.setHeader("Content-Type","application/json");
      if(body.model==="broken"){
        res.statusCode=401;
        return res.end('{"error":{"message":"blocked"}}');
      }
      const text='{"connected":true}';
      return res.end(JSON.stringify(req.url==="/v1/messages"?
        {type:"message",role:"assistant",stop_reason:"end_turn",content:[{type:"text",text}]}:
        {status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text}]}]}));
    }
    if (req.url.startsWith("/v1/chat/completions")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      modelCalls.push({
        body: JSON.parse(body),
        authorization: req.headers.authorization,
      });
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({
          id: "test",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: '{"connected":true}' },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    }
    const pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname,
    );
    const file = resolve("extension", "." + pathname);
    if (!file.startsWith(resolve("extension") + "/")) {
      res.statusCode = 404;
      return res.end();
    }
    try {
      const bytes = await readFile(file);
      res.setHeader(
        "Content-Type",
        {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".png": "image/png",
        }[extname(file)] || "application/octet-stream",
      );
      res.end(bytes);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
    headless: true,
    args: ["--no-sandbox"],
  });
  try {
    const context = await browser.newContext({
        viewport: { width: 400, height: 950 },
      }),
      errors = [];
    const broadcast = async (payload, kind) => {
      await Promise.all(
        pages
          .filter((p) => !p.isClosed())
          .map((p) =>
            p
              .evaluate(
                ({ payload, kind }) => {
                  const list =
                    kind === "storage"
                      ? window.__storageEvents
                      : window.__runtimeEvents;
                  for (const fn of list || [])
                    if (kind === "storage") fn(payload.changes, payload.area);
                    else fn(payload, { id: "test-extension" }, () => {});
                },
                { payload, kind },
              )
              .catch(() => {}),
          ),
      );
    };
    await context.exposeBinding("__storageGet", (_, area, keys) => {
      const selected =
        keys == null
          ? Object.keys(memory[area])
          : Array.isArray(keys)
            ? keys
            : [keys];
      return Object.fromEntries(
        selected
          .filter((k) => Object.hasOwn(memory[area], k))
          .map((k) => [k, structuredClone(memory[area][k])]),
      );
    });
    await context.exposeBinding(
      "__storageWrite",
      async (_, area, values, remove) => {
        const changes = {};
        for (const k of remove || []) {
          if (Object.hasOwn(memory[area], k)) {
            changes[k] = { oldValue: memory[area][k] };
            delete memory[area][k];
          }
        }
        for (const [k, v] of Object.entries(values || {}))
          if (JSON.stringify(memory[area][k]) !== JSON.stringify(v)) {
            changes[k] = {
              oldValue: memory[area][k],
              newValue: structuredClone(v),
            };
            memory[area][k] = structuredClone(v);
          }
        if (Object.keys(changes).length)
          await broadcast({ changes, area }, "storage");
      },
    );
    await context.exposeBinding("__runtimeSend", async (_, m) => {
      if (m.type === "CP_RUNS_CHANGED") await broadcast(m, "runtime");
      return {};
    });
    await context.addInitScript(() => {
      window.__storageEvents = [];
      window.__runtimeEvents = [];
      const id = Number(new URL(location.href).searchParams.get("tabId")) || 1;
      window.__tabUpdates=[];window.__tabOverrides={};
      const tab = (i) => ({
        id: i,
        windowId: 1,
        active: i === id,
        title: i === 1 ? "Chat One" : "Chat Two",
        url: i === 1 ? "https://one.example/chat" : "https://two.example/chat",
        status: "complete",
        ...(window.__tabOverrides[i]||{}),
      });
      const event = { addListener() {} };
      window.chrome = {
        runtime: {
          id: "test-extension",
          getURL: (p) => location.origin + "/" + p,
          onMessage: { addListener: (fn) => __runtimeEvents.push(fn) },
          sendMessage: (m) => __runtimeSend(m),
        },
        storage: {
          onChanged: { addListener: (fn) => __storageEvents.push(fn) },
          ...Object.fromEntries(
            ["local", "session"].map((area) => [
              area,
              {
                get: (keys) => __storageGet(area, keys),
                set: (values) => __storageWrite(area, values, []),
                remove: (keys) =>
                  __storageWrite(area, {}, Array.isArray(keys) ? keys : [keys]),
              },
            ]),
          ),
        },
        tabs: {
          get: async (i) => tab(i),
          query: async () => [tab(id)],
          update: async (i) => tab(i),
          onUpdated: {addListener:fn=>window.__tabUpdates.push(fn)},
          onRemoved: event,
          onActivated: event,
        },
        scripting: {
          executeScript: async () => {
            throw new Error("Page access is not granted in this fixture");
          },
        },
        permissions: { request: async () => true },
      };
    });
    const make = async (id) => {
      const p = await context.newPage();
      pages.push(p);
      p.on("pageerror", (e) => {
        errors.push(e.message);
        console.error("PAGE ERROR", e.message);
      });
      p.on("console", (m) => {
        if (m.type() === "error") console.error("PANEL", m.text());
      });
      await p.goto(origin + "/index.html?tabId=" + id);
      await p.waitForFunction(
        () => document.documentElement.dataset.ready === "true",
      );
      return p;
    };
    const a = await make(1),
      b = await make(2);
    const waitValue = async (p, selector, value) =>
      p.waitForFunction(
        ({ selector, value }) =>
          document.querySelector(selector).value === value,
        { selector, value },
      );
    const openCase = async (p) => {
      await p.locator(".case-card .menu > summary").first().click();
      await p.locator("[data-edit]").first().click();
      if (!(await p.locator("#case-name").isVisible()))
        await p.locator("#case-name-options > summary").click();
    };
    const settings = async (p) => p.locator("#settings-shortcut").click();
    const saveModel = async (p, model, key) => {
      await p.locator("#endpoint").fill(origin + "/v1/");
      assert.equal(await p.locator("#endpoint-preview").textContent(),origin+"/v1/chat/completions");
      await p.locator("#simulator-model").fill(model);
      if (key !== undefined) await p.locator("#api-key").fill(key);
      await p.locator('#model-form button[type="submit"]').click();
      await p.locator("#view-tests").waitFor({ state: "visible" });
    };
    assert.equal(
      await a.locator("#connection-title").textContent(),
      "Chat One",
    );
    assert.equal(
      await b.locator("#connection-title").textContent(),
      "Chat Two",
    );
    await settings(a);
    await a.locator('#ui-language').selectOption('zh-CN');
    await waitValue(b,'#ui-language','zh-CN');
    assert.equal(await b.locator('#empty-add').innerText(),'创建测试');
    assert.equal(await a.locator('#view-settings #trials, #action-pace').count(),0);
    assert.equal(await a.locator('#view-settings h2').allTextContents().then(h=>h.includes('运行设置')),false);
    await a.locator('#settings-back').click();
    const trials = a.locator('#run-dock #trials');
    assert.equal(await trials.isVisible(),true);
    assert.equal(await trials.getAttribute('aria-label'),'每个测试的运行次数');
    assert.deepEqual(await trials.locator('option').allTextContents(),['1×','2×','3×','4×','5×','自定义…']);
    assert.equal(await trials.inputValue(),'1');
    await trials.selectOption('5');
    assert.equal(await a.locator('#metric-k').count(),0);
    await waitValue(b,'#trials','5');
    await b.locator('#trials').selectOption('custom');
    await b.locator('#trial-number').fill('31');
    assert.equal(await b.locator('#trial-apply').isDisabled(),true);
    assert.equal(await trials.inputValue(),'5');
    await b.locator('#trial-number').fill('30');
    await b.locator('#trial-apply').click();
    await waitValue(a,'#trials','30');
    assert.equal(await trials.locator('option:not([hidden])').count(),6);
    await trials.selectOption('custom');
    assert.equal(await a.locator('#trial-number').inputValue(),'30');
    await a.locator('#trial-number').fill('12');
    await a.keyboard.press('Escape');
    assert.equal(await trials.inputValue(),'30');
    await trials.selectOption('1');
    await waitValue(b,'#trials','1');
    await settings(a);
    await a.locator('#ui-language').selectOption('ja');
    await waitValue(b,'#ui-language','ja');
    assert.equal(await b.locator('#empty-add').innerText(),'テストを作成');
    await a.locator('#ui-language').selectOption('en');
    await waitValue(b,'#ui-language','en');
    await a.locator('#settings-back').click();
    await a.locator("#empty-add").click();
    await a.locator("#case-name-options > summary").click();
    await a.locator("#case-name").fill("One shared test");
    await a.locator("#case-scenario").fill("Say hello.");
    await a.locator("#case-expected").fill("Reply hello.");
    await a.locator("#save-case").count();
    await a.locator('#case-form button[type="submit"]').click();
    await b.locator(".case-name").waitFor();
    assert.equal(
      await b.locator(".case-name").textContent(),
      "One shared test",
    );
    await openCase(b);
    await b.locator("#case-name").fill("B unsaved name");
    await openCase(a);
    await a.locator("#case-expected").fill("Updated expectation from A.");
    await a.locator('#case-form button[type="submit"]').click();
    await a.locator("#case-dialog").waitFor({ state: "hidden" });
    await b.waitForFunction(() =>
      document
        .querySelector(".case-card")
        .textContent.includes("Updated expectation from A."),
    );
    assert.equal(await b.locator("#case-name").inputValue(), "B unsaved name");
    await b.locator('#case-form button[type="submit"]').click();
    await b.locator("#case-dialog").waitFor({ state: "hidden" });
    await a.waitForFunction(
      () =>
        document.querySelector(".case-name").textContent === "B unsaved name",
    );
    assert.equal(
      memory.local["evowl:shared:v1"].cases[0].expected,
      "Updated expectation from A.",
    );
    await b.locator("[data-enable]").uncheck();
    await a.waitForFunction(
      () => !document.querySelector("[data-enable]").checked,
    );
    await b.locator("[data-enable]").check();
    await a.waitForFunction(
      () => document.querySelector("[data-enable]").checked,
    );
    await settings(a);
    await a.locator("#remember-key").check();
    await saveModel(a, "shared-model", "KEY_ONE");
    await settings(b);
    await waitValue(b, "#simulator-model", "shared-model");
    await waitValue(b, "#api-key", "KEY_ONE");
    assert.equal(await b.locator("#remember-key").isChecked(), true);
    await b.locator("#simulator-model").fill("B draft model");
    await settings(a);
    await saveModel(a, "newer-model");
    await b.waitForFunction(() =>
      document
        .querySelector("#model-status")
        .textContent.includes("another tab"),
    );
    assert.equal(
      await b.locator("#simulator-model").inputValue(),
      "B draft model",
    );
    const requests = modelCalls.length;
    await b.locator('#model-form button[type="submit"]').click();
    await b.waitForFunction(() =>
      document
        .querySelector("#owl-message-text")
        .textContent.includes("Save again"),
    );
    assert.equal(
      modelCalls.length,
      requests,
      "A stale model form is rejected before sending a provider request",
    );
    await b.locator('#model-form button[type="submit"]').click();
    await b.locator("#view-tests").waitFor({ state: "visible" });
    await settings(a);
    await waitValue(a, "#simulator-model", "B draft model");
    await settings(b);
    assert.equal(await b.locator("#action-pace").count(),0);
    await a
      .locator("details")
      .filter({ has: a.locator("#reset-mode") })
      .locator(":scope > summary")
      .click();
    await a.locator("#reset-mode").selectOption("current");
    await a.waitForFunction(
      () => document.querySelector("#reset-mode").value === "current",
    );
    await b.waitForTimeout(150);
    assert.equal(
      await b.locator("#reset-mode").inputValue(),
      "new-chat",
      "Using current conversation remains specific to a chat",
    );
    if (!(await a.locator("#forget-key").isVisible()))
      await a
        .locator("details")
        .filter({ has: a.locator("#forget-key") })
        .locator(":scope > summary")
        .click();
    await a.locator("#forget-key").click();
    await waitValue(b, "#api-key", "");
    assert.equal(memory.session.apiKey, undefined);
    await a.locator("#settings-back").click();
    await b.locator("#settings-back").click();
    await a.locator(".section-toolbar .menu > summary").first().click();
    await a.locator("#delete-selected").click();
    await b.locator("#empty-add").waitFor();
    await a.locator("#owl-message-action").click();
    await b.locator(".case-card").waitFor();
    const c = structuredClone(memory.local["evowl:shared:v1"].cases[0]);
    await a.evaluate(async (c) => {
      const { saveRun } = await import("./lib/store.js");
      await saveRun({
        id: "shared-history",
        status: "completed",
        createdAt: new Date().toISOString(),
        mode: "live",
        targetTabId: 1,
        targetTitle: "Chat One",
        targetOrigin: "https://one.example",
        config: { k: 1, trials: 5 },
        cases: [c],
        trials: ["pass","fail","pass","pass","fail"].map((status,i)=>({
            id: "trial"+i,mode:"live",
            caseId: c.id,
            name: c.name,
            index: i+1,
            status,
            verdict: {
              summary: "The expected reply was confirmed.",
              criteria: [],
            },
            events: [],
          })),
      });
    }, c);
    await b.locator('[data-view="runs"]').click();
    await b.locator(".result-card").first().waitFor();
    const chart=b.locator(".scores > .ev-chart");
    assert.equal(await chart.locator('tbody tr').count(),5);
    assert.deepEqual(await chart.locator('[data-k="3"] td').allTextContents(),["100.0%","10.0%","1/1"]);
    assert.ok(await chart.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.match(await b.locator("#result-meta").textContent(), /Chat One/);
    assert.equal(await b.locator("#archive-runs").count(), 0);
    await b.reload();
    await b.waitForFunction(
      () => document.documentElement.dataset.ready === "true",
    );
    assert.equal(await b.locator(".case-name").textContent(), "B unsaved name");
    assert.equal(await b.locator("#api-key").inputValue(), "");
    await b.locator('[data-view="runs"]').click();
    await b.locator(".result-card").first().waitFor();
    assert.equal(
      await b.locator("#connection-title").textContent(),
      "Chat Two",
      "Shared history never retargets the page connection",
    );
    assert.ok(modelCalls.every((c) => c.authorization === "Bearer KEY_ONE"));
    assert.ok(
      !JSON.stringify(memory.local["evowl:shared:v1"]).includes("KEY_ONE"),
    );
    assert.deepEqual(errors, []);
    const otherTitle=await b.locator('#connection-title').textContent();
    await a.evaluate(()=>{
      const p=document.querySelector('#setup-review');p.hidden=false;p.innerHTML='<p>The old service had no message editor.</p>';
      document.querySelector('#setup-status').textContent='The old service analysis failed.';
      const tab={id:1,url:'https://new-service.example/chat',title:'New service',windowId:1};
      window.__tabOverrides[1]=tab;
      for(const fn of window.__tabUpdates)fn(1,{url:tab.url},tab);
    });
    await a.waitForFunction(()=>document.querySelector('#connection-title').textContent==='New service');
    assert.equal(await a.locator('#setup-review').isVisible(),false);
    assert.equal(await a.locator('#setup-status').textContent(),'');
    assert.equal(await b.locator('#connection-title').textContent(),otherTitle);
    assert.equal(await a.locator('#reset-mode').inputValue(),'new-chat');
    await settings(b);
    await b.locator("#endpoint").fill(origin+"/v1/responses");
    await waitValue(b,"#api-type","responses");
    await b.locator("#endpoint").fill(origin);
    assert.equal(await b.locator("#endpoint-preview").textContent(),origin+"/v1/responses");
    await b.locator("#endpoint-toggle").click();
    assert.equal(await b.locator("#endpoint-preview").textContent(),"");
    await b.locator("#endpoint-toggle").click();
    assert.equal(await b.locator("#endpoint-preview").textContent(),origin+"/v1/responses");
    await b.locator("#simulator-model").fill("test-responses");
    await b.locator("#api-key").fill("NEW_KEY");
    await b.locator("#save-models").click();
    await waitValue(a,"#api-type","responses");
    assert.equal(modelCalls.at(-1).body.store,false);
    assert.equal(modelCalls.at(-1).authorization,"Bearer NEW_KEY");
    await settings(b);
    await b.locator("#api-type").selectOption("anthropic");
    await waitValue(b,"#endpoint",origin+"/v1/messages");
    assert.ok(await b.locator("#json-options").evaluate(el=>el.hidden));
    await b.locator("#endpoint").fill(origin.replace("http://","")+"/v1");
    assert.equal(await b.locator("#endpoint-preview").textContent(),origin+"/v1/messages");
    await b.locator("#simulator-model").fill("broken");
    await b.locator("#save-models").click();
    await b.waitForFunction(()=>document.querySelector("#owl-message-text").textContent.includes("rejected"));
    assert.equal(memory.local.modelSettings.apiType,"responses");
    assert.equal(memory.local.modelSettings.simulatorModel,"test-responses");
    await b.locator("#simulator-model").fill("test-claude");
    await b.locator("#test-models").click();
    await b.waitForFunction(()=>document.querySelector("#model-status").textContent==="Connection test passed.");
    assert.equal(memory.local.modelSettings.apiType,"responses");
    await b.locator("#save-models").click();
    await waitValue(a,"#api-type","anthropic");
    assert.equal(memory.local.modelSettings.endpoint,origin+"/v1/messages");
    assert.equal(modelCalls.at(-1).key,"NEW_KEY");
    assert.equal(modelCalls.at(-1).authorization,undefined);
    await settings(b);
    await b.locator("#endpoint").fill("https://api.anthropic.com/v1/messages");
    assert.equal(await b.locator("#api-key").inputValue(),"");
    await b.locator("#api-key").fill("DRAFT_KEY");
    await b.locator("#api-type").selectOption("responses");
    assert.equal(await b.locator("#endpoint").inputValue(),"https://api.openai.com/v1/responses");
    assert.equal(await b.locator("#api-key").inputValue(),"");
    assert.deepEqual(errors,[]);
    console.log(
      "PASS real Chromium: two live panels share tests, selections, models, credentials, defaults and results; drafts survive sync, stale saves are rejected, keys forget globally, chat context stays separate and data survives reload.",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
