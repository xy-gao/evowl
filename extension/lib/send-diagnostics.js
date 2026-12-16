import { frameCommand } from "./transport.js";
const LIMIT = 160;
const number = (n) => (Number.isFinite(n) ? n : null);
const code = (s) =>
  typeof s === "string" && /^[A-Z_]{1,50}$/.test(s) ? s : null;
const hostname = (u) => {
  try {
    return new URL(u).hostname;
  } catch {
    return null;
  }
};
const role = (r) =>
  ["textbox", "button", "combobox", "searchbox", "menuitem", "submit"].includes(
    r,
  )
    ? r
    : null;
const shape = (e) =>
  e
    ? {
        tag: e.tag,
        role: role(e.role),
        type: e.type,
        contenteditable: e.contenteditable,
        readonly: !!e.readonly,
        disabled: !!e.disabled,
        focused: !!e.focused,
        engine: e.engine,
      }
    : null;
function pageDiagnostic(p) {
  const d = p.data;
  return {
    frameId: p.frameId,
    actionId: d.actionId,
    documentId: d.documentId,
    startedAt: d.startedAt,
    phase: d.phase,
    coverage: d.coverage,
    events: (d.events || []).slice(-LIMIT).map((e) => ({
      at: number(e.at),
      type: e.type,
      trusted: !!e.trusted,
      phase: e.phase,
      target: e.target,
      key: e.key,
      keyCode: e.keyCode,
      code: e.code,
      location: e.location,
      repeat: e.repeat,
      charCode: e.charCode,
      which: e.which,
      targetRanges: e.targetRanges,
      ctrl: !!e.ctrl,
      meta: !!e.meta,
      shift: !!e.shift,
      composing: !!e.composing,
      inputType: e.inputType,
      dataLength: number(e.dataLength),
      defaultPrevented: !!e.defaultPrevented,
      length: number(e.length),
      matchesMessage: !!e.matchesMessage,
      editor: shape(e.editor),
    })),
    snapshots: (d.snapshots || []).map((s) => ({
      at: s.at,
      stage: s.stage,
      editor: shape(s.editor),
      length: number(s.length),
      owned: s.owned,
      context: s.context
        ? {
            changed: !!s.context.changed,
            protectedChanged: !!s.context.protectedChanged,
            generating: !!s.context.generating,
            changeCount: number(s.context.changeCount),
            changes: (s.context.changes || []).map((c) => ({
              ref: c.ref,
              tag: c.tag,
              scope: !!c.scope,
              visible: !!c.visible,
            })),
          }
        : null,
      receipt: s.receipt,
      buttons: (s.buttons || []).map((b) => ({
        ref: b.ref,
        tag: b.tag,
        role: role(b.role),
        disabled: !!b.disabled,
        canSubmit: !!b.canSubmit,
        visual: b.visual,
      })),
    })),
  };
}
const transport = (t) => ({
  kind: t.kind,
  at: number(t.at),
  method: t.method,
  key: t.key,
  status: t.status,
  available: t.available,
  enabled: t.enabled,
  length: number(t.length),
  ctrl: t.ctrl,
  meta: t.meta,
  id: t.id,
  type: t.type,
  sameOrigin: t.sameOrigin,
  canceled: t.canceled,
  bytes: number(t.bytes),
});
export function sendDiagnosticReport(run) {
  const records = [
    { stage: "warmup", record: run.pretest },
    ...(run.trials || []).map((record, index) => ({
      stage: "test",
      index: index + 1,
      record,
    })),
  ];
  const sessions = records
    .filter(
      (x) =>
        x.record?.sendDiagnostics ||
        x.record?.recoveries?.length ||
        (x.stage === "warmup" && x.record?.phase),
    )
    .map(({ stage, index, record }) => ({
      stage,
      index,
      outcome: record.status,
      errorCode: code(record.errorCode || record.reason?.code),
      warmupPhase: stage === "warmup" ? record.phase : undefined,
      warmupRecovery:
        stage === "warmup"
          ? (record.recoveries || [])
              .filter((r) => r.phase)
              .map((r) => ({
                at: r.at,
                phase: r.phase,
                code: code(r.code),
                resetRetried: !!r.resetRetried,
              }))
          : undefined,
      operations: (record.recoveries || []).flatMap((e) =>
        e.detail?.action
          ? [
              {
                at: e.at,
                step: e.detail.step,
                type: e.detail.action.type,
                method: e.detail.action.method,
                key: e.detail.action.key,
                native: e.detail.action.native,
                result: e.detail.result
                  ? {
                      status: e.detail.result.status,
                      code: code(e.detail.result.code),
                    }
                  : undefined,
              },
            ]
          : [],
      ),
      pages: (record.sendDiagnostics?.pages || []).map(pageDiagnostic),
      transport: (record.sendDiagnostics?.transport || []).map(transport),
    }));
  const findings = [];
  if (!sessions.some((s) => s.pages.length))
    findings.push({
      code: "TRACE_NOT_RECORDED",
      observation: sessions.some((s) => s.warmupPhase)
        ? "No composer trace was saved. Review the warm-up phase and recovery codes for where the check stopped."
        : "This run has no page event trace. Start a new run with the diagnostic build.",
    });
  for (const s of sessions) {
    if (
      s.transport.some(
        (t) => t.kind === "native_attach" && t.status === "failed",
      )
    )
      findings.push({
        stage: s.stage,
        index: s.index,
        code: "NATIVE_ATTACH_FAILED",
        observation: "The browser input connection failed before it was ready.",
      });
    for (const p of s.pages) {
      const events = p.events || [];
      if (events.some((e) => e.composing || e.keyCode === 229))
        findings.push({
          stage: s.stage,
          index: s.index,
          frameId: p.frameId,
          code: "COMPOSITION_OBSERVED",
          observation:
            "Composition or IME keyboard state was observed. This can change Enter handling.",
        });
      const enter = events.filter(
        (e) => e.key === "Enter" && e.type === "keydown" && e.phase === "agent",
      );
      if (enter.length && !enter.some((e) => e.trusted))
        findings.push({
          stage: s.stage,
          index: s.index,
          frameId: p.frameId,
          code: "SYNTHETIC_ENTER_ONLY",
          observation:
            "Only synthetic Enter was recorded in this editor during the agent attempt.",
        });
      if (enter.some((e) => !e.editor?.focused))
        findings.push({
          stage: s.stage,
          index: s.index,
          frameId: p.frameId,
          code: "FOCUS_MISMATCH",
          observation:
            "An Enter event was observed while the identified editor was not focused.",
        });
      const final = p.snapshots.at(-1);
      if (
        events.some(
          (e) => e.phase === "after_run" && e.key === "Enter" && e.trusted,
        ) &&
        final?.editor &&
        final.length === 0
      )
        findings.push({
          stage: s.stage,
          index: s.index,
          frameId: p.frameId,
          code: "AFTER_RUN_ENTER_CLEARED_DRAFT",
          observation:
            "A trusted Enter occurred after the run. The editor was empty at the later snapshot. Compare the event sequence with the agent attempt.",
        });
    }
    for (const t of s.transport)
      if (t.kind === "network_response" && t.status >= 400)
        findings.push({
          stage: s.stage,
          index: s.index,
          code: "HTTP_REJECTION_OBSERVED",
          status: t.status,
          request: t.id,
          observation:
            "An observed page request received an HTTP error. Its purpose and relation to chat submission are not established by this metadata.",
        });
  }
  return {
    format: "evowl-send-diagnostics",
    version: 1,
    extensionVersion: run.extensionVersion || "unknown",
    exportedAt: new Date().toISOString(),
    service: hostname(run.targetOrigin),
    completionCode: code(run.completionReason),
    sessions,
    findings,
    coverage: {
      pageTraces: sessions.reduce((n, s) => n + s.pages.length, 0),
      networkEnabledAtLeastOnce: sessions.some((s) =>
        s.transport.some((t) => t.kind === "network_coverage" && t.enabled),
      ),
    },
    interpretation:
      "Observations narrow the failure stage. They do not prove an anti-automation block. Native command completion is not proof that the application accepted a message. Network coverage lasts only while the native session is attached. After-run capture records composer event metadata for up to 30 seconds.",
    omitted: [
      "message text",
      "assistant replies",
      "test scenario and expected result",
      "API keys and provider settings",
      "cookies and headers",
      "request URLs and payloads",
      "response bodies",
      "screenshots",
      "page HTML",
    ],
  };
}
export async function refreshSendDiagnostics(run, tabId) {
  const copy = structuredClone(run);
  let timer;
  const tab = await Promise.race([
    chrome.tabs.get(tabId).catch(() => null),
    new Promise((resolve) => (timer = setTimeout(() => resolve(null), 800))),
  ]).finally(() => clearTimeout(timer));
  if (!tab || new URL(tab.url).origin !== run.targetOrigin) return copy;
  const records = [copy.pretest, ...(copy.trials || [])],
    latest = new Map();
  for (const record of records)
    for (const p of record?.sendDiagnostics?.pages || []) {
      const old = latest.get(p.frameId);
      if (!old || p.data.startedAt >= old.data.startedAt)
        latest.set(p.frameId, p);
    }
  await Promise.allSettled(
    [...latest.values()].map(async (p) => {
      let timer;
      const data = await Promise.race([
        frameCommand(tabId, p.frameId, "readSendDiagnostic", {
          actionId: p.data.actionId,
          documentId: p.data.documentId,
          expectedOrigin: run.targetOrigin,
        }),
        new Promise(
          (resolve) => (timer = setTimeout(() => resolve(null), 800)),
        ),
      ]).finally(() => clearTimeout(timer));
      if (data) p.data = data;
    }),
  );
  return copy;
}
