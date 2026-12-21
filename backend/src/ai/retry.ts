// Free-tier AI APIs (Groq, Voyage) answer 429 when a per-minute limit is hit,
// and sometimes time out: both usually pass after a short wait.
import { PermanentAiError } from "./errors.js";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Call `fn`; on a retryable failure wait `waits[i]` seconds (telling `onWait`) and call again. */
export async function withRetry<T>(fn: () => Promise<T>, onWait: (seconds: number) => Promise<unknown>, waits = [20, 40, 60]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const wait = waits[attempt];
      if (err instanceof PermanentAiError || wait === undefined) throw err;
      await onWait(wait);
      await sleep(wait * 1000);
    }
  }
}
