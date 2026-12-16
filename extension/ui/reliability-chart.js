// Shared by the extension, the offline report and the interactive website.
export const chartStyles = `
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

export function reliabilityChart(rows, l = (en) => en, coverage = true) {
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
