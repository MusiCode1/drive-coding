import type { DriveCodingConfig } from "@drive-coding/core/config/schema"
import { configDefault } from "@drive-coding/core/config/specs"
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  customFetch,
  jwtVerify,
  type JSONWebKeySet,
} from "jose"

export type TerminalAuthOk = { email: string; expiresAt: number }
export type TerminalAuthFail = { status: 401 | 403; message: string }
export type TerminalAuthResult = TerminalAuthOk | TerminalAuthFail

export type TerminalAccessDeps = {
  /**
   * Harness-only static JWKS (synthetic RSA). Same verification path as production.
   * Never set from config / env — only `CreateDepsOpts` in a dedicated test process.
   */
  testJwks?: JSONWebKeySet
  /** Injects fetch for remote JWKS (harness may serve JWKS over loopback HTTPS). */
  fetchJwks?: typeof fetch
}

export type TerminalAccessVerifier = {
  enabled: boolean
  /** GET — same-origin omits Origin; reject only when Origin is present and foreign. */
  verifyHttpGet(
    headers: Headers | Record<string, string | undefined>,
    origin?: string,
  ): Promise<TerminalAuthResult>
  /** POST / DELETE — Origin required and must match HTTPS `publicBaseUrl`. */
  verifyHttpWrite(
    headers: Headers | Record<string, string | undefined>,
    origin?: string,
  ): Promise<TerminalAuthResult>
  /** WebSocket upgrade — same as write. */
  verifyWs(
    headers: Headers | Record<string, string | undefined>,
    origin?: string,
  ): Promise<TerminalAuthResult>
}

function headerGet(
  headers: Headers | Record<string, string | undefined>,
  name: string,
): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()]
}

function readJwtFromHeaders(
  headers: Headers | Record<string, string | undefined>,
): string | undefined {
  const assertion = headerGet(headers, "Cf-Access-Jwt-Assertion")
  if (assertion) return assertion
  const cookie = headerGet(headers, "Cookie")
  if (!cookie) return undefined
  for (const part of cookie.split(";")) {
    const [k, ...rest] = part.trim().split("=")
    if (k === "CF_Authorization") return rest.join("=")
  }
  return undefined
}

function originMatches(origin: string, allowed: string): boolean {
  try {
    return new URL(allowed).origin === new URL(origin).origin
  } catch {
    return false
  }
}

function isHttpsPublicBase(url: string | undefined): boolean {
  if (!url) return false
  try {
    return new URL(url).protocol === "https:"
  } catch {
    return false
  }
}

const ACCESS_DOMAIN = /^[a-z0-9][a-z0-9.-]*\.cloudflareaccess\.com$/i

export function terminalFeatureActive(config: DriveCodingConfig): boolean {
  return Boolean(config.terminal?.enabled ?? configDefault("terminal.enabled"))
}

export function createTerminalAccessVerifier(
  config: DriveCodingConfig,
  deps: TerminalAccessDeps | undefined,
): TerminalAccessVerifier {
  const team = config.terminal?.accessTeamDomain?.trim()
  const audience = config.terminal?.audience?.trim()
  const allowedUsers = config.terminal?.allowedUsers ?? []
  const allowedOrigin = config.publicBaseUrl?.trim()
  const enabled = terminalFeatureActive(config)

  type KeyResolver = ReturnType<typeof createLocalJWKSet>
  let keyResolver: KeyResolver | ReturnType<typeof createRemoteJWKSet> | undefined
  if (deps?.testJwks) {
    keyResolver = createLocalJWKSet(deps.testJwks)
  } else if (team && ACCESS_DOMAIN.test(team)) {
    const jwksUrl = new URL("/cdn-cgi/access/certs", `https://${team}`)
    const fetchImpl = deps?.fetchJwks ?? fetch
    keyResolver = createRemoteJWKSet(jwksUrl, {
      [customFetch]: async (url, options) => {
        const res = await fetchImpl(url, {
          headers: Object.fromEntries(options.headers.entries()),
          method: options.method,
          signal: options.signal,
        })
        return res
      },
    })
  }

  function checkOrigin(
    origin: string | undefined,
    mode: "get" | "strict",
  ): TerminalAuthFail | undefined {
    if (!isHttpsPublicBase(allowedOrigin)) {
      return { status: 403, message: "terminal origin not configured" }
    }
    if (mode === "get") {
      if (origin !== undefined && origin !== "" && !originMatches(origin, allowedOrigin!)) {
        return { status: 403, message: "origin mismatch" }
      }
      return undefined
    }
    if (!origin || !originMatches(origin, allowedOrigin!)) {
      return { status: 403, message: "origin mismatch" }
    }
    return undefined
  }

  async function verifyToken(
    headers: Headers | Record<string, string | undefined>,
    origin: string | undefined,
    mode: "get" | "strict",
  ): Promise<TerminalAuthResult> {
    if (!enabled) return { status: 403, message: "terminal disabled" }
    if (!team || !audience || !ACCESS_DOMAIN.test(team)) {
      return { status: 403, message: "terminal auth not configured" }
    }
    const originErr = checkOrigin(origin, mode)
    if (originErr) return originErr

    const jwt = readJwtFromHeaders(headers)
    if (!jwt) return { status: 401, message: "missing access token" }
    if (!keyResolver) return { status: 403, message: "jwks unavailable" }
    try {
      const { payload, protectedHeader } = await jwtVerify(jwt, keyResolver, {
        issuer: `https://${team}`,
        audience,
        algorithms: ["RS256"],
      })
      if (protectedHeader.alg !== "RS256") {
        return { status: 401, message: "invalid token" }
      }
      const exp = payload.exp
      if (typeof exp !== "number" || !Number.isFinite(exp)) {
        return { status: 401, message: "missing exp" }
      }
      const email = typeof payload.email === "string" ? payload.email : undefined
      const sub = typeof payload.sub === "string" ? payload.sub : undefined
      const identity = email ?? sub
      if (!identity) return { status: 401, message: "missing identity" }
      if (!allowedUsers.includes(identity)) {
        return { status: 403, message: "user not allowed" }
      }
      return { email: identity, expiresAt: exp * 1000 }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "invalid token"
      if (msg.toLowerCase().includes("expired")) return { status: 401, message: "token expired" }
      return { status: 401, message: "invalid token" }
    }
  }

  return {
    enabled,
    verifyHttpGet: (h, o) => verifyToken(h, o, "get"),
    verifyHttpWrite: (h, o) => verifyToken(h, o, "strict"),
    verifyWs: (h, o) => verifyToken(h, o, "strict"),
  }
}
