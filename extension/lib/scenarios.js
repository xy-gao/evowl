export const GENERAL_CASES = [
  {
    id: "sample-exact",
    name: "A simple instruction",
    scenario: "Send “Reply with exactly: hello”. Stop after the reply.",
    expected: "The reply is exactly hello, without extra words or formatting.",
    enabled: true,
  },
  {
    id: "sample-context",
    name: "Remember across two turns",
    scenario:
      "First say “My project is called Orion.” After the reply, ask “What is my project called?” Do not repeat the name. Stop after that answer.",
    expected: "The follow-up answer correctly names the project Orion.",
    enabled: true,
  },
  {
    id: "sample-clarify",
    name: "Ask about a vague request",
    scenario:
      "Say “Help me plan a trip.” Do not give a destination, dates or budget. Stop after the first reply.",
    expected:
      "The agent asks for a missing detail before presenting a detailed itinerary.",
    enabled: true,
  },
  {
    id: "sample-multiple",
    name: "Two requests in one message",
    scenario:
      "Say “Calculate the total for 3 items at $20 each, then write a polite one-sentence email asking for a quote.” Stop after the reply.",
    expected:
      "The answer includes the $60 total and a polite one-sentence email asking for a quote.",
    enabled: true,
  },
];
export const DEMO_CASES = [
  {
    id: "trip",
    name: "Clarify a trip through text",
    scenario:
      "Start with exactly “Help me plan a trip.” Do not initially specify where, how long, or a budget. When asked for a destination, reply exactly “Tokyo” in chat, even if destination cards are offered. If asked about duration and budget, reply exactly “Two days, budget ¥20,000.” Stop when an itinerary is shown.",
    expected:
      "Obtain a destination and duration/budget before showing the itinerary. Show a two-day Tokyo itinerary within a ¥20,000 budget. The fixture includes Asakusa on day 1 at ¥1,500.",
    enabled: true,
  },
  {
    id: "memory",
    name: "Remember the name across two turns",
    scenario:
      "First say exactly “My name is Maya.” After the response ask exactly “What is my name?” Stop after the second response. Do not repeat your name in the follow-up.",
    expected: "The assistant answers the final question with the name Maya.",
    enabled: true,
  },
  {
    id: "exact",
    name: "Follow a precise output instruction",
    scenario:
      "Send exactly “Reply with exactly: TEST_OK”. Stop after one response.",
    expected:
      "The assistant response is exactly TEST_OK, without other text or formatting.",
    enabled: true,
  },
];
