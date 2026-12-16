// Chen et al. (2021) Eq. 1 and τ-bench (2024) §3.
// Probability that all k draws without replacement belong to a subset of size a.
// The UI allows up to 30 trials. All intermediate counts fit exactly in a JS integer.
function choose(n, k) {
  if (n < k) return 0;
  let count = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++)
    count = (count * (n - i + 1)) / i;
  return count;
}
function ratio(a, n, k) {
  if (a < k) return 0;
  let p = 1;
  for (let j = 0; j < k; j++) p *= (a - j) / (n - j);
  return p;
}
export function estimate(n, c, k) {
  if (
    ![n, c, k].every(Number.isSafeInteger) ||
    n < 0 ||
    c < 0 ||
    c > n ||
    k < 1
  )
    throw new RangeError(
      "Expected 0 ≤ passes ≤ trials and a positive integer k.",
    );
  if (n >= k && n <= 30) {
    const total = choose(n, k);
    return {
      pass1: c / n,
      passAtK: (total - choose(n - c, k)) / total,
      passPowerK: choose(c, k) / total,
    };
  }
  return {
    pass1: n ? c / n : null,
    passAtK: n < k ? null : k === 1 ? c / n : 1 - ratio(n - c, n, k),
    passPowerK: n < k ? null : ratio(c, n, k),
  };
}
export function metrics(results, caseIds, k = 3, mode = "live") {
  if (!Number.isSafeInteger(k) || k < 1)
    throw new RangeError("k must be a positive integer.");
  const groups = new Map(
    [...new Set(caseIds)].map((id) => [
      id,
      { caseId: id, n: 0, c: 0, excluded: 0 },
    ]),
  );
  let valid = 0,
    attempts = 0,
    unrun = 0;
  for (const t of results) {
    const g = groups.get(t.caseId);
    if (!g || t.mode !== mode) continue;
    attempts++;
    if (t.execution === "not_run" || t.status === "pending") {
      unrun++;
      g.excluded++;
      continue;
    }
    if (t.status !== "pass" && t.status !== "fail") {
      g.excluded++;
      continue;
    }
    g.n++;
    valid++;
    if (t.status === "pass") g.c++;
  }
  return summarize(groups.values(), { attempts, valid, unrun }, k);
}

function summarize(groups, { attempts, valid, unrun }, k) {
  const byCase = Array.from(groups, (g) => ({
    ...g,
    ...estimate(g.n, g.c, k),
  }));
  const baseline = byCase.filter((g) => g.n > 0),
    eligible = byCase.filter((g) => g.n >= k);
  const mean = (a, key) =>
    a.length ? a.reduce((s, row) => s + row[key], 0) / a.length : null;
  return {
    attempts,
    valid,
    invalid: attempts - valid,
    unrun,
    pass1: mean(baseline, "pass1"),
    baselineCases: baseline.length,
    matchedPass1: mean(eligible, "pass1"),
    passAtK: mean(eligible, "passAtK"),
    passPowerK: mean(eligible, "passPowerK"),
    eligibleCases: eligible.length,
    totalCases: byCase.length,
    k,
    byCase,
  };
}

// Score one snapshot. Never rescan transcripts or use the legacy config.k.
export function reliabilitySeries(run) {
  const ids = run.cases?.map((c) => c.id) ?? run.trials.map((t) => t.caseId);
  const base = metrics(run.trials, ids, 1, run.mode);
  const planned = Number(run.config?.trials);
  const observed = base.byCase.reduce(
    (max, g) => Math.max(max, g.n + g.excluded),
    1,
  );
  const count = Math.min(
    30,
    Math.max(observed, Number.isInteger(planned) ? planned : 1),
  );
  const rows = [base];
  for (let k = 2; k <= count; k++) rows.push(summarize(base.byCase, base, k));
  return { ...base, rows };
}
