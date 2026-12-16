import { escapeHTML as esc, percent, scoreSection } from "../lib/report.js";
import { reliabilitySeries } from "../lib/reliability.js";

export function casesHTML(cases, rubrics, isReady) {
  if (!cases.length)
    return '<div class="empty-state"><div class="worm-target" aria-hidden="true"><span></span></div><strong>Add your first test</strong><p>Write how the user should respond and what you expect from the agent.</p><button id="empty-add" class="button primary">Create test</button><button id="empty-import" class="link-button">Import CSV</button></div>';
  return cases
    .map(
      (c) =>
        `<article class="case-card"><div class="case-main"><input type="checkbox" data-enable="${esc(c.id)}" aria-label="Select ${esc(c.name)}" ${c.enabled ? "checked" : ""}><div class="case-copy"><div class="case-name">${esc(c.name)}</div></div><div class="case-actions"><details class="menu"><summary aria-label="Actions for ${esc(c.name)}">•••</summary><div class="menu-items"><button data-edit="${esc(c.id)}">Edit</button><button data-duplicate="${esc(c.id)}">Duplicate</button><button data-delete="${esc(c.id)}" class="danger-text">Delete</button></div></details></div></div><details><summary>View test</summary><p><strong>How should the user act?</strong><br>${esc(c.scenario)}</p><p><strong>What should the agent do?</strong><br>${esc(c.expected)}</p>${isReady(c) ? "<details><summary>Evaluation checks</summary><ol>" + rubrics[c.id].criteria.map((x) => "<li>" + esc(x.description) + "</li>").join("") + "</ol></details>" : ""}</details></article>`,
    )
    .join("");
}
export function evidenceText(e) {
  if (e.kind === "action")
    return (
      e.action.text || e.browserResult?.label || e.action.value || e.action.type
    );
  if (e.kind === "observation" && e.observation.perception)
    return e.observation.workspace;
  if (e.kind === "observation")
    return (
      e.observation.assistant.at(-1) ||
      e.observation.changes
        ?.filter(
          (c) =>
            !c.possibleUserEcho && c.kind !== "removed" && c.source !== "user",
        )
        .map((c) => c.text)
        .join("\n") ||
      e.observation.workspace
    );
  return e.message || "";
}
export function conversationHTML(events, limit = Infinity, idPrefix = "") {
  return events
    .filter(
      (e) =>
        (e.kind === "action" &&
          e.executed === true &&
          e.action.type !== "wait") ||
        (e.kind === "observation" && e.stage !== "initial" && !e.superseded),
    )
    .slice(-limit)
    .map(
      (e) =>
        `<div ${idPrefix && e.id ? `id="conversation-${esc(idPrefix)}-${esc(e.id)}" tabindex="-1"` : ""} class="live-event ${e.kind === "action" ? "user" : ""}"><small>${e.kind === "action" ? "Simulated user" : "Agent / page"}</small><p>${esc(evidenceText(e).slice(0, 2400))}</p></div>`,
    )
    .join("");
}
export function pretestHTML(pretest) {
  if (!pretest || pretest.status === "skipped") return "";
  const label =
    pretest.method === "remembered"
      ? "Warm-up skipped · chat recognized"
      : pretest.status === "ready"
        ? "Chat check complete"
        : pretest.status === "blocked"
          ? "Chat check needs attention"
          : "Checking the chat";
  return `<details class="pretest-result" ${pretest.status === "blocked" ? "open" : ""}><summary>${label}</summary><p>${esc(pretest.reason?.detail || pretest.summary || pretest.stage || "")}</p>${pretest.method === "remembered" ? "" : `<small>Warm-up is separate from your scores.</small><details><summary>Warm-up conversation</summary>${conversationHTML(pretest.events || [])}</details>`}</details>`;
}
const resultStatus = (t) =>
  t.status === "pass" ? "pass" : t.status === "fail" ? "fail" : "inconclusive";
