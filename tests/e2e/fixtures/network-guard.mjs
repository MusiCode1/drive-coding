/**
 * preload ל-bun: דוחה fetch שאינו loopback לפני הקריאה המקורית.
 * probe צפוי הוא רק GET מדויק של בדיקת הזמינות.
 * POST או נתיב אחר באותו host הוא unexpected.
 * redirect מ-loopback אל מחוץ ל-loopback נעצר לפני קריאה נוספת.
 */
import { appendFileSync } from "node:fs"

const EXPECTED = [
  { method: "GET", host: "api.elevenlabs.io", pathname: "/v1/voices" },
  { method: "GET", host: "generativelanguage.googleapis.com", pathname: "/v1beta/models" },
]
const original = globalThis.fetch.bind(globalThis)
const HOP_LIMIT = 5

function requestUrl(input) {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  if (input && typeof input === "object" && "url" in input) return String(input.url)
  return String(input)
}

function requestMethod(input, init) {
  if (init && typeof init.method === "string" && init.method !== "") return init.method.toUpperCase()
  if (input && typeof input === "object" && "method" in input && typeof input.method === "string") {
    return input.method.toUpperCase()
  }
  return "GET"
}

function isLoopback(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]"
}

function isExpected(method, hostname, pathname) {
  return EXPECTED.some((item) => item.method === method && item.host === hostname && item.pathname === pathname)
}

function logProbe(method, hostname, path, unexpected) {
  const logPath = process.env.E2E_NET_GUARD_LOG
  if (!logPath) return
  appendFileSync(logPath, `${JSON.stringify({ method, host: hostname, path, unexpected })}\n`)
}

function rejectExternal(method, hostname, path, unexpected) {
  logProbe(method, hostname, path, unexpected)
  throw new Error(unexpected ? `e2e-net-guard unexpected ${hostname}` : `e2e-net-guard probe ${hostname}`)
}

function parseTarget(raw) {
  try {
    const url = new URL(raw)
    return { hostname: url.hostname, pathname: url.pathname, path: `${url.origin}${url.pathname}` }
  } catch {
    return { hostname: "", pathname: "", path: raw }
  }
}

globalThis.fetch = async (input, init) => {
  const raw = requestUrl(input)
  const method = requestMethod(input, init)
  const target = parseTarget(raw)
  if (!isLoopback(target.hostname)) {
    rejectExternal(method, target.hostname, target.path, !isExpected(method, target.hostname, target.pathname))
  }
  const request = new Request(input, init)
  if (request.redirect !== "follow") return original(request)
  return followLoopback(request, 0)
}

async function followLoopback(request, hops) {
  if (hops > HOP_LIMIT) throw new Error("e2e-net-guard redirect limit")
  const manual = new Request(request, { redirect: "manual" })
  const response = await original(manual)
  if (response.status < 300 || response.status >= 400) return response
  const location = response.headers.get("location")
  if (location === null || location === "") return response
  let next
  try {
    next = new URL(location, request.url)
  } catch {
    rejectExternal(request.method, "", location, true)
  }
  if (!isLoopback(next.hostname)) {
    rejectExternal(request.method, next.hostname, `${next.origin}${next.pathname}`, true)
  }
  const nextRequest = new Request(next, { method: request.method, redirect: "follow" })
  return followLoopback(nextRequest, hops + 1)
}
