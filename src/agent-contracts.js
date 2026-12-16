import { z } from "zod";
// MV3 forbids dynamic code generation, including Zod's optional JIT probe.
z.config({ jitless: true });
export const object = z.object({}).passthrough();
export const schemas = {
  setup: z
    .object({
      type: z.enum([
        "bind",
        "open_menu",
        "need_help",
        "wait",
        "scroll",
        "focus",
      ]),
    })
    .passthrough(),
  composer: z
    .object({
      type: z.enum([
        "wait",
        "focus",
        "rewrite",
        "key",
        "submit",
        "context",
        "editor",
        "blocked",
      ]),
      reason: z.string(),
    })
    .passthrough(),
  observer: z.object({
    state: z.enum(["working", "user_turn", "uncertain", "blocked", "inspect"]),
    submission: z.enum(["accepted", "unknown", "rejected", "not_applicable"]),
    confidence: z.enum(["high", "low"]),
    reason: z.string(),
    responseRefs: z.array(z.string()),
    watchRefs: z.array(z.string()),
    evidence: z.array(z.string()),
    readRefs: z.array(z.string()).optional(),
    retryAfterMs: z.number().optional(),
  }),
  simulator: z.discriminatedUnion("type", [
    z.object({ type: z.literal("send_message"), text: z.string().min(1) }),
    z.object({
      type: z.enum(["wait", "finish"]),
      reason: z.string().optional(),
    }),
  ]),
  rubric: z.object({
    criteria: z.array(z.object({ id: z.string(), description: z.string() })),
  }),
  judge: z.object({
    summary: z.string(),
    criteria: z.array(
      z.object({
        id: z.string(),
        status: z.enum(["pass", "fail", "insufficient_evidence"]),
        reason: z.string(),
        evidence: z.array(z.string()),
      }),
    ),
  }),
  connection: object,
};
export const ENGINE = {
  name: "Vercel AI SDK",
  version: "7.1.1",
  provider: "@ai-sdk/openai-compatible 3.0.100",
};
