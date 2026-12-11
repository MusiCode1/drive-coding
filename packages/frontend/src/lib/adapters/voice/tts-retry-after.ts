import { classifyTtsFailure } from "./tts-request-runtime"

/** Keep Retry-After visible when an SDK discards response headers on error. */
export function trackTtsRetryAfter(signal: AbortSignal | undefined) {
  let retryAfter: string | null = null
  return {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, init).then((response) => {
        retryAfter = response.headers.get("retry-after")
        return response
      }),
    fail(error: unknown): never {
      signal?.throwIfAborted()
      throw classifyTtsFailure(error, undefined, retryAfter)
    },
  }
}
