export type TtsFailureReason = "rate-limited" | "quota-exhausted" | "authorization" | "failed"

export class TtsRequestFailure extends Error {
  constructor(
    readonly reason: TtsFailureReason,
    readonly status?: number,
    readonly retryAfterMs?: number,
    message = reason as string,
  ) {
    super(message)
    this.name = "TtsRequestFailure"
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function parseMessage(message: string): Record<string, unknown> {
  const opening = message.indexOf("{")
  if (opening === -1) return {}
  try {
    return record(JSON.parse(message.slice(opening)))
  } catch {
    return {}
  }
}

function parseRetryAfter(header: string | null, now: number): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(header)
  return Number.isNaN(date) ? undefined : Math.max(0, date - now)
}

const pacificDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "numeric",
  day: "numeric",
})
const pacificHour = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  hour: "numeric",
  hourCycle: "h23",
})

function dailyResetDelay(now: number): number {
  const [month, day, year] = pacificDate.format(now).split("/").map(Number)
  // Gemini RPD resets at midnight Pacific: 07:00 UTC in daylight time, 08:00 otherwise.
  const sevenUtc = Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 0) + 1, 7)
  const reset = pacificHour.format(sevenUtc) === "0" ? sevenUtc : sevenUtc + 3_600_000
  return reset - now
}

export function classifyTtsFailure(
  error: unknown,
  httpStatus?: number,
  retryAfter?: string | null,
  now = Date.now(),
): TtsRequestFailure {
  if (error instanceof TtsRequestFailure) return error
  const outer = record(error)
  const message =
    typeof outer.message === "string" ? outer.message : typeof error === "string" ? error : ""
  const body = parseMessage(message)
  const inner = record(body.error)
  const detail = record(body.detail)
  const details = Array.isArray(inner.details) ? inner.details.map(record) : []
  const violations = details.flatMap((row) =>
    Array.isArray(row.violations) ? row.violations.map(record) : [],
  )
  const status =
    httpStatus ??
    (typeof outer.status === "number" ? outer.status : undefined) ??
    (typeof inner.code === "number" ? inner.code : undefined)
  const code = detail.status ?? detail.code ?? body.code ?? inner.status
  const daily = violations.some(
    (row) =>
      /per[ _-]?day/i.test(String(row.quotaId ?? "")) ||
      /per_day/i.test(String(row.quotaMetric ?? "")),
  )
  const retryInfo = details.find((row) => typeof row.retryDelay === "string")?.retryDelay
  const delaySeconds =
    typeof retryInfo === "string" ? Number(retryInfo.replace(/s$/, "")) : Number.NaN
  const delay =
    parseRetryAfter(retryAfter ?? null, now) ??
    (Number.isFinite(delaySeconds) ? Math.max(0, delaySeconds * 1000) : undefined)

  if (daily) {
    return new TtsRequestFailure("quota-exhausted", status, dailyResetDelay(now), message)
  }
  if (code === "quota_exceeded" || code === "insufficient_credits" || status === 402) {
    return new TtsRequestFailure("quota-exhausted", status, delay, message)
  }
  if (status === 401 || status === 403) {
    return new TtsRequestFailure("authorization", status, undefined, message)
  }
  if (status === 429 || code === "RESOURCE_EXHAUSTED") {
    return new TtsRequestFailure("rate-limited", status, delay, message)
  }
  return new TtsRequestFailure("failed", status, undefined, message)
}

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
