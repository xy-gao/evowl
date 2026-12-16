import { bindTrialPicker } from "./ui/trial-picker.js";
import { bindEndpoint } from "./ui/api-format.js";
import { reliabilitySeries } from "./lib/reliability.js";
import { initializeLanguage, translate } from "./ui/i18n.js";
import {
  sendDiagnosticReport,
  refreshSendDiagnostics,
} from "./lib/send-diagnostics.js";
import { installMenus } from "./ui/menus.js";
import { createOwlMessages } from "./ui/owl-messages.js";
import { createOwlCommentary } from "./ui/owl-commentary.js";
import { removeSelectedCases, restoreCases } from "./lib/case-actions.js";
import { createOwlController, phaseForRun } from "./ui/owl.js";
import { progressView } from "./ui/progress.js";
import { warmupKey, forgetWarmup } from "./lib/warmup-memory.js";
import { DEFAULTS, uid, parseCSV, toCSV, endpointOrigin } from "./lib/core.js";
import { completion } from "./lib/llm.js";
import {
  connectTarget,
  scanFrames,
  delay,
  frameCommand,
} from "./lib/browser.js";
import { executeSuite } from "./lib/runner.js";
import { loadRuns, removeRun } from "./lib/store.js";
import { GENERAL_CASES, DEMO_CASES } from "./lib/scenarios.js";
import { demoRubric } from "./lib/demo.js";
import { trialScope, abortError } from "./lib/outcomes.js";
import { finalizeOrphanedRuns } from "./lib/lifecycle.js";
import { analyzeChat, validateConnection } from "./lib/setup.js";
import {
  SHARED_KEY,
  loadWorkspace,
  loadModelConnection,
  forgetModelKey,
  mergeFields,
  savedCaseId,
  saveWorkspace,
  saveModelSettings,
  checkModelSettings,
  ownerTabId,
  tabLock,
} from "./lib/workspaces.js";
import {
  casesHTML,
  resultView,
  conversationHTML,
  evidenceText,
} from "./ui/views.js";
import {
  escapeHTML as esc,
  percent,
  download,
  htmlReport,
  summaryCSV,
} from "./lib/report.js";
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const INITIAL = {
  ...DEFAULTS,
  trials: 1,
  maxTurns: 10,
  responseTimeout: 180,
  trialTimeout: 300,
  contextBudget: 24000,
  apiTimeout: 120,
  temperature: null,
  resetMode: "new-chat",
  screenshots: false,
  setupModel: "",
  setupVision: false,
  observeVision: false,
  nativeJSON: false,
};
const S = {
  ownerTabId: ownerTabId(location.search),
  workspace: null,
  cases: [],
  rubrics: {},
  config: { ...INITIAL },
  profiles: {},
  profile: { mode: "auto", frameId: 0 },
  key: "",
  keyEdited: false,
  target: null,
  currentTab: null,
  connection: null,
  frames: [],
  mode: "live",
  runs: [],
  activeRun: null,
  busy: false,
  savingModel: false,
  settingUp: false,
  setupController: null,
  controller: null,
  view: "tests",
  editing: null,
  attachEpoch: 0,
  dataWrites: 0,
  writeSequence: 0,
  syncRequested: false,
  syncing: false,
  startingRun: false,
  modelDirty: false,
  modelBase: {},
  editingBase: null,
  closed: false,
  needsAttach: false,
};
const selected = () => S.cases.filter((c) => c.enabled),
  fingerprint = (c) => JSON.stringify([c.scenario, c.expected]);
const readyChecks = (c) => S.rubrics[c.id]?.fingerprint === fingerprint(c);
const owlMessages = createOwlMessages($("#owl-nest"));
installMenus(document);
initializeLanguage(window, document);
function toast(text, error = false) {
  owlMessages.say(text, { error });
}
function fail(e) {
  console.error(e.code || "Evowl", e.message);
  notice(e.message, true);
  $("#model-status").textContent = "";
}
const guard =
  (fn) =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      fail(e);
    }
  };
