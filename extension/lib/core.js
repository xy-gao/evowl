export const DEFAULTS = {
  actionPace: "guided",
  apiType: "chat",
  endpoint: "https://api.openai.com/v1/chat/completions",
  simulatorModel: "",
  judgeModel: "",
  apiTimeout: 90,
  repairAttempts: 2,
  maxTurns: 8,
  responseTimeout: 180,
  idleTimeout: 60,
  trialTimeout: 300,
  settleMs: 1800,
  trials: 3,
  resetMode: "new-chat",
  screenshots: false,
  temperature: 0.4,
  contextBudget: 24000,
};
export const EMPTY_PROFILE = {
  input: "",
  send: "",
  assistant: "",
  user: "",
  conversation: "",
  workspace: "",
  busy: "",
  newChat: "",
  frameId: 0,
};
export const uid = () => crypto.randomUUID();
export class EvalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EvalError";
    this.code = code;
  }
}
export function parseCSV(input) {
  const text = input.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
    } else if (c === '"') {
      if (field || closed)
        throw new Error("Unexpected quote in CSV. Quote the complete field.");
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
      closed = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      field = "";
      closed = false;
    } else {
      if (closed && c.trim())
        throw new Error("Unexpected text after a quoted CSV field.");
      if (!closed) field += c;
    }
  }
  if (quoted) throw new Error("CSV contains an unclosed quoted field.");
  row.push(field);
  if (row.some((x) => x.trim())) rows.push(row);
  if (!rows.length) throw new Error("CSV is empty.");
  const headers = rows
    .shift()
    .map((x) => x.trim().toLowerCase().replace(/[ -]+/g, "_"));
  const si = headers.findIndex((x) =>
    ["scenario", "user_instructions", "simulated_user_instructions"].includes(
      x,
    ),
  );
  const ei = headers.findIndex((x) =>
    [
      "expected",
      "expected_result",
      "expected_results",
      "expected_behavior_and_outcome",
    ].includes(x),
  );
  if (si < 0 || ei < 0)
    throw new Error(
      "CSV needs scenario and expected columns. Download the template for an example.",
    );
  if (!rows.length) throw new Error("CSV has a header but no test cases.");
  return rows.map((r, i) => {
    if (r.length !== headers.length)
      throw new Error(
        `CSV row ${i + 2} has ${r.length} fields; expected ${headers.length}.`,
      );
    const scenario = r[si]?.trim(),
      expected = r[ei]?.trim();
    if (!scenario || !expected)
      throw new Error(`CSV row ${i + 2} needs both scenario and expected.`);
    return {
      id: uid(),
      name: (r[headers.indexOf("name")] || `Imported case ${i + 1}`).trim(),
      scenario,
      expected,
      enabled: true,
    };
  });
}
export function toCSV(rows, headers) {
  const quote = (x) => '"' + String(x ?? "").replaceAll('"', '""') + '"';
  return (
    "\uFEFF" +
    [headers, ...rows].map((r) => r.map(quote).join(",")).join("\r\n")
  );
}
export function parseJSON(text) {
  if (typeof text !== "string")
    throw new EvalError(
      "MODEL_FORMAT",
      "The model returned no text. Use a model supporting JSON instructions.",
    );
  const clean = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(clean);
  } catch {
    throw new EvalError(
      "MODEL_FORMAT",
      "The model did not return valid JSON. Try another model or review its JSON support.",
    );
  }
}
export function validateAction(a) {
  if (!a || !["send_message", "wait", "finish"].includes(a.type))
    throw new EvalError(
      "SIMULATOR_FORMAT",
      "The simulated user can only send chat text, wait or finish. Generated UI actions are disabled.",
    );
  if (
    a.type === "send_message" &&
    (typeof a.text !== "string" || !a.text.trim() || a.text.length > 12000)
  )
    throw new EvalError(
      "SIMULATOR_FORMAT",
      "Simulator returned an invalid message.",
    );
  const fields =
    a.type === "send_message" ? ["type", "text"] : ["type", "reason"];
  if (
    Object.keys(a).some((k) => !fields.includes(k)) ||
    (a.reason !== undefined && typeof a.reason !== "string")
  )
    throw new EvalError(
      "SIMULATOR_FORMAT",
      "The text-only action contains unsupported fields.",
    );
  return a;
}
export function validateRubric(data) {
  if (
    !data ||
    !Array.isArray(data.criteria) ||
    !data.criteria.length ||
    data.criteria.length > 30
  )
    throw new EvalError("JUDGE_FORMAT", "Rubric must contain 1–30 criteria.");
  const ids = new Set();
  return data.criteria.map((c, i) => {
    if (typeof c.description !== "string" || !c.description.trim())
      throw new EvalError("JUDGE_FORMAT", `Criterion ${i + 1} is empty.`);
    const id = String(c.id || `C${i + 1}`);
    if (ids.has(id))
      throw new EvalError("JUDGE_FORMAT", "Rubric IDs must be unique.");
    ids.add(id);
    return { id, description: c.description.trim() };
  });
}
export function validateVerdict(data, rubric, events) {
  if (!data || !Array.isArray(data.criteria))
    throw new EvalError(
      "JUDGE_FORMAT",
      "Judge did not return criterion results.",
    );
  const validIds = new Set(events.map((e) => e.id));
  const criteria = rubric.map((c) => {
    const matches = data.criteria.filter((x) => x.id === c.id);
    if (matches.length !== 1)
      throw new EvalError(
        "JUDGE_FORMAT",
        `Judge must return criterion ${c.id} exactly once.`,
      );
    const r = matches[0];
    if (
      !["pass", "fail", "insufficient_evidence"].includes(r.status) ||
      typeof r.reason !== "string"
    )
      throw new EvalError(
        "JUDGE_FORMAT",
        "Judge returned an invalid criterion verdict.",
      );
    if (!Array.isArray(r.evidence))
      throw new EvalError(
        "JUDGE_FORMAT",
        "Judge must cite evidence event IDs.",
      );
    const evidence = [...new Set(r.evidence)].filter((id) => validIds.has(id));
    if (evidence.length !== r.evidence.length)
      throw new EvalError(
        "JUDGE_FORMAT",
        "Judge cited missing or duplicate evidence IDs.",
      );
    const status =
      ["pass", "fail"].includes(r.status) && !evidence.length
        ? "insufficient_evidence"
        : r.status;
    return {
      ...c,
      status,
      reason:
        status !== r.status
          ? "No evidence was cited for the claimed verdict."
          : r.reason,
      evidence,
    };
  });
  const status = criteria.some((c) => c.status === "fail")
    ? "fail"
    : criteria.every((c) => c.status === "pass")
      ? "pass"
      : "inconclusive";
  return {
    status,
    criteria,
    summary: typeof data.summary === "string" ? data.summary : "",
  };
}
export { metrics } from "./reliability.js";
export function endpointOrigin(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new EvalError(
      "CONFIG",
      "Enter the full model API endpoint URL.",
    );
  }
  if (url.username || url.password || url.search || url.hash)
    throw new EvalError(
      "CONFIG",
      "Keep credentials out of the endpoint URL. Use the API key field.",
    );
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
  )
    throw new EvalError(
      "CONFIG",
      "Use HTTPS, or HTTP on localhost for a local model.",
    );
  return url.origin + "/*";
}
export { GENERAL_CASES as PRESETS } from "./scenarios.js";
