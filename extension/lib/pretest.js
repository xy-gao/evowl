import { uid, EvalError } from "./core.js";
import { observeUntilUserTurn } from "./perception.js";
import { guardAction } from "./page-state.js";
import { delay } from "./browser.js";
import { validateConnection } from "./setup.js";
import {
  warmupKey,
  rememberedWarmup,
  rememberWarmup,
  forgetWarmup,
} from "./warmup-memory.js";

export const WARMUP_QUESTIONS = [
  "This is only an Evowl warm-up connection test. Please reply OK.",
];
export const TEXT_PROBE = WARMUP_QUESTIONS[0];
export function pickWarmupQuestion() {
  return TEXT_PROBE;
}

export function boundedBrowser(connected, budget) {
  return {
    ...connected,
    // Cleanup must still reach the page after the execution budget is aborted.
    cancelPrepared: (actionId) =>
      connected.command("cancelPrepared", { actionId }),
    command: (...args) => budget.run(() => connected.command(...args), 15000),
    observe: (...args) => budget.run(() => connected.observe(...args), 15000),
    checkLease: (...args) =>
      budget.run(() => connected.checkLease(...args), 15000),
  };
}

// A transport check, separate from scored cases: one harmless text message and
// one observed reply. No choice requests, UI exercises or extra grading model.
export async function runPretest({
  browser,
  config,
  profile,
  key,
  signal,
  record,
  onUpdate,
  observe = observeUntilUserTurn,
  targetTabId,
  validate = validateConnection,
  question,
  onOpening,
}) {
  record.status = "running";
  record.startedAt = new Date().toISOString();
  record.events = [];
  record.capabilities = {
    sentMessage: false,
    readReply: false,
    textOnly: true,
  };
  const check = () => {
    if (signal?.aborted) throw signal.reason;
  };
  const update = async (label) => {
    check();
    record.stage = label;
    await onUpdate?.(`Pretest · ${label}`);
  };
  const log = (data) => {
    const e = {
      id: "P" + (record.events.length + 1),
      at: new Date().toISOString(),
      ...data,
    };
    record.events.push(e);
    return e;
  };
  const recovery = async (phase, error) => {
    record.recoveries ??= [];
    record.recoveries.push({
      at: new Date().toISOString(),
      phase,
      code: error.code || "PAGE_CONNECTION",
      message: "Rechecking this warm-up step without repeating a sent message.",
    });
    record.comment = null;
    await update("The chat is still getting ready. Checking this step again…");
    try {
      await delay(350, signal);
    } catch (e) {
      check();
      throw e;
    }
    await browser.refresh?.();
    check();
  };
  const recoverable = (e) =>
    [
      "SETUP",
      "RESET_CONTROL",
      "PAGE_CONNECTION",
      "PAGE_DRIVER",
      "OBSERVATION_IDLE",
      "OBSERVATION_UNCERTAIN",
      "API_NETWORK",
      "API_TIMEOUT",
    ].includes(e.code);
  const perceive = async (
    before,
    action = null,
    receipt = null,
    phase = "opening",
  ) => {
    record.phase = phase;
    record.comment = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = {};
      try {
        return await observe({
          browser,
          before,
          action,
          receipt,
          config,
          key,
          profile,
          signal,
          state,
          onCheckpoint: (state, label) => {
            const d = state.decisions?.findLast(
              (d) =>
                [
                  "working",
                  "inspect",
                  "uncertain",
                  "user_turn",
                  "blocked",
                ].includes(d.state) && d.reason,
            );
            if (d)
              record.comment = {
                source: "observer",
                phase,
                state: d.state,
                text: d.reason,
                at: d.at || new Date().toISOString(),
              };
            return update(label);
          },
        });
      } catch (e) {
        check();
        if (
          e.code === "OBSERVATION_BLOCKED" &&
          /captcha|sign.?in|log.?in|authentication|permission|access denied|manual intervention|人机|验证码|登录|授权/i.test(
            e.message || "",
          )
        )
          throw e;
        const previousConversation =
          action?.type === "reset" &&
          e.code === "OBSERVATION_BLOCKED" &&
          (e.diagnostic?.decisions || []).some(
            (d) => d.reason === "The previous conversation is still visible.",
          );
        const settlingReset =
          action?.type === "reset" &&
          e.code === "OBSERVATION_BLOCKED" &&
          !/captcha|sign.?in|log.?in|authentication|permission|access denied|manual intervention|人机|验证码|登录|授权/i.test(
            e.message || "",
          );
        if (
          attempt ||
          (!recoverable(e) && !previousConversation && !settlingReset)
        )
          throw e;
        await recovery(phase, e);
        if (previousConversation && !receipt?.result?.acknowledgementLost) {
          const current = await browser.observe(),
            editor = current.frames.find(
              (f) => f.frameId === Number(profile.frameId || 0),
            )?.editor;
          if (editor?.draft || editor?.generating) throw e;
          before = current;
          const reset = await browser.command("reset");
          receipt = { status: "done", result: reset };
          record.recoveries.at(-1).resetRetried = true;
        }
      }
    }
  };
  await update("Checking the chat page…");
  record.phase = "connecting";
  try {
    await browser.command("bind");
  } catch (e) {
    check();
    if (!recoverable(e)) throw e;
    await recovery("connecting", e);
    await browser.command("bind");
  }
  let page = await browser.observe();
  const frame =
    page.frames.find((f) => f.frameId === Number(profile.frameId || 0)) ||
    page.frames[0];
  if (frame.editor.draft)
    throw new EvalError(
      "DRAFT",
      "Clear the existing draft before checking the chat.",
    );
  record.memoryKey = warmupKey(page.url, profile, config);
  const memory = await rememberedWarmup(record.memoryKey);
  check();
  if (
    config.resetMode === "new-chat" &&
    memory &&
    profile.aiSetup?.confidence === "high" &&
    targetTabId &&
    (await validate(targetTabId, profile))
  ) {
    check();
    record.status = "ready";
    record.phase = "ready";
    record.method = "remembered";
    record.verifiedAt = memory.verifiedAt;
    record.summary =
      "Previously verified; chat controls still match. Warm-up skipped.";
    record.finishedAt = new Date().toISOString();
    await update("Chat recognized · starting your tests");
    return record;
  }
  await forgetWarmup(record.memoryKey);
  await browser.command("startTrial", { trialId: "pretest-" + uid() });
  if (config.resetMode !== "new-chat") {
    const ready = await perceive(page);
    onOpening?.(ready);
    log({
      kind: "observation",
      stage: "initial",
      observation: ready.observation,
    });
    record.status = "ready";
    record.method = "readiness_only";
    record.summary =
      "Page readiness checked. A send/reply probe requires New chat mode; the current conversation was preserved.";
  } else {
    record.method = "text_exchange";
    record.phase = "opening";
    record.comment = null;
    await update("Opening a separate warm-up chat…");
    let reset;
    try {
      reset = await browser.command("reset");
    } catch (e) {
      check();
      if (!["RESET_CONTROL", "SETUP"].includes(e.code)) throw e;
      await recovery("opening", e);
      reset = await browser.command("reset");
    }
    let ready = await perceive(
      page,
      { type: "reset" },
      { status: "done", result: reset },
    );
    log({
      kind: "observation",
      stage: "initial",
      observation: ready.observation,
    });
    const probe = question || TEXT_PROBE;
    record.question = probe;
    const action = { type: "send_message", text: probe },
      actionId = uid();
    let before, receipt, intent;
    for (let attempt = 0; attempt < 3; attempt++) {
      check();
      if (attempt) {
        await update("The page changed. Checking the fresh chat again…");
        ready = await perceive(
          page,
          { type: "reset" },
          { status: "done", result: reset },
        );
      }
      const lease = guardAction(ready.lease, action);
      if (!(await browser.checkLease(lease)).valid) continue;
      before = await browser.observe();
      const id = attempt ? uid() : actionId;
      intent = log({ kind: "action", action, actionId: id, executed: false });
      record.phase = "sending";
      record.comment = null;
      await update("Sending the connection check…");
      try {
        receipt = await browser.command("act", {
          action,
          actionId: id,
          lease,
          semantic: true,
          ...(browser.adaptive ? { beforePage: before } : {}),
        });
      } catch (e) {
        check();
        if (
          e.code &&
          !["PAGE_CONNECTION", "PAGE_DRIVER", "ACTION_UNCERTAIN"].includes(
            e.code,
          )
        )
          throw e;
        receipt = await browser
          .command("receipt", {
            actionId: id,
            actionFrame: Number(profile.frameId || 0),
          })
          .catch(() => null);
        if (receipt?.status !== "done")
          throw new EvalError(
            "ACTION_UNCERTAIN",
            "The warm-up message was not acknowledged. It was not replayed.",
          );
      }
      if (receipt?.status !== "stale") break;
      intent.cancelled = true;
    }
    if (receipt?.status !== "done")
      throw new EvalError(
        "PRETEST",
        "The chat kept changing before I could send the warm-up.",
      );
    check();
    intent.executed = true;
    intent.browserResult = receipt.result;
    record.capabilities.sentMessage = true;
    const reply = await perceive(before, action, receipt, "reply");
    intent.browserResult = { ...intent.browserResult, accepted: true };
    check();
    log({ kind: "observation", stage: "turn", observation: reply.observation });
    record.capabilities.readReply = true;
    // This is transport verification. A completed refusal also counts as a
    // reply; the requested OK is never a scored correctness criterion.
    record.phase = "cleanup";
    record.comment = null;
    await update("Starting a fresh chat for your tests…");
    page = await browser.observe();
    let cleared;
    try {
      cleared = await browser.command("reset");
    } catch (e) {
      check();
      if (!["RESET_CONTROL", "SETUP"].includes(e.code)) throw e;
      await recovery("cleanup", e);
      cleared = await browser.command("reset");
    }
    const clean = await perceive(
      page,
      { type: "reset" },
      { status: "done", result: cleared },
      "cleanup",
    );
    check();
    record.status = "ready";
    record.cleaned = true;
    record.confidence =
      reply.decision?.confidence === "high" &&
      clean.decision?.confidence === "high" &&
      !!profile.input
        ? "high"
        : "unconfirmed";
    if (record.confidence === "high")
      profile.aiSetup = {
        ...profile.aiSetup,
        confidence: "high",
        verifiedAt: new Date().toISOString(),
      };
    record.memoryKey = warmupKey(clean.page?.url || page.url, profile, config);
    onOpening?.(clean);
    record.summary = "Text sending and reply reading verified.";
  }
  record.finishedAt = new Date().toISOString();
  record.phase = "ready";
  record.comment = null;
  check();
  await rememberWarmup(record.memoryKey, record);
  await update("Ready · starting your tests");
  return record;
}
