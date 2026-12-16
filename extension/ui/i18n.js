import { createLanguage } from "./language.js";
import { labels } from "./labels.js";
import { statusLabels } from "./status-labels.js";
let ui;
export function translate(value) {
  return ui?.t(value) ?? value;
}
export function initializeLanguage(win, doc, extra = "") {
  const format = (s, i, t) => {
    const cn = i === 0;
    let m;
    if (s.startsWith("Not run: "))
      return (cn ? "未运行：" : "未実行：") + t(s.slice(9));
    if ((m = s.match(/^(Sent|Reply): (.*)$/s)))
      return (
        (m[1] === "Sent" ? (cn ? "已发送" : "送信") : cn ? "回复" : "返信") +
        "：" +
        m[2]
      );
    if (s.includes(" · ")) return s.split(" · ").map(t).join(" · ");
    if ((m = s.match(/^Run (\d+) trials$/)))
      return cn ? "共运行 " + m[1] + " 次" : "計 " + m[1] + " 回実行";
    if ((m = s.match(/^Run (\d+) tests?$/)))
      return cn ? "运行 " + m[1] + " 个测试" : m[1] + " 件を実行";
    if ((m = s.match(/^Delete selected \((\d+)\)$/)))
      return t("Delete selected") + " (" + m[1] + ")";
    if ((m = s.match(/^I deleted (\d+) selected tests?\./)))
      return cn
        ? "已删除 " + m[1] + " 个测试，历史结果已保留。"
        : m[1] + " 件を削除しました。結果は保存されています。";
    if ((m = s.match(/^I restored (\d+) tests?\./)))
      return cn ? "已恢复 " + m[1] + " 个测试。" : m[1] + " 件を復元しました。";
    if ((m = s.match(/^(Actions for|Select|Run the selected tests on) (.+)$/)))
      return m[1] === "Select"
        ? (cn ? "选择 " : "選択 ") + m[2]
        : m[1] === "Actions for"
          ? m[2] + (cn ? " 的操作" : " の操作")
          : (cn ? "在此页面运行测试 " : "このページで実行 ") + m[2];
    if ((m = s.match(/^(Test|trial) (\d+) of (\d+)$/)))
      return (
        (m[1] === "Test" ? (cn ? "测试" : "テスト") : cn ? "试验" : "試行") +
        " " +
        m[2] +
        "/" +
        m[3]
      );
    if ((m = s.match(/^(\d+) of (\d+) completed$/)))
      return (cn ? "已完成 " : "完了 ") + m[1] + "/" + m[2];
    if (
      (m = s.match(
        /^(\d+) (passed|failed|inconclusive|unclear|left|trials?|excluded)$/,
      ))
    )
      return (
        {
          passed: cn ? "通过" : "合格",
          failed: cn ? "未通过" : "不合格",
          inconclusive: cn ? "无法判定" : "判定不能",
          unclear: cn ? "无法判定" : "判定不能",
          left: cn ? "剩余" : "残り",
          trial: cn ? "试验" : "試行",
          trials: cn ? "试验" : "試行",
          excluded: cn ? "已排除" : "除外",
        }[m[2]] +
        " " +
        m[1]
      );
    if ((m = s.match(/^(Trial|Turn|Frame) (\d+)$/)))
      return (
        {
          Trial: cn ? "试验" : "試行",
          Turn: cn ? "轮次" : "ターン",
          Frame: cn ? "框架" : "フレーム",
        }[m[1]] +
        " " +
        m[2]
      );
    if ((m = s.match(/^(\d+:\d+) elapsed$/)))
      return (cn ? "用时 " : "経過 ") + m[1];
    if ((m = s.match(/^(\d+\/\d+) (eligible tests|tests|conclusive)$/)))
      return (
        (m[2] === "eligible tests"
          ? cn
            ? "计分测试"
            : "対象テスト"
          : m[2] === "tests"
            ? cn
              ? "测试"
              : "テスト"
            : cn
              ? "有效试验"
              : "判定済み") +
        " " +
        m[1]
      );
    if ((m = s.match(/^Each test needs (\d+) conclusive trials\.$/)))
      return cn
        ? "每个测试需要 " + m[1] + " 次明确判定。"
        : "各テストに " + m[1] + " 回の判定が必要です。";
    if ((m = s.match(/^(.+) must be (.+)\.$/)))
      return m[1] + (cn ? "的范围为 " : " の範囲は ") + m[2] + "。";
  };
  ui = createLanguage(win, [labels, statusLabels, extra].join("\n"), format);
  ui.attach(doc);
  return ui;
}
