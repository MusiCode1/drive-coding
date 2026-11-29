/**
 * Harness entry for local HTTPS + synthetic Access JWKS (browser verification prep).
 *
 * Production `bin/drive-coding.ts` calls `startBackendServer()` with no options.
 * A test/preview process may instead:
 *
 * ```ts
 * import { startBackendServer } from "./run-server.js"
 * import { exportJWK, generateKeyPair } from "jose"
 *
 * const { publicKey } = await generateKeyPair("RS256")
 * const jwk = await exportJWK(publicKey)
 * await startBackendServer({
 *   createDepsOpts: {
 *     terminalAccess: { testJwks: { keys: [{ ...jwk, alg: "RS256", kid: "h1" }] } },
 *   },
 * })
 * ```
 *
 * Optional `terminalAccess.fetchJwks` replaces global fetch for remote JWKS when
 * exercising the production code path against a loopback JWKS HTTP server.
 */
export { startBackendServer, type StartBackendServerOptions } from "./run-server.js"
