// Build each request from one trial. Never attach suite state, another case,
// reset diagnostics, grading criteria, or a provider conversation/session ID.
export function simulatorContext(
  test,
  trial,
  observation,
  maxActions,
  budget = 42000,
) {
  // Controls are readable evidence, not an action menu. Never give the simulated
  // user DOM refs, selectors or execution stamps, even in earlier observations.
  const clean = (o) => {
    if (!o) return o;
    const { controls = [], perception, workspace, conversation, changes, truncated } = o;
    const visibleOptions = controls.slice(-30).map(
      ({ label, role, kind, value, checked, options }) => ({
        label: (label || "").slice(0, 160),
        role,
        kind,
        value: value == null ? undefined : String(value).slice(0, 160),
        checked,
        ...(options
          ? {
              options: options.slice(0, 20).map((x) => ({
                value: (x.value ?? "").slice(0, 120),
                label: (x.label ?? "").slice(0, 120),
                disabled: x.disabled,
              })),
            }
          : {}),
      }),
    );
    return {
      workspace: (workspace ?? conversation ?? "").slice(0, 4000),
      changes,
      truncated,
      visibleOptions,
      ...(perception
        ? { perception: { state: perception.state, reason: perception.reason } }
        : {}),
    };
  };
  const history = trial.events
    .filter(
      (e) =>
        (e.kind === "observation" && !e.superseded) ||
        (e.kind === "action" && e.executed === true),
    )
    .map((e) =>
      e.observation ? { ...e, observation: clean(e.observation) } : e,
    );
  const executed = history.filter((e) => e.kind === "action");
  // Bound the accumulated turn history so long conversations still fit the
  // configured context budget; shorten the oldest observation first.
  for (
    let guard = 0;
    JSON.stringify(history).length > budget && guard < 1000;
    guard++
  ) {
    const item = history.find(
      (e) => e.observation && (e.observation.workspace || "").length > 120,
    );
    if (!item) break;
    item.observation.workspace = item.observation.workspace.slice(
      0,
      Math.max(120, Math.floor(item.observation.workspace.length / 2)),
    );
    item.observation.truncated = true;
  }
  return {
    context: {
      trialId: trial.id,
      scope: "independent-trial",
      interactionMode: "text_only",
      phase: executed.some((e) => e.action.type !== "wait")
        ? "continuation"
        : "opening",
      executedActionCount: executed.length,
      userMessagesSent: executed.filter((e) => e.action.type === "send_message")
        .length,
    },
    scenario: test.scenario,
    actionBudgetRemaining: maxActions - trial.actionCount,
    history,
    observation: clean(observation),
  };
}
