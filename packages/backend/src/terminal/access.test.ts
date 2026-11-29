import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { describe, expect, it } from "vitest"
import { createTerminalAccessVerifier } from "./access.js"

const baseConfig = {
  terminal: {
    enabled: true,
    accessTeamDomain: "team.cloudflareaccess.com",
    audience: "aud-test",
    allowedUsers: ["user@test"],
  },
  publicBaseUrl: "https://app.example",
}

async function sign(
  privateKey: Parameters<SignJWT["sign"]>[0],
  extra?: { email?: string; exp?: string },
): Promise<string> {
  const b = new SignJWT({ email: extra?.email ?? "user@test" })
    .setProtectedHeader({ alg: "RS256", kid: "t1" })
    .setIssuer("https://team.cloudflareaccess.com")
    .setAudience("aud-test")
  if (extra?.exp === "omit") {
    return b.sign(privateKey)
  }
  return b.setExpirationTime(extra?.exp ?? "2h").sign(privateKey)
}

describe("terminal access JWT", () => {
  it("GET allows missing Origin (same-origin)", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const v = createTerminalAccessVerifier(baseConfig, { testJwks: { keys: [jwk] } })
    const jwt = await sign(privateKey)
    const r = await v.verifyHttpGet({ "Cf-Access-Jwt-Assertion": jwt }, undefined)
    expect(r).toMatchObject({ email: "user@test" })
  })

  it("GET rejects foreign Origin when present", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const v = createTerminalAccessVerifier(baseConfig, { testJwks: { keys: [jwk] } })
    const jwt = await sign(privateKey)
    const r = await v.verifyHttpGet({ "Cf-Access-Jwt-Assertion": jwt }, "https://evil.example")
    expect(r).toMatchObject({ status: 403 })
  })

  it("POST requires Origin", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const v = createTerminalAccessVerifier(baseConfig, { testJwks: { keys: [jwk] } })
    const jwt = await sign(privateKey)
    const r = await v.verifyHttpWrite({ "Cf-Access-Jwt-Assertion": jwt }, undefined)
    expect(r).toMatchObject({ status: 403, message: "origin mismatch" })
  })

  it("empty allowlist denies everyone", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const v = createTerminalAccessVerifier(
      { ...baseConfig, terminal: { ...baseConfig.terminal, allowedUsers: [] } },
      { testJwks: { keys: [jwk] } },
    )
    const jwt = await sign(privateKey)
    const r = await v.verifyHttpWrite({ "Cf-Access-Jwt-Assertion": jwt }, "https://app.example")
    expect(r).toMatchObject({ status: 403 })
  })

  it("rejects token without exp", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const v = createTerminalAccessVerifier(baseConfig, { testJwks: { keys: [jwk] } })
    const jwt = await sign(privateKey, { exp: "omit" })
    const r = await v.verifyHttpWrite({ "Cf-Access-Jwt-Assertion": jwt }, "https://app.example")
    expect(r).toMatchObject({ status: 401, message: "missing exp" })
  })

  it("rejects expired claims, unrelated keys and identities missing from the allowlist", async () => {
    const trusted = await generateKeyPair("RS256")
    const unrelated = await generateKeyPair("RS256")
    const jwk = { ...(await exportJWK(trusted.publicKey)), alg: "RS256", kid: "t1" }
    const verify = createTerminalAccessVerifier(baseConfig, { testJwks: { keys: [jwk] } })
    const expired = new SignJWT({ email: "user@test" })
      .setProtectedHeader({ alg: "RS256", kid: "t1" })
      .setIssuer("https://team.cloudflareaccess.com")
      .setAudience("aud-test")
      .setExpirationTime(1)
    const upgrade = (token: string) =>
      verify.verifyWs({ "Cf-Access-Jwt-Assertion": token }, "https://app.example")

    expect(await upgrade(await expired.sign(trusted.privateKey))).toMatchObject({
      status: 401,
      message: "token expired",
    })
    expect(await upgrade(await sign(unrelated.privateKey))).toMatchObject({ status: 401 })
    expect(await upgrade(await sign(trusted.privateKey, { email: "other@test" }))).toMatchObject({
      status: 403,
    })
    const withoutEmail = await new SignJWT({ sub: "user@test" })
      .setProtectedHeader({ alg: "RS256", kid: "t1" })
      .setIssuer("https://team.cloudflareaccess.com")
      .setAudience("aud-test")
      .setExpirationTime("2h")
      .sign(trusted.privateKey)
    expect(await upgrade(withoutEmail)).toMatchObject({ status: 401, message: "missing identity" })
  })
})
