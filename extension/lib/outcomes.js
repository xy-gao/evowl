import { uid, EvalError } from "./core.js";

export const isFinalOutcome = (status) =>
  ["pass", "fail", "inconclusive"].includes(status);
const explanations = {
  OBSERVATION_IDLE: [
    "observation",
    "No visible page change for the inactivity limit; the reply could not be confirmed.",
  ],
  PRETEST: ["setup", "The chat check could not be completed."],
  PRETEST_TIMEOUT: ["setup", "The chat check reached its time limit."],
  OBSERVATION_UNCERTAIN: [
    "observation",
    "The reply could not be reliably confirmed.",
  ],
  OBSERVATION_BLOCKED: ["environment", "The chat was not ready to continue."],
  TRIAL_TIMEOUT: ["limit", "The trial reached its time limit."],
  BROWSER_TIMEOUT: ["environment", "The chat page stopped responding."],
  DRAFT_CHANGED: [
    "execution",
    "The page didn’t keep the message in its editor. Check the message box in Chat settings.",
  ],
  SEND_CONTROL: [
    "execution",
    "I couldn’t confirm Send. Check the chat controls before trying again.",
  ],
  ACTION_LIMIT: ["limit", "The trial reached its action limit."],
  ACTION_UNCERTAIN: [
    "execution",
    "The last action could not be confirmed. It was not repeated.",
  ],
  EXECUTOR_FORMAT: ["model","The model could not choose a supported step for this chat composer."],
  NATIVE_INPUT: ["execution","Browser input could not connect to this chat tab."],
  MODEL_FORMAT: [
    "model",
    "The model returned a decision the tool could not use.",
  ],
  SIMULATOR_FORMAT: [
    "model",
    "The simulated user could not choose a valid next action.",
  ],
  JUDGE_FORMAT: ["judging", "The result could not be reliably judged."],
  API_ERROR: ["connection", "The model service rejected the request."],
  API_NETWORK: ["connection", "The model service could not be reached."],
  API_TIMEOUT: ["connection", "The model took too long. Increase Request timeout in model settings or use a faster model."],
  API_CONTEXT_LENGTH: [
    "model",
    "The page evidence is too large for the model's context window.",
  ],
  PAGE: ["environment", "The chat tab was unavailable."],
  PAGE_CHANGED: ["environment", "The chat tab changed websites."],
  PAGE_DRIVER: ["environment", "The chat page could not complete this step."],
  PAGE_CONNECTION: ["environment", "The connection to the chat page was lost."],
  PAGE_PERMISSION: ["environment", "The tool could not access the chat page."],
  DRAFT: ["environment", "An existing message draft prevented a safe start."],
  SETUP_TIMEOUT: ["setup", "Chat setup reached its time limit."],
  SETUP: ["setup", "Chat setup could not be completed."],
  RUBRIC: ["setup", "Evaluation checks could not be prepared."],
  STOPPED: ["stopped", "Stopped by you."],
  PANEL_CLOSED: ["interrupted", "The panel closed before the run finished."],
  INTERRUPTED: [
    "interrupted",
    "The previous run ended before this trial finished.",
  ],
};
export function outcomeReason(error, stage) {
  const code = error?.code || "EVALUATION_ERROR";
  const [category, reason] = explanations[code] || [
    "evaluation",
    "The tool could not complete this trial reliably.",
  ];
  return {
    code,
    category,
    reason: code === "OBSERVATION_IDLE" ? error?.message || reason : reason,
    detail: error?.message || reason,
    stage,
  };
}
export function plannedTrials(cases, repetitions, mode) {
  return cases.flatMap((test, i) =>
    Array.from({ length: repetitions }, (_, j) => ({
      id: uid(),
      caseId: test.id,
      name: test.name,
      index: j + 1,
      planIndex: i * repetitions + j,
      mode,
      status: "pending",
      phase: "new",
      execution: "not_run",
      events: [],
      actionCount: 0,
      replans: 0,
      stopReason: "",
      verdict: null,
    })),
  );
}
export function completeTrial(trial, reason) {
  if (reason) {
    trial.status = "inconclusive";
    trial.outcome = reason;
    trial.errorCode = reason.code;
    trial.stopReason = reason.reason;
  }
  if (!isFinalOutcome(trial.status))
    throw new Error("A finished trial needs a final outcome.");
  if (trial.status === "inconclusive" && !trial.outcome) {
    trial.outcome = {
      code: "INSUFFICIENT_EVIDENCE",
      category: "judging",
      reason:
        trial.verdict?.summary || "Some requirements could not be verified.",
    };
    trial.stopReason = trial.outcome.reason;
  }
  trial.phase = "done";
  trial.finishedAt ??= new Date().toISOString();
  // Retain the action journal and evidence, but remove live continuation state.
  delete trial.pending;
  delete trial.cycle;
  delete trial.lease;
}
export function finishRun(run, { reason = null, stopped = false } = {}) {
  delete run.presentation;
  for (const trial of run.trials) {
    if (
      !isFinalOutcome(trial.status) ||
      trial.phase !== "done" ||
      !trial.finishedAt
    )
      completeTrial(
        trial,
        isFinalOutcome(trial.status)
          ? null
          : trial.execution === "not_run" && reason
            ? { ...reason, reason: `Not run: ${reason.reason}` }
            : reason || outcomeReason({ code: "INTERRUPTED" }),
      );
  }
  run.status = stopped ? "stopped" : "completed";
  run.finishedAt = new Date().toISOString();
  run.cursor = run.trials.length;
  run.progress = { done: run.trials.length, total: run.trials.length };
  run.completionReason = reason?.code || "finished";
  run.message = reason?.reason || "";
  run.error = "";
  delete run.needsReview;
  return run;
}
export function closeInterruptedRun(
  input,
  reason = outcomeReason({ code: "INTERRUPTED" }),
) {
  const run = structuredClone(input),
    planned = plannedTrials(run.cases, run.config.trials, run.mode);
  run.trials = planned.map((p) => {
    const old =
      run.trials.find((t) => t.planIndex === p.planIndex) ||
      run.trials.find((t) => t.caseId === p.caseId && t.index === p.index);
    return old
      ? {
          ...old,
          execution: old.execution || (old.startedAt ? "attempted" : "not_run"),
        }
      : p;
  });
  return finishRun(run, { reason });
}
export function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const code =
    signal?.reason === "panel-close"
      ? "PANEL_CLOSED"
      : signal?.reason === "page-changed"
        ? "PAGE_CHANGED"
        : signal?.reason === "tab-closed"
          ? "PAGE"
          : "STOPPED";
  return new EvalError(code, explanations[code]?.[1] || "Evaluation ended.");
}
export function trialScope(
  parent,
  seconds = 300,
  timeoutCode = "TRIAL_TIMEOUT",
) {
  const controller = new AbortController();
  const expiresAt = Date.now() + seconds * 1000;
  const expire = () =>
    controller.abort(
      new EvalError(
        timeoutCode,
        explanations[timeoutCode]?.[1] || "Time limit reached.",
      ),
    );
  const stop = () => controller.abort(abortError(parent));
  if (parent?.aborted) stop();
  else parent?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(
    () =>
      controller.abort(
        new EvalError(
          timeoutCode,
          explanations[timeoutCode]?.[1] || "Time limit reached.",
        ),
      ),
    seconds * 1000,
  );
  const check = () => {
    if (!controller.signal.aborted && Date.now() >= expiresAt) expire();
    if (controller.signal.aborted) throw abortError(controller.signal);
  };
  const run = (operation, ms = 0) =>
    new Promise((resolve, reject) => {
      try {
        check();
      } catch (e) {
        reject(e);
        return;
      }
      let settled = false,
        stepTimer;
      const done = (f, v) => {
        if (settled) return;
        if (
          f === resolve &&
          !controller.signal.aborted &&
          Date.now() >= expiresAt
        ) {
          expire();
          return;
        }
        settled = true;
        clearTimeout(stepTimer);
        controller.signal.removeEventListener("abort", aborted);
        f(v);
      };
      const aborted = () => done(reject, abortError(controller.signal));
      controller.signal.addEventListener("abort", aborted, { once: true });
      if (ms)
        stepTimer = setTimeout(
          () =>
            done(
              reject,
              new EvalError(
                "BROWSER_TIMEOUT",
                "The browser operation did not finish in time.",
              ),
            ),
          ms,
        );
      Promise.resolve()
        .then(() => {
          check();
          return operation();
        })
        .then(
          (v) => done(resolve, v),
          (e) => done(reject, e),
        );
    });
  return {
    signal: controller.signal,
    check,
    run,
    close() {
      clearTimeout(timer);
      if (!controller.signal.aborted)
        controller.abort(
          new EvalError("CANCELLED", "This evaluation scope is finished."),
        );
      parent?.removeEventListener("abort", stop);
    },
  };
}
export function blocksRemaining(error, trial) {
  return (
    [
      "STOPPED",
      "PANEL_CLOSED",
      "PAGE",
      "PAGE_CHANGED",
      "PAGE_PERMISSION",
      "PAGE_CONNECTION",
      "BROWSER_TIMEOUT",
      "OBSERVATION_BLOCKED",
      "ACTION_UNCERTAIN",
      "SEND_CONTROL",
      "DRAFT_CHANGED",
      "API_ERROR",
      "API_NETWORK",
      "API_TIMEOUT",
      "DEMO_ONLY",
      "DRAFT",
      "RESET",
      "CONFIG",
      "SETUP",
      "SETUP_TIMEOUT",
    ].includes(error.code) ||
    (error.code === "TRIAL_TIMEOUT" &&
      ["acting", "approaching", "composing", "sending"].includes(
        trial.phase,
      )) ||
    (error.code === "PAGE_DRIVER" && ["new", "resetting"].includes(trial.phase))
  );
}
