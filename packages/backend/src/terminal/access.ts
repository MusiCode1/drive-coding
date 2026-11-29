import type { DriveCodingConfig } from "@drive-coding/core/config/schema"
import { configDefault } from "@drive-coding/core/config/specs"
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  customFetch,
  jwtVerify,
  type JSONWebKeySet,
} from "jose"

export type TerminalAuthOk = { email: string }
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
  verifyHttp(
    headers: Headers | Record<string, string | undefined>,
    origin?: string,
  ): Promise<TerminalAuthResult>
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

function originAllowed(origin: string | undefined, allowed: string | undefined): boolean {
  if (!allowed || !origin) return false
  try {
    return new URL(allowed).origin === new URL(origin).origin
  } catch {
    return false
  }
}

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
  const allowedOrigin = config.publicBaseUrl
  const enabled = terminalFeatureActive(config)

  type KeyResolver = ReturnType<typeof createLocalJWKSet>
  let keyResolver: KeyResolver | ReturnType<typeof createRemoteJWKSet> | undefined
  if (deps?.testJwks) {
    keyResolver = createLocalJWKSet(deps.testJwks)
  } else if (team) {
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

  async function verifyToken(
    headers: Headers | Record<string, string | undefined>,
    origin?: string,
  ): Promise<TerminalAuthResult> {
    if (!enabled) return { status: 403, message: "terminal disabled" }
    if (!team || !audience) return { status: 403, message: "terminal auth not configured" }
    if (!originAllowed(origin, allowedOrigin)) return { status: 403, message: "origin mismatch" }
    const jwt = readJwtFromHeaders(headers)
    if (!jwt) return { status: 401, message: "missing access token" }
    if (!keyResolver) return { status: 403, message: "jwks unavailable" }
    try {
      const { payload } = await jwtVerify(jwt, keyResolver, {
        issuer: `https://${team}`,
        audience,
      })
      const email = typeof payload.email === "string" ? payload.email : undefined
      const sub = typeof payload.sub === "string" ? payload.sub : undefined
      const identity = email ?? sub
      if (!identity) return { status: 401, message: "missing identity" }
      if (allowedUsers.length > 0 && !allowedUsers.includes(identity)) {
        return { status: 403, message: "user not allowed" }
      }
      return { email: identity }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "invalid token"
      if (msg.toLowerCase().includes("expired")) return { status: 401, message: "token expired" }
      return { status: 401, message: "invalid token" }
    }
  }

  return {
    enabled,
    verifyHttp: verifyToken,
    verifyWs: verifyToken,
  }
}
