import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  apiDefaults,
  bindEndpoint,
  resolveEndpoint,
  endpointFor,
  inferFormat,
} from "../extension/ui/api-format.js";
import { completion } from "../extension/lib/llm.js";
import { warmupKey } from "../extension/lib/warmup-memory.js";
const ok = '{"connected":true}';
const image = "data:image/png;base64,aA==";
const scenario = "Plan for today";
const secret = "FIXTURE_SECRET";
const invoke = (apiType, extra = {}, options = {}, signal) =>
  completion(
    {
      apiType,
      endpoint: apiDefaults[apiType],
      temperature: null,
      apiTimeout: 1,
      ...extra,
    },
    secret,
    "fixture",
    "Only JSON",
    { scenario },
    signal,
    options,
  );
function reply(apiType, text = ok) {
  return apiType === "responses"
    ? {
        status: "completed",
        output: [
          { type: "reasoning", summary: [{ text: '{"connected":false}' }] },
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text }],
          },
        ],
      }
    : {
        type: "message",
        role: "assistant",
        stop_reason: "end_turn",
        content: [
          { type: "thinking", thinking: '{"connected":false}' },
          { type: "text", text },
        ],
      };
}
function install(t, respond) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { headers, body } = init;
    calls.push({
      url,
      init,
      headers: new Headers(headers),
      body: JSON.parse(body),
    });
    return respond(calls.length);
  });
  return calls;
}
test("recognized endpoint paths select the right protocol without touching custom URLs", () => {
  for (const [type, url] of Object.entries(apiDefaults)) {
    assert.equal(inferFormat(url + "/"), type);
    assert.equal(endpointFor(apiDefaults.chat, type), url);
    assert.equal(
      endpointFor("https://gateway.test/opaque", type),
      "https://gateway.test/opaque",
    );
  }
  assert.equal(
    endpointFor(
      "https://localhost:8080/proxy/v1/chat/completions",
      "anthropic",
    ),
    "https://localhost:8080/proxy/v1/messages",
  );
  assert.equal(
    inferFormat("https://provider.test/proxy/v1/responses"),
    "responses",
  );
  assert.equal(inferFormat("https://provider.test/foo"), null);
  const key = (apiType) =>
    warmupKey(
      "https://chat.test",
      {},
      { apiType, endpoint: "https://model.test/gateway" },
    );
  assert.equal(key("chat"), key(undefined));
  assert.notEqual(key("chat"), key("responses"));
  assert.notEqual(key("responses"), key("anthropic"));
});
for (const type of ["responses", "anthropic"]) {
  test(
    type +
      " supports text, image input and repair without credentials or memory in the payload",
    async (t) => {
      const calls = install(t, (n) =>
        Response.json(reply(type, n === 1 ? "bad json" : ok)),
      );
      const r = await invoke(type, {}, { images: [image] });
      assert.deepEqual(r, { connected: true });
      assert.equal(calls.length, 2);
      for (const [i, { url, body, headers, init }] of calls.entries()) {
        assert.equal(url, apiDefaults[type]);
        assert.equal(init.credentials, "omit");
        assert.equal(init.redirect, "error");
        assert.equal(body.model, "fixture");
        assert.equal(body.stream, false);
        assert.equal(body.previous_response_id, undefined);
        assert.equal(body.tools, undefined);
        assert.ok(!JSON.stringify(body).includes(secret));
        const msgs = body.input || body.messages;
        assert.deepEqual(
          msgs.map((x) => x.role),
          i ? ["user", "assistant", "user"] : ["user"],
        );
        assert.equal(msgs[0].content[0].text, JSON.stringify({ scenario }));
        if (type === "responses") {
          assert.equal(body.instructions, "Only JSON");
          assert.equal(body.store, false);
          assert.equal(body.messages, undefined);
          assert.equal(headers.get("authorization"), "Bearer " + secret);
          assert.equal(headers.get("x-api-key"), null);
          assert.deepEqual(msgs[0].content[1], {
            type: "input_image",
            image_url: image,
            detail: "auto",
          });
        } else {
          assert.equal(body.system, "Only JSON");
          assert.ok(body.max_tokens >= 1024);
          assert.equal(body.input, undefined);
          assert.equal(headers.get("authorization"), null);
          assert.equal(headers.get("x-api-key"), secret);
          assert.equal(headers.get("anthropic-version"), "2023-06-01");
          assert.equal(
            headers.get("anthropic-dangerous-direct-browser-access"),
            "true",
          );
          assert.deepEqual(msgs[0].content[1], {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "aA==" },
          });
        }
      }
    },
  );
  test(
    type +
      " keeps the exact proxy route and validates role contracts in JSON mode",
    async (t) => {
      const endpoint = "https://gateway.test/custom";
      const calls = install(t, () =>
        Response.json(reply(type, '{"type":"finish","reason":"done"}')),
      );
      const result = await invoke(
        type,
        { endpoint, nativeJSON: true, temperature: 0 },
        {
          role: "simulator",
          repair: { previous: { type: "bad" }, problem: "Invalid type" },
        },
      );
      assert.equal(result.type, "finish");
      const [{ url, headers, body }] = calls;
      assert.equal(url, endpoint);
      assert.equal(
        headers.get("anthropic-dangerous-direct-browser-access"),
        null,
      );
      assert.equal(body.response_format, undefined);
      if (type === "responses") {
        assert.equal(body.temperature, 0);
        assert.equal(body.text.format.type, "json_object");
      } else {
        assert.equal(body.temperature, undefined);
        assert.equal(body.text, undefined);
      }
      assert.deepEqual(
        (body.messages || body.input).map((m) => m.role),
        ["user", "assistant", "user"],
      );
    },
  );
  test(
    type +
      " rejects incomplete, refused and tool output without executing a JSON fragment",
    async (t) => {
      const unsafe = '{"type":"send_message","text":"do not use"}';
      const calls = install(t, (n) => {
        const data = reply(type, unsafe);
        if (type === "responses") {
          if (n === 1) data.status = "incomplete";
          if (n === 2)
            data.output[1].content.push({ type: "refusal", refusal: "no" });
          if (n === 3) data.output.push({ type: "function_call" });
        } else {
          data.stop_reason = ["max_tokens", "refusal", "tool_use"][n - 1];
        }
        return Response.json(data);
      });
      for (let i = 0; i < 3; i++)
        await assert.rejects(invoke(type, {}, { role: "simulator" }), {
          code: "API_ERROR",
        });
      assert.equal(calls.length, 3);
    },
  );
  test(
    type +
      " preserves timeouts, cancellation, HTTP redaction and never tries a different endpoint",
    async (t) => {
      const calls = install(t, (n) =>
        n === 1 ? new Response(secret, { status: 401 }) : new Promise(() => {}),
      );
      await assert.rejects(
        invoke(type),
        (e) => e.code === "API_ERROR" && !e.message.includes(secret),
      );
      assert.equal(calls.length, 1);
      const controller = new AbortController();
      controller.abort("stop");
      await assert.rejects(invoke(type, {}, {}, controller.signal), {
        code: "STOPPED",
      });
      assert.equal(calls.length, 1);
      globalThis.fetch.mock.mockImplementation(
        async (url, init) =>
          new Promise((resolve, reject) => {
            init.signal.addEventListener(
              "abort",
              () => reject(init.signal.reason),
              { once: true },
            );
          }),
      );
      const active = setTimeout(() => {}, 1500);
      try {
        await assert.rejects(invoke(type, { apiTimeout: 0.055 }), {
          code: "API_TIMEOUT",
        });
      } finally {
        clearTimeout(active);
      }
    },
  );
}
test("Claude organization restriction is actionable and does not leak provider details", async (t) => {
  install(t, () =>
    Response.json(
      {
        type: "error",
        error: {
          message:
            "CORS requests are not allowed for this Organization " + secret,
        },
      },
      { status: 401 },
    ),
  );
  await assert.rejects(
    invoke("anthropic"),
    (e) =>
      e.code === "API_ERROR" &&
      /browser requests/.test(e.message) &&
      !e.message.includes(secret),
  );
});

