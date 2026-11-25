/**
 * http-live-token.test.ts — integration tests for live token endpoint (no network).
 */

import { addSink } from "@drive-coding/core/log"
import { Hono } from "hono"
import { describe, expect, it, vi } from "vitest"
import { mintLiveTokenForTest, registerLiveTokenHttp } from "./http-live-token.js"

const { createSpy } = vi.hoisted(() => ({ createSpy: vi.fn() }))
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    authTokens = { create: createSpy }
  },
}))

function assertNotLogged(calls: unknown, secret: string): void {
  if (
    JSON.stringify(calls, (_key, value) =>
      value instanceof Error ? value.message : value,
    ).includes(secret)
  )
    throw new Error("resumption handle was logged")
}

describe("POST /api/voice/live/token", () => {
  it("rejects logging a synthetic handle in the negative control", () => {
    const secret = "SECRET-HANDLE-7f3a"
    expect(() => assertNotLogged([[{ handle: secret }]], secret)).toThrow("handle was logged")
  })

  it.each([false, true])(
    "locks the handle in HTTP mint without logging it (failure=%s)",
    async (failure) => {
      const secret = "SECRET-HANDLE-7f3a"
      const calls: unknown[] = []
      const removeSink = addSink((entry) => calls.push(entry))
      const consoleSpies = (["log", "info", "warn", "error", "debug", "trace"] as const).map(
        (method) =>
          vi.spyOn(console, method).mockImplementation((...args) => {
            calls.push(args)
          }),
      )
      createSpy.mockReset()
      if (failure) {
        createSpy.mockRejectedValue(new Error(`Upstream rejected ${secret}`))
      } else {
        createSpy.mockResolvedValue({ name: "tokens/test-token" })
      }
      try {
        const app = new Hono()
        registerLiveTokenHttp(app, { GEMINI_API_KEY: "test-key" })
        const res = await app.request("/api/voice/live/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ systemInstruction: "test", actions: [], resumeHandle: secret }),
        })
        assertNotLogged(calls, secret)
        expect(res.status).toBe(failure ? 502 : 200)
        expect(createSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            config: expect.objectContaining({
              liveConnectConstraints: expect.objectContaining({
                config: expect.objectContaining({ sessionResumption: { handle: secret } }),
              }),
            }),
          }),
        )
      } finally {
        removeSink()
        for (const spy of consoleSpies) spy.mockRestore()
      }
    },
  )

  it("locks the same handle through the injected mint helper", async () => {
    const create = vi.fn().mockResolvedValue({ name: "tokens/test-token" })
    const result = await mintLiveTokenForTest(
      { systemInstruction: "test", actions: [], resumeHandle: "test-handle" },
      { GEMINI_API_KEY: "test-key" },
      () => ({ authTokens: { create } }),
    )
    expect(result.status).toBe(200)
    expect(
      create.mock.calls[0]?.[0].config.liveConnectConstraints.config.sessionResumption,
    ).toEqual({ handle: "test-handle" })
  })

  it("returns 503 when GEMINI_API_KEY is missing", async () => {
    const app = new Hono()
    registerLiveTokenHttp(app, {})

      const res = await app.request("/api/voice/live/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ systemInstruction: "test", actions: ["compose_prompt"] }),
      })

      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: "no-api-key" })
  })

  it("returns 400 on invalid body", async () => {
    const app = new Hono()
    registerLiveTokenHttp(app, process.env)

    const res = await app.request("/api/voice/live/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actions: ["compose_prompt"] }),
    })

    expect(res.status).toBe(400)
  })

  it("drops unknown action names silently and constraints include non-empty tools", async () => {
    const createSpy = vi.fn().mockResolvedValue({ name: "tokens/test-token" })
    const result = await mintLiveTokenForTest(
      {
        systemInstruction: "sec",
        actions: ["compose_prompt", "not_a_real_action"],
      },
      { GEMINI_API_KEY: "test-key" },
      () => ({ authTokens: { create: createSpy } }),
    )

    expect(result.status).toBe(200)
    expect(createSpy).toHaveBeenCalledOnce()

    const callConfig = createSpy.mock.calls[0]?.[0] as {
      config: {
        liveConnectConstraints: { config: { tools: { functionDeclarations: unknown[] }[] } }
      }
    }
    const tools =
      callConfig.config.liveConnectConstraints.config.tools[0]?.functionDeclarations ?? []
    expect(tools).toHaveLength(1)
    expect((tools[0] as { name: string }).name).toBe("compose_prompt")
  })
})
