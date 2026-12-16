import test from "node:test";
import assert from "node:assert/strict";
import {
  loadWorkspace,
  saveWorkspace,
  saveModelSettings,
  loadModelConnection,
  forgetModelKey,
  mergeFields,
  fingerprint,
  SHARED_KEY,
  ownerTabId,
  panelPath,
  tabLock,
  workspaceRuns,
  savedCaseId,
} from "../extension/lib/workspaces.js";
function storage() {
  const data = { local: {}, session: {} };
  globalThis.chrome = {
    storage: Object.fromEntries(
      ["local", "session"].map((kind) => [
        kind,
        {
          get: async (keys) =>
            Object.fromEntries(
              (keys == null
                ? Object.keys(data[kind])
                : Array.isArray(keys)
                  ? keys
                  : [keys]
              ).map((k) => [k, structuredClone(data[kind][k])]),
            ),
          set: async (values) =>
            Object.assign(data[kind], structuredClone(values)),
          remove: async (keys) => {
            for (const k of Array.isArray(keys) ? keys : [keys])
              delete data[kind][k];
          },
          setAccessLevel: async () => {},
        },
      ]),
    ),
  };
  return data;
}
const defaults = {
  endpoint: "https://model.test/chat",
  simulatorModel: "base",
  trials: 1,
  k: 1,
  resetMode: "new-chat",
};
const example = (id = "A") => ({
  id,
  name: id,
  scenario: "Ask " + id,
  expected: id + "^",
  enabled: true,
});
test("page targets and execution locks stay tied to their own tabs", () => {
  assert.equal(ownerTabId("?tabId=7"), 7);
  for (const value of ["", "?tabId=0", "?tabId=abc", "?tabId=-2", "?tabId=1.5"])
    assert.equal(ownerTabId(value), null);
  assert.equal(panelPath(7), "index.html?tabId=7");
  assert.notEqual(tabLock(7), tabLock(8));
});
test("all sites share tests, selections, model settings and run defaults while keeping chat controls and current-chat choice separate", async () => {
  const data = storage(),
    a = await loadWorkspace(1, "https://one.test/", defaults);
  a.cases.push(example());
  a.profiles = { "https://one.test": { input: "#first" } };
  await saveWorkspace(a, a);
  const b = await loadWorkspace(2, "https://two.test/", defaults);
  assert.notEqual(a.id, b.id);
  assert.equal(a.key, b.key);
  assert.equal(b.cases.length, 1);
  assert.deepEqual(b.profiles, {});
  b.cases[0].scenario = "Ask B";
  b.cases[0].enabled = false;
  b.config.trials = 3;
  b.config.resetMode = "current";
  b.profiles = { "https://two.test": { input: "#second" } };
  await saveWorkspace(b, b);
  const aa = await loadWorkspace(1, "https://one.test/", defaults),
    bb = await loadWorkspace(2, "https://two.test/", defaults);
  assert.equal(aa.cases[0].scenario, "Ask B");
  assert.equal(aa.cases[0].enabled, false);
  assert.equal(aa.config.trials, 3);
  assert.equal(bb.config.trials, 3);
  assert.equal(aa.config.resetMode, "new-chat");
  assert.equal(bb.config.resetMode, "current");
  assert.equal(aa.profiles["https://one.test"].input, "#first");
  assert.equal(aa.profiles["https://two.test"], undefined);
  await saveModelSettings(
    { ...bb.config, simulatorModel: "shared-model" },
    { key: "shared-key", remember: false },
  );
  await saveWorkspace(a, a); // A stale page/control save must not overwrite B's work.
  const fresh = await loadWorkspace(1, "https://one.test/", defaults);
  assert.equal(fresh.config.simulatorModel, "shared-model");
  assert.equal(fresh.keyValue, "shared-key");
  assert.equal(fresh.cases[0].scenario, "Ask B");
  assert.equal(data.local[SHARED_KEY].config.simulatorModel, undefined);
  assert.ok(!JSON.stringify(data.local[SHARED_KEY]).includes("shared-key"));
  assert.equal(data.local.rememberedApiKey, undefined);
});
test("upgrade imports all old copies once, deduplicates clones, keeps divergent tests and never reimports a deleted test", async () => {
  const data = storage();
  data.session["panel:1"] = { id: "oldA", origin: "https://one.test" };
  data.local["suite:oldA"] = {
    cases: [example()],
    rubrics: {
      A: { fingerprint: fingerprint(example()), criteria: ["check"] },
    },
    config: { simulatorModel: "legacy", trials: 2 },
    profiles: { "https://one.test": { input: "#old" } },
  };
  data.local["suite:oldB"] = {
    cases: [
      example(),
      { ...example(), scenario: "Different saved variant" },
      example("B"),
    ],
    config: { trials: 4 },
  };
  const original = structuredClone(data.local["suite:oldA"]);
  const a = await loadWorkspace(1, "https://one.test/", defaults);
  assert.equal(a.cases.length, 3);
  assert.equal(new Set(a.cases.map((c) => c.id)).size, 3);
  assert.equal(a.config.trials, 2);
  assert.equal(a.config.simulatorModel, "legacy");
  assert.equal(a.profiles["https://one.test"].input, "#old");
  assert.ok(a.rubrics.A);
  const variant = a.cases.find((c) => c.scenario === "Different saved variant");
  assert.equal(savedCaseId(a, { workspaceId: "oldB" }, "A"), variant.id);
  assert.equal(
    savedCaseId(a, { workspaceId: "oldB", dataScope: "shared" }, "A"),
    "A",
  );
  a.cases = [];
  a.rubrics = {};
  await saveWorkspace(a, a);
  const b = await loadWorkspace(3, "https://three.test/", defaults);
  assert.equal(b.cases.length, 0);
  assert.deepEqual(data.local["suite:oldA"], original);
});
test("a fresh session reuses a site's legacy bindings without carrying over current-conversation mode", async () => {
  const data = storage();
  data.local["lastSuite:https://one.test"] = "old";
  data.local["suite:old"] = {
    cases: [example()],
    config: { resetMode: "current" },
    profiles: { "https://one.test": { input: "#remembered" } },
  };
  const a = await loadWorkspace(1, "https://one.test/", defaults);
  assert.equal(a.profiles["https://one.test"].input, "#remembered");
  assert.equal(a.config.resetMode, "new-chat");
  a.profiles = {};
  await saveWorkspace(a, a);
  assert.deepEqual(
    (await loadWorkspace(1, "https://one.test/", defaults)).profiles,
    {},
  );
  a.config.resetMode = "current";
  await saveWorkspace(a, a);
  assert.equal(
    (await loadWorkspace(1, "https://other.test/", defaults)).config.resetMode,
    "new-chat",
  );
});

