import { panelPath } from "./lib/workspaces.js";
// Panel documents have explicit page targets. Tests, models and results use
// shared app storage; switching tabs never redirects an in-flight action.
const supported = (tab) =>
  /^https?:/.test(tab.url || "") ||
  tab.url?.startsWith(chrome.runtime.getURL("demo/index.html"));
export async function configureTab(tab) {
  if (!tab?.id) return;
  await chrome.sidePanel.setOptions({
    tabId: tab.id,
    path: panelPath(tab.id),
    enabled: !!supported(tab),
  });
}
async function initialize() {
  await chrome.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  await chrome.storage.session.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  await chrome.sidePanel.setOptions({ path: "index.html", enabled: false });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.map(configureTab));
}
chrome.runtime.onInstalled.addListener(() => initialize().catch(() => {}));
chrome.runtime.onStartup?.addListener(() => initialize().catch(() => {}));
chrome.tabs.onCreated?.addListener((tab) => configureTab(tab).catch(() => {}));
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url || change.status === "complete")
    configureTab(tab).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove("panel:" + tabId).catch(() => {});
});
chrome.action.onClicked.addListener((tab) => {
  if (!tab?.id) return;
  // Options are registered on tab creation/update and service-worker startup.
  // The native open call stays directly in the user's gesture.
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
});
initialize().catch(() => {});
