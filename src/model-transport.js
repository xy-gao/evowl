// The agent SDK issues non-streaming requests without tools. Adapt only those
// requests, keeping the same orchestration, validation, abort and repair path.
const fail = (code, message) => Object.assign(new Error(message), { code });
const invalid = () =>
  fail(
    "API_ERROR",
    "Unexpected model response. Check the API format and endpoint.",
  );
const unfinished = () =>
  fail(
    "API_ERROR",
    "The provider did not return a complete answer. No action was taken.",
  );

function parts(content, api) {
  if (typeof content === "string") return content;
  return content.map((part) => {
    if (part.type === "text")
      return {
        type: api === "responses" ? "input_text" : "text",
        text: part.text,
      };
    if (part.type !== "image_url") throw invalid();
    const url = part.image_url.url;
    const m =
      /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
        url,
      );
    if (!m) throw invalid();
    return api === "responses"
      ? { type: "input_image", image_url: url, detail: "auto" }
      : {
          type: "image",
          source: { type: "base64", media_type: m[1], data: m[2] },
        };
  });
}

function request(api, original, key, endpoint) {
  const headers = new Headers({ "content-type": "application/json" });
  const { messages, model, temperature, response_format } = original;
  const instructions = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const input = messages
    .filter((m) => m.role !== "system")
    .map(({ role, content }) => {
      if (!["assistant", "user"].includes(role)) throw invalid();
      return { role, content: parts(content, api) };
    });
  if (api === "responses") {
    if (key) headers.set("authorization", "Bearer " + key);
    return {
      headers,
      body: {
        model,
        instructions,
        input,
        store: false,
        stream: false,
        ...(temperature != null ? { temperature } : {}),
        ...(response_format?.type === "json_object"
          ? { text: { format: { type: "json_object" } } }
          : {}),
      },
    };
  }
  if (api !== "anthropic") throw invalid();
  if (key) headers.set("x-api-key", key);
  headers.set("anthropic-version", "2023-06-01");
  if (new URL(endpoint).origin === "https://api.anthropic.com")
    headers.set("anthropic-dangerous-direct-browser-access", "true");
  return {
    headers,
    body: {
      model,
      system: instructions,
      messages: input,
      max_tokens: 8192,
      stream: false,
    },
  };
}

// Treat reasoning, refusals, tools and partial messages as non-actionable.
// A complete-looking JSON fragment in an incomplete reply is never executed.
function answer(api, data) {
  if (!data || data.error) throw invalid();
  let blocks;
  if (api === "responses") {
    if (!Array.isArray(data.output)) throw invalid();
    if (data.status !== "completed" || data.incomplete_details)
      throw unfinished();
    const messages = data.output.filter((x) => x?.type !== "reasoning");
    if (
      !messages.length ||
      messages.some(
        (m) =>
          m?.type !== "message" ||
          m.role !== "assistant" ||
          (m.status && m.status !== "completed") ||
          !Array.isArray(m.content),
      )
    )
      throw unfinished();
    // Commentary can quote example JSON. Only a single final decision is safe.
    const final = messages.filter(
      (m) => m.phase == null || m.phase === "final_answer",
    );
    if (final.length !== 1) throw unfinished();
    blocks = final[0].content;
    if (blocks.some((b) => b?.type !== "output_text")) throw unfinished();
  } else {
    if (
      data.type !== "message" ||
      data.role !== "assistant" ||
      !Array.isArray(data.content)
    )
      throw invalid();
    if (data.stop_reason !== "end_turn") throw unfinished();
    blocks = data.content.filter(
      (b) => !["thinking", "redacted_thinking"].includes(b?.type),
    );
    if (blocks.some((b) => b?.type !== "text")) throw unfinished();
  }
  if (blocks.some((b) => typeof b.text !== "string")) throw invalid();
  const text = blocks.map((b) => b.text).join("");
  if (!text.trim()) throw unfinished();
  return text;
}

export async function modelFetch(config, key, init) {
  const { endpoint, apiType = "chat" } = config;
  const options = { ...init, credentials: "omit", redirect: "error" };
  if (apiType === "chat") return globalThis.fetch(endpoint, options);
  const { headers, body } = request(
    apiType,
    JSON.parse(init.body),
    key,
    endpoint,
  );
  const res = await globalThis.fetch(endpoint, {
    ...options,
    headers,
    body: JSON.stringify(body),
  });
  // Leave HTTP errors to the existing SDK handler, which hides response bodies.
  if (!res.ok) return res;
  let data;
  try {
    data = await res.json();
  } catch {
    throw invalid();
  }
  const content = answer(apiType, data);
  return Response.json({
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content },
      },
    ],
  });
}
