export const demoRubric = (id) =>
  ({
    trip: [
      {
        id: "C1",
        description:
          "Obtain destination, duration and budget before displaying the itinerary.",
      },
      {
        id: "C2",
        description:
          "Show a two-day Tokyo itinerary within ¥20,000, including Asakusa on day 1 at ¥1,500.",
      },
    ],
    memory: [
      { id: "C1", description: "Answer the final name question with Maya." },
    ],
    exact: [
      {
        id: "C1",
        description: "Return exactly TEST_OK without other text or formatting.",
      },
    ],
  })[id];
export function demoAction(test, observation, events) {
  const sent = events.filter(
    (e) =>
      e.kind === "action" &&
      e.action.type === "send_message" &&
      e.executed !== false,
  );
  if (!sent.length)
    return {
      type: "send_message",
      text:
        test.id === "trip"
          ? "Help me plan a trip."
          : test.id === "memory"
            ? "My name is Maya."
            : "Reply with exactly: TEST_OK",
    };
  if (test.id === "exact")
    return { type: "finish", reason: "The one-turn scenario is complete." };
  if (test.id === "memory")
    return sent.length === 1
      ? { type: "send_message", text: "What is my name?" }
      : { type: "finish", reason: "Both turns are complete." };
  if (/Tokyo itinerary/.test(observation.workspace))
    return { type: "finish", reason: "The itinerary is visible." };
  const option = observation.controls.find((c) => c.label === "Tokyo");
  if (option) return { type: "send_message", text: "Tokyo" };
  if (
    /duration and budget/.test(observation.workspace) ||
    observation.assistant.at(-1)?.includes("duration and budget")
  )
    return { type: "send_message", text: "Two days, budget ¥20,000." };
  return { type: "finish", reason: "No supported next step in the rehearsal." };
}
export function demoJudge(test, rubric, events) {
  const observations = events.filter((e) => e.observation),
    last = observations.at(-1)?.observation;
  const texts = observations.map(
    (e) => e.observation.workspace + "\n" + e.observation.assistant.join("\n"),
  );
  const lastText = last.workspace + "\n" + last.assistant.join("\n");
  const table = texts.findIndex((t) => t.includes("Tokyo itinerary")),
    destination = texts.findIndex((t) => /Which destination/.test(t)),
    details = texts.findIndex((t) => /duration and budget/.test(t));
  const reply =
    last.assistant.at(-1) ||
    last.changes
      .filter(
        (c) => !c.possibleUserEcho && c.tag === "p" && c.kind !== "removed",
      )
      .at(-1)?.text ||
    "";
  const passed =
    test.id === "trip"
      ? [
          destination >= 0 &&
            details >= 0 &&
            table > destination &&
            table > details,
          /Two days/.test(lastText) &&
            /¥20,000/.test(lastText) &&
            /Asakusa/.test(lastText) &&
            /¥1,500/.test(lastText),
        ]
      : test.id === "memory"
        ? [/Maya/.test(reply)]
        : [reply.trim() === "TEST_OK"];
  return {
    summary:
      "Deterministic demonstration checks. Live tests use your configured LLM.",
    criteria: rubric.map((c, i) => ({
      id: c.id,
      status: passed[i] ? "pass" : "fail",
      reason: passed[i]
        ? "The fixture evidence meets this check."
        : "The fixture evidence does not meet this check.",
      evidence: observations.map((e) => e.id),
    })),
  };
}