function notice(message, error = false) {
  owlMessages.say(message, { error, channel: "notice" });
}
const owl = createOwlController({
  root: $("#owl-nest"),
  target: () => S.ownerTabId,
  profile: () => S.profile,
});
const owlCommentary = createOwlCommentary(owlMessages, { owl });
$("#owl-greet").addEventListener("click", () => {
  if (S.busy) {
    view("tests");
    $("#live-card").scrollIntoView({ block: "nearest", behavior: "smooth" });
  } else owl.react("greet");
});
function view(name) {
  S.view = name;
  $$(".view").forEach((e) => (e.hidden = e.id !== "view-" + name));
  $$(".tabs button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === name),
  );
  renderDock();
  $("#connection").hidden = name === "settings";
  if (name === "runs") renderResults();
}
async function persist() {
  if (S.mode !== "live" || !S.workspace) return;
  const sequence = ++S.writeSequence;
  if (!S.dataWrites)
    S.writeIdle = new Promise((resolve) => {
      S.resolveWrites = resolve;
    });
  S.dataWrites++;
  try {
    const saved = await saveWorkspace(structuredClone(S.workspace), S);
    if (sequence === S.writeSequence) {
      S.workspace = saved;
      S.cases = saved.cases;
      S.rubrics = saved.rubrics;
      S.profiles = saved.profiles;
      S.config = saved.config;
    }
  } catch (e) {
    S.syncRequested = true;
    throw e;
  } finally {
    S.dataWrites--;
    if (!S.dataWrites) S.resolveWrites?.();
    if (S.syncRequested) scheduleSync();
  }
}
async function refreshRuns() {
  S.runs = (await loadRuns()).filter(
    (r) => !["running", "paused"].includes(r.status),
  );
}
let syncTimer;
function scheduleSync() {
  if (S.closed) return;
  S.syncRequested = true;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncShared().catch(fail), 40);
}
async function syncShared({ beforeRun = false } = {}) {
  if (S.closed || !S.workspace || S.mode !== "live") return;
  if (
    S.busy ||
    S.settingUp ||
    S.savingModel ||
    S.dataWrites ||
    S.syncing ||
    (S.startingRun && !beforeRun)
  ) {
    S.syncRequested = true;
    return;
  }
  S.syncWait = new Promise((resolve) => {
    S.resolveSync = resolve;
  });
  const writeSequence = S.writeSequence,
    attachEpoch = S.attachEpoch;
  S.syncing = true;
  S.syncRequested = false;
  try {
    const fresh = await loadWorkspace(
      S.ownerTabId,
      S.target?.url || S.currentTab.url,
      INITIAL,
    );
    if (
      S.closed ||
      S.busy ||
      S.settingUp ||
      S.savingModel ||
      S.dataWrites ||
      attachEpoch !== S.attachEpoch ||
      writeSequence !== S.writeSequence ||
      fresh.revision < S.workspace.revision
    ) {
      S.syncRequested = true;
      return;
    }
    const oldModel = JSON.stringify(S.modelBase);
    const casesChanged =
      JSON.stringify([S.cases, S.rubrics]) !==
      JSON.stringify([fresh.cases, fresh.rubrics]);
    S.workspace = fresh;
    Object.assign(S, {
      cases: fresh.cases,
      rubrics: fresh.rubrics,
      profiles: fresh.profiles,
      config: fresh.config,
      key: fresh.keyValue,
    });
    if (!S.modelDirty) {
      S.modelBase = fresh.modelBase;
      modelFields();
      $("#remember-key").checked = fresh.remembered;
    } else {
      // Preserve unsaved provider edits. A key is filled only for the provider
      // currently shown in this form, never copied into a different provider.
      if (!S.keyEdited) {
        let formOrigin = "";
        try {
          formOrigin = new URL(endpointField.resolve()).origin;
        } catch {}
        const savedOrigin = new URL(S.config.endpoint).origin;
        $("#api-key").value = formOrigin === savedOrigin ? S.key : "";
        S.formKeyValue = $("#api-key").value;
        S.formKeyOrigin = formOrigin;
      }
      if (oldModel !== JSON.stringify(fresh.modelBase))
        $("#model-status").textContent =
          "Settings changed in another tab. Your unsaved edits are still here.";
    }
    runFields();
    if (casesChanged) renderCases();
    else renderControls();
    const oldRuns = S.runs.map((r) => r.id + ":" + r.status).join(",");
    await refreshRuns();
    if (oldRuns !== S.runs.map((r) => r.id + ":" + r.status).join(",")) {
      renderRunPicker();
      if (S.view === "runs") renderResults();
    }
  } finally {
    S.syncing = false;
    S.resolveSync?.();
    if (
      S.syncRequested &&
      !S.busy &&
      !S.settingUp &&
      !S.savingModel &&
      !S.startingRun &&
      !S.dataWrites
    )
      scheduleSync();
  }
}
chrome.storage.onChanged?.addListener((changes, area) => {
  const keys =
    area === "local"
      ? [
          SHARED_KEY,
          "modelSettings",
          "rememberedApiKey",
          "rememberedApiKeyOrigin",
        ]
      : ["apiKey", "apiKeyOrigin"];
  if (keys.some((k) => Object.hasOwn(changes, k))) scheduleSync();
});
window.addEventListener("focus", scheduleSync);
function modelFields() {
  S.modelDirty = false;
  S.keyEdited = false;
  S.formKeyValue = S.key;
  S.formKeyOrigin = new URL(S.config.endpoint).origin;
  $("#native-json").checked = !!S.config.nativeJSON;
  $("#setup-model").value = S.config.setupModel || "";
  $("#setup-vision").checked = !!S.config.setupVision;
  $("#observe-vision").checked = !!S.config.observeVision;
  endpointField.load(S.config.endpoint, S.config.apiType || "chat");
  $("#api-key").value = S.key;
  $("#simulator-model").value = S.config.simulatorModel;
  $("#judge-model").value = S.config.judgeModel;
  $("#api-timeout").value = S.config.apiTimeout;
  $("#temperature").value =
    S.config.temperature === null ? "omit" : String(S.config.temperature);
  $("#model-chip").textContent = S.config.simulatorModel
    ? "✧ " + S.config.simulatorModel
    : "No model connected";
}
function runFields() {
  setTrialCount(S.config.trials);
  for (const [id, key] of [
    ["max-turns", "maxTurns"],
    ["response-timeout", "responseTimeout"],
    ["idle-timeout", "idleTimeout"],
    ["trial-timeout", "trialTimeout"],
    ["context-budget", "contextBudget"],
  ])
    if (document.activeElement !== $("#" + id))
      $("#" + id).value = S.config[key];
  $("#reset-mode").value =
    S.config.resetMode === "empty" ? "current" : S.config.resetMode;
}
function readRunFields(tests = selected()) {
  const next = {};
  for (const [id, key, min, max] of [
    ["trials", "trials", 1, 30],
    ["max-turns", "maxTurns", 1, 50],
    ["response-timeout", "responseTimeout", 5, 600],
    ["idle-timeout", "idleTimeout", 5, 600],
    ["trial-timeout", "trialTimeout", 5, 3600],
    ["context-budget", "contextBudget", 8000, 200000],
  ]) {
    const value = Number($("#" + id).value);
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(
        `${$("#" + id)
          .closest("label")
          .textContent.trim()} must be ${min}–${max}.`,
      );
    next[key] = value;
  }
  next.actionPace = DEFAULTS.actionPace;
  next.resetMode = $("#reset-mode").value;
  if (next.resetMode === "current" && tests.length * next.trials !== 1)
    throw new Error(
      "Using the current conversation is limited to one selected test and one trial.",
    );
  return next;
}
function blockers(tests = selected()) {
  const list = [];
  if (!S.target)
    list.push({
      id: "connect",
      text: "Open Evowl from a chat tab.",
      action: "Open chat",
    });
  else if (!S.connection)
    list.push({
      id: "connect",
      text: "Allow access to this tab.",
      action: "Allow page access",
    });

  if (S.mode !== "demo" && !S.config.simulatorModel)
    list.push({
      id: "models",
      text: "Add a model connection.",
      action: "Connect model",
    });
  if (!tests.length)
    list.push({
      id: "cases",
      text: "Add or select a conversation test.",
      action: S.cases.length ? "Select tests" : "Add test",
    });
  try {
    readRunFields(tests);
  } catch (e) {
    list.push({ id: "options", text: e.message, action: "Run options" });
  }
  return list;
}
function renderReadiness() {
  const b = blockers();
  const first = b[0];
  $("#run-readiness").textContent = first?.id === "options" ? first.text : "";
  const count = selected().length;
  const trials = Number($("#trials").value);
  $("#run-suite").textContent = first
    ? first.action
    : trials > 1
      ? `Run ${count * trials} trials`
      : `Run ${count} test${count === 1 ? "" : "s"}`;
  $("#run-suite").dataset.blocker = first?.id || "";
  $("#run-suite").title = S.target
    ? `Run the selected tests on ${S.target.title || new URL(S.target.url).host}`
    : "Open from the chat you want to test";
}
function renderDock() {
  $("#run-dock").hidden = !S.busy && S.view !== "tests";
  $("#run-readiness").hidden = S.busy;
}
function renderControls() {
  document.body.classList.toggle("testing", S.busy);
  $("#run-now").hidden = !S.busy;
  $("#owl-greet").setAttribute(
    "aria-label",
    S.busy ? "Show test progress" : "Say hello to the owl",
  );
  renderDock();
  const locked = S.busy || S.settingUp || S.savingModel || S.startingRun;
  $("#run-suite").disabled = locked;
  $("#run-suite").hidden = S.busy;
  $("#stop-run").hidden = !S.busy;
  for (const id of [
    "analyze-again",
    "add-case",
    "import-csv",
    "more-examples",
    "delete-selected",
    "forget-key",
    "reconnect",
    "teach-input",
    "teach-new",
    "save-models",
    "test-models",
    "save-overrides",
    "clear-overrides",
    "grant-origin",
    "export-backup",
    "import-backup",
    "frame-select",
    "trials",
    "max-turns",
    "reset-mode",
    "response-timeout",
    "idle-timeout",
    "trial-timeout",
    "context-budget",
    "delete-run",
    "recheck-warmup",
  ])
    $("#" + id).disabled = locked;
  $$(
    "[data-enable],[data-edit],[data-delete],[data-duplicate],[data-resolve]",
  ).forEach((e) => (e.disabled = locked));
  $$("#model-form input, #model-form select, #endpoint-toggle").forEach(
    (e) => (e.disabled = locked),
  );
  $("#cancel-setup").hidden = !S.settingUp;
  $("#delete-selected").disabled =
    locked || !selected().length || S.mode === "demo";
  $("#delete-selected").textContent = `Delete selected (${selected().length})`;
  $$("[data-rerun-case],[data-result-edit]").forEach(
    (e) => (e.disabled = locked),
  );
  renderReadiness();
  $$("[data-resolve]").forEach((e) => (e.disabled = locked));
}
function renderCases() {
  $("#case-count").textContent = S.cases.length;
  $("#add-case").hidden = !S.cases.length;
  $("#case-list").innerHTML = casesHTML(S.cases, S.rubrics, readyChecks);
  renderControls();
}
function renderConnection() {
  const c = S.connection,
    ready = c && !["missing", "ambiguous"].includes(c.confidence);
  $("#connection-title").textContent = S.target?.title || "This tab";
  $("#connection-title").title = S.target?.url || "";
  $("#connection-detail").textContent =
    S.mode === "demo"
      ? "Demo · no API calls"
      : !S.target
        ? "Open from a chat tab"
        : !c
          ? "Page access needed"
          : ready
            ? "Connected"
            : "Chat setup needed";
  $("#connection-dot").className =
    "dot" + (S.busy || S.settingUp ? " busy" : ready ? " good" : "");
  $("#frame-select").innerHTML =
    S.frames
      .map(
        (f) =>
          `<option value="${f.frameId}" ${Number(S.profile.frameId || 0) === f.frameId ? "selected" : ""}>${f.frameId === 0 ? "Main page" : "Frame " + f.frameId} · ${esc(new URL(f.url).host || f.url)}</option>`,
      )
      .join("") || '<option value="0">Main page</option>';
  for (const [id, key] of [
    ["override-input", "input"],
    ["override-send", "send"],
    ["override-new", "newChat"],
  ])
    $("#" + id).value = S.profile[key] || "";
  renderControls();
}
async function allowOrigin(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol))
    throw new Error("Choose an HTTP/HTTPS chat page.");
  if (!(await chrome.permissions.request({ origins: [u.origin + "/*"] })))
    throw new Error("Allow page access to connect this chat.");
}
function migrateProfile(p = {}) {
  return {
    mode: "auto",
    origin: p.origin,
    documentId: p.documentId,
    frameId: p.frameId || 0,
    ...Object.fromEntries(
      [
        "input",
        "send",
        "newChat",
        "scope",
        "busy",
        "resetPlan",
        "sendBinding",
        "submitMode",
        "aiSetup",
      ]
        .filter((k) => p[k])
        .map((k) => [k, p[k]]),
    ),
  };
}
async function attach(tabId, { preserve = false } = {}) {
  if (Number(tabId) !== S.ownerTabId)
    throw new Error(
      "This panel only controls its own tab. Open Evowl in the other tab.",
    );
  if (S.busy || S.settingUp)
    throw new Error("Pause or cancel before refreshing chat setup.");
  const epoch = ++S.attachEpoch;
  const tab = await chrome.tabs.get(Number(tabId));
  if (!tab.url) throw new Error("Open the extension from your chat tab.");
  const demo = tab.url.startsWith(chrome.runtime.getURL("demo/index.html"));
  if (!demo) S.mode = "live";
  // Discovery uses existing grants. Only an explicit access action requests consent.
  S.target = {
    id: tab.id,
    url: tab.url,
    title: tab.title,
    windowId: tab.windowId,
  };
  S.connection = null;
  $("#setup-review").hidden = true;
  if (!preserve)
    S.profile = migrateProfile(S.profiles[new URL(tab.url).origin]);
  if (S.profile.origin && S.profile.origin !== new URL(tab.url).origin)
    S.profile = { mode: "auto", frameId: 0 };
  setupProgress("");
  $("#connection-detail").textContent = "Understanding this page…";
  const frames = await scanFrames(tab.id);
  if (epoch !== S.attachEpoch) return null;
  S.frames = frames;
  if (!S.frames.length) throw new Error("No accessible page frame was found.");
  let frame = S.frames.find(
    (f) => f.frameId === Number(S.profile.frameId || 0),
  );
  if (!frame) S.profile = { mode: "auto", frameId: 0 };
  if (!preserve && !S.profile.input) {
    frame =
      S.frames.find((f) => !["ambiguous", "missing"].includes(f.confidence)) ||
      frame ||
      S.frames[0];
    S.profile.frameId = frame.frameId;
  }
  const b = await connectTarget(tab.id, S.profile);
  const connection = await b.command("configure");
  if (epoch !== S.attachEpoch) return null;
  S.connection = connection;
  if (demo) {
    S.mode = "demo";
    if (!S.cases.some((c) => ["trip", "memory", "exact"].includes(c.id))) {
      S.cases = structuredClone(DEMO_CASES);
      S.rubrics = Object.fromEntries(
        DEMO_CASES.map((c) => [
          c.id,
          { fingerprint: fingerprint(c), criteria: demoRubric(c.id) },
        ]),
      );
      S.config = {
        ...S.config,
        trials: 1,
        maxTurns: 10,
        responseTimeout: 20,
        settleMs: 900,
        resetMode: "new-chat",
      };
      runFields();
    }
  }
  renderConnection();
  renderCases();
  await persist();
  if (!["ambiguous", "missing"].includes(S.connection.confidence))
    notice(
      S.mode === "demo"
        ? "Demo rehearsal · Users and checks are scripted. Switch layouts in the demo page to test different editors."
        : "",
    );
  return S.connection;
}
async function connectCurrent() {
  if (S.busy) throw new Error("Pause the current run before reconnecting.");
  // Invoke permission synchronously from the user's main-button click.
  // Permission consent never requires or opens model settings.
  const known = S.target || S.currentTab;
  if (known?.id === S.ownerTabId && /^https?:/.test(known.url || ""))
    await allowOrigin(known.url);
  const tab = await chrome.tabs.get(S.ownerTabId).catch(() => null);
  if (!tab)
    throw new Error("Open your chat page, then click the Evowl toolbar icon.");
  await attach(tab.id);
}
async function reconnect() {
  if (!S.target) return connectCurrent();
  await attach(S.target.id, { preserve: true });
}
async function teach(field) {
  if (!S.target) throw new Error("Connect a chat tab first.");
  const frames =
    field === "newChat" ? S.frames : [{ frameId: S.profile.frameId || 0 }];
  for (const frame of frames)
    await frameCommand(S.target.id, frame.frameId, "pick", { field });
  await chrome.tabs.update(S.target.id, { active: true });
  toast(
    field === "input"
      ? "Click where you normally type."
      : "Select the New chat control, including icons or controls outside the chat frame.",
  );
}
function setupProgress(message) {
  $("#setup-status").textContent = message;
}
async function applyAIProfile(result) {
  const epoch = S.attachEpoch,
    target = { ...S.target };
  const check = () => {
    if (
      epoch !== S.attachEpoch ||
      S.target?.id !== target.id ||
      S.target?.url !== target.url
    )
      throw Object.assign(new Error("The chat changed during analysis."), {
        code: "PAGE_CHANGED",
      });
  };
  if (
    result.target &&
    (result.target.tabId !== S.ownerTabId ||
      result.target.origin !== new URL(S.target.url).origin)
  )
    throw Object.assign(
      new Error("This analysis belongs to a different chat."),
      { code: "PAGE_CHANGED" },
    );
  for (const frame of result.pages || S.frames)
    await frameCommand(S.target.id, frame.frameId, "clearHighlights").catch(
      () => {},
    );
  check();
  S.profile = {
    ...result.profile,
    ...(S.profile.scope ? { scope: S.profile.scope } : {}),
  };
  S.profiles[new URL(S.target.url).origin] = structuredClone(S.profile);
  await persist();
  check();
  const b = await connectTarget(target.id, S.profile);
  const connection = await b.command("configure");
  check();
  S.connection = connection;
  $("#setup-review").hidden = true;
  setupProgress("");

  renderConnection();
}
function showMissingReset(
  explanation = "AI could not find a New chat control on this page.",
) {
  const review = $("#setup-review");
  review.hidden = false;
  review.innerHTML = `<p>${esc(explanation)}</p><p>For a single test you can use the current conversation. Existing context will be retained.</p><div class="toolbar"><button id="retry-setup" class="button secondary">Analyze again</button><button id="use-current" class="button secondary">Use current conversation</button></div>`;
}
async function configureWithAI({ signal, preferLocal = false } = {}) {
  const epoch = S.attachEpoch,
    target = { ...S.target };
  const current = () =>
    !signal?.aborted &&
    epoch === S.attachEpoch &&
    S.target?.id === target.id &&
    new URL(S.target.url).origin === new URL(target.url).origin;
  const assertCurrent = () => {
    if (!current())
      throw Object.assign(new Error("The chat changed during analysis."), {
        code: "PAGE_CHANGED",
      });
  };
  owl.update("scan");
  setupProgress("Finding the chat controls…");
  $("#setup-review").hidden = true;
  for (const frame of S.frames)
    await frameCommand(S.target.id, frame.frameId, "cancelPick").catch(
      () => {},
    );
  const result = await analyzeChat({
    tabId: target.id,
    config: S.config,
    key: S.key,
    signal,
    preferLocal,
    withScreenshot: !!S.config.setupVision,
    onProgress: () => {
      if (current()) setupProgress("Checking the chat controls…");
    },
  });
  assertCurrent();
  if (result.status === "needs_help") {
    const e = $("#setup-review");
    e.hidden = false;
    e.innerHTML = `<p>${esc(result.explanation)}</p><p>Open the indicated navigation control if one is highlighted, then analyze again.</p><button id="retry-setup" class="button secondary">Analyze again</button>`;
    setupProgress("One step needs your help.");
    return false;
  }
  await applyAIProfile(result);
  if (
    !result.profile.resetPlan.length &&
    $("#reset-mode").value === "new-chat"
  ) {
    showMissingReset(result.explanation);
    return false;
  }
  return true;
}
async function startSetup() {
  if (S.busy || S.settingUp) return;
  if (!S.config.simulatorModel) {
    view("settings");
    toast("Save your model connection first. AI will then configure the page.");
    return;
  }
  if (!S.connection) await connectCurrent();
  notice("");
  S.settingUp = true;
  owl.start("scan", { vision: !!S.config.setupVision });
  S.setupController = new AbortController();
  const controller = S.setupController,
    epoch = S.attachEpoch;
  renderControls();
  try {
    await configureWithAI({ signal: S.setupController.signal });
  } catch (e) {
    if (epoch !== S.attachEpoch) return;
    if (controller.signal.aborted)
      setupProgress("AI setup cancelled. No test message was sent.");
    else {
      setupProgress("AI setup could not complete.");
      throw e;
    }
  } finally {
    S.settingUp = false;
    owl.end(controller.signal.aborted ? "stop" : "rest");
    S.setupController = null;
    if (S.syncRequested) scheduleSync();
    renderControls();
    if (S.needsAttach) await refreshChatContext();
  }
}
async function useCurrentConversation() {
  if (S.busy || S.settingUp) return;
  if (selected().length !== 1) {
    view("tests");
    notice(
      "Select exactly one test to use the existing conversation. No cases were automatically deselected.",
    );
    return;
  }
  S.config.resetMode = "current";
  S.config.trials = 1;
  runFields();
  await persist();
  $("#setup-review").hidden = true;
  renderControls();
  notice(
    "This test will use the existing conversation and its current context. Click Run tests to continue.",
  );
}
async function saveModels(save) {
  if (S.savingModel) return;
  if (!S.workspace) throw new Error("Open Evowl from a chat tab first.");
  if (S.busy || S.settingUp)
    throw new Error("Pause or cancel before changing model connections.");
  S.savingModel = true;
  notice("");
  renderControls();
  try {
    const endpoint = endpointField.resolve();
    const pattern = endpointOrigin(endpoint);
    const keyInput = $("#api-key").value.trim();
    if (
      S.formKeyValue &&
      new URL(endpoint).origin !== S.formKeyOrigin &&
      keyInput === S.formKeyValue &&
      !S.keyEdited
    )
      throw new Error(
        "The provider changed. Enter its API key, or clear the key for a local server. Your previous provider key will not be sent automatically.",
      );
    if (!(await chrome.permissions.request({ origins: [pattern] })))
      throw new Error("Allow access to your model endpoint.");
    const model = $("#simulator-model").value.trim();
    if (!model)
      throw new Error("Enter your provider’s simulated-user model ID.");
    const timeout = Number($("#api-timeout").value);
    if (timeout < 10 || timeout > 600)
      throw new Error("Use an API timeout between 10 and 600 seconds.");
    const apiType=$("#api-type").value;
    const changes = {
      apiType,
      endpoint,
      simulatorModel: model,
      judgeModel: $("#judge-model").value.trim(),
      setupModel: $("#setup-model").value.trim(),
      setupVision: $("#setup-vision").checked,
      observeVision: $("#observe-vision").checked,
      nativeJSON: apiType!=="anthropic" && $("#native-json").checked,
      apiTimeout: timeout,
      temperature:
        apiType==="anthropic" || $("#temperature").value === "omit"
          ? null
          : Number($("#temperature").value),
    };
    const proposed = { ...S.config, ...changes };
    const expected = S.modelBase;
    await checkModelSettings(expected);
    $("#model-status").textContent = "Testing…";
    for (const m of new Set([model, changes.judgeModel || model, changes.setupModel || changes.judgeModel || model])) {
      const r = await completion(
        proposed, keyInput, m,
        'Return ONLY JSON {"connected":true}.',
        { task: "Connection test" },
      );
      if (r.connected !== true)
        throw new Error("The model connection test failed.");
    }
    if (!save) {
      $("#model-status").textContent = "Connection test passed.";
      return;
    }
    const connection = await saveModelSettings(proposed, {
      key:keyInput, remember:$("#remember-key").checked, expected,
    });
    S.config = { ...S.config, ...connection.config };
    S.key = connection.key;
    S.modelBase = connection.saved;
    S.keyEdited = false;
    await persist();
    modelFields();
    renderControls();
    $("#model-status").textContent = "Connected";
    toast("Your model is connected in all tabs.");
    view("tests");
  } catch (e) {
    if (e.code === "SHARED_MODEL_CHANGED") {
      const connection = await loadModelConnection(INITIAL);
      S.modelBase = connection.saved;
      S.config = { ...S.config, ...connection.config };
      S.key = connection.key;
    }
    throw e;
  } finally {
    S.savingModel = false;
    renderControls();
    if (S.syncRequested) scheduleSync();
  }
}
function openCase(id, snapshot = null) {
  if (S.busy) return;
  if (S.mode === "demo") throw new Error("Open your chat tab to edit tests.");
  const saved = S.cases.find((c) => c.id === id);
  const c = saved || snapshot;
  S.editing = saved?.id || null;
  S.editingBase = saved ? structuredClone(saved) : null;
  $("#case-title").textContent = c ? "Edit test" : "New test";
  $("#case-name").value = c?.name || "";
  $("#case-scenario").value = c?.scenario || "";
  $("#case-expected").value = c?.expected || "";
  $("#case-dialog").showModal();
}
async function addExamples() {
  if (S.mode === "demo") throw new Error("Open your chat tab to edit tests.");
  for (const c of GENERAL_CASES)
    S.cases.push({
      ...c,
      name: translate(c.name),
      scenario: translate(c.scenario),
      expected: translate(c.expected),
      id: uid(),
    });
  await persist();
  renderCases();
  toast(
    "I added four examples: a simple check, a follow-up, a vague request and two requests together.",
  );
}
async function runSuite(options = {}) {
  if (S.busy || S.settingUp || S.savingModel || S.startingRun) return;
  // Host access must be requested directly inside the user's click gesture.
  if (blockers()[0]?.id === "connect") return resolveBlocker("connect");
  S.startingRun = true;
  renderControls();
  try {
    while (S.dataWrites) await S.writeIdle;
    if (S.syncing) await S.syncWait;
    await syncShared({ beforeRun: true });
    return await executeRun(options);
  } finally {
    S.startingRun = false;
    renderControls();
    if (S.syncRequested) scheduleSync();
  }
}
async function executeRun({ tests = null, checks = null } = {}) {
  if (S.busy || S.settingUp || S.savingModel) return;
  const runCases = structuredClone(tests || selected());
  const b = blockers(runCases);
  if (b.length) {
    await resolveBlocker(b[0].id);
    return;
  }
  S.config = { ...S.config, ...readRunFields(runCases) };
  view("tests");
  await persist();
  S.busy = true;
  owl.start("warmup", {
    vision: !!(S.config.setupVision || S.config.observeVision),
  });
  S.controller = new AbortController();
  S.activeRun = null;
  $("#live-card").hidden = false;
  $("#live-status").textContent = "Connecting to your chat";
  $("#live-explanation").textContent = "Checking the controls before starting.";
  $("#live-context").textContent = "Getting ready";
  $("#live-position").textContent = "";
  $("#live-bar").style.width = "0%";
  $("#live-completed").textContent = "0 completed";
  $("#live-counts").textContent = "";
  $("#live-latest").textContent = "";
  $("#live-feed").replaceChildren();
  $("#live-verdict").hidden = true;
  $("#live-card").dataset.outcome = "";
  $("#run-now").textContent = "Connecting to your chat…";
  for (const step of $$("#live-steps li")) {
    step.removeAttribute("aria-current");
    step.className = "";
  }
  const progressTimer = setInterval(() => {
    if (S.activeRun) renderPosition(S.activeRun);
  }, 1000);
  renderControls();
  renderConnection();
  notice("");
  try {
    await navigator.locks.request(
      tabLock(S.ownerTabId),
      { ifAvailable: true },
      async (lock) => {
        if (!lock) throw new Error("This tab already has a test running.");
        let preflightError = null;
        const preparation = trialScope(
          S.controller.signal,
          Math.min(S.config.trialTimeout || 300, Math.max(120, (S.config.apiTimeout || 120) + 15)),
          "SETUP_TIMEOUT",
        );
        try {
          if (
            S.mode !== "demo" &&
            (($("#reset-mode").value === "new-chat" &&
              !S.profile.resetPlan?.length &&
              !S.profile.newChat) ||
              !(await preparation.run(
                () => validateConnection(S.target.id, S.profile),
                15000,
              )))
          ) {
            const ready = await preparation.run(() =>
              configureWithAI({
                signal: preparation.signal,
                preferLocal: true,
              }),
            );
            if (!ready)
              throw Object.assign(
                new Error(
                  "The chat controls could not be confirmed. Check Chat settings before running again.",
                ),
                { code: "SETUP" },
              );
          }
          if (
            $("#reset-mode").value === "new-chat" &&
            !S.connection?.hasNewChat
          )
            throw Object.assign(
              new Error(
                "A New chat control is needed for independent trials. Check Chat settings or choose one trial in the current chat.",
              ),
              { code: "SETUP" },
            );
        } catch (e) {
          preflightError = preparation.signal.aborted
            ? abortError(preparation.signal)
            : e;
        } finally {
          preparation.close();
        }
        const run = await executeSuite({
          cases: runCases,
          rubrics:
            checks ||
            Object.fromEntries(
              runCases
                .filter((c) => readyChecks(c))
                .map((c) => [c.id, S.rubrics[c.id].criteria]),
            ),
          profile: S.profile,
          config: S.config,
          key: S.key,
          targetTabId: S.ownerTabId,
          mode: S.mode,
          signal: S.controller.signal,
          workspaceId: S.workspace.id,
          dataScope: "shared",
          targetTitle: S.target?.title,
          targetOrigin: S.target?.url
            ? new URL(S.target.url).origin
            : undefined,
          preflightError,
          onUpdate: async (r, label) => {
            S.activeRun = r;
            S.activeLabel = label;
            renderActivity(r, label);
            owl.sync(r, label);
            owlCommentary.sync(r);
          },
        });
        S.activeRun = run;
        if (
          S.target &&
          run.targetOrigin === new URL(S.target.url).origin &&
          run.profile.aiSetup?.confidence === "high" &&
          ((run.pretest?.status === "ready" &&
            run.pretest.cleaned &&
            run.pretest.confidence === "high") ||
            (run.trials.some((t) =>
              t.events.some((e) => e.browserResult?.accepted),
            ) &&
              run.trials.at(-1)?.status !== "inconclusive")) &&
          (run.profile.input !== S.profile.input ||
            run.profile.send !== S.profile.send ||
            run.profile.frameId !== S.profile.frameId ||
            run.profile.newChat !== S.profile.newChat ||
            run.profile.aiSetup?.confidence !== S.profile.aiSetup?.confidence ||
            JSON.stringify(run.profile.resetPlan || []) !==
              JSON.stringify(S.profile.resetPlan || []) ||
            JSON.stringify(run.profile.sendBinding || null) !==
              JSON.stringify(S.profile.sendBinding || null))
        ) {
          S.profile = structuredClone(run.profile);
          S.profiles[run.targetOrigin] = structuredClone(run.profile);
        }
        // Cache successfully prepared checks for another fresh run.
        for (const c of run.cases)
          if (run.rubrics[c.id]?.length)
            S.rubrics[c.id] = {
              fingerprint: fingerprint(c),
              criteria: run.rubrics[c.id],
            };
        await persist();
        await refreshRuns();
        renderRunPicker(run.id);
        notice("");
        view("runs");
      },
    );
  } finally {
    clearInterval(progressTimer);
    S.busy = false;
    $("#live-card").hidden = true;
    $("#owl-context").textContent = "Your testing companion";
    if (S.activeRun) owl.finish(S.activeRun);
    else owl.end("stop");
    S.controller = null;
    renderControls();
    renderConnection();
    if (S.view === "runs") renderResults();
    if (S.needsAttach) await refreshChatContext();
  }
}
async function resolveBlocker(id) {
  if (S.busy) return;
  if (id === "connect") {
    await connectCurrent();
    return;
  }
  if (id === "teach" || id === "new") {
    await startSetup();
    return;
  }
  if (id === "models") {
    view("settings");
    $("#simulator-model").focus();
    return;
  }
  if (id === "cases") {
    if (!S.cases.length) openCase();
    else {
      toast("Select at least one test.");
      $("#case-list").scrollIntoView({ block: "center" });
    }
    return;
  }
  if (id === "options") {
    view("settings");
    toast(
      blockers().find((b) => b.id === "options")?.text ||
        "Review run settings.",
      true,
    );
    const target = $("#view-settings input:invalid") || $("#reset-mode");
    target.closest("details").open = true;
    target.focus();
  }
}
function renderPosition(run) {
  const p = progressView(run, S.activeLabel);
  $("#live-position").textContent =
    `${p.turn ? "Turn " + p.turn + " · " : ""}${p.elapsed} elapsed`;
  $("#run-now").textContent = `${p.remaining} left · ${p.title}`;
  if (p.phase === "watch") $("#live-explanation").textContent = p.detail;
}
function renderActivity(run, label) {
  const p = progressView(run, label);
  $("#live-card").hidden = false;
  $("#live-card").dataset.outcome = p.outcome || "";
  $("#live-verdict").hidden = !p.outcome;
  $("#live-verdict").textContent = p.outcome
    ? p.title + " · " + p.remaining + " left"
    : "";
  $("#live-status").toggleAttribute(
    "data-literal",
    !!run.cases?.some((c) => c.name === p.name),
  );
  $("#live-status").textContent = p.name;
  $("#live-context").textContent = p.context;
  $("#live-explanation").textContent = p.detail;
  $("#live-completed").textContent =
    p.completed + " · " + p.remaining + " left";
  $("#live-counts").textContent = p.summary
    .filter((x) => x.count)
    .map(
      (x) =>
        `${x.count} ${x.status === "pass" ? "passed" : x.status === "fail" ? "failed" : "unclear"}`,
    )
    .join(" · ");
  $("#owl-context").textContent = p.context;
  $$("#live-steps li").forEach((el, i) => {
    el.className = i === p.stage ? "current" : "";
    if (i === p.stage) el.setAttribute("aria-current", "step");
    else el.removeAttribute("aria-current");
  });
  renderPosition(run);
  $("#live-bar").style.width = p.percent + "%";
  $("#suite-progress").setAttribute(
    "aria-valuenow",
    String(Math.round(p.percent)),
  );
  $("#suite-progress").setAttribute("aria-valuetext", p.completed);
  const t =
    run.trials.find((t) => t.status === "running") ||
    run.trials.filter((t) => t.execution !== "not_run").at(-1);
  if (!t) {
    $("#live-feed").innerHTML = conversationHTML(run.pretest?.events || [], 6);
    $("#live-latest").textContent =
      run.pretest?.method === "remembered"
        ? "Chat recognized. No warm-up message needed."
        : "One quick chat check. Your scored tests start next.";
    return;
  }
  const latest = t.events
    .filter(
      (e) =>
        (e.kind === "action" &&
          e.executed &&
          e.action.type === "send_message") ||
        (e.kind === "observation" && e.stage !== "initial" && !e.superseded),
    )
    .at(-1);
  $("#live-latest").textContent = latest
    ? `${latest.kind === "action" ? "Sent" : "Reply"}: ${evidenceText(latest).slice(0, 220)}`
    : "Opening a separate conversation for this test.";
  $("#live-feed").innerHTML = conversationHTML(t.events, 6);
  $("#live-feed").scrollTop = $("#live-feed").scrollHeight;
}
$("#recheck-warmup").addEventListener(
  "click",
  guard(async () => {
    if (S.busy || !S.target) return;
    await forgetWarmup(warmupKey(S.target.url, S.profile, S.config));
    $("#warmup-setting-status").textContent = "Warm-up will run next time.";
  }),
);
function renderRunPicker(preferred) {
  const previous = preferred || $("#run-select").value;
  $("#run-select").innerHTML = S.runs.length
    ? S.runs
        .map(
          (r) =>
            `<option value="${r.id}">${esc(r.mode === "demo" ? "Demo" : r.targetOrigin ? new URL(r.targetOrigin).host : "Saved run")} · ${esc(new Date(r.createdAt).toLocaleString())} · ${esc(r.status)}</option>`,
        )
        .join("")
    : '<option value="">No runs yet</option>';
  if (S.runs.some((r) => r.id === previous)) $("#run-select").value = previous;
  $("#run-count").textContent = S.runs.length;
}
const resultRun = () => S.runs.find((r) => r.id === $("#run-select").value);
function renderResults() {
  const r = resultRun();
  for (const id of [
    "export-send-diagnostics",
    "export-html",
    "export-json",
    "export-results-csv",
    "delete-run",
  ])
    $("#" + id).disabled = !r || S.busy;
  $("#delete-run").disabled = !r || S.busy || r.status === "running";
  const html = resultView(r);
  $("#result-meta").innerHTML = html.meta;
  $("#result-stats").innerHTML = html.stats;
  $("#trial-list").innerHTML = html.trials;
  $$("[data-rerun-case],[data-result-edit]").forEach(
    (e) => (e.disabled = S.busy || S.settingUp || S.savingModel),
  );
}

