/**
 * A failure that retrying cannot fix (bad key, unknown model, missing setting).
 * The worker stops retrying the job and shows the message on the issue page.
 */
export class PermanentAiError extends Error {
  override name = "PermanentAiError";
}

/** Turn a failed HTTP response from an AI provider into a readable error. */
export async function providerError(provider: string, res: Response): Promise<Error> {
  const body = (await res.text().catch(() => "")).slice(0, 300);
  const message = `${provider} answered ${res.status}: ${body || res.statusText}`;
  // 408 timeout, 429 rate limit, 5xx: try again later. Other 4xx: our request is wrong.
  const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
  return retryable ? new Error(message) : new PermanentAiError(message);
}
