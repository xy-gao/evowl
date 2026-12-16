import { EvalError } from "./core.js";

// Errors a self-correction pass can realistically fix. Format errors are also
// repaired inside the SDK; these are the role-specific semantic checks.
const REPAIRABLE = new Set([
  "MODEL_FORMAT",
  "PERCEPTION_FORMAT",
  "SIMULATOR_FORMAT",
  "JUDGE_FORMAT",
  "RUBRIC_FORMAT",
  "SETUP_FORMAT",
  "SETUP_REFERENCE",
  "EXECUTOR_FORMAT",
]);

// Run a model call and validate it. When validation fails with a repairable
// error, feed the model's own rejected output and the specific problem back so
// it can correct itself, up to `budget` retries. `call(repair)` receives
// { problem, previous } (or null on the first attempt) and should forward it to
// the model as the `repair` option.
export async function withRepair(call, validate, { budget = 2 } = {}) {
  let last = null;
  for (let attempt = 0; attempt <= budget; attempt++) {
    const raw = await call(
      attempt ? { problem: last.message, previous: last.value } : null,
    );
    try {
      return validate(raw);
    } catch (e) {
      if (!REPAIRABLE.has(e.code)) throw e;
      last = { code: e.code, message: e.message, value: raw };
    }
  }
  throw new EvalError(last.code, last.message);
}