const resultLabel = {
  pass: "Passed",
  fail: "Failed",
  inconclusive: "Couldn’t verify",
};
function trialResult(t, run) {
  const status = resultStatus(t),
    definition = run.cases.find((c) => c.id === t.caseId);
  const criteria = t.verdict?.criteria || [],
    events = t.events || [];
  const relevant = criteria.filter(
    (c) => c.status === (status === "inconclusive" ? "unknown" : status),
  );
  const reason =
    status === "inconclusive"
      ? t.stopReason ||
        t.outcome?.reason ||
        t.outcome?.detail ||
        relevant.find((c) => c.reason)?.reason ||
        t.verdict?.summary
      : relevant.find((c) => c.reason)?.reason ||
        t.verdict?.summary ||
        t.stopReason;
  const cited = new Set(
    (relevant.find((c) => c.reason) || relevant[0])?.evidence || [],
  );
  // Only quote recorded, cited messages. An unconfirmed or initial page snapshot
  // must never be presented as proof of a completed reply.
  const messages = events
    .filter(
      (e) =>
        cited.has(e.id) &&
        e.kind === "observation" &&
        e.stage !== "initial" &&
        e.stage !== "unconfirmed" &&
        !e.superseded &&
        evidenceText(e)?.trim(),
    )
    .slice(-2);
  return `<article class="trial result-card" data-outcome="${status}">
    <div class="result-heading"><span class="pill ${status}">${resultLabel[status]}</span><small>Trial ${esc(t.index)}</small></div>
    <h3>${esc(t.name)}</h3>
    ${definition?.expected ? `<p class="result-expected"><small>Expected</small>${esc(definition.expected)}</p>` : ""}
    <p class="result-reason" ${t.verdict?.criteria?.some((c) => c.reason === reason) || t.verdict?.summary === reason ? "data-literal" : ""}>${esc(reason || (status === "inconclusive" ? "There isn’t enough confirmed evidence to decide." : "This saved result has no explanation. Open the conversation to review it."))}</p>
    ${messages.map((e) => `<div class="result-proof"><small>Supporting reply</small><blockquote>${esc(evidenceText(e).slice(0, 480))}${evidenceText(e).length > 480 ? "…" : ""}</blockquote><button class="link-button" data-conversation="${esc(t.id)}-${esc(e.id)}">Show in conversation</button></div>`).join("")}
    <div class="result-actions"><button class="button primary small" data-rerun-case="${esc(t.caseId)}" title="Run this saved test in the current chat tab">Run again</button><button class="link-button" data-result-edit="${esc(t.caseId)}">Edit test</button></div>
    <details class="result-conversation"><summary>Conversation</summary>${conversationHTML(events, Infinity, t.id) || "<p>No conversation was saved.</p>"}</details>
    <details class="result-technical"><summary>Technical details</summary>
      ${t.outcome?.detail ? `<p>${esc(t.outcome.detail)}</p>` : ""}
      ${(t.recoveries || []).map((x) => `<p>${esc(x.message)}</p>`).join("")}
      ${criteria.map((c) => `<div class="criterion"><span class="pill ${esc(c.status)}">${c.status === "pass" ? "✓" : "!"}</span><div><strong>${esc(c.description)}</strong><p>${esc(c.reason)}</p>${(c.evidence || []).map((id) => `<button class="evidence-link" data-evidence="${esc(t.id)}-${esc(id)}">${esc(id)}</button>`).join("")}</div></div>`).join("")}
      <details><summary>Test definition</summary><p>${esc(definition?.scenario || "")}</p><p>${esc(definition?.expected || "")}</p></details>
      <details class="debug-evidence"><summary>Debug evidence</summary>${events.map((e) => `<details class="event" id="event-${esc(t.id)}-${esc(e.id)}"><summary>${esc(e.id)} · ${esc(e.kind)}</summary><pre>${esc(JSON.stringify(e, null, 2))}</pre></details>`).join("")}</details>
    </details>
  </article>`;
}
export function resultView(run) {
  if (!run)
    return {
      meta: "",
      stats: "",
      trials:
        '<div class="empty-state"><strong>No results yet</strong><p>Run a test to see whether your agent did what you expected.</p></div>',
    };
  const m = reliabilitySeries(run);
  const counts = { pass: 0, fail: 0, inconclusive: 0 };
  for (const t of run.trials) counts[resultStatus(t)]++;
  const runDetails = `<details class="run-details"><summary>Run details</summary>
    ${run.message || run.error ? `<p>${esc(run.message || run.error)}</p>` : ""}
    ${pretestHTML(run.pretest)}
    <p>pass@1 ${percent(m.pass1)} · ${m.baselineCases}/${m.totalCases} tests</p>
    <p>${m.valid}/${m.attempts} conclusive · ${m.invalid} excluded</p>
    <p>Inconclusive and unrun trials are excluded. Each eligible test has equal weight.</p>
    ${run.mode === "demo" ? "<p>Scripted example only.</p>" : ""}
  </details>`;
  const reliability = scoreSection(m, run.cases);
  return {
    meta: `<p>${run.mode === "demo" ? "Demo · " : ""}${run.status === "completed" ? "Finished" : esc(run.status)} · ${run.trials.length} trial${run.trials.length === 1 ? "" : "s"}${run.targetTitle || run.targetOrigin ? ` · ${esc(run.targetTitle || new URL(run.targetOrigin).host)}` : ""}</p>${reliability}`,
    stats: Object.entries(counts)
      .map(
        ([status, count]) =>
          `<div class="stat ${status}"><strong>${count}</strong><small>${resultLabel[status]}</small></div>`,
      )
      .join(""),
    trials: run.trials.map((t) => trialResult(t, run)).join("") + runDetails,
  };
}