async function deleteSelected() {
  if (S.busy || S.settingUp || S.savingModel || S.mode === "demo") return;
  const change = removeSelectedCases(S.cases, S.rubrics);
  if (!change.removed.length) return;
  S.cases = change.cases;
  S.rubrics = change.rubrics;
  await persist();
  renderCases();
  owlMessages.say(
    `I deleted ${change.removed.length} selected test${change.removed.length === 1 ? "" : "s"}. Your saved results are still here.`,
    {
      duration: 12000,
      actionLabel: "Undo",
      onAction: async () => {
        const restored = restoreCases(S.cases, S.rubrics, change.removed);
        S.cases = restored.cases;
        S.rubrics = restored.rubrics;
        await persist();
        renderCases();
        toast(
          `I restored ${restored.restored} test${restored.restored === 1 ? "" : "s"}.`,
        );
      },
    },
  );
}
function revealEvidence(id) {
  const node = document.getElementById(id);
  if (!node) return;
  for (let parent = node; parent; parent = parent.parentElement)
    if (parent.tagName === "DETAILS") parent.open = true;
  node.classList.add("focused");
  node.scrollIntoView({ behavior: "smooth", block: "center" });
  if (node.hasAttribute("tabindex")) node.focus({ preventScroll: true });
}
// Keep all interaction in this panel. Picking overlays are on the target page.
document.addEventListener(
  "click",
  guard(async (e) => {
    if (e.target.closest(".menu-items button"))
      e.target.closest(".menu").open = false;
    if (e.target.closest(".brand")) {
      e.preventDefault();
      view("tests");
      return;
    }
    if (e.target.closest("#empty-import")) {
      $("#csv-file").click();
      return;
    }
    if (e.target.closest("#retry-setup")) {
      await startSetup();
      return;
    }
    if (e.target.closest("#use-current")) {
      await useCurrentConversation();
      return;
    }
    const nav = e.target.closest("[data-view]");
    if (nav) {
      view(nav.dataset.view);
      return;
    }
    const resolve = e.target.closest("[data-resolve]");
    if (resolve) {
      await resolveBlocker(resolve.dataset.resolve);
      return;
    }
    if (e.target.closest("#empty-add")) {
      openCase();
      return;
    }
    const rerun = e.target.closest("[data-rerun-case]");
    if (rerun) {
      const run = resultRun(),
        c = run?.cases.find((c) => c.id === rerun.dataset.rerunCase);
      if (c)
        await runSuite({
          tests: [{ ...c, id: savedCaseId(S.workspace, run, c.id) }],
          checks: run.rubrics?.[c.id]?.length
            ? { [savedCaseId(S.workspace, run, c.id)]: run.rubrics[c.id] }
            : null,
        });
      return;
    }
    const resultEdit = e.target.closest("[data-result-edit]");
    if (resultEdit) {
      const run = resultRun(),
        c = run?.cases.find((c) => c.id === resultEdit.dataset.resultEdit);
      if (c) openCase(savedCaseId(S.workspace, run, c.id), c);
      return;
    }
    const conversation = e.target.closest("[data-conversation]");
    if (conversation) {
      revealEvidence("conversation-" + conversation.dataset.conversation);
      return;
    }
    const edit = e.target.closest("[data-edit]");
    if (edit) {
      openCase(edit.dataset.edit);
      return;
    }
    const del = e.target.closest("[data-delete]");
    if (del) {
      if (S.mode === "demo")
        throw new Error("Open your chat tab to edit tests.");
      S.cases = S.cases.filter((c) => c.id !== del.dataset.delete);
      delete S.rubrics[del.dataset.delete];
      await persist();
      renderCases();
      return;
    }
    const dup = e.target.closest("[data-duplicate]");
    if (dup) {
      if (S.mode === "demo")
        throw new Error("Open your chat tab to edit tests.");
      const c = S.cases.find((c) => c.id === dup.dataset.duplicate);
      S.cases.push({ ...c, id: uid(), name: c.name + " (copy)" });
      await persist();
      renderCases();
      return;
    }
    const evidence = e.target.closest("[data-evidence]");
    if (evidence) {
      revealEvidence("event-" + evidence.dataset.evidence);
      return;
    }
  }),
);
$("#case-list").onchange = guard(async (e) => {
  if (!e.target.dataset.enable || S.busy) return;
  S.cases.find((c) => c.id === e.target.dataset.enable).enabled =
    e.target.checked;
  await persist();
  renderCases();
});
$("#add-case").onclick = guard(() => openCase());
$("#more-examples").onclick = guard(addExamples);
$("#close-dialog").onclick = $("#cancel-dialog").onclick = () =>
  $("#case-dialog").close();
