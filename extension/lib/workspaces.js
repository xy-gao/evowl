import { uid } from "./core.js";
export const SHARED_KEY = "evowl:shared:v1";
export const SHARED_LOCK = "evowl:shared-data";
export const MODEL_FIELDS = [
  "endpoint",
  "apiType",
  "simulatorModel",
  "judgeModel",
  "setupModel",
  "setupVision",
  "observeVision",
  "apiTimeout",
  "temperature",
  "nativeJSON",
];
const PRIVATE_FIELDS = new Set([...MODEL_FIELDS, "resetMode", "key", "apiKey"]);
const pick = (o, accept) =>
  Object.fromEntries(Object.entries(o || {}).filter(([k]) => accept(k)));
const commonConfig = (config) => pick(config, (k) => !PRIVATE_FIELDS.has(k));
export const modelConfig = (config) =>
  pick(config, (k) => MODEL_FIELDS.includes(k));
export const fingerprint = (c) => JSON.stringify([c.scenario, c.expected]);
const equal = (a, b) => {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
};
let writes = Promise.resolve();
function sharedLock(fn) {
  if (globalThis.navigator?.locks?.request)
    return navigator.locks.request(SHARED_LOCK, { mode: "exclusive" }, fn);
  const task = writes.then(fn, fn);
  writes = task.catch(() => {});
  return task;
}
export function ownerTabId(search) {
  const raw = new URLSearchParams(search).get("tabId");
  return raw && /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : null;
}
export const panelPath = (tabId) => "index.html?tabId=" + tabId;
export const tabLock = (tabId) => "chatprobe-evaluation:" + tabId;

function conflict(message, code = "SHARED_CONFLICT") {
  return Object.assign(new Error(message), { code });
}
export function mergeFields(base, draft, current, label = "This test") {
  if (!current)
    throw conflict(
      `${label} was deleted in another tab. Close this editor and add a new test if you want to keep your draft.`,
    );
  const next = { ...current };
  for (const k of new Set([
    ...Object.keys(base || {}),
    ...Object.keys(draft || {}),
  ])) {
    if (equal(base?.[k], draft?.[k])) continue;
    if (!equal(current[k], base?.[k]) && !equal(current[k], draft?.[k]))
      throw conflict(
        `${label} changed in another tab. Your edit was not saved. Reopen the editor to review the latest version.`,
      );
    if (draft?.[k] === undefined) delete next[k];
    else next[k] = structuredClone(draft[k]);
  }
  return next;
}

// Import old tab copies once. Identical clones keep one ID; divergent definitions
// survive as separate tests. Originals remain untouched for recovery.
async function migrateShared(origin, identity) {
  const all = await chrome.storage.local.get(null);
  if (all[SHARED_KEY]) return all[SHARED_KEY];
  const ids = [
    ...new Set(
      [
        "suite:" + identity.id,
        all["lastSuite:" + origin] && "suite:" + all["lastSuite:" + origin],
        ...Object.keys(all)
          .filter((k) => k.startsWith("lastSuite:"))
          .sort()
          .map((k) => "suite:" + all[k]),
        ...Object.keys(all)
          .filter((k) => k.startsWith("suite:"))
          .sort(),
        "workspace",
      ].filter(Boolean),
    ),
  ];
  const sources = ids.map((k) => all[k]).filter((x) => Array.isArray(x?.cases));
  const seen = new Map(),
    used = new Set(),
    cases = [],
    rubrics = {},
    legacyCaseMap = Object.create(null);
  for (const sourceKey of ids) {
    const source = all[sourceKey];
    if (!Array.isArray(source?.cases)) continue;
    const mapping = sourceKey.startsWith("suite:")
      ? (legacyCaseMap[sourceKey.slice(6)] ||= Object.create(null))
      : null;
    for (const original of source.cases) {
      if (
        typeof original.scenario !== "string" ||
        typeof original.expected !== "string"
      )
        continue;
      const signature = JSON.stringify([
        original.id,
        original.scenario,
        original.expected,
      ]);
      if (seen.has(signature)) {
        if (mapping && original.id) mapping[original.id] = seen.get(signature);
        continue;
      }
      const c = {
        ...original,
        id: original.id || uid(),
        enabled: original.enabled !== false,
      };
      if (used.has(c.id)) {
        c.id = uid();
        c.name = (c.name || "Test") + " (saved copy)";
      }
      used.add(c.id);
      seen.set(signature, c.id);
      if (mapping && original.id) mapping[original.id] = c.id;
      cases.push(c);
      const rubric = source.rubrics?.[original.id];
      if (rubric?.fingerprint === fingerprint(c))
        rubrics[c.id] = structuredClone(rubric);
    }
  }
  const record = {
    legacyCaseMap,
    version: 1,
    revision: 1,
    cases,
    rubrics,
    config: commonConfig(sources[0]?.config),
    migratedAt: new Date().toISOString(),
  };
  const values = { [SHARED_KEY]: record };
  if (!all.modelSettings)
    values.modelSettings = Object.assign(
      {},
      modelConfig(all.workspace?.config || {}),
      ...sources
        .slice()
        .reverse()
        .map((source) => modelConfig(source.config || {})),
    );
  await chrome.storage.local.set(values);
  return record;
}
function baseline(workspace) {
  return structuredClone({
    cases: workspace.cases,
    rubrics: workspace.rubrics,
    config: commonConfig(workspace.config),
    profiles: workspace.profiles,
    resetMode: workspace.config.resetMode,
  });
}
async function readConnection(defaults = {}) {
  const [local, session] = await Promise.all([
    chrome.storage.local.get([
      "modelSettings",
      "rememberedApiKey",
      "rememberedApiKeyOrigin",
    ]),
    chrome.storage.session.get(["apiKey", "apiKeyOrigin"]),
  ]);
  const config = {
    ...modelConfig(defaults),
    ...modelConfig(local.modelSettings || {}),
  };
  const origin = config.endpoint ? new URL(config.endpoint).origin : "";
  const key =
    (session.apiKeyOrigin === origin ? session.apiKey || "" : "") ||
    (local.rememberedApiKeyOrigin === origin
      ? local.rememberedApiKey || ""
      : "");
  return {
    config,
    key,
    remembered: !!local.rememberedApiKey,
    saved: modelConfig(local.modelSettings || {}),
  };
}
export const loadModelConnection = (defaults) =>
  sharedLock(() => readConnection(defaults));