test("serialized changes preserve concurrent additions, edits to other tests and separate run options", async () => {
  storage();
  const seed = await loadWorkspace(1, "https://one.test/", defaults);
  seed.cases = [example("A"), example("B")];
  await saveWorkspace(seed, seed);
  const a = await loadWorkspace(1, "https://one.test/", defaults),
    b = await loadWorkspace(2, "https://two.test/", defaults);
  a.cases[0].name = "Changed A";
  a.config.trials = 2;
  a.cases.push(example("C"));
  b.cases[1].expected = "Changed B";
  b.config.k = 2;
  b.cases.push(example("D"));
  await Promise.all([saveWorkspace(a, a), saveWorkspace(b, b)]);
  const fresh = await loadWorkspace(3, "https://three.test/", defaults);
  assert.equal(fresh.cases.length, 4);
  assert.equal(fresh.cases.find((c) => c.id === "A").name, "Changed A");
  assert.equal(fresh.cases.find((c) => c.id === "B").expected, "Changed B");
  assert.equal(fresh.config.trials, 2);
  assert.equal(fresh.config.k, 2);
});
test("stale writes cannot resurrect deleted tests or silently overwrite a competing edit", async () => {
  storage();
  const seed = await loadWorkspace(1, "https://one.test/", defaults);
  seed.cases = [example()];
  await saveWorkspace(seed, seed);
  const a = await loadWorkspace(1, "https://one.test/", defaults),
    b = await loadWorkspace(2, "https://two.test/", defaults);
  const editor = await loadWorkspace(8, "https://editor.test/", defaults);
  a.cases = [];
  await saveWorkspace(a, a);
  b.config.trials = 2;
  await saveWorkspace(b, b);
  assert.equal(
    (await loadWorkspace(3, "https://three.test/", defaults)).cases.length,
    0,
  );
  assert.equal(b.cases.length, 0);
  editor.cases[0].expected = "Resurrection";
  await assert.rejects(saveWorkspace(editor, editor), {
    code: "SHARED_CONFLICT",
  });
  const c = await loadWorkspace(4, "https://four.test/", defaults);
  c.cases = [example("new")];
  await saveWorkspace(c, c);
  const d = await loadWorkspace(5, "https://five.test/", defaults),
    e = await loadWorkspace(6, "https://six.test/", defaults);
  d.cases[0].expected = "Version D";
  e.cases[0].expected = "Version E";
  await saveWorkspace(d, d);
  await assert.rejects(saveWorkspace(e, e), { code: "SHARED_CONFLICT" });
  assert.equal(
    (await loadWorkspace(7, "https://seven.test/", defaults)).cases[0].expected,
    "Version D",
  );
  assert.equal(
    mergeFields(
      example(),
      { ...example(), name: "My draft" },
      { ...example(), enabled: false },
    ).enabled,
    false,
  );
});
test("checks from an in-flight older test cannot replace checks for an edited or deleted test", async () => {
  storage();
  const a = await loadWorkspace(1, "https://one.test/", defaults);
  a.cases = [example()];
  await saveWorkspace(a, a);
  const b = await loadWorkspace(2, "https://two.test/", defaults);
  b.cases[0].expected = "New expectation";
  await saveWorkspace(b, b);
  a.rubrics.A = { fingerprint: fingerprint(a.cases[0]), criteria: ["OLD"] };
  await saveWorkspace(a, a);
  const fresh = await loadWorkspace(3, "https://three.test/", defaults);
  assert.equal(fresh.cases[0].expected, "New expectation");
  assert.equal(fresh.rubrics.A, undefined);
});
test("provider settings and bound credentials change together; stale model forms cannot replace them", async () => {
  const data = storage(),
    a = await loadWorkspace(1, "https://one.test/", defaults),
    b = await loadWorkspace(2, "https://two.test/", defaults);
  await saveModelSettings(
    { ...defaults, simulatorModel: "global" },
    { expected: a.modelBase, key: "KEY_ONE", remember: true },
  );
  let c = await loadModelConnection(defaults);
  assert.equal(c.key, "KEY_ONE");
  assert.equal(c.remembered, true);
  await assert.rejects(
    saveModelSettings(
      { ...defaults, simulatorModel: "stale" },
      { expected: b.modelBase, key: "STALE", remember: true },
    ),
    { code: "SHARED_MODEL_CHANGED" },
  );
  assert.equal((await loadModelConnection(defaults)).key, "KEY_ONE");
  await saveModelSettings(
    {
      ...defaults,
      endpoint: "https://new-provider.test/chat",
      simulatorModel: "new",
    },
    { expected: c.saved, key: "KEY_TWO", remember: false },
  );
  c = await loadModelConnection(defaults);
  assert.equal(c.key, "KEY_TWO");
  assert.equal(c.remembered, false);
  assert.equal(data.local.rememberedApiKey, undefined);
  data.session.apiKeyOrigin = "https://wrong.test";
  assert.equal((await loadModelConnection(defaults)).key, "");
  await forgetModelKey();
  assert.equal(
    (await loadWorkspace(1, "https://one.test/", defaults)).keyValue,
    "",
  );
  assert.equal(data.session.apiKey, undefined);
});
test("a reused tab receives a fresh runtime identity while the app keeps tests and historical results", async () => {
  const data = storage(),
    a = await loadWorkspace(3, "https://chat.test/", defaults);
  a.cases = [example()];
  await saveWorkspace(a, a);
  delete data.session["panel:3"];
  const reopened = await loadWorkspace(3, "https://chat.test/", defaults);
  assert.notEqual(a.id, reopened.id);
  assert.equal(reopened.cases.length, 1);
  const runs = [
    { workspaceId: a.id, status: "completed", targetTabId: 3 },
    { workspaceId: reopened.id, status: "completed" },
  ];
  assert.equal(workspaceRuns(runs, reopened.id).length, 2);
});
test("background keeps page execution targets distinct while shared app data has no global chat target", async () => {
  const data = storage(),
    calls = [],
    events = {},
    event = (name) => ({ addListener: (f) => (events[name] = f) });
  Object.assign(globalThis.chrome, {
    runtime: {
      getURL: (p) => "chrome-extension://fixture/" + p,
      onInstalled: event("installed"),
      onStartup: event("startup"),
    },
    tabs: {
      query: async () => [
        { id: 1, url: "https://one.test" },
        { id: 2, url: "https://two.test" },
      ],
      onCreated: event("created"),
      onUpdated: event("updated"),
      onRemoved: event("removed"),
    },
    action: { onClicked: event("click") },
    sidePanel: {
      setOptions: async (x) => calls.push(["options", x]),
      setPanelBehavior: async () => {},
      open: async (x) => calls.push(["open", x]),
    },
  });
  await import("../extension/background.js");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    calls.some(
      ([kind, x]) =>
        kind === "options" && x.tabId === 1 && x.path === "index.html?tabId=1",
    ),
  );
  assert.ok(
    calls.some(
      ([kind, x]) =>
        kind === "options" && x.tabId === 2 && x.path === "index.html?tabId=2",
    ),
  );
  events.click({ id: 2, windowId: 9, url: "https://two.test" });
  assert.deepEqual(calls.at(-1), ["open", { tabId: 2 }]);
  assert.equal(data.session.target, undefined);
  data.session["panel:2"] = { id: "old" };
  events.removed(2);
  assert.equal(data.session["panel:2"], undefined);
});
