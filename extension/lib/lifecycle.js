import { loadRuns, saveRun } from "./store.js";
import { closeInterruptedRun, outcomeReason } from "./outcomes.js";
import { tabLock } from "./workspaces.js";

// Take the same owner lock as execution, then re-read the record. A stale
// startup snapshot must never overwrite a result that just finished elsewhere.
export async function finalizeOrphanedRuns(locks = navigator.locks) {
  const candidates = (await loadRuns()).filter((r) =>
      ["running", "paused"].includes(r.status),
    ),
    finished = [];
  for (const candidate of candidates) {
    await locks.request(
      tabLock(candidate.targetTabId),
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return;
        const current = (await loadRuns()).find((r) => r.id === candidate.id);
        if (!current || !["running", "paused"].includes(current.status)) return;
        await saveRun(
          closeInterruptedRun(current, outcomeReason({ code: "PANEL_CLOSED" })),
        );
        finished.push(current.id);
      },
    );
  }
  return finished;
}
