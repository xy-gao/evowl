import { translate } from "./i18n.js";
// Read-only presentation of short, validated model explanations. This module
// never calls a model, changes a verdict, or writes into evaluation evidence.
const finalStates = ["pass", "fail", "inconclusive"];
function excerpt(value) {
  if (typeof value !== "string" || value.length > 2400) return "";
  const clean = value
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
  if (
    !clean ||
    /\bf\d+:n\d+\b|\bn\d+\b|\b(?:stamp|lease|documentId|canSubmit|responseRefs|watchRefs|user_turn)\b|aria-[a-z]|```|\bBearer\s+|\bsk-[\w-]{12,}|https?:\/\//i.test(
      clean,
    ) ||
    /^\s*[\[{]/.test(clean)
  )
    return "";
  const first = clean.match(/^.*?(?:[。！？]|[.!?](?=\s|$))/u)?.[0];
  const text = first?.length >= 18 ? first : clean;
  if (text.length <= 128) return text;
  return (
    text
      .slice(0, 125)
      .replace(/\s+\S*$/, "")
      .trimEnd() + "…"
  );
}
export function owlComment(run, now = Date.now()) {
  const trial =
    run.presentation?.kind === "trial_result"
      ? run.trials?.find((t) => t.id === run.presentation.trialId) ||
        run.trials?.at(-1)
      : run.trials?.find((t) => t.status === "running");
  if (trial && finalStates.includes(trial.status)) {
    const status = trial.status,
      criterion = trial.verdict?.criteria?.find(
        (c) =>
          c.status ===
            (status === "inconclusive" ? "insufficient_evidence" : status) &&
          c.reason &&
          (status === "inconclusive" || c.evidence?.length),
      );
    const reason = excerpt(criterion?.reason);
    if (!reason) return null;
    return {
      key: `${run.id}:result:${trial.id}`,
      text:
        translate(
          {
            pass: "Passed. ",
            fail: "I found a mismatch: ",
            inconclusive: "I couldn’t verify this: ",
          }[status],
        ) + reason,
      priority: true,
    };
  }
  if (run.status !== "running") return null;
  let source;
  if (!trial && run.pretest?.status === "running") {
    const c = run.pretest.comment;
    if (
      c &&
      c.phase === run.pretest.phase &&
      ["working", "inspect", "uncertain"].includes(c.state)
    )
      source = { ...c, prefix: "Quick chat check: " };
  } else if (trial) {
    if (["sending", "acting", "composing"].includes(trial.phase)) {
      const r = trial.recoveries?.findLast((r) => r.detail?.action?.reason);
      if (r)
        source = {
          text: r.detail.action.reason,
          at: r.at,
          prefix: "I’m adjusting the chat: ",
        };
    } else if (["waiting", "opening"].includes(trial.phase)) {
      const d = trial.pending?.observer?.decisions?.findLast(
        (d) =>
          ["working", "inspect", "uncertain"].includes(d.state) && d.reason,
      );
      if (d) source = { text: d.reason, at: d.at, prefix: "I’m watching: " };
    } else if (trial.phase === "planning") {
      const e = trial.events?.findLast(
        (e) => e.kind === "perception" && e.stage === "handoff" && !e.opening,
      );
      if (e)
        source = {
          text: e.decision?.reason,
          at: e.at,
          prefix: "I’ve read the reply: ",
        };
    }
  }
  if (!source) return null;
  const age = now - Date.parse(source.at);
  if (Number.isFinite(age) && (age > 20000 || age < -1000)) return null;
  const reason = excerpt(source.text);
  if (!reason) return null;
  if (
    /\btest\b.{0,16}\b(?:pass|fail|succeed)|\b(?:pass|fail)\w*\b.{0,16}\btest\b|测试.{0,8}(?:通过|失败)|\bverdict\b|评分/i.test(
      reason,
    )
  )
    return null;
  return {
    key: `${run.id}:${trial?.id || "warmup"}:${trial?.phase || run.pretest.phase}:${reason}`,
    text: translate(source.prefix) + reason,
    priority: false,
  };
}
export function createOwlCommentary(messages, { now = Date.now, owl } = {}) {
  let runId,
    lastAt = -Infinity;
  const shown = new Set();
  return {
    sync(run) {
      try {
        if (run.id !== runId) {
          runId = run.id;
          shown.clear();
          lastAt = -Infinity;
          messages.clear("commentary");
          owl?.clearSpeech();
        }
        const comment = owlComment(run, now());
        if (!comment) {
          if (
            run.status === "stopped" ||
            run.presentation?.kind === "trial_result"
          ) {
            messages.clear("commentary");
            owl?.clearSpeech();
          }
          return;
        }
        if (shown.has(comment.key)) return;
        if (messages.channel && messages.channel !== "commentary") {
          shown.add(comment.key);
          return;
        }
        if (!comment.priority && now() - lastAt < 6000) return;
        shown.add(comment.key);
        lastAt = now();
        const options = { channel: "commentary", duration: 4500 };
        if (owl?.say(comment.text, options)) messages.clear("commentary");
        else messages.say(comment.text, options);
      } catch {} // Optional presentation must never interrupt evaluation.
    },
  };
}
