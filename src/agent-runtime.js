import { modelFetch } from "./model-transport.js";
import { ToolLoopAgent, Output, isStepCount, APICallError } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { schemas, object } from "./agent-contracts.js";
export { ENGINE } from "./agent-contracts.js";

const failure = (code, message) => Object.assign(new Error(message), { code });

// Local and reasoning models often wrap the JSON answer in prose, a code fence
// or a reasoning trace. Extract the first balanced JSON object from the text so
// only a genuinely malformed reply fails.
// Exclude reasoning examples from actions and repair requests.
function finalAnswer(text) {
  if (typeof text !== "string") return "";
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("<think>")) return text;
  const end = trimmed.indexOf("</think>");
  return end < 0 ? "" : trimmed.slice(end + 8).trimStart();
}
function extractJSON(text) {
  if (typeof text !== "string") return "";
  const start = text.indexOf("{");
  if (start === -1) return text;
  let depth = 0,
    inString = false,
    escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

// Turn a Zod parse error into a short, actionable list of what the model got
// wrong, so a repair request can name the specific problem rather than asking
// the model to guess.
function zodIssues(error) {
  const issues = error?.issues || [];
  const picked = issues.slice(0, 6).map((i) => {
    const at = i.path?.length ? i.path.join(".") + ": " : "";
    return at + (i.message || "invalid value");
  });
  return picked.length
    ? picked.join("; ")
    : "the value does not match the required schema";
}

function buildUserContent(payload, images) {
  if (!images.length) return JSON.stringify(payload);
  return [
    { type: "text", text: JSON.stringify(payload) },
    ...images.map((image) => ({
      type: "file",
      data: image,
      mediaType: /^data:([^;]+)/.exec(image)?.[1] || "image/png",
    })),
  ];
}

const repairMessage = (problem) =>
  `That answer was rejected. Fix ONLY the reported problem and return the corrected JSON object, with no surrounding text or commentary.\n\nProblem: ${problem}`;

export async function runDecision({
  config,
  key,
  model,
  system,
  payload,
  signal,
  images = [],
  role = "connection",
  repair = null,
}) {
  if (signal?.aborted)
    throw failure(
      signal.reason === "stop" ? "STOPPED" : "PAUSED",
      signal.reason === "stop" ? "Evaluation stopped." : "Evaluation paused.",
    );
  const timer = AbortSignal.timeout((config.apiTimeout || 90) * 1000);
  const abortSignal = signal ? AbortSignal.any([signal, timer]) : timer;
  const origin = new URL(config.endpoint).origin;
  const nativeJSON = config.apiType !== "anthropic" && config.nativeJSON;
  let transportError;
  const provider = createOpenAICompatible({
    name: "chatprobe",
    baseURL: origin + "/__chatprobe_sdk",
    apiKey: key || undefined,
    supportsStructuredOutputs: false,
    fetch: async (input, init) => {
      if (String(input) !== origin + "/__chatprobe_sdk/chat/completions")
        throw failure(
          "API_NETWORK",
          "The model attempted an unsupported endpoint.",
        );
      try {
        return await modelFetch(config, key, init);
      } catch (e) {
        if (e.code === "API_ERROR") transportError = e;
        throw e;
      }
    },
  });
  const schema = schemas[role] || object;
  const repairAttempts = Math.max(0, Number(config.repairAttempts ?? 2));

  const messages = [
    { role: "user", content: buildUserContent(payload, images) },
  ];
  if (repair)
    messages.push(
      { role: "assistant", content: JSON.stringify(repair.previous ?? null) },
      { role: "user", content: repairMessage(repair.problem) },
    );

  // A new SDK agent per attempt keeps each decision stateless: no shared
  // provider conversation, message list, memory store, browser tools, or SDK
  // retries of side effects.
  const generate = async (msgs) => {
    const agent = new ToolLoopAgent({
      id: "chatprobe-" + role,
      model: provider.chatModel(model),
      instructions: system,
      maxRetries: 0,
      stopWhen: isStepCount(1),
      output: nativeJSON ? Output.json() : Output.text(),
      ...(config.temperature != null
        ? { temperature: config.temperature }
        : {}),
    });
    return agent.generate({ messages: msgs, abortSignal });
  };

  const mapError = (e) => {
    if (signal?.aborted)
      return failure(
        signal.reason === "stop" ? "STOPPED" : "PAUSED",
        signal.reason === "stop" ? "Evaluation stopped." : "Evaluation paused.",
      );
    if (timer.aborted)
      return failure("API_TIMEOUT", "The model request timed out.");
    if (transportError) return transportError;
    if (["MODEL_FORMAT", "API_NETWORK", "PAUSED", "STOPPED"].includes(e.code))
      return e;
    if (APICallError.isInstance(e)) {
      const detail = String(
        (typeof e.responseBody === "object" && e.responseBody !== null
          ? JSON.stringify(e.responseBody)
          : e.responseBody) ||
          e.message ||
          "",
      );
      if (
        config.apiType === "anthropic" &&
        /CORS requests are not allowed/i.test(detail)
      )
        return failure(
          "API_ERROR",
          "This Claude organization blocks browser requests. Use an approved gateway.",
        );
      // A context-window overflow is a recoverable, caller-actionable condition,
      // unlike an authentication or routing failure. Expose it so the caller can
      // retry with a trimmed page rather than giving up.
      if (
        e.statusCode === 400 &&
        /context length|context window|maximum context|context_size|prompt is longer|token limit/i.test(
          detail,
        )
      )
        return failure(
          "API_CONTEXT_LENGTH",
          "The page evidence is too large for the model's context window.",
        );
      const reason =
        {
          401: "API key was rejected.",
          403: "Model access was denied.",
          404: "Endpoint or model was not found.",
          429: "Model rate limit or quota exceeded.",
        }[e.statusCode] || "Model API request failed.";
      return failure(
        "API_ERROR",
        `${reason}${e.statusCode ? " HTTP " + e.statusCode + "." : ""}`,
      );
    }
    if (
      /NoObjectGenerated|TypeValidation|JSONParse|NoOutputGenerated/.test(
        e.name,
      )
    )
      return failure(
        "MODEL_FORMAT",
        "The model returned an invalid structured decision.",
      );
    return failure(
      "API_NETWORK",
      "Cannot reach the model endpoint. Check its address and page access.",
    );
  };

  let attemptMessages = messages;
  for (let attempt = 0; ; attempt++) {
    let result;
    try {
      result = await generate(attemptMessages);
    } catch (e) {
      throw mapError(e);
    }

    let value;
    let raw;
    if (nativeJSON) {
      value = result.output;
      raw = value === undefined ? "" : JSON.stringify(value);
    } else {
      raw = finalAnswer(result.text);
      try {
        value = JSON.parse(extractJSON(raw));
      } catch {
        value = undefined;
      }
    }

    let problem = null;
    if (value === undefined) {
      problem = "The model did not return valid JSON.";
    } else {
      const parsed = schema.safeParse(value);
      if (parsed.success) return parsed.data;
      problem = `The ${role} model returned an unsupported decision format: ${zodIssues(parsed.error)}.`;
    }

    if (attempt >= repairAttempts) throw failure("MODEL_FORMAT", problem);
    // Self-heal: feed the rejected answer and the specific problem back so the
    // model corrects itself instead of relying on hardcoded tolerance.
    attemptMessages = [
      ...attemptMessages,
      { role: "assistant", content: raw.slice(0, 12000) },
      { role: "user", content: repairMessage(problem) },
    ];
  }
}
