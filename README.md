[![Evowl — Test your AI agent in the wild. Watch the 48-second video.](media/evowl.jpg)](https://xy-gao.github.io/evowl/#video)

<p align="center">
  <a href="https://xy-gao.github.io/evowl/#video"><strong>▶ Watch video · 0:48</strong></a> &nbsp;·&nbsp;
  <a href="#install"><strong>Install</strong></a> &nbsp;·&nbsp;
  <a href="examples/evowl-10.csv">10 starter tests</a> &nbsp;·&nbsp;
  <a href="README.zh-CN.md">简体中文</a> &nbsp;·&nbsp;
  <a href="README.ja.md">日本語</a>
</p>

**Evowl** is short for **Evaluation-Owl**. It’s a Chrome and Edge extension for end-to-end testing and evaluation of AI chat agents.

You write the test in plain language. The owl plays the user in a real chat, adapts to each reply, and shows you which turns made or broke the test.

## Write a multi-turn test

**How should the user act?**

> Ask for a quiet hotel. Only say “Lisbon” if asked where. If asked about price, say “Under €150 a night.” After the first suggestion, ask for a cheaper one.

**What should the agent do?**

> Ask for the city and budget before naming a hotel. Keep both suggestions in Lisbon, under €150, and make the second one cheaper.

[![Evowl asks for a cheaper room and flags the price increase.](media/lisbon.gif)](https://xy-gao.github.io/evowl/#video)

**The owl spotted a €20 mistake.** Both rooms fit the budget. When the user asked for a cheaper one, the price went *up* from €120 to €140.

[Try this test (CSV)](examples/lisbon.csv) · [Full video (MP4)](https://xy-gao.github.io/evowl/film/evowl.mp4)

## Measure reliability

Run the same test in fresh chats. In this example, the agent passes three out of five times.

![Five sample trials — fail, pass, pass, fail, pass.](media/trials.png)

There are ten ways to choose three of those five trials.

| Metric | What counts as success? | Example |
| --- | --- | ---: |
| `pass@3` | At least one pass | 10 of 10 groups · **100%** |
| `pass^3` | All three pass | 1 of 10 groups · **10%** |

[How Evowl scores repeated tests](EVALUATION_MODEL.md#results-and-metrics)

## Install

1. [Download Evowl](https://xy-gao.github.io/evowl/Evowl-0.21.3.zip) and unzip it. In `chrome://extensions` or `edge://extensions`, enable **Developer mode**, click **Load unpacked** and select the `extension` folder.
2. Open your chat app. In Evowl’s **Settings**, [connect your model](SETUP.md#connect-a-model) and click **Save & test**.
3. Write a test or import a CSV. Run it, then open the transcript to review the verdict.

Evowl sends real messages and shares evidence with your model provider. Use a test account and fictional data. [Privacy and costs](SETUP.md#what-the-permissions-mean)

---

[Contribute](CONTRIBUTING.md) · [MIT license](LICENSE) · [Brand and artwork](BRAND.md)