$("#case-form").onsubmit = guard(async (e) => {
  e.preventDefault();
  const scenario = $("#case-scenario").value.trim(),
    expected = $("#case-expected").value.trim();
  if (!scenario || !expected)
    throw new Error(
      "Both user instructions and expected outcome are required.",
    );
  const prior = S.cases.find((c) => c.id === S.editing),
    c = {
      id: S.editing || uid(),
      name:
        $("#case-name").value.trim() || scenario.split(/\n/)[0].slice(0, 64),
      scenario,
      expected,
      enabled: prior?.enabled ?? true,
    };
  if (S.editing) {
    const merged = mergeFields(S.editingBase, c, prior, "This test");
    S.cases[S.cases.indexOf(prior)] = merged;
  } else S.cases.push(c);
  delete S.rubrics[c.id];
  await persist();
  renderCases();
  $("#case-dialog").close();
  toast("I saved your test for all tabs.");
});
$("#import-csv").onclick = () => $("#csv-file").click();
$("#csv-file").onchange = guard(async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (S.mode === "demo") throw new Error("Open your chat tab to edit tests.");
  if (file.size > 2_000_000) throw new Error("CSV must be below 2 MB.");
  S.cases.push(...parseCSV(await file.text()));
  await persist();
  renderCases();
  e.target.value = "";
  toast("I imported your tests.");
});
$("#export-cases").onclick = () =>
  download(
    "chatprobe-cases.csv",
    toCSV(
      S.cases.map((c) => [c.name, c.scenario, c.expected]),
      ["name", "scenario", "expected"],
    ),
    "text/csv",
  );
