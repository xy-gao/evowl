import { phaseForRun, OWL_STATES } from "./owl.js";
const clock = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
export function progressView(run, label = "", now = Date.now()) {
  const trial =
    run.trials?.find((t) => t.status === "running") ||
    (run.presentation?.kind === "trial_result" ? run.trials?.at(-1) : null);
  const phase = phaseForRun(run, label);
  const outcome =
    run.presentation?.kind === "trial_result" ? run.presentation.status : null;
  const total = run.progress?.total || 0,
    done = run.progress?.done || 0;
  const seconds = Math.max(
    0,
    Math.floor(
      (now - Date.parse(trial?.startedAt || run.createdAt || now)) / 1000,
    ) || 0,
  );
  const turn = (trial?.events || []).filter(
    (e) =>
      e.kind === "action" && e.executed && e.action?.type === "send_message",
  ).length;
  let title = OWL_STATES[phase][0],
    detail = OWL_STATES[phase][1];
  if (trial?.phase === "preparing") {
    title = "Preparing the checks";
    detail = "Turning your expected result into evaluation checks.";
  }
  if (trial?.phase === "opening" && run.config?.resetMode==="current") {
    title = "Checking the current chat";
    detail = "Keeping the existing conversation for this test.";
  } else if (trial?.phase === "opening") {
    title = "Checking the fresh chat";
    detail = "Making sure this test starts in its own conversation.";
  }
  if (phase === "watch" && seconds >= 25)
    detail = "Still watching the chat. The test has a time limit.";
  if (label.startsWith("Recovery · ")) {
    title = label.slice(11);
    detail = "Checking the page before continuing.";
  }
  // Scouting is the owl animation during recovery. Preserve the actual step.
  const stepPhase = label.startsWith("Recovery · ") ? phaseForRun(run) : phase;
  const stage =
    outcome || stepPhase === "judge"
      ? 3
      : ["approach", "compose", "send", "watch"].includes(stepPhase) &&
          trial?.phase !== "opening"
        ? 2
        : stepPhase === "think" && trial?.phase === "planning"
          ? 1
          : 0;
  const index = trial
    ? Math.floor((run.cursor || 0) / (run.config?.trials || 1)) + 1
    : 0;
  return {
    phase,
    outcome,
    remaining: Math.max(0, total - done),
    title,
    detail,
    stage,
    turn,
    elapsed: clock(seconds),
    name:
      (outcome ? run.presentation.name : trial?.name) ||
      (run.status === "running"
        ? run.pretest?.method === "remembered"
          ? "Chat recognized"
          : "Getting your chat ready"
        : "Evaluation complete"),
    context: outcome
      ? "Test result"
      : trial
        ? `Test ${index} of ${run.cases?.length || 1}${run.config?.trials > 1 ? ` · trial ${trial.index} of ${run.config.trials}` : ""}`
        : "Before your tests",
    completed: `${done} of ${total} completed`,
    percent: total ? (done / total) * 100 : 0,
    summary: ["pass", "fail", "inconclusive"].map((status) => ({
      status,
      count: run.trials?.filter((t) => t.status === status).length || 0,
    })),
  };
}
