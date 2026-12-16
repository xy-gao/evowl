import { frameCommand } from "./transport.js";
import { EvalError, validateAction } from "./core.js";
const qualify = (frameId, ref) => `f${frameId}:${ref}`;
export function qualifyFrame(raw, frameId) {
  const ref = (x) => qualify(frameId, x);
  const node = (n) => ({
    ...n,
    ref: ref(n.ref),
    parents: (n.parents || []).map(ref),
    ...(n.ancestors
      ? { ancestors: n.ancestors.map((a) => ({ ...a, ref: ref(a.ref) })) }
      : {}),
  });
  return {
    ...raw,
    frameId,
    nodes: raw.nodes.map(node),
    regions: raw.regions.map(node),
    controls: raw.controls.map(node),
    actions: raw.actions.map((a) => ({
      ...a,
      ref: ref(a.ref),
      documentId: raw.documentId,
      frameId,
    })),
  };
}
export const entries = (page) =>
  page.frames.flatMap((f) =>
    [...f.nodes, ...f.regions, ...f.controls].map((n) => ({
      ...n,
      frameId: f.frameId,
      documentId: f.documentId,
    })),
  );
export function pageChanges(before, after) {
  const a = new Map(
    entries(before)
      .filter((n) => n.kind !== "scope")
      .map((n) => [n.ref, n]),
  );
  const b = new Map(
    entries(after)
      .filter((n) => n.kind !== "scope")
      .map((n) => [n.ref, n]),
  );
  return [...b.values()]
    .filter((n) => !a.has(n.ref) || a.get(n.ref).stamp !== n.stamp)
    .map((n) => ({
      ref: n.ref,
      kind: a.has(n.ref) ? "updated" : "added",
      text: n.text || n.label,
      attrs: n.attrs,
      landmark: n.landmark,
      ancestors: n.ancestors,
      elementKind: n.kind,
    }))
    .concat(
      [...a.values()]
        .filter((n) => !b.has(n.ref))
        .map((n) => ({ ref: n.ref, kind: "removed", text: n.text || n.label })),
    )
    .slice(-100);
}
export function observationLease(page, refs) {
  const map = new Map(entries(page).map((n) => [n.ref, n])),
    frames = new Map();
  for (const ref of refs) {
    const n = map.get(ref);
    if (!n)
      throw new EvalError(
        "PERCEPTION_FORMAT",
        "The observer selected unavailable page evidence.",
      );
    if (!frames.has(n.frameId))
      frames.set(n.frameId, {
        frameId: n.frameId,
        documentId: n.documentId,
        refs: [],
      });
    frames
      .get(n.frameId)
      .refs.push({ ref: ref.replace(/^f\d+:/, ""), stamp: n.stamp });
  }
  return { frames: [...frames.values()] };
}
export async function readPage(tabId, profile, browser, expand = []) {
  const tab = await chrome.tabs.get(tabId);
  const ownDemo = tab.url?.startsWith(chrome.runtime.getURL("demo/index.html"));
  let frames = [],
    partial = false;
  if (ownDemo)
    frames = [
      qualifyFrame(
        await browser.command("observe", {
          expand: expand.map((x) => x.replace(/^f0:/, "")),
        }),
        0,
      ),
    ];
  else {
    try {
      // Avoid injecting the driver and its owl atlas on every stream sample.
      // New documents (including embedded frames) still get a fresh driver.
      const sample = () =>
        chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: () =>
            globalThis.__chatprobeDriverV3?.version === "0.21.3"
              ? globalThis.__chatprobeDriverV3.command({ op: "observe" })
              : null,
        });
      let results = await sample();
      if (!results.length || results.some((r) => !r.result)) {
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          files: ["driver.js"],
        });
        results = await sample();
      }
      frames = results
        .filter((r) => r.result)
        .map((r) => qualifyFrame(r.result, r.frameId));
    } catch {
      partial = true;
    }
    if (!frames.length) {
      frames = [
        qualifyFrame(
          await browser.command("observe"),
          Number(profile.frameId) || 0,
        ),
      ];
      partial = true;
    }
    for (const frame of frames) {
      const refs = expand
        .filter((x) => x.startsWith(`f${frame.frameId}:`))
        .map((x) => x.replace(/^f\d+:/, ""));
      if (refs.length) {
        const raw = await frameCommand(tabId, frame.frameId, "observe", {
          expand: refs,
        });
        Object.assign(frame, qualifyFrame(raw, frame.frameId));
      }
    }
  }
  const currentTab = await chrome.tabs.get(tabId);
  if (new URL(currentTab.url).origin !== new URL(tab.url).origin)
    throw new EvalError(
      "PAGE_CHANGED",
      "The tab changed websites while it was being observed.",
    );
  partial ||=
    frames.length < 1 + frames.reduce((n, f) => n + f.frames.length, 0);
  return {
    url: currentTab.url,
    at: new Date().toISOString(),
    frames,
    partial,
    controls: frames.flatMap((f) => f.actions),
    truncated: frames.some((f) => f.truncated),
  };
}
export async function validateLease(tabId, lease) {
  if (!lease?.frames?.length)
    return { valid: false, reason: "No confirmed observation is available." };
  for (const guard of lease.frames) {
    const result = await frameCommand(
      tabId,
      guard.frameId,
      "validateObservation",
      { guard },
    );
    if (!result.valid) return result;
  }
  return { valid: true };
}
export async function captureOwner(tabId, origin) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || (origin && new URL(tab.url).origin !== origin))
    return {
      unavailable: "The owning tab is not active; no other tab was captured.",
    };
  try {
    const image = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "png",
    });
    const current = await chrome.tabs.get(tabId);
    if (
      !current.active ||
      current.windowId !== tab.windowId ||
      current.url !== tab.url
    )
      return { unavailable: "The visible tab changed. Discarded screenshot." };
    return { image };
  } catch {
    return {
      unavailable: "Screenshot capture was not available; DOM evidence only.",
    };
  }
}

export function guardAction(lease, action) {
  validateAction(action);
  return structuredClone(lease);
}
