import { delay } from "./browser.js";
import { EvalError } from "./core.js";

// Stage a real draft, then commit it once. Delays are outside the page driver,
// cancellable, and never cause a prepared/uncertain action to be replayed.
export function pacedBrowser(
  browser,
  { pace = "guided", signal, profile = {}, onStage, wait = delay } = {},
) {
  if (pace === "fast" && !browser.adaptive) return browser;
  if (pace === "fast") wait = async () => {};
  const check = () => {
    if (signal?.aborted)
      throw signal.reason instanceof Error
        ? signal.reason
        : new EvalError("STOPPED", "Stopped by you.");
  };
  return {
    ...browser,
    command: async (op, extra = {}) => {
      if (op !== "act" || extra.action?.type !== "send_message")
        return browser.command(op, extra);
      const { actionId, beforePage, ...request } = extra;
      let cancellation;
      const cancel = () => {
        cancellation ||= new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), 1500);
          Promise.resolve()
            .then(() =>
              browser.cancelPrepared
                ? browser.cancelPrepared(actionId)
                : browser.command("cancelPrepared", { actionId }),
            )
            .then(
              (v) => {
                clearTimeout(timer);
                resolve(v);
              },
              () => {
                clearTimeout(timer);
                resolve(null);
              },
            );
        });
        return cancellation;
      };
      const stage = async (name) => {
        check();
        await onStage?.(name);
        check();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        check();
        await stage("approach");
        await wait(650, signal);
        check();
        if (extra.lease && !(await browser.checkLease(extra.lease)).valid)
          return {
            status: "stale",
            reason: "The chat changed while approaching the editor.",
          };
        await stage("compose");
        const prepared = await browser.command("prepareMessage", {
          ...request,
          actionId,
          guard: extra.lease?.frames.find(
            (f) => f.frameId === Number(profile.frameId || 0),
          ),
        });
        check();
        if (prepared.status === "stale" || prepared.status === "done")
          return prepared;
        if (prepared.status !== "prepared" || !prepared.new)
          throw new EvalError(
            "ACTION_UNCERTAIN",
            "The staged message cannot be safely submitted again.",
          );
        await wait(
          Math.min(2600, Math.max(1250, extra.action.text.length * 12)),
          signal,
        );
        check();
        await stage("send");
        await wait(350, signal);
        check();
        const result = browser.submit
          ? await browser.submit(
              actionId,
              extra.lease,
              beforePage,
              extra.action,
            )
          : await browser.command("commitMessage", { actionId });
        if (result.status !== "done") await cancel();
        return result;
      } catch (error) {
        await cancel();
        throw error;
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },
  };
}
