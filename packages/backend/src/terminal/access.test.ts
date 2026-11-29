import { describe, expect, it } from "vitest"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { createTerminalAccessVerifier } from "./access.js"

describe("terminal access JWT", () => {
  it("rejects missing token", async () => {
    const v = createTerminalAccessVerifier(
      {
        terminal: {
          enabled: true,
          accessTeamDomain: "team.cloudflareaccess.com",
          audience: "aud-test",
          allowedUsers: ["a@example.com"],
        },
        publicBaseUrl: "https://app.example",
      },
      { testJwks: { keys: [] } },
    )
    const r = await v.verifyHttp({}, "https://app.example")
    expect(r).toMatchObject({ status: 401 })
  })

  it("accepts signed token from synthetic JWKS", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const v = createTerminalAccessVerifier(
      {
        terminal: {
          enabled: true,
          accessTeamDomain: "team.cloudflareaccess.com",
          audience: "aud-test",
          allowedUsers: ["user@test"],
        },
        publicBaseUrl: "https://app.example",
      },
      { testJwks: { keys: [jwk] } },
    )
    const jwt = await new SignJWT({ email: "user@test" })
      .setProtectedHeader({ alg: "RS256", kid: "t1" })
      .setIssuer("https://team.cloudflareaccess.com")
      .setAudience("aud-test")
      .setExpirationTime("2h")
      .sign(privateKey)
    const r = await v.verifyHttp({ "Cf-Access-Jwt-Assertion": jwt }, "https://app.example")
    expect(r).toEqual({ email: "user@test" })
  })

  it("rejects other user", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const v = createTerminalAccessVerifier(
      {
        terminal: {
          enabled: true,
          accessTeamDomain: "team.cloudflareaccess.com",
          audience: "aud-test",
          allowedUsers: ["allowed@test"],
        },
        publicBaseUrl: "https://app.example",
      },
      { testJwks: { keys: [jwk] } },
    )
    const jwt = await new SignJWT({ email: "other@test" })
      .setProtectedHeader({ alg: "RS256", kid: "t1" })
      .setIssuer("https://team.cloudflareaccess.com")
      .setAudience("aud-test")
      .setExpirationTime("2h")
      .sign(privateKey)
    const r = await v.verifyHttp({ "Cf-Access-Jwt-Assertion": jwt }, "https://app.example")
    expect(r).toMatchObject({ status: 403 })
  })
})
