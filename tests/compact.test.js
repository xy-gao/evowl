import test from "node:test";
import assert from "node:assert/strict";
import { compactEvents } from "../extension/lib/compact.js";

test("compactEvents reduces oversized evidence into bounded digests with original IDs", async () => {
  const events = [];
  for (let i = 0; i < 30; i++)
    events.push({
      id: "E" + i,
      at: "t",
      kind: "observation",
      observation: { workspace: "Long reply ".repeat(400), changes: [] },
    });
  const decide = async ({ events: segment }) => ({
    items: segment.map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      summary: "compacted " + e.id,
    })),
  });
  const digests = await compactEvents(events, {}, "", null, 8000, decide);
  assert.ok(JSON.stringify(digests).length <= 8000);
  assert.equal(digests.length, 30);
  assert.equal(digests[0].id, "E0");
  assert.ok(digests.every((d) => d.id && d.kind && d.summary));
});

test("compactEvents passes through evidence already within budget", async () => {
  const events = [
    { id: "E1", at: "t", kind: "action", action: { text: "hi" } },
  ];
  const digests = await compactEvents(events, {}, "", null, 8000, async () => {
    throw new Error("should not compact");
  });
  assert.deepEqual(digests, events);
});

test("compactEvents falls back to deterministic caps when a segment call fails", async () => {
  const events = [
    { id: "E1", at: "t", kind: "action", action: { text: "hello" } },
    {
      id: "E2",
      at: "t",
      kind: "observation",
      observation: { workspace: "reply" },
    },
  ];
  const digests = await compactEvents(events, {}, "", null, 10, async () => {
    throw new Error("model failure");
  });
  assert.ok(JSON.stringify(digests).length <= 10 * 4 + 200);
  assert.equal(digests[0].id, "E1");
  assert.equal(digests[1].id, "E2");
  assert.ok(digests.every((d) => typeof d.summary === "string"));
});
