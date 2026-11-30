import { describe, expect, it } from "vitest"
import { createAppWithCors } from "../boot/create-app.js"
import { effectiveCorsOrigins } from "./cors-config.js"

describe("effectiveCorsOrigins", () => {
  it("1. missing/invalid publicBaseUrl → same as parseCorsOrigins (including single string)", () => {
    expect(effectiveCorsOrigins(undefined, undefined)).toEqual(["http://localhost:5173"])
    expect(effectiveCorsOrigins("", undefined)).toEqual(["http://localhost:5173"])
    expect(effectiveCorsOrigins("https://a.example.com", undefined)).toBe("https://a.example.com")
    expect(effectiveCorsOrigins(undefined, "not-an-origin")).toEqual(["http://localhost:5173"])
  })

  it('2. parseCorsOrigins returned "*" → returns "*"', () => {
    expect(effectiveCorsOrigins("*", "https://public.example.com")).toBe("*")
  })

  it("3. unions public origin without duplicates, existing first", () => {
    expect(
      effectiveCorsOrigins("http://localhost:5173,https://a.example.com", "https://b.example.com"),
    ).toEqual(["http://localhost:5173", "https://a.example.com", "https://b.example.com"])
    expect(
      effectiveCorsOrigins("https://a.example.com", "https://a.example.com"),
    ).toEqual(["https://a.example.com"])
  })

  it("4. undefined rawCorsOrigins + publicBaseUrl → default localhost + public", () => {
    expect(effectiveCorsOrigins(undefined, "https://public.example.com")).toEqual([
      "http://localhost:5173",
      "https://public.example.com",
    ])
  })
})

describe("viewer CORS", () => {
  const origin = "https://allowed.example"
  const identity =
    "x-drive-coding-viewer-id, acp-connection-id, x-drive-coding-agent, x-drive-coding-scope"

  it.each(["GET", "POST", "DELETE"])("preserves %s preflight and the caller headers", async (method) => {
    const app = createAppWithCors({ corsOrigins: [origin] })
    const response = await app.request("/fixture", {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": method,
        "Access-Control-Request-Headers": identity,
      },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin)
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBe("true")
    expect(response.headers.get("Access-Control-Allow-Methods")).toContain(method)
    expect(response.headers.get("Access-Control-Allow-Headers")?.split(/,\s*/)).toEqual(
      identity.split(", "),
    )
  })

  it("exposes viewer headers to the configured origin", async () => {
    const app = createAppWithCors({ corsOrigins: [origin] })
    app.get("/fixture", (c) => c.json({ ok: true }))
    const response = await app.request("/fixture", { headers: { Origin: origin } })
    const headers = response.headers.get("Access-Control-Expose-Headers")?.split(/,\s*/)
    expect(headers).toEqual(
      expect.arrayContaining([
        "X-Drive-Coding-Viewer-Api",
        "X-Drive-Coding-Viewer-Id",
        "Acp-Connection-Id",
      ]),
    )
    const denied = await app.request("/fixture", { headers: { Origin: "https://foreign.example" } })
    expect(denied.headers.get("Access-Control-Allow-Origin")).toBeNull()
  })
})