export async function loadWorkspace(tabId, url, defaults = {}) {
  return sharedLock(async () => {
    const origin = new URL(url).origin,
      sessionKey = "panel:" + tabId;
    const session = await chrome.storage.session.get(sessionKey);
    let identity = session[sessionKey];
    if (!identity) {
      identity = { id: uid(), origin };
      await chrome.storage.session.set({ [sessionKey]: identity });
    }
    const contextKey = "chatContext:" + identity.id;
    const local = await chrome.storage.local.get([
      SHARED_KEY,
      contextKey,
      "suite:" + identity.id,
      "lastSuite:" + origin,
      "workspace",
    ]);
    const shared = local[SHARED_KEY] || (await migrateShared(origin, identity));
    let context = local[contextKey];
    if (!context) {
      const ownLegacy = local["suite:" + identity.id];
      let legacy = ownLegacy;
      if (!legacy && local["lastSuite:" + origin]) {
        const key = "suite:" + local["lastSuite:" + origin];
        legacy = (await chrome.storage.local.get(key))[key];
      }
      legacy ||= local.workspace;
      // Existing bindings are a starting point that attach still validates on
      // this page. A new tab never inherits permission to reuse a conversation.
      context = {
        profiles:
          ownLegacy?.profiles ||
          (legacy?.profiles?.[origin]
            ? { [origin]: legacy.profiles[origin] }
            : {}),
        resetModes: {
          [origin]:
            ownLegacy?.config?.resetMode || defaults.resetMode || "new-chat",
        },
      };
      await chrome.storage.local.set({ [contextKey]: context });
    }
    const connection = await readConnection(defaults);
    const workspace = {
      id: identity.id,
      key: SHARED_KEY,
      contextKey,
      tabId,
      origin,
      revision: shared.revision,
      legacyCaseMap: structuredClone(shared.legacyCaseMap || {}),
      cases: structuredClone(shared.cases || []),
      rubrics: structuredClone(shared.rubrics || {}),
      profiles: structuredClone(context.profiles || {}),
      config: {
        ...defaults,
        ...shared.config,
        ...connection.config,
        resetMode:
          context.resetModes?.[origin] ||
          (identity.origin === origin ? context.resetMode : null) ||
          defaults.resetMode ||
          "new-chat",
      },
      keyValue: connection.key,
      remembered: connection.remembered,
      modelBase: connection.saved,
    };
    workspace.base = baseline(workspace);
    return workspace;
  });
}
export async function saveWorkspace(workspace, data) {
  // Capture intent before awaiting another window's write. Unchanged stale fields
  // are never written back, so stale panels cannot resurrect deleted tests.
  const draft = baseline(data),
    base = structuredClone(workspace.base);
  return sharedLock(async () => {
    const stored = await chrome.storage.local.get([
      SHARED_KEY,
      workspace.contextKey,
    ]);
    const shared = stored[SHARED_KEY] || {
      cases: [],
      rubrics: {},
      config: {},
      revision: 0,
    };
    const cases = structuredClone(shared.cases),
      baseMap = new Map(base.cases.map((c) => [c.id, c])),
      draftMap = new Map(draft.cases.map((c) => [c.id, c]));
    for (const old of base.cases)
      if (!draftMap.has(old.id)) {
        const index = cases.findIndex((c) => c.id === old.id);
        if (index < 0) continue;
        if (!equal(cases[index], old))
          throw conflict(
            `“${old.name || "This test"}” changed in another tab. Review it before deleting it.`,
          );
        cases.splice(index, 1);
      }
    for (let i = 0; i < draft.cases.length; i++) {
      const c = draft.cases[i],
        old = baseMap.get(c.id),
        index = cases.findIndex((x) => x.id === c.id);
      if (!old) {
        if (index < 0)
          cases.splice(Math.min(i, cases.length), 0, structuredClone(c));
        else if (!equal(cases[index], c))
          throw conflict(
            "A test with this ID already exists. Reopen the editor before saving.",
          );
      } else if (!equal(old, c))
        cases[index] = mergeFields(
          old,
          c,
          index < 0 ? null : cases[index],
          `“${c.name || "This test"}”`,
        );
    }
    const rubrics = { ...shared.rubrics };
    for (const [id, value] of Object.entries(draft.rubrics))
      if (!equal(base.rubrics[id], value)) rubrics[id] = structuredClone(value);
    for (const id of Object.keys(rubrics)) {
      const c = cases.find((c) => c.id === id);
      if (!c || rubrics[id]?.fingerprint !== fingerprint(c)) delete rubrics[id];
    }
    const config = mergeFields(
      base.config,
      draft.config,
      { ...base.config, ...(shared.config || {}) },
      "Run settings",
    );
    const next = { ...shared, cases, rubrics, config };
    const values = {};
    if (!equal({ ...next, revision: 0 }, { ...shared, revision: 0 })) {
      next.revision = (shared.revision || 0) + 1;
      values[SHARED_KEY] = next;
    }
    const context = stored[workspace.contextKey] || {};
    const profiles = { ...context.profiles };
    for (const origin of new Set([
      ...Object.keys(base.profiles || {}),
      ...Object.keys(draft.profiles || {}),
    ])) {
      if (equal(base.profiles[origin], draft.profiles[origin])) continue;
      if (draft.profiles[origin])
        profiles[origin] = structuredClone(draft.profiles[origin]);
      else delete profiles[origin];
    }
    const nextContext = {
      ...context,
      profiles,
      resetModes: {
        ...context.resetModes,
        [workspace.origin]: !equal(base.resetMode, draft.resetMode)
          ? draft.resetMode
          : context.resetModes?.[workspace.origin] || draft.resetMode,
      },
    };
    if (!equal(context, nextContext))
      values[workspace.contextKey] = nextContext;
    if (Object.keys(values).length) await chrome.storage.local.set(values);
    const result = {
      ...workspace,
      cases,
      rubrics,
      profiles,
      config: {
        ...data.config,
        ...config,
        resetMode: nextContext.resetModes[workspace.origin],
      },
      revision: next.revision,
    };
    result.base = baseline(result);
    Object.assign(workspace, structuredClone(result));
    return result;
  });
}
// Check before sending a test, then again before committing. Never hold the
// shared storage lock while waiting for a provider.
async function checkSavedModel(expected) {
  if (!expected) return;
  const local = await chrome.storage.local.get("modelSettings");
  if (!equal(modelConfig(local.modelSettings || {}), expected))
    throw conflict(
      "Model settings changed in another tab. Your edits are still here; review them, then Save again to use them.",
      "SHARED_MODEL_CHANGED",
    );
}
export const checkModelSettings = (expected) => sharedLock(()=>checkSavedModel(expected));
export async function saveModelSettings(config, options = {}) {
  return sharedLock(async () => {
    await checkSavedModel(options.expected);
    if (Object.hasOwn(options, "key")) {
      const origin = new URL(config.endpoint).origin;
      await chrome.storage.session.set({
        apiKey: options.key,
        apiKeyOrigin: origin,
      });
      if (options.remember)
        await chrome.storage.local.set({
          rememberedApiKey: options.key,
          rememberedApiKeyOrigin: origin,
        });
      else
        await chrome.storage.local.remove([
          "rememberedApiKey",
          "rememberedApiKeyOrigin",
        ]);
    }
    await chrome.storage.local.set({ modelSettings: modelConfig(config) });
    return readConnection(config);
  });
}
export async function forgetModelKey() {
  return sharedLock(async () => {
    await chrome.storage.local.remove([
      "rememberedApiKey",
      "rememberedApiKeyOrigin",
    ]);
    await chrome.storage.session.remove(["apiKey", "apiKeyOrigin"]);
  });
}
// Historical tab IDs are provenance, not partitions of the shared results list.
export const workspaceRuns = (runs) => runs;

export const savedCaseId = (workspace, run, caseId) =>
  run.dataScope === "shared"
    ? caseId
    : workspace?.legacyCaseMap?.[run.workspaceId]?.[caseId] || caseId;
