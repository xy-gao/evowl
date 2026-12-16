// Model-facing views only. Keep the raw evidence, receipts and leases in the run.
// Only replace exact copies. Preserve text boundaries, order, distinct values and
// citations even when two different replies happen to have identical wording.
export function leanObservation(o) {
  if (!o || !Array.isArray(o.changes) || !o.changes.length) return o;
  const texts = o.changes.map((c) => c?.text);
  if (!texts.every((t) => typeof t === "string" && t.length)) return o;
  const out = { ...o };
  if (
    Array.isArray(o.assistant) &&
    JSON.stringify(o.assistant) === JSON.stringify(texts)
  ) {
    delete out.assistant;
    out.allChangesAreAssistantText = true;
  }
  if (texts.join("\n\n") === o.workspace && o.workspace.length > 80) {
    // All characters are already present in workspace. Keep each tag and id.
    out.changes = o.changes.map(({ text, ...change }, i) => ({
      ...change,
      workspacePart: i + 1,
    }));
    if (texts.length > 1) out.partLengths = texts.map((t) => t.length);
  }
  return out;
}

export function leanHistory(input) {
  if (!input?.history || !input.observation) return input;
  const history = input.history.map((e, i) => {
    if (e.kind === "action")
      return { id: e.id, kind: e.kind, action: e.action, executed: e.executed };
    if (!e.observation) return e;
    if (
      i === input.history.length - 1 &&
      JSON.stringify(e.observation) === JSON.stringify(input.observation)
    )
      return { id: e.id, kind: e.kind, stage: e.stage, see: "observation" };
    return { ...e, observation: leanObservation(e.observation) };
  });
  return { ...input, history, observation: leanObservation(input.observation) };
}

export function leanEvidence(events) {
  return events.map((e) =>
    e.observation ? { ...e, observation: leanObservation(e.observation) } : e,
  );
}

// Baseline and current are independently budgeted. Compare the actual previews
// and document identities, never just ref names. Preserve removed and changed data.
function sparseNode(n) {
  const r = { ...n };
  for (const k of [
    "preview",
    "truncated",
    "changedSinceAction",
    "editor",
    "submissionControl",
  ])
    if (r[k] === false) delete r[k];
  for (const k of ["parents", "ancestors", "icons"])
    if (r[k]?.length === 0) delete r[k];
  if (r.attrs && !Object.keys(r.attrs).length) delete r.attrs;
  if (r.checked === null) delete r.checked;
  return r;
}
export function leanObserver(input) {
  if (!input?.current?.frames || !input.beforeAction?.frames) return input;
  const keys = ["nodes", "regions", "controls"];
  const compact = (f) => {
    const out = { ...f };
    for (const k of keys) out[k] = f[k].map(sparseNode);
    return out;
  };
  const current = {
    ...input.current,
    frames: input.current.frames.map(compact),
  };
  const frames = input.beforeAction.frames.map((f) => {
    const baseline = compact(f);
    const now = current.frames.find(
      (a) =>
        a.frameId === f.frameId &&
        a.documentId &&
        a.documentId === f.documentId,
    );
    if (!now) return baseline;
    const sameAsCurrent = [];
    for (const k of keys) {
      const index = new Map(now[k].map((n) => [n.ref, JSON.stringify(n)]));
      baseline[k] = baseline[k].filter((n) => {
        if (index.get(n.ref) !== JSON.stringify(n)) return true;
        sameAsCurrent.push(n.ref);
        return false;
      });
    }
    return sameAsCurrent.length ? { ...baseline, sameAsCurrent } : baseline;
  });
  return { ...input, current, beforeAction: { ...input.beforeAction, frames } };
}
