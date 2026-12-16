// Turn handoff and evidence collection are separate concerns. Intermediate
// visible UI can matter to an explicit 'never display' or ordering criterion,
// but it must not masquerade as a completed reply or a user-facing question.
export function judgingEvidence(events) {
  return events.flatMap((e) => {
    if (e.kind === "observation") {
      if (e.superseded) return [];
      // Grade from the confirmed response text and per-turn changes only. The
      // full control inventory, duplicate conversation field and perception
      // metadata are not grading evidence and are dropped to bound context.
      const { workspace, conversation, assistant, changes, truncated } =
        e.observation || {};
      return [
        {
          ...e,
          observation: {
            workspace: (workspace ?? conversation ?? "").slice(0, 8000),
            assistant: assistant || [],
            changes,
            truncated,
          },
        },
      ];
    }
    if (e.kind === "action") return e.executed === true ? [e] : [];
    if (["finish", "note", "error"].includes(e.kind)) return [e];
    if (
      e.kind === "perception" &&
      !e.opening &&
      e.actionId &&
      e.diagnostic?.samples?.length
    ) {
      return [
        {
          id: e.id,
          at: e.at,
          kind: "process_evidence",
          actionId: e.actionId,
          finalResponse: false,
          purpose:
            "Intermediate visible page facts, not a completed reply. Use only for explicit trajectory constraints.",
          samples: e.diagnostic.samples,
        },
      ];
    }
    return [];
  });
}