test("Responses ignores intermediate commentary containing a different action", async (t) => {
  install(t, (n) => {
    const data = reply("responses", '{"type":"finish","reason":"done"}');
    const message = data.output[1];
    message.phase = "final_answer";
    data.output.unshift({
      ...message,
      phase: "commentary",
      content: [
        {
          type: "output_text",
          text: '{"type":"send_message","text":"example"}',
        },
      ],
    });
    if (n === 2) data.output.pop();
    return Response.json(data);
  });
  assert.equal(
    (await invoke("responses", {}, { role: "simulator" })).type,
    "finish",
  );
  await assert.rejects(invoke("responses", {}, { role: "simulator" }), {
    code: "API_ERROR",
  });
});

test("base URLs expand once for all three APIs, keeping custom prefixes and versions", () => {
  for (const [api, route] of [
    ["chat", "chat/completions"],
    ["responses", "responses"],
    ["anthropic", "messages"],
  ]) {
    for (const [raw, base] of [
      ["  https://gateway.test/  ", "https://gateway.test/v1"],
      ["model.test:8443/v1/", "https://model.test:8443/v1"],
      ["https://gateway.test/api/v1", "https://gateway.test/api/v1"],
      ["https://gateway.test/proxy/v4/", "https://gateway.test/proxy/v4"],
      ["localhost:1234", "http://localhost:1234/v1"],
      ["127.0.0.1:11434/v1/", "http://127.0.0.1:11434/v1"],
      ["[::1]:8080", "http://[::1]:8080/v1"],
      [
        "https://gateway.test/compatible-mode",
        "https://gateway.test/compatible-mode/v1",
      ],
      [
        "https://gateway.test/v1beta/openai/",
        "https://gateway.test/v1beta/openai",
      ],
      ["https://gateway.test/openai/v1", "https://gateway.test/openai/v1"],
      ["https://gateway.test/api", "https://gateway.test/api"],
    ]) {
      const resolved = resolveEndpoint(raw, api);
      assert.equal(resolved, base + "/" + route);
      assert.equal(resolveEndpoint(resolved, api), resolved);
    }
    assert.equal(
      resolveEndpoint("https://custom.test/infer", api),
      "https://custom.test/infer",
    );
    assert.equal(
      resolveEndpoint("https://custom.test/infer/", api, "base"),
      "https://custom.test/infer/" + route,
    );
  }
  assert.equal(inferFormat("api.anthropic.com/v1"), "anthropic");
  assert.equal(
    endpointFor("api.openai.com/v1/chat/completions", "anthropic"),
    apiDefaults.anthropic,
  );
  assert.equal(
    endpointFor("https://messages", "responses"),
    "https://messages",
  );
});
test("base URL validation fails closed before permission requests or credentialed calls", () => {
  for (const raw of [
    "http://not-local.test/v1",
    "https://name:password@provider.test",
    "https://provider.test/?key=abc",
    "provider.test/v1#secret",
    "file:///a",
    "javascript:alert(0)",
    "//example.test",
    "127.0.0.1:9000@evil.test",
    "invalid host",
    "",
  ]) {
    assert.throws(() => resolveEndpoint(raw, "chat"), { code: "CONFIG" });
  }
});
test("saved custom endpoint stays literal, edits update preview and exact overrides", () => {
  const w = new JSDOM(readFileSync("extension/index.html", "utf8")).window;
  const d = w.document,
    api = bindEndpoint(d);
  api.load("https://example.test/v1", "chat");
  assert.equal(api.resolve(), "https://example.test/v1");
  const field = d.querySelector("#endpoint");
  field.value = "api.anthropic.com";
  field.dispatchEvent(new w.Event("input"));
  assert.equal(d.querySelector("#api-type").value, "anthropic");
  assert.equal(api.resolve(), apiDefaults.anthropic);
  d.querySelector("#endpoint-toggle").click();
  assert.equal(api.resolve(), "https://api.anthropic.com");
  field.value = "https://proxy.test/v1?key=secret";
  field.dispatchEvent(new w.Event("input"));
  assert.equal(d.querySelector("#endpoint-preview").textContent, "");
  assert.throws(api.resolve);
  w.close();
});
