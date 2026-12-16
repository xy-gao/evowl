import { reliabilitySeries } from "./reliability.js";
import { chartStyles, reliabilityChart } from "../ui/reliability-chart.js";
import { toCSV } from "./core.js";
export const escapeHTML = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const percent = (n) => (n === null ? "—" : `${(n * 100).toFixed(1)}%`);
export function summaryCSV(run) {
  const { rows } = reliabilitySeries(run);
  const cases = new Map(
    rows[0].byCase.map((g, i) => [
      g.caseId,
      [
        g.n,
        g.c,
        ...rows.flatMap((row) => [
          row.byCase[i].passAtK ?? "",
          row.byCase[i].passPowerK ?? "",
        ]),
      ],
    ]),
  );
  return toCSV(
    run.trials.map((t) => [
      t.caseId,
      t.name,
      t.index,
      t.mode,
      t.status,
      t.stopReason,
      t.verdict?.summary || "",
      t.startedAt || "",
      t.finishedAt || "",
      t.execution || "",
      t.outcome?.code || "",
      t.outcome?.detail || "",
      ...(cases.get(t.caseId) ?? Array(2 + 2 * rows.length).fill("")),
    ]),
    [
      "case_id",
      "name",
      "trial",
      "mode",
      "status",
      "stop_reason",
      "summary",
      "started_at",
      "finished_at",
      "execution",
      "reason_code",
      "detail",
      "case_conclusive",
      "case_passes",
      ...rows.flatMap(({ k }) => [`case_pass_at_${k}`, `case_pass_power_${k}`]),
    ],
  );
}
export function scoreSection(m, cases, l = (en) => en) {
  if (!m.totalCases) return "";
  const names = new Map(cases.map((c) => [c.id, c.name]));
  return `<section class="scores"><style>${chartStyles}</style>
    <strong>${l("Reliability", "可靠性评测", "信頼性評価")}</strong>
    ${reliabilityChart(m.rows, l)}
    ${m.rows.some((r) => r.eligibleCases < r.totalCases) ? `<p>${l("Each row includes tests with at least k conclusive trials. A dash means no test qualifies.", "每行仅统计有至少 k 次明确判定的测试。横线表示没有符合条件的测试。", "各行には判定済みの試行が k 回以上あるテストを含めます。横線は対象なしを示します。")}</p>` : ""}
    <details><summary>${l("Scores by test", "各测试得分", "テスト別スコア")}</summary>
    <p>${l("Passes / conclusive trials", "通过次数 / 有效次数", "成功回数 / 判定済みの試行回数")}</p>
    ${m.byCase
      .map(
        (g, i) =>
          `<details><summary><b data-literal>${escapeHTML(names.get(g.caseId) || g.caseId)}</b> · ${g.c}/${g.n}</summary>${reliabilityChart(
            m.rows.map((r) => ({ k: r.k, ...r.byCase[i] })),
            l,
            false,
          )}</details>`,
      )
      .join("")}
    </details></section>`;
}
export function htmlReport(run, lang = "en") {
  const l = (en, cn, ja) => (lang === "ja" ? ja : lang === "zh-CN" ? cn : en);
  const e = escapeHTML,
    m = reliabilitySeries(run);
  return `<!doctype html><html lang="${l("en", "zh-CN", "ja")}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${l("Evowl report", "Evowl 报告", "Evowl レポート")}</title><style>body{font:14px/1.7 system-ui,sans-serif;color:#102f2a;max-width:1050px;margin:50px auto;padding:0 25px}h1{font-size:34px}h2{margin-top:32px}p{color:#476259}.meta{background:#e7f4e4;padding:20px;border-radius:12px}article{border:1px solid #e5e2ef;border-radius:12px;padding:22px;margin:18px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#fffdf5;padding:15px;border-radius:8px;font-size:11px}summary{cursor:pointer}.pass{color:#27826a}.fail{color:#ba435f}.inconclusive,.error,.interrupted{color:#ae822d}img{max-width:100%}code{background:#f2eff9;padding:3px 6px}.criteria{margin-bottom:25px}@media print{details{display:block}details>*{display:block}}</style><h1>◈ Evowl · ${l("Conversation evaluation", "对话评测", "会話の評価")}</h1><p>${e(run.createdAt)} · ${e(run.status)} · ${l("Run", "运行", "実行")} ${e(run.id)}</p><div class="meta"><strong>${run.mode === "demo" ? l("DEMO REHEARSAL — deterministic fixture, not an LLM evaluation", "脚本演示，未使用模型评测", "台本によるデモ。モデル評価は行っていません") : l("LIVE EVALUATION", "真实评测", "実際の評価")}</strong><br>${l("Overall pass@1", "总体 pass@1", "全体の pass@1")} ${percent(m.pass1)} · ${m.baselineCases}/${m.totalCases}${l(" tests<br>", " 个测试<br>", " テスト<br>")}${m.valid}/${m.attempts} ${l("conclusive trials", "次有效试验", "回の判定済み試行")} · ${m.invalid} ${l("excluded (including", "次已排除（其中", "回除外（うち")} ${m.unrun}${l(" unrun)", " 次未运行）", " 回未実行）")}
${scoreSection(m, run.cases, l)}</div>
<p>${l("Each eligible test has equal weight. Inconclusive and unrun trials are excluded. Scores reflect visible behavior only. Fresh chats may share backend data or agent memory.", "符合条件的测试等权。无法判定和未运行的试验不计分。得分仅反映可见行为。新对话可能共享后台数据或智能体记忆。", "対象テストは等しい重みで集計します。判定不能と未実行の試行を除外します。スコアは画面で確認できた動作に基づきます。新しいチャットでもデータや記憶が共有される場合があります。")}</p>${run.pretest ? `<details><summary>${l("Pretest ·", "预检 ·", "事前確認 ·")} ${e(run.pretest.status)}</summary><p>${e(run.pretest.reason?.detail || run.pretest.summary)}</p><p>${l("Excluded from case scores.", "预检不计入评分。", "採点対象外です。")}</p><pre>${e(JSON.stringify(run.pretest, null, 2))}</pre></details>` : ""}${run.trials
    .map((t) => {
      const test = run.cases.find((c) => c.id === t.caseId);
      return `<article><h2>${e(t.name)} · ${l("Trial", "试验", "試行")} ${e(t.index)} · <span class="${e(t.status)}">${e(l(t.status.toUpperCase(), { pass: "通过", fail: "未通过", inconclusive: "无法判定" }[t.status] || t.status, { pass: "合格", fail: "不合格", inconclusive: "判定不能" }[t.status] || t.status))}</span></h2><details><summary>${l("Test specification", "测试定义", "テストの定義")}</summary><h3>${l("Simulated user", "模拟用户", "模擬ユーザー")}</h3><pre>${e(test?.scenario)}</pre><h3>${l("Expected", "预期结果", "期待する結果")}</h3><pre>${e(test?.expected)}</pre></details><p>${e(t.stopReason)}</p>${t.outcome?.detail && t.outcome.detail !== t.stopReason ? `<details><summary>${l("More detail", "详细信息", "詳細")}</summary><p>${e(t.outcome.detail)}</p></details>` : ""}<p>${e(t.verdict?.summary)}</p><div class="criteria">${(t.verdict?.criteria || []).map((c) => `<p><strong class="${e(c.status)}">${e(c.status)}</strong> · ${e(c.description)}<br>${e(c.reason)}<br>${l("Evidence:", "依据", "根拠")} ${c.evidence.map((id) => `<a href="#${t.id}-${e(id)}">${e(id)}</a>`).join(" ")}</p>`).join("")}</div><details><summary>${l("Full recorded evidence", "完整证据", "全記録")} (${t.events.length}${l(" events)", " 条事件）", " 件のイベント）")}</summary>${t.events.map((v) => `<section id="${t.id}-${v.id}"><h4>${e(v.id)} · ${e(v.kind)} · ${e(v.at)}</h4><pre>${e(JSON.stringify(v, null, 2))}</pre></section>`).join("")}</details>${t.screenshot ? `<details><summary>${l("Final screenshot (supplementary, not sent to text judge)", "最终截图（补充证据，未发送给文本评判模型）", "最終画面（補足資料、判定用テキストモデルには未送信）")}</summary><img src="${e(t.screenshot)}" alt="${l("Final page screenshot", "页面最终截图", "最終画面")}"></details>` : ""}</article>`;
    })
    .join(
      "",
    )}<h2>${l("Run configuration", "运行配置", "実行設定")}</h2><pre>${e(JSON.stringify({ config: run.config, profile: run.profile }, null, 2))}</pre></html>`;
}
export function download(name, content, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
