import { completion, SEGMENT_PROMPT } from "./llm.js";

const MAX_PASSES = 2;

// Split a list of evidence events into segments that each stay under the given
// character budget. A single oversized event becomes its own segment.
function partition(events, segmentBudget) {
  const segments = [];
  let current = [],
    size = 0;
  for (const e of events) {
    const len = JSON.stringify(e).length;
    if (current.length && size + len > segmentBudget) {
      segments.push(current);
      current = [];
      size = 0;
    }
    current.push(e);
    size += len;
  }
  if (current.length) segments.push(current);
  return segments;
}

// Deterministic fallback that preserves original IDs with a bounded body. Used
// when a segment model call fails and as the final bound so digests never exceed
// the budget. Accepts both raw events and prior digest items.
function hardCap(events) {
  return events.map((e) => {
    if (e.summary)
      return {
        id: e.id,
        at: e.at,
        kind: e.kind,
        summary: e.summary.slice(0, 400),
      };
    if (e.kind === "action")
      return {
        id: e.id,
        at: e.at,
        kind: e.kind,
        summary: ("User: " + (e.action?.text || e.action?.type || "")).slice(
          0,
          400,
        ),
      };
    if (e.kind === "observation") {
      const w = e.observation?.workspace ?? e.observation?.conversation ?? "";
      return {
        id: e.id,
        at: e.at,
        kind: e.kind,
        summary: ("Target: " + w).slice(0, 400),
      };
    }
    if (e.kind === "process_evidence")
      return {
        id: e.id,
        at: e.at,
        kind: e.kind,
        summary: JSON.stringify(e.samples || []).slice(0, 400),
      };
    return {
      id: e.id,
      at: e.at,
      kind: e.kind,
      summary: String(e.message ?? e.reason ?? "").slice(0, 400),
    };
  });
}

// Reduce an oversized evidence journal into bounded per-event digests that keep
// the original event IDs, so judge citations still validate. A segment model
// call summarizes each chunk; a deterministic fallback guarantees termination.
export async function compactEvents(
  events,
  config,
  key,
  signal,
  budget,
  decide,
) {
  const max = budget || 24000;
  let items = events;
  for (
    let pass = 0;
    pass < MAX_PASSES && JSON.stringify(items).length > max;
    pass++
  ) {
    const segmentBudget = Math.max(6000, Math.floor(max / 2));
    const digests = [];
    for (const segment of partition(items, segmentBudget)) {
      let result;
      try {
        const raw = decide
          ? await decide({ events: segment })
          : await completion(
              config,
              key,
              config.judgeModel || config.simulatorModel,
              SEGMENT_PROMPT,
              { events: segment },
              signal,
              { role: "compactor" },
            );
        if (!Array.isArray(raw?.items) || !raw.items.length)
          throw new Error("bad");
        result = raw.items;
      } catch {
        result = hardCap(segment);
      }
      for (const item of result)
        digests.push({
          id: item.id,
          at: item.at,
          kind: item.kind,
          summary: String(item.summary || "").slice(0, 700),
        });
    }
    items = digests;
  }
  if (JSON.stringify(items).length > max) items = hardCap(items);
  return items;
}
