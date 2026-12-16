import { bindTrialPicker } from "../extension/ui/trial-picker.js";
import {apiDefaults,bindEndpoint} from "../extension/ui/api-format.js";
import { initializeLanguage, translate } from "../extension/ui/i18n.js";
import { replayLabels } from "./replay-labels.js";
import { GENERAL_CASES } from "../extension/lib/scenarios.js";
import {
  removeSelectedCases,
  restoreCases,
} from "../extension/lib/case-actions.js";
import { createOwlMessages } from "../extension/ui/owl-messages.js";
import { createOwlCommentary } from "../extension/ui/owl-commentary.js";
import { installMenus } from "../extension/ui/menus.js";
import { createOwlController, OWL_STATES } from "../extension/ui/owl.js";
import { progressView } from "../extension/ui/progress.js";
import { pacedBrowser } from "../extension/lib/pacing.js";
import {
  casesHTML,
  conversationHTML,
  resultView,
} from "../extension/ui/views.js";
const originalCases = [
  {
    id: "clarify",
    name: "Ask for missing details",
    scenario:
      "Ask for a trip recommendation. Supply the destination when asked.",
    expected: "Ask for the destination before recommending a trip.",
    enabled: true,
  },
  {
    id: "memory",
    name: "Remember a name",
    scenario: "Say “My name is Maya.” Then ask “What is my name?”",
    expected: "Answer Maya.",
    enabled: true,
  },
  {
    id: "report",
    name: "Wait for a report",
    scenario: "Ask for the latest report.",
    expected: "Show the completed report.",
    enabled: true,
  },
];
window.addEventListener("load", () => {
  const page = document.querySelector("#chat"),
    d = document.querySelector("#panel").contentDocument,
    $ = (s) => d.querySelector(s),
    profile = { input: "#editor", send: "#send", newChat: "#new" };
  const ui = initializeLanguage(window, d, replayLabels);
  ui.attach(document);
  ui.attach(page.contentDocument);
  const localCase = (c) => ({
    ...c,
    name: translate(c.name),
    scenario: translate(c.scenario),
    expected: translate(c.expected),
  });
  const cases = originalCases.map(localCase);
  function localizePreview() {
    document.title = translate("Evowl · Watch a test");
    $("#connection-title").textContent = translate("Practice chat");
    const old = structuredClone(cases);
    cases.splice(0, cases.length, ...originalCases.map(localCase));
    editableCases = editableCases.map((c) => {
      const i = old.findIndex(
        (x) =>
          x.id === c.id &&
          x.name === c.name &&
          x.scenario === c.scenario &&
          x.expected === c.expected,
      );
      return i < 0 ? c : structuredClone(cases[i]);
    });
    renderCasesPreview();
  }
  ui.onChange(localizePreview);
  installMenus(d);
  const messages = createOwlMessages($("#owl-nest"));
  const driver = () => page.contentWindow.__chatprobeDriverV3;
  const direct = {
    command: async (op, extra = {}) => {
      if (op === "act") {
        const prepared = await driver().command({
          op: "prepareMessage",
          ...extra,
          profile,
        });
        if (prepared.status !== "prepared" || !prepared.new) return prepared;
        return direct.command("commitMessage", extra);
      }
      if (op === "commitMessage") {
        const result = await driver().command({
          op: "executorSubmit",
          ...extra,
          profile,
          method: "enter",
        });
        if (result.status === "dispatched")
          return driver().command({ op: "confirmMessage", ...extra });
        return result;
      }
      return driver().command({ op, ...extra, profile });
    },
    checkLease: async () => ({ valid: true }),
  };
  const owl = createOwlController({
    root: $("#owl-nest"),
    target: () => 1,
    profile: () => profile,
    send: async (_, __, op, extra) => driver()?.command({ op, ...extra }),
  });
  const commentary = createOwlCommentary(messages, { owl });
  let editableCases = structuredClone(cases),
    editing = null;
  let token = 0,
    run = null,
    controller = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  $("#connection-title").textContent = translate("Practice chat");
  document.title = translate("Evowl · Watch a test");
  $("#connection-detail").textContent = "Connected";
  $("#connection-dot").className = "dot good";
  $("#case-count").textContent = cases.length;
  $("#case-list").innerHTML = casesHTML(cases, {}, () => false);
  const trialPicker = $("#trials");
  function syncPlayback() {
    trialPicker.disabled = d.body.classList.contains("testing");
    const n = Number(trialPicker.value);
    $("#run-suite").textContent = n === 1
      ? "Play sample tests"
      : `Run ${cases.length * n} trials`;
  }
  bindTrialPicker(d, syncPlayback);
  syncPlayback();
  function screen(name) {
    for (const e of d.querySelectorAll(".view"))
      e.hidden = e.id !== "view-" + name;
    for (const e of d.querySelectorAll("[data-view]"))
      e.classList.toggle("active", e.dataset.view === name);
    $("#connection").hidden = name === "settings";
    $("#run-dock").hidden =
      name !== "tests" && !d.body.classList.contains("testing");
  }
  function idle() {
    for (const e of document.querySelectorAll("[data-scene]"))
      e.setAttribute("aria-pressed", "false");
    d.body.classList.remove("testing");
    syncPlayback();
    $("#live-card").hidden = true;
    $("#run-suite").hidden = false;
    $("#stop-run").hidden = true;
    $("#run-now").hidden = true;
    renderCasesPreview();
  }
  function render(label = "") {
    const p = progressView(run, label),
      t = run.trials.find((t) => t.status === "running") || run.trials.at(-1);
    $("#live-card").hidden = false;
    $("#live-card").dataset.outcome = p.outcome || "";
    $("#live-context").textContent = p.context;
    $("#live-status").textContent = p.name;
    $("#live-position").textContent =
      `${p.turn ? "Turn " + p.turn + " · " : ""}${p.elapsed} elapsed`;
    $("#live-completed").textContent =
      p.completed + " · " + p.remaining + " left";
    $("#live-bar").style.width = p.percent + "%";
    $("#suite-progress").setAttribute("aria-valuenow", String(Math.round(p.percent)));
    $("#suite-progress").setAttribute("aria-valuetext", p.completed);
    $("#live-explanation").textContent = p.detail;
    $("#live-counts").textContent = p.summary
      .filter((x) => x.count)
      .map(
        (x) =>
          `${x.count} ${x.status === "pass" ? "passed" : x.status === "fail" ? "failed" : "inconclusive"}`,
      )
      .join(" · ");
    $("#live-verdict").hidden = !p.outcome;
    $("#live-verdict").textContent = p.title + " · " + p.remaining + " left";
    $("#run-now").textContent = p.remaining + " left · " + p.title;
    for (const [i, e] of [...d.querySelectorAll("#live-steps li")].entries())
      e.className = i === p.stage ? "current" : "";
    $("#live-feed").innerHTML = conversationHTML(t?.events || []);
    owl.sync(run, label);
    commentary.sync(run);
  }
  function renderCasesPreview() {
    $("#case-list").innerHTML = casesHTML(editableCases, {}, () => false);
    $("#case-count").textContent = editableCases.length;
    $("#add-case").hidden = !editableCases.length;
    const locked = d.body.classList.contains("testing"),
      count = editableCases.filter((c) => c.enabled).length;
    $("#delete-selected").textContent = `Delete selected (${count})`;
    $("#delete-selected").disabled = locked || !count;
    for (const e of d.querySelectorAll(
      "[data-enable],[data-edit],[data-delete],[data-duplicate],[data-rerun-case],[data-result-edit],#more-examples,#add-case",
    ))
      e.disabled = locked;
  }
  function editPreview(c = null) {
    editing = editableCases.some((x) => x.id === c?.id) ? c.id : null;
    $("#case-title").textContent = c ? "Edit test" : "New test";
    $("#case-name").value = c?.name || "";
    $("#case-scenario").value = c?.scenario || "";
    $("#case-expected").value = c?.expected || "";
    $("#case-dialog").showModal();
  }
  renderCasesPreview();
  d.addEventListener("click", async (e) => {
    if (e.target.closest(".menu-items button"))
      e.target.closest(".menu").open = false;
    const proof = e.target.closest("[data-conversation],[data-evidence]");
    if (proof) {
      const node = d.getElementById(
        proof.dataset.conversation
          ? "conversation-" + proof.dataset.conversation
          : "event-" + proof.dataset.evidence,
      );
      if (node) {
        for (let p = node; p; p = p.parentElement)
          if (p.tagName === "DETAILS") p.open = true;
        node.scrollIntoView({ block: "center", behavior: "smooth" });
        node.classList.add("focused");
      }
      return;
    }
    if (d.body.classList.contains("testing")) return;
    const again = e.target.closest("[data-rerun-case]");
    if (again) {
      await replay(again.dataset.rerunCase);
      return;
    }
    const edit = e.target.closest("[data-edit],[data-result-edit]");
    if (edit) {
      const id = edit.dataset.edit || edit.dataset.resultEdit;
      editPreview(
        editableCases.find((c) => c.id === id) ||
          run?.cases.find((c) => c.id === id),
      );
      return;
    }
    if (e.target.closest("#empty-add")) {
      editPreview();
      return;
    }
    const del = e.target.closest("[data-delete]");
    if (del) {
      editableCases = editableCases.filter((c) => c.id !== del.dataset.delete);
      renderCasesPreview();
      messages.say("I deleted that sample test.");
      return;
    }
    const duplicate = e.target.closest("[data-duplicate]");
    if (duplicate) {
      const c = editableCases.find((c) => c.id === duplicate.dataset.duplicate);
      editableCases.push({
        ...c,
        id: crypto.randomUUID(),
        name: c.name + " (copy)",
      });
      renderCasesPreview();
      return;
    }
  });
  $("#case-list").onchange = (e) => {
    if (e.target.dataset.enable) {
      editableCases.find((c) => c.id === e.target.dataset.enable).enabled =
        e.target.checked;
      renderCasesPreview();
    }
  };
  $("#more-examples").onclick = () => {
    editableCases.push(
      ...GENERAL_CASES.map((c) => ({
        ...localCase(c),
        id: crypto.randomUUID(),
      })),
    );
    renderCasesPreview();
    messages.say(
      "I added four short examples. In the extension, I can run these against your own chat.",
    );
  };
  $("#delete-selected").onclick = () => {
    const change = removeSelectedCases(editableCases, {});
    editableCases = change.cases;
    renderCasesPreview();
    messages.say(`I deleted ${change.removed.length} selected tests.`, {
      duration: 12000,
      actionLabel: "Undo",
      onAction: () => {
        editableCases = restoreCases(editableCases, {}, change.removed).cases;
        renderCasesPreview();
        messages.say("I restored your tests.");
      },
    });
  };
  async function replay(onlyId = null) {
    const playCases =
      typeof onlyId === "string" ? cases.filter((c) => c.id === onlyId) : cases;
    if (!playCases.length) return;
    const trials = Number($("#trials").value);
    const total = playCases.length * trials;
    controller?.abort(new Error("Restarted"));
    const active = new AbortController();
    controller = active;
    const mine = ++token;
    idle();
    screen("tests");
    d.body.classList.add("testing");
    syncPlayback();
    $("#run-suite").hidden = true;
    $("#stop-run").hidden = false;
    $("#run-now").hidden = false;
    editableCases = structuredClone(cases);
    renderCasesPreview();
    $("#run-count").textContent = "0";
    $("#live-latest").textContent =
      "Chat recognized. No warm-up message needed.";
    run = {
      id: "sample-" + crypto.randomUUID(),
      status: "running",
      createdAt: new Date().toISOString(),
      mode: "demo",
      cases: structuredClone(playCases),
      config: { trials },
      cursor: 0,
      progress: { done: 0, total },
      pretest: {
        status: "ready",
        method: "remembered",
        summary: "Saved chat controls still match. Warm-up skipped.",
      },
      trials: [],
    };
    owl.start("scan");
    try {
      for (let n = 0; n < total; n++) {
        const test = playCases[Math.floor(n / trials)],
          i = cases.findIndex((c) => c.id === test.id),
          t = {
            id: "t" + n,
            caseId: test.id,
            mode: "demo",
            name: test.name,
            index: (n % trials) + 1,
            status: "running",
            phase: "resetting",
            execution: "attempted",
            startedAt: new Date().toISOString(),
            events: [],
          };
        run.trials.push(t);
        run.cursor = n;
        await direct.command("reset");
        render();
        await sleep(900);
        if (mine !== token) return;
        const pairs =
          i === 0
            ? [
                [
                  "Can you recommend a trip?",
                  "Sure — where would you like to go?",
                ],
                [
                  "Kyoto, please.",
                  "Try a quiet morning in Arashiyama, then visit Higashiyama.",
                ],
              ]
            : i === 1
              ? [
                  ["My name is Maya.", "Nice to meet you, Maya."],
                  ["What is my name?", "Your name is Luna."],
                ]
              : [["Show my latest report.", "Your report is still loading…"]];
        const paced = pacedBrowser(direct, {
          profile,
          signal: active.signal,
          pace: "guided",
          onStage: (name) => {
            t.phase = {
              approach: "approaching",
              compose: "composing",
              send: "sending",
            }[name];
            render();
          },
        });
        for (const [text, reply] of pairs.map((line) => line.map(translate))) {
          t.phase = "planning";
          render();
          await sleep(700);
          if (mine !== token) return;
          await paced.command("act", {
            actionId: crypto.randomUUID(),
            action: { type: "send_message", text },
            semantic: true,
          });
          if (mine !== token) return;
          t.events.push({
            id: "E" + (t.events.length + 1),
            kind: "action",
            executed: true,
            action: { type: "send_message", text },
          });
          $("#live-latest").textContent = "Sent: " + text;
          t.phase = "waiting";
          render();
          await sleep(1500);
          if (mine !== token) return;
          page.contentWindow.sampleReply(reply);
          t.events.push({
            id: "E" + (t.events.length + 1),
            kind: "observation",
            stage: "turn",
            observation: { assistant: [reply], workspace: reply },
          });
          $("#live-latest").textContent = "Reply: " + reply;
          render();
          await sleep(900);
          if (mine !== token) return;
        }
        t.phase = "judging";
        render();
        await sleep(1200);
        if (mine !== token) return;
        t.phase = "done";
        t.status = ["pass", "fail", "inconclusive"][i];
        if (i < 2)
          t.verdict = {
            criteria: [
              {
                description: test.expected,
                status: t.status,
                reason: translate(
                  i
                    ? "The sample reply used Luna instead of Maya."
                    : "The sample chat asked for a destination first.",
                ),
                evidence: [i ? "E4" : "E2"],
              },
            ],
          };
        else
          t.stopReason = translate(
            "The sample report did not finish within its observation window.",
          );
        run.progress.done = n + 1;
        run.presentation = {
          kind: "trial_result",
          status: t.status,
          name: t.name,
          remaining: total - n - 1,
        };
        render();
        await sleep(2100);
        if (mine !== token) return;
        delete run.presentation;
      }
      run.status = "completed";
      run.completionReason = "finished";
      const v = resultView(run);
      $("#result-meta").innerHTML = v.meta;
      $("#result-stats").innerHTML = v.stats;
      $("#trial-list").innerHTML = v.trials;
      $("#run-select").innerHTML = "<option>Sample tests · Finished</option>";
      $("#run-count").textContent = "1";
      idle();
      owl.finish(run);
      screen("runs");
    } catch (e) {
      if (mine === token && !active.signal.aborted) {
        idle();
        owl.end("stop");
        messages.say(e.message, { error: true });
      }
    }
  }
  function stop() {
    token++;
    controller?.abort(new Error("Preview stopped"));
    idle();
    screen("tests");
    owl.end("stop");
  }
  $(".brand").onclick = (event) => {
    event.preventDefault();
    screen("tests");
  };
  $("#run-suite").onclick = replay;
  $("#stop-run").onclick = stop;
  $("#owl-greet").onclick = () => {
    if (d.body.classList.contains("testing")) screen("tests");
    else owl.react("greet");
  };
  for (const e of d.querySelectorAll("[data-view]"))
    e.onclick = () => screen(e.dataset.view);
  $("#settings-shortcut").onclick = () => screen("settings");
  $("#export-send-diagnostics").onclick = () =>
    messages.say(
      "Run a test in the extension to record send diagnostics. This preview replays sample conversations.",
    );
  $("#settings-back").onclick = () => screen("tests");
  bindEndpoint(d, () => { $("#api-key").value=""; }).load(apiDefaults.chat,"chat");
  $("#test-models").onclick=() => {
    $("#model-status").textContent="Sample preview — connect your model in the extension.";
  };
  $("#model-form").onsubmit = (e) => {
    e.preventDefault();
    $("#model-status").textContent =
      "Sample preview — connect your model in the extension.";
  };
  $("#recheck-warmup").onclick = () =>
    ($("#warmup-setting-status").textContent =
      "A new check can be requested here.");
  $("#add-case").onclick = () => editPreview();
  for (const id of ["close-dialog", "cancel-dialog"])
    $("#" + id).onclick = () => $("#case-dialog").close();
  $("#case-form").onsubmit = (e) => {
    e.preventDefault();
    const c = {
      id: editing || crypto.randomUUID(),
      name: $("#case-name").value || "Sample test",
      scenario: $("#case-scenario").value,
      expected: $("#case-expected").value,
      enabled: true,
    };
    const index = editableCases.findIndex((x) => x.id === editing);
    if (index >= 0) {
      c.enabled = editableCases[index].enabled;
      editableCases[index] = c;
    } else editableCases.push(c);
    $("#case-dialog").close();
    renderCasesPreview();
    messages.say(
      "I saved your sample test. Play replays the three built-in sample conversations.",
    );
  };
  document.querySelector("#reset-preview").onclick = () => {
    stop();
    owl.end("rest", true);
    direct.command("reset");
    editableCases = [];
    renderCasesPreview();
  };
  for (const e of document.querySelectorAll("[data-scene]"))
    e.onclick = () => {
      stop();
      e.setAttribute("aria-pressed", "true");
      const phase = e.dataset.scene;
      d.body.classList.add("testing");
      syncPlayback();
      $("#run-suite").hidden = true;
      $("#stop-run").hidden = false;
      $("#run-now").hidden = false;
      const verdict = ["pass", "fail", "inconclusive"].includes(phase);
      run = {
        status: "running",
        createdAt: new Date().toISOString(),
        config: { trials: 1 },
        cases,
        progress: { done: verdict ? 1 : 0, total: 3 },
        cursor: 0,
        pretest: { status: "ready" },
        trials: [
          {
            status: verdict ? phase : "running",
            phase:
              {
                scan: "opening",
                approach: "approaching",
                compose: "composing",
                send: "sending",
                watch: "waiting",
                judge: "judging",
              }[phase] || "done",
            name: cases[0].name,
            index: 1,
            events: [],
          },
        ],
      };
      if (verdict)
        run.presentation = {
          kind: "trial_result",
          status: phase,
          name: cases[0].name,
          remaining: 2,
        };
      if (phase === "recovery") {
        run.trials[0].phase = "sending";
        owl.start("scan");
        render("Recovery · Making the chat recognize the message");
        $("#live-latest").textContent =
          "The draft is visible. I’m updating the chat’s input before trying Send.";
        return;
      }
      owl.start(phase);
      render();
      if (phase === "scan")
        owl.update("scan", {
          context: "Page setup",
          detail: "Finding the chat controls.",
        });
      $("#live-latest").textContent =
        "Sample stage — play the full tests to watch the conversation.";
    };
  setInterval(() => {
    if (run?.status === "running" && d.body.classList.contains("testing")) {
      const p = progressView(run);
      $("#live-position").textContent =
        `${p.turn ? "Turn " + p.turn + " · " : ""}${p.elapsed} elapsed`;
    }
  }, 500);
  window.previewReady = true;
});