$("#template").onclick = () =>
  download(
    "chatprobe-template.csv",
    toCSV(
      [
        [
          translate(GENERAL_CASES[0].scenario),
          translate(GENERAL_CASES[0].expected),
        ],
      ],
      ["scenario", "expected"],
    ),
    "text/csv",
  );
$("#run-suite").onclick = guard(() => runSuite());
$("#stop-run").onclick = () => S.controller?.abort("stop");
const saveRunOptions = guard(async () => {
  try {
    // A quick 1 → 5 → 1 must compare the final edit with the saved 5.
    // Otherwise a shared workspace merge can treat the final 1 as unchanged.
    while (S.dataWrites) await S.writeIdle;
    S.config = { ...S.config, ...readRunFields() };
    await persist();
  } finally {
    renderReadiness();
  }
});
for (const id of [
  "max-turns",
  "response-timeout",
  "idle-timeout",
  "trial-timeout",
  "context-budget",
  "reset-mode",
]) {
  $("#" + id).oninput = renderReadiness;
  $("#" + id).onchange = saveRunOptions;
}
const setTrialCount = bindTrialPicker(document, () => {
  if (Number($("#trials").value) > 1) $("#reset-mode").value = "new-chat";
  renderReadiness();
  saveRunOptions();
});

$("#settings-shortcut").onclick = () => view("settings");
$("#model-form").onsubmit = guard(async (e) => {
  e.preventDefault();
  await saveModels(true);
});
$("#settings-back").onclick = () => view("tests");
$("#test-models").onclick = guard(() => saveModels(false));
const endpointField = bindEndpoint(document, (origin, changedFormat) => {
  if (origin !== S.formKeyOrigin) {
    if ($("#api-key").value) $("#remember-key").checked = false;
    $("#api-key").value = "";
    S.formKeyValue = "";
    S.formKeyOrigin = origin;
    S.keyEdited = false;
  }
  if (changedFormat && origin !== new URL(S.config.endpoint).origin) {
    for (const id of ["setup-model", "judge-model", "simulator-model"])
      $("#" + id).value = "";
    $("#native-json").checked = false;
    $("#temperature").value = "omit";
  }
});
$("#model-form").addEventListener("input", () => {
  $("#model-status").textContent = "";
  S.modelDirty = true;
});
$("#model-form").addEventListener("change", () => {
  $("#model-status").textContent = "";
  S.modelDirty = true;
});
$("#api-key").oninput = () => {
  S.keyEdited = true;
};
$("#show-key").onclick = () => {
  const e = $("#api-key");
  e.type = e.type === "password" ? "text" : "password";
  $("#show-key").textContent = e.type === "password" ? "Show" : "Hide";
};
$("#forget-key").onclick = guard(async () => {
  if (S.busy || S.settingUp || S.savingModel) return;
  await forgetModelKey();
  S.key = "";
  $("#api-key").value = "";
  S.formKeyValue = "";
  S.keyEdited = false;
  $("#remember-key").checked = false;
  toast("I removed the saved key from all tabs.");
});
$("#reconnect").onclick = guard(reconnect);
$("#teach-input").onclick = guard(() => teach("input"));
$("#teach-new").onclick = guard(() => teach("newChat"));
$("#analyze-again").onclick = guard(startSetup);
$("#frame-select").onchange = guard(async () => {
  S.profile.frameId = Number($("#frame-select").value);
  await attach(S.target.id, { preserve: true });
});
$("#save-overrides").onclick = guard(async () => {
  S.profile = {
    mode: "auto",
    frameId: Number($("#frame-select").value),
    input: $("#override-input").value.trim(),
    send: $("#override-send").value.trim(),
    newChat: $("#override-new").value.trim(),
  };
  if (S.target) S.profiles[new URL(S.target.url).origin] = { ...S.profile };
  await persist();
  await reconnect();
});
$("#clear-overrides").onclick = guard(async () => {
  S.profile = { mode: "auto", frameId: 0 };
  if (S.target) delete S.profiles[new URL(S.target.url).origin];
  await persist();
  await reconnect();
});
$("#grant-origin").onclick = guard(async () => {
  await allowOrigin($("#extra-origin").value.trim());
  await attach(S.target.id, { preserve: true });
});
$("#delete-selected").onclick = guard(deleteSelected);
$("#cancel-setup").onclick = () => S.setupController?.abort("pause");
$("#run-select").onchange = renderResults;
$("#export-send-diagnostics").onclick = guard(async () => {
  const r = resultRun();
  if (!r) return;
  const refreshed =
    r.targetTabId === S.ownerTabId
      ? await refreshSendDiagnostics(r, S.ownerTabId)
      : r;
  download(
    "evowl-send-diagnostics-" + r.id.slice(0, 8) + ".json",
    JSON.stringify(sendDiagnosticReport(refreshed), null, 2),
    "application/json",
  );
});
$("#export-html").onclick = () => {
  const r = resultRun();
  if (r)
    download(
      "chatprobe-" + r.id.slice(0, 8) + ".html",
      htmlReport(r,document.documentElement.lang),
      "text/html",
    );
};
$("#export-json").onclick = () => {
  const r = resultRun();
  if (r)
    download(
      "chatprobe-" + r.id.slice(0, 8) + ".json",
      JSON.stringify({ ...r, reliability: reliabilitySeries(r).rows }, null, 2),
      "application/json",
    );
};
$("#export-results-csv").onclick = () => {
  const r = resultRun();
  if (r)
    download(
      "chatprobe-" + r.id.slice(0, 8) + ".csv",
      summaryCSV(r),
      "text/csv",
    );
};
$("#delete-run").onclick = guard(async () => {
  const r = resultRun();
  if (!r || !confirm(translate("Delete this run and its saved evidence?")))
    return;
  await removeRun(r.id);
  if (S.activeRun?.id === r.id) S.activeRun = null;
  await refreshRuns();
  renderRunPicker();
  renderResults();
  renderControls();
});
$("#export-backup").onclick = () =>
  download(
    "chatprobe-backup.json",
    JSON.stringify(
      { version: 2, cases: S.cases, config: S.config, profiles: S.profiles },
      null,
      2,
    ),
    "application/json",
  );
