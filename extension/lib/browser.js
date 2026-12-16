import { frameCommand } from "./transport.js";
export { frameCommand } from "./transport.js";
import { readPage, validateLease } from "./page-state.js";
import { EvalError, validateAction } from "./core.js";
export const delay = (ms, signal) =>
  new Promise((resolve, reject) => {
    const fail = () =>
      new EvalError(
        signal?.reason === "stop" ? "STOPPED" : "PAUSED",
        signal?.reason === "stop" ? "Stopped by user." : "Evaluation paused.",
      );
    if (signal?.aborted) return reject(fail());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(fail());
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
async function performReset(tabId, profile, signal) {
  const plan = profile.resetPlan || [];
  if (!plan.length)
    return frameCommand(tabId, profile.frameId || 0, "reset", { profile });
  const final = plan.at(-1);
  // If the menu is already open, do not toggle its opener closed.
  let status = await frameCommand(tabId, final.frameId, "savedStatus", {
    binding: final,
  });
  if (!status.available) {
    for (const binding of plan.slice(0, -1)) {
      status = await frameCommand(tabId, final.frameId, "savedStatus", {
        binding: final,
      });
      if (status.available) break;
      if (signal?.aborted) throw signal.reason;
      const opener = await frameCommand(tabId, binding.frameId, "savedStatus", {
        binding,
      });
      if (!opener.available)
        throw new EvalError("RESET_CONTROL", "The chat menu moved.");
      if (signal?.aborted) throw signal.reason;
      await frameCommand(tabId, binding.frameId, "clickSaved", { binding });
      await delay(250, signal);
    }
  }
  for (const wait of [0, 200, 400, 750]) {
    if (wait) await delay(wait, signal);
    status = await frameCommand(tabId, final.frameId, "savedStatus", {
      binding: final,
    });
    if (status.available) break;
  }
  if (
    !status.available ||
    (final.label && status.label && final.label !== status.label)
  )
    throw new EvalError("RESET_CONTROL", "New chat moved.");
  if (signal?.aborted) throw signal.reason;
  await frameCommand(tabId, final.frameId, "clickSaved", { binding: final });
  return { reset: true };
}
export async function connectTarget(tabId, profile = { mode: "auto" }, signal) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab)
    throw new EvalError(
      "PAGE",
      "Your connected chat tab was closed. Open the chat and reconnect.",
    );
  const ownDemo = tab.url?.startsWith(chrome.runtime.getURL("demo/index.html"));
  const channel = ownDemo ? new URL(tab.url).searchParams.get("channel") : null;
  if (!ownDemo) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [Number(profile.frameId) || 0] },
        files: ["driver.js"],
      });
    } catch {
      throw new EvalError(
        "PAGE_PERMISSION",
        "Allow access to this chat page, or open Evowl using its toolbar icon on the chat tab.",
      );
    }
  }
  const command = async (op, extra = {}) => {
    if (op === "act") {
      validateAction(extra.action);
      if (extra.action.type !== "send_message")
        throw new EvalError(
          "SIMULATOR_FORMAT",
          "Only text messages can reach the page driver.",
        );
    }
    const defaultFrame = Number(profile.frameId) || 0;
    if (
      op === "commitMessage" &&
      profile.sendBinding &&
      profile.sendBinding.frameId !== defaultFrame
    ) {
      const verified = await frameCommand(
        tabId,
        defaultFrame,
        "verifyPrepared",
        { actionId: extra.actionId },
      );
      if (verified.status !== "prepared") return verified;
      if (signal?.aborted) throw signal.reason;
      await frameCommand(tabId, profile.sendBinding.frameId, "clickSaved", {
        binding: profile.sendBinding,
      });
      return frameCommand(tabId, defaultFrame, "ackMessage", {
        actionId: extra.actionId,
      });
    }
    if (
      op === "receipt" &&
      extra.actionFrame !== undefined &&
      extra.actionFrame !== defaultFrame
    )
      return frameCommand(tabId, extra.actionFrame, "receipt", {
        actionId: extra.actionId,
      });
    if (op === "act" && extra.lease) {
      const checked = await validateLease(tabId, extra.lease);
      if (!checked.valid) return { status: "stale", reason: checked.reason };
    }
    if (op === "act" && extra.lease)
      extra = {
        ...extra,
        guard: extra.lease.frames.find((f) => f.frameId === defaultFrame),
      };
    if (op === "reset" && profile.resetPlan?.length)
      return performReset(tabId, profile, signal);
    if (
      op === "act" &&
      extra.action?.type === "send_message" &&
      profile.sendBinding &&
      profile.sendBinding.frameId !== Number(profile.frameId || 0)
    ) {
      const sent = await frameCommand(
        tabId,
        profile.frameId || 0,
        "prepareMessage",
        {
          profile,
          action: extra.action,
          actionId: extra.actionId,
          guard: extra.guard,
          semantic: extra.semantic,
        },
      );
      if (sent.status === "done" || sent.status === "stale") return sent;
      if (!sent.new)
        throw new EvalError(
          "ACTION_UNCERTAIN",
          "This message may already have been submitted. It will not be replayed.",
        );
      await frameCommand(tabId, profile.sendBinding.frameId, "clickSaved", {
        binding: profile.sendBinding,
      });
      return frameCommand(tabId, profile.frameId || 0, "ackMessage", {
        actionId: extra.actionId,
      });
    }
    let response;
    try {
      const message = {
        type: "CP_DRIVER_V3",
        op,
        profile,
        ...extra,
        ...(channel ? { channel } : {}),
      };
      response = channel
        ? await chrome.runtime.sendMessage(message)
        : await chrome.tabs.sendMessage(tabId, message, {
            frameId: Number(profile.frameId) || 0,
          });
    } catch {
      throw new EvalError(
        "PAGE_CONNECTION",
        "The page reloaded or the connection was lost. Reconnect before continuing.",
      );
    }
    if (!response?.ok)
      throw new EvalError(
        response?.code || "PAGE_DRIVER",
        response?.error || "The chat page did not respond.",
      );
    return response.data;
  };
  const browser = {
    tabId,
    channel,
    command,
    tab,
    observe: (expand = []) => readPage(tabId, profile, { command }, expand),
    checkLease: (lease) => validateLease(tabId, lease),
  };
  return browser;
}
export async function scanFrames(tabId, forSetup = false) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url?.startsWith(chrome.runtime.getURL("demo/index.html"))) {
    const b = await connectTarget(tabId);
    return [
      { frameId: 0, ...(await b.command(forSetup ? "setupPage" : "probe")) },
    ];
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["driver.js"],
    });
    const entries = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: forSetup
        ? () => globalThis.__chatprobeDriverV3?.command({ op: "setupPage" })
        : () => globalThis.__chatprobeDriverV3?.command({ op: "probe" }),
    });
    return entries
      .filter((e) => e.result)
      .map((e) => ({ frameId: e.frameId, ...e.result }));
  } catch {
    const b = await connectTarget(tabId);
    return [
      { frameId: 0, ...(await b.command(forSetup ? "setupPage" : "probe")) },
    ];
  }
}
