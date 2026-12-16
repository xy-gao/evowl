import { translate } from "./i18n.js";
// The companion presents actual stages and final outcomes; it never judges.
import { frameCommand } from "../lib/transport.js";
export const OWL_STATES = {
  rest: ["Ready when you are.", "Pick a test and I’ll play the user."],
  scan: ["Scouting the chat", "Finding the chat controls."],
  warmup: ["A quick flight check", "Checking that chat can send and reply."],
  reset: ["A fresh start", "Opening a new conversation."],
  think: ["Planning the next turn", "Choosing the next user message."],
  approach: [
    "Flying to the message box",
    "Getting into position before typing.",
  ],
  compose: ["Writing the message", "The draft stays visible before sending."],
  send: ["Sending the message", "Submitting this message once."],
  watch: ["Watching for a reply", "Waiting for the chat to finish responding."],
  judge: [
    "Checking the evidence",
    "Comparing the conversation with your expected result.",
  ],
  pass: ["Passed", "The expected behavior was confirmed."],
  fail: ["Failed", "A required behavior was not met."],
  inconclusive: ["Inconclusive", "This test could not be confirmed reliably."],
  done: ["Back at the nest", "Results are ready to review."],
  stop: ["Stopped", "Your finished results are saved."],
};
export function phaseForRun(run, label = "") {
  if (run.presentation?.kind === "trial_result") return run.presentation.status;
  if (run.status === "stopped") return "stop";
  if (run.status !== "running")
    return run.completionReason === "finished" ? "done" : "stop";
  if (label.startsWith("Recovery · ")) return "scan";
  if (/Moving to the message box/i.test(label)) return "approach";
  if (/Typing the message/i.test(label)) return "compose";
  if (/Sending the message/i.test(label)) return "send";
  if (/fresh conversation|separate warm-up chat/i.test(label)) return "reset";
  if (/choosing action|preparing evaluation checks|handed back/i.test(label))
    return "think";
  if (/acting on|sending the connection check/i.test(label)) return "send";
  if (/judging/i.test(label)) return "judge";
  if (
    /observing|waiting|reading|reply|turn|settle/i.test(label) &&
    !/^Test \d/i.test(label)
  )
    return "watch";
  if (["pending", "running"].includes(run.pretest?.status)) return "warmup";
  const t = run.trials?.find((t) => t.status === "running");
  return (
    {
      preparing: "think",
      new: "reset",
      resetting: "reset",
      opening: "watch",
      planning: "think",
      approaching: "approach",
      composing: "compose",
      sending: "send",
      acting: "send",
      waiting: "watch",
      judging: "judge",
    }[t?.phase] || "think"
  );
}
export function outcomeCounts(run) {
  return Object.fromEntries(
    ["pass", "fail", "inconclusive"].map((status) => [
      status,
      (run.trials || []).filter((t) => t.status === status).length,
    ]),
  );
}
export function createOwlController({
  root,
  target,
  profile = () => ({}),
  send = frameCommand,
}) {
  let phase = "rest",
    mission = null,
    beat = null,
    restTimer = null,
    returnTimer = null,
    reactionTimer = null;
  let queue = Promise.resolve(),
    pending = null,
    working = false;
  const title = root.querySelector("#owl-title"),
    detail = root.querySelector("#owl-detail"),
    context = root.querySelector("#owl-context");
  function show(next, away = false, info = {}) {
    const wasAway = root.dataset.away === "true";
    root.dataset.phase = next;
    root.dataset.away = String(away);
    root.dataset.returning = String(wasAway && !away);
    title.textContent = info.title || OWL_STATES[next][0];
    detail.toggleAttribute("data-literal", info.context === "Test result");
    detail.textContent = info.detail || OWL_STATES[next][1];
    if (context)
      context.textContent =
        info.context || (away ? "Out on a test" : "Your testing companion");
  }
  function dispatch(m, state, immediate = false) {
    if (!m?.onPage) return;
    pending = { m, state, immediate };
    if (working) return;
    working = true;
    queue = queue
      .then(async () => {
        while (pending) {
          const { m, state, immediate } = pending;
          pending = null;
          const p = profile();
          const targets = {
            input: Number(p.frameId || 0) === 0 ? p.input : "",
            send:
              Number(p.sendBinding?.frameId ?? p.frameId ?? 0) === 0
                ? p.sendBinding?.selector || p.send
                : "",
            newChat:
              (p.resetPlan?.at(-1)?.frameId ?? p.frameId ?? 0) === 0
                ? p.resetPlan?.at(-1)?.selector || p.newChat
                : "",
          };
          try {
            await send(m.tabId, 0, "owl", {
              state,
              session: m.id,
              immediate,
              targets,
              caption: translate(
                m.info?.caption || OWL_STATES[state]?.[0] || "",
              ),
              labels: Object.fromEntries(
                [
                  "Found the message box",
                  "Found Send",
                  "Found New chat",
                  "Typing the test message",
                  "Message sent",
                  "Scouting the controls",
                  "Opening a fresh chat",
                  "A quick flight check",
                ].map((label) => [label, translate(label)]),
              ),
              speech: state === "hide" ? null : m.speech || null,
            });
          } catch {}
        }
      })
      .catch(() => {})
      .finally(() => {
        working = false;
        if (pending) {
          const p = pending;
          dispatch(p.m, p.state, p.immediate);
        }
      });
  }
  function start(next, { vision = false } = {}) {
    if (mission) end("stop", true);
    clearTimeout(restTimer);
    clearTimeout(returnTimer);
    clearTimeout(reactionTimer);
    root.dataset.reaction = "";
    const tabId = target();
    mission = {
      tabId,
      id: crypto.randomUUID(),
      onPage: !!tabId && !vision,
      info: {},
    };
    phase = next;
    show(next, mission.onPage);
    dispatch(mission, next);
    beat = setInterval(() => dispatch(mission, phase), 4000);
  }
  function update(next, info = {}) {
    if (!mission) return;
    const changed =
      phase !== next || JSON.stringify(mission.info) !== JSON.stringify(info);
    phase = next;
    mission.info = info;
    show(next, mission.onPage, info);
    if (changed) dispatch(mission, next);
  }
  function sync(run, label = "") {
    const next = phaseForRun(run, label),
      counts = outcomeCounts(run),
      remaining = Math.max(
        0,
        (run.progress?.total || 0) - (run.progress?.done || 0),
      );
    const totals = [
      counts.pass && `${counts.pass} passed`,
      counts.fail && `${counts.fail} failed`,
      counts.inconclusive && `${counts.inconclusive} inconclusive`,
    ]
      .filter(Boolean)
      .join(" · ");
    const result = run.presentation?.kind === "trial_result";
    const index = Math.floor((run.cursor || 0) / (run.config?.trials || 1)) + 1;
    const recovery = label.startsWith("Recovery · ") ? label.slice(11) : "";
    update(next, {
      title:
        recovery ||
        (result ? `${OWL_STATES[next][0]} · ${remaining} left` : undefined),
      detail: result
        ? run.presentation.name
        : `${remaining} left${totals ? " · " + totals : ""}`,
      context: result
        ? "Test result"
        : ["pending", "running"].includes(run.pretest?.status)
          ? "Chat check"
          : `Test ${Math.min(index, run.cases?.length || 1)} of ${run.cases?.length || 1}`,
      caption: `${recovery || OWL_STATES[next][0]} · ${remaining} left`,
    });
  }
  function end(next = "rest", immediate = false, info = {}) {
    clearInterval(beat);
    clearTimeout(restTimer);
    clearTimeout(returnTimer);
    const old = mission;
    mission = null;
    phase = next;
    dispatch(old, "hide", immediate);
    show(next, false, info);
    if (immediate) root.dataset.returning = "false";
    else
      returnTimer = setTimeout(() => {
        if (!mission) root.dataset.returning = "false";
      }, 650);
    if (next !== "rest")
      restTimer = setTimeout(() => {
        if (!mission) {
          phase = "rest";
          show(
            "rest",
            false,
            info.context === "Run complete"
              ? {
                  context: "Last run",
                  title: info.title,
                  detail: info.detail,
                }
              : {},
          );
        }
      }, 5500);
  }
  function finish(run) {
    const c = outcomeCounts(run),
      state =
        run.status === "stopped"
          ? "stop"
          : c.fail
            ? "fail"
            : c.inconclusive
              ? "inconclusive"
              : c.pass
                ? "pass"
                : "stop";
    const total = c.pass + c.fail + c.inconclusive;
    const title =
      run.status === "stopped"
        ? "Run stopped"
        : c.fail
          ? `${c.fail} failed`
          : c.inconclusive
            ? "Worth a closer look."
            : c.pass
              ? "All tests passed!"
              : "No results yet";
    const otherResults = [
      c.pass && `${c.pass} passed`,
      state === "stop" && c.fail && `${c.fail} failed`,
      c.inconclusive && `${c.inconclusive} inconclusive`,
    ].filter(Boolean);
    end(state, false, {
      context: run.status === "stopped" ? "Stopped" : "Run complete",
      title,
      detail: !total
        ? "No tests finished."
        : state === "pass"
          ? "Your agent met the test criteria."
          : otherResults.join(" · ") || "Check the replies in Results.",
    });
  }
  function say(text, { duration = 4500 } = {}) {
    if (!mission?.onPage) return false;
    mission.speech = { text, until: Date.now() + duration };
    dispatch(mission, phase);
    return true;
  }
  function clearSpeech() {
    if (!mission?.speech) return;
    mission.speech = null;
    dispatch(mission, phase);
  }
  function react(kind) {
    if (mission) return;
    clearTimeout(returnTimer);
    clearTimeout(reactionTimer);
    root.dataset.returning = "false";
    root.dataset.reaction = "";
    void root.offsetWidth;
    root.dataset.reaction = kind;
    reactionTimer = setTimeout(
      () => (root.dataset.reaction = ""),
      kind === "greet" ? 1200 : 650,
    );
  }
  return {
    start,
    update,
    sync,
    finish,
    end,
    react,
    say,
    clearSpeech,
    get phase() {
      return phase;
    },
  };
}
