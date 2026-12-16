import { EvalError } from "./core.js";
export async function frameCommand(
  tabId,
  frameId,
  op,
  extra = {},
  channel = null,
) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new EvalError("PAGE", "The chat tab was closed.");
  const demo = tab.url?.startsWith(chrome.runtime.getURL("demo/index.html"));
  channel = demo ? new URL(tab.url).searchParams.get("channel") : null;
  if (!demo) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [Number(frameId) || 0] },
        files: ["driver.js"],
      });
    } catch {
      throw new EvalError(
        "PAGE_PERMISSION",
        "This chat frame is not accessible. Allow its origin and reconnect.",
      );
    }
  }
  const message = {
    type: "CP_DRIVER_V3",
    op,
    ...extra,
    ...(channel ? { channel } : {}),
  };
  let response;
  try {
    response = channel
      ? await chrome.runtime.sendMessage(message)
      : await chrome.tabs.sendMessage(tabId, message, {
          frameId: Number(frameId) || 0,
        });
  } catch {
    throw new EvalError(
      "PAGE_CONNECTION",
      "The page connection was lost. Reconnect and run AI setup.",
    );
  }
  if (!response?.ok)
    throw new EvalError(
      response?.code || "PAGE_DRIVER",
      response?.error || "The page did not respond.",
    );
  return response.data;
}
