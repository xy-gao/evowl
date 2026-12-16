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
function estimate(n, c, k) {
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
function metrics(results, caseIds, k = 3, mode = "live") {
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
function reliabilitySeries(run) {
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
// Shared by the extension, the offline report and the interactive website.
const chartStyles = `
.ev-chart{color:#193e35;font-variant-numeric:tabular-nums;line-height:1.25;margin:8px 0 10px;max-height:21rem;overflow:auto}
.ev-chart table{width:100%;border-collapse:separate;border-spacing:0;table-layout:fixed;text-align:center;color:inherit;font:inherit}
.ev-chart th,.ev-chart td{padding:.45em .35em;vertical-align:middle;border:0;border-bottom:1px solid #18392d1c;text-align:center}
.ev-chart th:first-child{width:10%}
.ev-chart .ev-count{width:18%;white-space:nowrap}
.ev-chart thead th{position:sticky;top:0;background:var(--chart-head,#eff6e8);font-weight:700}
.ev-chart thead small{display:block;font:inherit;font-size:.9em;font-weight:500;color:#435d53}
.ev-chart td{font-weight:700}
.ev-chart td.ev-count{font-weight:500}
.ev-chart i{display:block;height:.38em;margin:.27em auto 0;border-radius:20px;overflow:hidden;background:#18392d17}
.ev-chart i b{display:block;background:#23785d;border-radius:inherit;height:100%}
.ev-chart .ev-all b{background:#a86620}
@media print{.ev-chart{overflow:visible;max-height:none;print-color-adjust:exact}.ev-chart thead th{position:static}.ev-chart tr{break-inside:avoid}}
`;

function reliabilityChart(rows, l = (en) => en, coverage = true) {
  const kLabel = rows.length === 1 && rows[0].k === 1 ? "1" : "k";
  const cell = (v, kind) => {
    if (v == null) return "<td>—</td>";
    const pct = (100 * v).toFixed(1) + "%";
    return `<td class="${kind}">${pct}<i aria-hidden="true"><b style="width:${pct}"></b></i></td>`;
  };
  return `<div class="ev-chart"${rows.length > 6 ? ' tabindex="0"' : ""}><table>
    <thead><tr><th scope="col">k</th>
    <th scope="col">pass@${kLabel}<small>${l("At least one", "至少一次", "1 回以上成功")}</small></th>
    <th scope="col">pass^${kLabel}<small>${l("All pass", "全部通过", "全回成功")}</small></th>
    ${coverage ? ' <th scope="col" class="ev-count">' + l("Tests", "测试", "テスト") + "</th>" : ""}</tr></thead>
    <tbody>${rows.map((r) => `<tr data-k="${r.k}"><th scope="row">${r.k}</th>${cell(r.passAtK, "ev-any")}${cell(r.passPowerK, "ev-all")}${coverage ? `<td class="ev-count">${r.eligibleCases}/${r.totalCases}</td>` : ""}</tr>`).join("")}</tbody>
    </table></div>`;
}
