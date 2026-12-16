// A successful transport check is reusable; conversation content is never cached.
const VERSION = 1;
const control = (b) =>
  b && [b.frameId || 0, b.selector || "", b.label || "", b.role || ""];
export function warmupKey(url, profile = {}, config = {}) {
  const u = new URL(url);
  // Conversation IDs change on New chat. Keep application/workspace routes distinct.
  const route =
    u.pathname
      .replace(/\/(?:c|chat|conversation|s)\/[^/]+\/?$/i, "")
      .replace(/\/$/, "") || "/";
  return (
    "warmup:v" +
    VERSION +
    ":" +
    JSON.stringify([
      u.origin,
      route,
      profile.frameId || 0,
      profile.input || "",
      profile.send || "",
      profile.newChat || "",
      profile.submitMode || "",
      control(profile.sendBinding),
      (profile.resetPlan || []).map(control),
      profile.scope || "",
      config.endpoint || "",
      // Preserve verified connections from builds with Chat Completions only.
      ...(config.apiType && config.apiType !== "chat" ? [config.apiType] : []),
      config.simulatorModel || "",
      config.judgeModel || "",
      config.setupModel || "",
      !!config.setupVision,
      !!config.observeVision,
    ])
  );
}
export async function rememberedWarmup(key) {
  try {
    const item = (await chrome.storage.local.get(key))[key];
    return item?.version === VERSION &&
      item.confidence === "high" &&
      item.sentMessage &&
      item.readReply &&
      item.cleaned
      ? item
      : null;
  } catch {
    return null;
  }
}
export async function rememberWarmup(key, record) {
  if (
    !key ||
    record.status !== "ready" ||
    record.method !== "text_exchange" ||
    record.confidence !== "high" ||
    !record.capabilities.sentMessage ||
    !record.capabilities.readReply
  )
    return;
  try {
    await chrome.storage.local.set({
      [key]: {
        version: VERSION,
        confidence: "high",
        sentMessage: true,
        readReply: true,
        cleaned: true,
        verifiedAt: record.finishedAt,
      },
    });
  } catch {} // Storage failure simply means checking again next time.
}
export async function forgetWarmup(key) {
  if (!key) return;
  try {
    await chrome.storage.local.remove(key);
  } catch {}
}
export function invalidatesWarmup(code) {
  return /^(PAGE(?:_|$)|BROWSER_|OBSERVATION_|ACTION_UNCERTAIN|DRAFT_CHANGED|SEND_CONTROL|PRETEST|RESET|SETUP)/.test(
    code || "",
  );
}
