import {
  uid,
  EvalError,
  validateAction,
  validateVerdict,
  validateRubric,
} from "./core.js";
import {
  completion,
  SIMULATOR_PROMPT,
  JUDGE_PROMPT,
  JUDGE_CONDENSED_PROMPT,
  RUBRIC_PROMPT,
} from "./llm.js";
import { compactEvents } from "./compact.js";
import { withRepair } from "./repair.js";
import { connectTarget, delay } from "./browser.js";
import { demoAction, demoJudge, demoRubric } from "./demo.js";
import { saveRun } from "./store.js";
import { simulatorContext } from "./simulation.js";
import { observeUntilUserTurn } from "./perception.js";
import { leanEvidence, leanHistory } from "./model-input.js";
import { judgingEvidence } from "./evidence.js";
import { guardAction } from "./page-state.js";
import { runPretest, boundedBrowser } from "./pretest.js";
import { chatAgent } from "./chat-agent.js";
import { pacedBrowser } from "./pacing.js";
import { forgetWarmup, invalidatesWarmup } from "./warmup-memory.js";
import {
  plannedTrials,
  completeTrial,
  finishRun,
  outcomeReason,
  blocksRemaining,
  trialScope,
  abortError,
} from "./outcomes.js";

export async function executeSuite({
  cases,
  rubrics,
  profile,
  config,
  key,
  targetTabId,
  mode,
  onUpdate,
  signal,
  preflightError,
  workspaceId,
  targetTitle,
  targetOrigin,
  dataScope,
  pretestRunner = runPretest,
}) {
  const run = {
    id: uid(),
    protocolVersion: 6,
    extensionVersion: chrome.runtime.getManifest?.().version || "0.21.3",
    interactionMode: "text_only",
    pretest: {
      status: mode === "demo" ? "skipped" : "pending",
      summary:
        mode === "demo"
          ? "Local rehearsal does not validate a target website."
          : "",
    },
    createdAt: new Date().toISOString(),
    status: "running",
    mode,
    workspaceId,
    targetTitle,
    targetOrigin,
    dataScope,
    cases: structuredClone(cases),
    rubrics: structuredClone(rubrics || {}),
    profile: structuredClone(profile),
    config: structuredClone(config),
    targetTabId,
    trials: plannedTrials(cases, config.trials, mode),
    cursor: 0,
    progress: { done: 0, total: cases.length * config.trials },
  };
  delete run.config.key;
  delete run.config.k; // Older settings may include a single display value.
  delete run.config.apiKey;
  ({ cases, rubrics, profile, config, targetTabId, mode } = run);
  let scope, opening;
  const nativeSessions = new Set();
  const agentFor = (budget, record) =>
    chatAgent({
      tabId: targetTabId,
      profile,
      config,
      key,
      budget,
      onNative: (session) => nativeSessions.add(session),
      origin: run.targetOrigin,
      onDiagnostic: (entry) => {
        const diagnostics = (record.sendDiagnostics ??= {
          pages: [],
          transport: [],
        });
        if (entry.kind === "page") {
          const at = diagnostics.pages.findIndex(
            (p) =>
              p.data.actionId === entry.data.actionId &&
              p.frameId === entry.frameId,
          );
          if (at < 0) diagnostics.pages.push(entry);
          else diagnostics.pages[at] = entry;
        } else {
          diagnostics.transport.push(entry);
          if (diagnostics.transport.length > 120) diagnostics.transport.shift();
        }
      },
      onRepair: async (message, detail) => {
        (record.recoveries ??= []).push({
          at: new Date().toISOString(),
          message,
          ...(detail ? { detail } : {}),
        });
        await persist("Recovery · " + message);
      },
    });
  const persist = async (label) => {
    await saveRun(run);
    await onUpdate?.(structuredClone(run), label);
  };
  const event = (trial, data) => {
    const e = {
      id: "E" + (trial.events.length + 1),
      at: new Date().toISOString(),
      ...data,
    };
    trial.events.push(e);
    return e;
  };
  const check = () => {
    if (signal?.aborted) throw abortError(signal);
    scope?.check();
  };
  const cycle = (
    beforePage,
    action = null,
    actionId = uid(),
    receipt = null,
  ) => ({ beforePage, action, actionId, receipt, observer: {} });
  let trial,
    ending = null;
  try {
    await persist();
    if (preflightError) {
      ending = preflightError;
      run.pretest.status = "blocked";
      run.pretest.reason = outcomeReason(preflightError, "setup");
      throw preflightError;
    }
    if (mode !== "demo") {
      scope = trialScope(signal, config.trialTimeout || 300, "PRETEST_TIMEOUT");
      try {
        const connected = await agentFor(scope, run.pretest);
        await scope.run(() =>
          pretestRunner({
            onOpening: (result) => {
              opening = result;
            },
            browser: pacedBrowser(connected, {
              pace: config.actionPace,
              signal: scope.signal,
              profile,
              onStage: (name) =>
                persist(
                  {
                    approach: "Moving to the message box…",
                    compose: "Typing the message…",
                    send: "Sending the message…",
                  }[name],
                ),
            }),
            config,
            key,
            profile,
            targetTabId,
            signal: scope.signal,
            record: run.pretest,
            onUpdate: persist,
          }),
        );
      } catch (e) {
        const reason = scope.signal.aborted ? abortError(scope.signal) : e;
        run.pretest.status = "blocked";
        run.pretest.reason = outcomeReason(reason, "pretest");
        run.pretest.finishedAt = new Date().toISOString();
        await forgetWarmup(run.pretest.memoryKey);
        throw reason;
      } finally {
        scope.close();
        await Promise.allSettled([...nativeSessions].map((s) => s.close()));
        nativeSessions.clear();
        scope = null;
      }
    }
    while (run.cursor < run.progress.total) {
      check();
      const test = cases[Math.floor(run.cursor / config.trials)];
      trial = run.trials[run.cursor];
      trial.status = "running";
      trial.execution = "attempted";
      trial.startedAt = new Date().toISOString();
      scope = trialScope(signal, config.trialTimeout || 300);
      const budget = scope,
        trialSignal = budget.signal;
      const call = (operation) => budget.run(operation);
      const model = (...args) => call(() => completion(...args));
      try {
        await persist(
          `Test ${Math.floor(run.cursor / config.trials) + 1}/${cases.length} · trial ${trial.index}`,
        );
        if (!rubrics[test.id]?.length) {
          trial.phase = "preparing";
          await persist("Preparing evaluation checks…");
          rubrics[test.id] =
            mode === "demo"
              ? demoRubric(test.id)
              : await withRepair(
                  (repair) =>
                    model(
                      config,
                      key,
                      config.judgeModel || config.simulatorModel,
                      RUBRIC_PROMPT,
                      { scenario: test.scenario, expected: test.expected },
                      trialSignal,
                      { role: "rubric", repair },
                    ),
                  validateRubric,
                  { budget: config.repairAttempts ?? 2 },
                );
          if (!rubrics[test.id])
            throw new EvalError(
              "RUBRIC",
              "This case is not supported by the local demo.",
            );
        }
        const connected =
          mode === "demo"
            ? boundedBrowser(
                await budget.run(
                  () => connectTarget(targetTabId, profile),
                  15000,
                ),
                budget,
              )
            : await agentFor(budget, trial);
        const browser = pacedBrowser(connected, {
          pace: config.actionPace,
          signal: trialSignal,
          profile,
          onStage: async (name) => {
            trial.phase = {
              approach: "approaching",
              compose: "composing",
              send: "sending",
            }[name];
            await persist(
              {
                approach: "Moving to the message box…",
                compose: "Typing the message…",
                send: "Sending the message…",
              }[name],
            );
          },
        });
        await browser.command("bind");
        const initial = await browser.observe();
        if (
          mode === "demo" &&
          (!browser.channel || !initial.frames.every((f) => f.demoLifecycle))
        )
          throw new EvalError(
            "DEMO_ONLY",
            "Rehearsal only runs on the bundled demonstration chat.",
          );
        if (
          run.targetOrigin &&
          new URL(initial.url).origin !== run.targetOrigin
        )
          throw new EvalError(
            "PAGE_CHANGED",
            "The connected tab moved to a different website.",
          );
        run.targetOrigin ??= new URL(initial.url).origin;
        trial.phase = "new";
        if (trial.phase === "new") {
          if (
            (
              initial.frames.find(
                (f) => f.frameId === Number(profile.frameId || 0),
              ) || initial.frames[0]
            ).editor.draft
          )
            throw new EvalError(
              "DRAFT",
              "Send or clear the existing draft before starting a test.",
            );
          await browser.command("startTrial", { trialId: trial.id });
          trial.contextIsolationVersion = 1;
          trial.observationProtocol = 2;
          const beforePage = await browser.observe();
          // Reuse only an unchanged, verified pretest handoff. Never replay
          // warm-up history into the trial or carry the handoff to trial two.
          if (config.resetMode !== "new-chat" && run.progress.total !== 1)
            throw new EvalError(
              "RESET",
              "Current conversation mode allows one test and one trial.",
            );
          const handoff = run.cursor === 0 ? opening : null;
          opening = null;
          if (
            handoff &&
            beforePage.url === handoff.page.url &&
            (await browser.checkLease(handoff.lease)).valid &&
            sameOpening(handoff.page, beforePage)
          ) {
            const fresh = config.resetMode === "new-chat";
            trial.pending = cycle(
              beforePage,
              fresh ? { type: "reset" } : null,
              uid(),
              fresh
                ? { status: "done", result: { verifiedDuringWarmup: true } }
                : null,
            );
            trial.pending.handoff = {
              ...handoff,
              state: { calls: 0, activeMs: 0, samples: [], decisions: [] },
              page: beforePage,
              observation: { ...handoff.observation, trialId: trial.id },
            };
            trial.reusedOpening = true;
          } else if (config.resetMode === "new-chat") {
            event(trial, {
              kind: "reset",
              stage: "before",
              state: { url: beforePage.url },
            });
            await persist("Starting a fresh conversation…");
            trial.phase = "resetting";
            const result = await browser.command("reset");
            trial.pending = cycle(beforePage, { type: "reset" }, uid(), {
              status: "done",
              result,
            });
          } else {
            trial.pending = cycle(beforePage);
          }
          trial.pending.isOpening = true;
          trial.phase = "opening";
          await persist("Observing the starting conversation…");
        }
        const reobserve = async (reason) => {
          if (++trial.replans > config.maxTurns)
            throw new EvalError(
              "OBSERVATION_UNCERTAIN",
              "The relevant page kept changing before actions could be applied. Review the trial.",
            );
          const prior = trial.events.find(
            (e) => e.id === trial.lastConfirmedObservationId,
          );
          if (prior) prior.superseded = true;
          event(trial, { kind: "perception", stage: "invalidated", reason });
          trial.pending = trial.cycle;
          trial.phase = trial.pending.isOpening ? "opening" : "waiting";
          await persist("The relevant page changed. Observing again…");
        };
        while (trial.phase !== "judging" && trial.phase !== "done") {
          check();
          if (trial.phase === "opening" || trial.phase === "waiting") {
            const pending = trial.pending,
              isOpening = !!pending.isOpening;
            try {
              const handoff = pending.handoff;
              delete pending.handoff;
              const result =
                handoff ||
                (await call(() =>
                  observeUntilUserTurn({
                    browser,
                    before: pending.beforePage,
                    action: pending.action,
                    receipt: pending.receipt,
                    config,
                    key,
                    profile,
                    mode,
                    signal: trialSignal,
                    state: pending.observer,
                    onCheckpoint: async (state, label) => {
                      if (trialSignal.aborted) throw abortError(trialSignal);
                      pending.observer = state;
                      await persist(label);
                    },
                  }),
                ));
              if (pending.action?.type === "reset")
                event(trial, {
                  kind: "reset",
                  stage: "verified",
                  diagnostic: {
                    verified: true,
                    method: handoff
                      ? "verified-opening"
                      : "semantic-perception",
                    reason: result.decision.reason,
                    modelCalls: result.state.calls,
                    formatErrors: result.state.decisions.filter(
                      (d) => d.state === "invalid",
                    ),
                  },
                });
              if (pending.event && pending.action?.type === "send_message") {
                pending.event.browserResult = {
                  ...pending.event.browserResult,
                  accepted: true,
                };
              }
              trial.observation = result.observation;
              trial.lease = result.lease;
              trial.cycle = pending;
              trial.pending = null;
              event(trial, {
                kind: "perception",
                stage: "handoff",
                opening: isOpening,
                actionId: pending.actionId,
                decision: result.decision,
                diagnostic: {
                  modelCalls: result.state.calls,
                  activeMs: result.state.activeMs,
                  decisions: result.state.decisions,
                  samples: result.state.samples,
                },
                page: result.page,
              });
              trial.lastConfirmedObservationId = event(trial, {
                kind: "observation",
                stage: isOpening ? "initial" : "turn",
                observation: trial.observation,
              }).id;
              trial.phase = "planning";
              await persist("The agent has handed back the turn.");
            } catch (e) {
              if (pending.action?.type === "reset" && e.diagnostic)
                event(trial, {
                  kind: "reset",
                  stage: "unconfirmed",
                  diagnostic: {
                    verified: false,
                    reason: e.message,
                    modelCalls: e.diagnostic.modelCalls,
                    formatErrors: e.diagnostic.decisions.filter(
                      (d) => d.state === "invalid",
                    ),
                  },
                });
              if (e.diagnostic)
                event(trial, {
                  kind: "perception",
                  stage: "unconfirmed",
                  opening: isOpening,
                  actionId: pending.actionId,
                  diagnostic: e.diagnostic,
                });
              throw e;
            }
          }
          if (trial.actionCount >= config.maxTurns) {
            throw new EvalError(
              "ACTION_LIMIT",
              "The scenario did not finish within its action limit.",
            );
          }
          check();
          await persist(
            `Simulated user · choosing action ${trial.actionCount + 1}`,
          );
          const observation = trial.observation;
          const action =
            mode === "demo"
              ? demoAction(test, observation, trial.events)
              : await withRepair(
                  (repair) =>
                    model(
                      config,
                      key,
                      config.simulatorModel,
                      SIMULATOR_PROMPT,
                      leanHistory(
                        simulatorContext(
                          test,
                          trial,
                          observation,
                          config.maxTurns,
                          config.contextBudget,
                        ),
                      ),
                      trialSignal,
                      { role: "simulator", repair },
                    ),
                  validateAction,
                  { budget: config.repairAttempts ?? 2 },
                );
          check();
          const actionLease = guardAction(trial.lease, action, observation);
          const stable = await browser.checkLease(actionLease);
          if (!stable.valid) {
            await reobserve(stable.reason);
            continue;
          }
          if (action.type === "finish") {
            trial.stopReason = action.reason || "The simulated user finished.";
            event(trial, { kind: "finish", message: trial.stopReason });
            trial.phase = "judging";
            break;
          }
          const beforePage = await browser.observe(),
            actionId = uid();
          const actionEvent = event(trial, {
            kind: "action",
            action,
            actionId,
            executed: false,
          });
          trial.actionCount++;
          trial.pending = {
            ...cycle(beforePage, action, actionId),
            event: actionEvent,
            actionFrame: action.ref?.match(/^f(\d+):/)
              ? Number(action.ref.match(/^f(\d+):/)[1])
              : Number(profile.frameId || 0),
          };
          if (action.type === "wait") {
            trial.phase = "waiting";
            await persist("Waiting as requested by the simulated user…");
            await call(() => delay(1000, trialSignal));
            actionEvent.executed = true;
            trial.pending.receipt = {
              status: "done",
              result: { waited: true },
            };
            continue;
          }
          trial.phase = "acting";
          await persist("Acting on the chat page…");
          check();
          let receipt;
          try {
            receipt = await browser.command("act", {
              action,
              actionId,
              ...(browser.adaptive ? { beforePage } : {}),
              lease: actionLease,
              semantic: true,
            });
          } catch (e) {
            scope.check();
            if (
              [
                "BROWSER_TIMEOUT",
                "EXECUTOR_FORMAT",
                "NATIVE_INPUT",
                "DRAFT",
                "DRAFT_CHANGED",
                "SETUP",
                "SEND_CONTROL",
                "PAGE_CHANGED",
                "PAGE_PERMISSION",
                "API_ERROR",
                "API_TIMEOUT",
                "API_NETWORK",
                "MODEL_FORMAT",
              ].includes(e.code)
            )
              throw e;
            try {
              receipt = await browser.command("receipt", {
                actionId,
                actionFrame: trial.pending.actionFrame,
              });
            } catch {}
            if (receipt?.status !== "done")
              throw new EvalError(
                "ACTION_UNCERTAIN",
                "The action acknowledgement was lost and no completed receipt was available. No action was replayed.",
              );
            event(trial, {
              kind: "note",
              message:
                "Recovered the acknowledgement from the page receipt without repeating the action.",
            });
          }
          if (receipt.status === "stale") {
            actionEvent.cancelled = true;
            trial.actionCount--;
            await reobserve(receipt.reason || "The observed page changed.");
            continue;
          }
          if (receipt.status !== "done")
            throw new EvalError(
              "ACTION_UNCERTAIN",
              "The page did not acknowledge the action. It will not be replayed.",
            );
          actionEvent.browserResult = receipt.result;
          actionEvent.executed = true;
          trial.pending.receipt = receipt;
          trial.phase = "waiting";
          await persist("Observing what the agent does next…");
        }
        if (trial.phase === "judging") {
          check();
          await persist("Judging the confirmed conversation and UI evidence…");
          const rawEvidence = judgingEvidence(trial.events);
          const judgedEvents =
            mode === "demo" ? rawEvidence : leanEvidence(rawEvidence);
          const budget = config.contextBudget || 24000;
          // Demo mode judges deterministically and must never call the model.
          const overBudget =
            mode !== "demo" && JSON.stringify(judgedEvents).length > budget;
          const events = overBudget
            ? await compactEvents(
                judgedEvents,
                config,
                key,
                trialSignal,
                budget,
              )
            : judgedEvents;
          trial.verdict =
            mode === "demo"
              ? validateVerdict(
                  demoJudge(test, rubrics[test.id], judgedEvents),
                  rubrics[test.id],
                  events,
                )
              : await withRepair(
                  (repair) =>
                    model(
                      config,
                      key,
                      config.judgeModel || config.simulatorModel,
                      overBudget ? JUDGE_CONDENSED_PROMPT : JUDGE_PROMPT,
                      {
                        scenario: test.scenario,
                        expected: test.expected,
                        rubric: rubrics[test.id],
                        stopReason: trial.stopReason,
                        events,
                      },
                      trialSignal,
                      { role: "judge", repair },
                    ),
                  (raw) => validateVerdict(raw, rubrics[test.id], events),
                  { budget: config.repairAttempts ?? 2 },
                );
          trial.status = trial.verdict.status;
          trial.phase = "done";
        }
        completeTrial(trial);
      } catch (raw) {
        const e = scope.signal.aborted ? abortError(scope.signal) : raw;
        // Page/transport failures withdraw trust. Stops and scored failures do not.
        if (invalidatesWarmup(e.code))
          await forgetWarmup(run.pretest.memoryKey);
        const reason = outcomeReason(e, trial.phase);
        event(trial, { kind: "outcome", ...reason });
        const blocked = blocksRemaining(e, trial);
        completeTrial(trial, reason);
        if (blocked) ending = e;
      } finally {
        scope.close();
        await Promise.allSettled([...nativeSessions].map((s) => s.close()));
        nativeSessions.clear();
        scope = null;
      }
      run.cursor++;
      run.progress.done = run.cursor;
      run.presentation = {
        kind: "trial_result",
        trialId: trial.id,
        status: trial.status,
        name: trial.name,
        remaining: run.progress.total - run.cursor,
      };
      await persist(
        ending ? "Finishing results…" : `Trial finished · ${trial.status}`,
      );
      if (!ending && config.actionPace !== "fast") await delay(1500, signal);
      delete run.presentation;
      trial = null;
      if (ending) break;
    }
    finishRun(run, {
      reason: ending ? outcomeReason(ending) : null,
      stopped: ["STOPPED", "PANEL_CLOSED"].includes(ending?.code),
    });
    await persist("Run finished.");
    return run;
  } catch (e) {
    scope?.close();
    scope = null;
    ending = signal?.aborted ? abortError(signal) : e;
    finishRun(run, {
      reason: outcomeReason(ending, trial?.phase),
      stopped: ["STOPPED", "PANEL_CLOSED"].includes(ending.code),
    });
    await persist("Run finished.");
    return run;
  } finally {
    await Promise.allSettled([...nativeSessions].map((s) => s.close()));
  }
}

function sameOpening(before, current) {
  const signature = (p) =>
    JSON.stringify(
      p.frames.map((f) => [
        f.frameId,
        f.documentId,
        f.editor,
        f.nodes.map((n) => [n.ref, n.stamp]),
        f.controls.map((c) => [c.ref, c.stamp]),
      ]),
    );
  return signature(before) === signature(current);
}