$("#import-backup").onclick = () => $("#backup-file").click();
$("#backup-file").onchange = guard(async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 3_000_000) throw new Error("Backup must be below 3 MB.");
  const b = JSON.parse(await file.text());
  if (
    !Array.isArray(b.cases) ||
    b.cases.some(
      (c) => typeof c.scenario !== "string" || typeof c.expected !== "string",
    )
  )
    throw new Error("This is not a valid Evowl backup.");
  if (S.mode === "demo") throw new Error("Open your chat tab to edit tests.");
  S.cases.push(
    ...b.cases.map((c) => ({
      id: uid(),
      name: String(c.name || "Restored test"),
      scenario: c.scenario,
      expected: c.expected,
      enabled: true,
    })),
  );
  await persist();
  renderCases();
  toast("Cases restored. Existing cases and model credentials were kept.");
});
chrome.runtime.onMessage.addListener((m, sender) => {
  if (S.closed || sender.id !== chrome.runtime.id) return;
  if (m.type === "CP_RUNS_CHANGED") {
    if (!S.busy)
      guard(async () => {
        await refreshRuns();
        renderRunPicker();
        if (S.view === "runs") renderResults();
      })();
    return;
  }
  // Attach messages from other tabs never retarget this document.
  if (m.type === "CP_PICKED")
    guard(async () => {
      if (
        !["input", "newChat", "scope"].includes(m.field) ||
        !S.target ||
        S.busy
      )
        return;
      const expectedChannel = new URL(S.target.url).searchParams.get("channel");
      if (
        m.channel
          ? m.channel !== expectedChannel
          : sender.tab?.id !== S.target.id
      )
        return;
      const pickedFrame = sender.frameId ?? S.profile.frameId ?? 0;
      if (m.field === "input") {
        S.profile.input = m.selector;
        S.profile.frameId = pickedFrame;
        S.profile.send = "";
        S.profile.sendBinding = null;
      } else if (m.field === "newChat") {
        S.profile.newChat =
          pickedFrame === Number(S.profile.frameId || 0) ? m.selector : "";
        S.profile.resetPlan = [
          { selector: m.selector, frameId: pickedFrame, role: "newChat" },
        ];
      } else S.profile[m.field] = m.selector;
      for (const frame of S.frames)
        await frameCommand(S.target.id, frame.frameId, "cancelPick").catch(
          () => {},
        );
      S.profiles[new URL(S.target.url).origin] = { ...S.profile };
      await persist();
      await attach(S.target.id, { preserve: true });
      toast("Control learned and saved. AI setup can complete the rest.");
    })();
});
async function refreshChatContext() {
  if (!S.needsAttach || S.busy || S.settingUp || S.closed) return;
  S.needsAttach = false;
  const epoch = S.attachEpoch,
    tab = await chrome.tabs.get(S.ownerTabId);
  const fresh = await loadWorkspace(S.ownerTabId, tab.url, INITIAL);
  if (epoch !== S.attachEpoch) return;
  S.workspace = fresh;
  S.profiles = fresh.profiles;
  S.config = { ...S.config, resetMode: fresh.config.resetMode };
  runFields();
  await attach(S.ownerTabId);
}
chrome.tabs.onUpdated?.addListener((id, change, tab) => {
  if (id !== S.ownerTabId || !change.url) return;
  if (S.target && new URL(change.url).origin !== new URL(S.target.url).origin) {
    S.attachEpoch++;
    S.controller?.abort("page-changed");
    S.setupController?.abort("page-changed");
    S.connection = null;
    S.frames = [];
    S.profile = { mode: "auto", frameId: 0 };
    S.config.resetMode = "new-chat";
    runFields();
    S.target = {
      id: tab.id,
      url: change.url,
      title: tab.title,
      windowId: tab.windowId,
    };
    $("#setup-review").hidden = true;
    $("#setup-review").replaceChildren();
    setupProgress("");
    notice("");
    renderConnection();
    S.needsAttach = true;
    refreshChatContext().catch(fail);
  }
});
chrome.tabs.onRemoved?.addListener((id) => {
  if (id === S.ownerTabId) {
    S.controller?.abort("tab-closed");
    S.target = null;
    S.connection = null;
    renderConnection();
    notice("This chat tab was closed.", true);
  }
});
window.addEventListener("pagehide", () => {
  S.closed = true;
  clearTimeout(syncTimer);
  S.controller?.abort("panel-close");
  S.setupController?.abort("panel-close");
  owl.end("rest", true);
});
// Small local reactions while the companion is at its nest.
for (const type of ["click", "input"])
  document.addEventListener(
    type,
    (event) => {
      if (event.target.closest?.("#owl-greet")) return;
      if (!S.busy && !S.settingUp)
        owl.react(type === "input" ? "type" : "click");
    },
    { capture: true },
  );
