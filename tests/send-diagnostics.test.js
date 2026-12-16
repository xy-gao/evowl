import test from "node:test";
import assert from "node:assert/strict";
import { mount, pause } from "./helpers.js";
import {
  sendDiagnosticReport,
  refreshSendDiagnostics,
} from "../extension/lib/send-diagnostics.js";

test("Send diagnostics preserve event metadata and omit text, provider keys and request contents", async () => {
  const p = mount(
    '<main><textarea aria-label="Message"></textarea><button aria-label="Send">Send</button></main>',
  );
  const secret = "PRIVATE_TEST_TEXT";
  try {
    await p.command({
      op: "prepareMessage",
      actionId: "a",
      action: { type: "send_message", text: secret },
      diagnostics: true,
    });
    await p.command({ op: "finishSendDiagnostic", actionId: "a" });
    const e = p.dom.window.document.querySelector("textarea");
    e.dispatchEvent(
      new p.dom.window.KeyboardEvent("keydown", {
        key: "z",
        keyCode: 90,
        bubbles: true,
      }),
    );
    const data = await p.command({ op: "readSendDiagnostic", actionId: "a" });
    assert.ok(data.events.some((e) => e.type === "input" && !e.trusted));
    assert.ok(
      data.events.some(
        (e) =>
          e.phase === "after_run" &&
          e.key === "character" &&
          e.keyCode === undefined,
      ),
    );
    const r = sendDiagnosticReport({
      extensionVersion: "0.16.1",
      targetOrigin: "https://chat.test/c/private-id",
      config: { apiKey: "PRIVATE_API_KEY" },
      cases: [{ scenario: "PRIVATE_SCENARIO" }],
      pretest: {
        status: "blocked",
        sendDiagnostics: { pages: [{ frameId: 0, data }], transport: [] },
      },
    });
    const json = JSON.stringify(r);
    for (const s of [
      secret,
      "PRIVATE_API_KEY",
      "PRIVATE_SCENARIO",
      "private-id",
    ])
      assert.ok(!json.includes(s), s);
    assert.equal(r.service, "chat.test");
    assert.equal(r.sessions[0].pages[0].events.at(-1).key, "character");
  } finally {
    p.close();
  }
});
test("The report distinguishes composition, synthetic Enter, attach failure and an observed HTTP rejection", () => {
  const r = sendDiagnosticReport({
    pretest: {
      sendDiagnostics: {
        pages: [
          {
            frameId: 0,
            data: {
              actionId: "a",
              events: [
                {
                  type: "keydown",
                  key: "Enter",
                  keyCode: 229,
                  composing: true,
                  phase: "agent",
                  trusted: false,
                  editor: { focused: false },
                },
              ],
              snapshots: [],
            },
          },
        ],
        transport: [
          { kind: "native_attach", status: "failed" },
          { kind: "network_response", status: 403, id: "R1" },
        ],
      },
    },
  });
  assert.deepEqual(
    r.findings.map((f) => f.code),
    [
      "NATIVE_ATTACH_FAILED",
      "COMPOSITION_OBSERVED",
      "SYNTHETIC_ENTER_ONLY",
      "FOCUS_MISMATCH",
      "HTTP_REJECTION_OBSERVED",
    ],
  );
  assert.ok(r.interpretation.includes("do not prove an anti-automation block"));
});
test("Live report refresh never reads a different chat service", async () => {
  const prior = globalThis.chrome;
  let reads = 0;
  globalThis.chrome = {
    tabs: { get: async () => ({ url: "https://other.test/" }) },
    scripting: {
      executeScript: async () => {
        reads++;
      },
    },
  };
  try {
    await refreshSendDiagnostics(
      {
        targetOrigin: "https://source.test",
        pretest: {
          sendDiagnostics: { pages: [{ frameId: 0, data: { actionId: "x" } }] },
        },
      },
      1,
    );
    assert.equal(reads, 0);
  } finally {
    globalThis.chrome = prior;
  }
});
test("A new trial ends the prior after-run capture without mixing later editor events", async () => {
  const p = mount(
    '<main><textarea aria-label="Message"></textarea><button aria-label="Send">Send</button></main>',
  );
  try {
    await p.command({ op: "startTrial", trialId: "one" });
    await p.command({
      op: "prepareMessage",
      actionId: "first",
      action: { type: "send_message", text: "First" },
      diagnostics: true,
    });
    await p.command({ op: "finishSendDiagnostic", actionId: "first" });
    await p.command({ op: "startTrial", trialId: "two" });
    const before = await p.command({
      op: "readSendDiagnostic",
      actionId: "first",
    });
    p.dom.window.document
      .querySelector("textarea")
      .dispatchEvent(
        new p.dom.window.KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
        }),
      );
    const after = await p.command({
      op: "readSendDiagnostic",
      actionId: "first",
    });
    assert.equal(after.coverage.active, false);
    assert.deepEqual(after.events, before.events);
  } finally {
    p.close();
  }
});