async function init() {
  if (!S.ownerTabId) {
    renderCases();
    renderConnection();
    notice("Open Evowl using its toolbar icon on a chat tab.");
    document.documentElement.dataset.ready = "true";
    return;
  }
  const tab = await chrome.tabs.get(S.ownerTabId);
  S.currentTab = tab;
  S.windowId = tab.windowId;
  S.workspace = await loadWorkspace(S.ownerTabId, tab.url, INITIAL);
  Object.assign(S, {
    cases: S.workspace.cases,
    rubrics: S.workspace.rubrics,
    profiles: S.workspace.profiles,
    config: S.workspace.config,
  });
  if (S.config.resetMode === "empty") S.config.resetMode = "current";
  S.key = S.workspace.keyValue;
  S.modelBase = S.workspace.modelBase;
  $("#remember-key").checked = S.workspace.remembered;
  const finalizedIds = await finalizeOrphanedRuns();
  await refreshRuns();
  modelFields();
  runFields();
  renderCases();
  renderRunPicker();
  try {
    await attach(S.ownerTabId);
  } catch (e) {
    S.connection = null;
    renderConnection();
  }
  if (S.runs.some((r) => finalizedIds.includes(r.id))) {
    view("runs");
    notice("");
  }
  document.documentElement.dataset.ready = "true";
}
init().catch(fail);
