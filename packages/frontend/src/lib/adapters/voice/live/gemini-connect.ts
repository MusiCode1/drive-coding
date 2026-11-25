import type { LiveConnectOpts } from "@drive-coding/core/voice/live-types"
import { GoogleGenAI, type Session } from "@google/genai"
import { liveInfo, liveNoteEmptyGemini, liveWarn } from "../../../util/live-log.js"
import { describeGeminiMessage, type GeminiMessage, normalizeGeminiFrame } from "./gemini-frames.js"

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000

export function connectGeminiSession(opts: LiveConnectOpts): Promise<Session> {
  const resumption = opts.providerConfig.sessionResumption
  const redactsTransportDetails =
    typeof resumption === "object" && resumption !== null && "handle" in resumption
  const client = new GoogleGenAI({ apiKey: opts.credential })

  return new Promise((resolve, reject) => {
    let state: "pending" | "ready" | "failed" = "pending"
    const failOnce = (error: unknown): void => {
      if (state !== "pending") return
      state = "failed"
      clearTimeout(timer)
      reject(error)
    }
    // NBug17: the SDK can report a terminal event without settling its promise.
    const timeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    const timer = setTimeout(
      () => failOnce(new Error(`live connect timed out after ${timeoutMs}ms`)),
      timeoutMs,
    )
    const accept = (session: Session): void => {
      if (state === "failed") {
        // The SDK may finish setup after the caller has moved on.
        try {
          session.close()
        } catch {
          // The transport may already have closed.
        }
        return
      }
      state = "ready"
      clearTimeout(timer)
      resolve(session)
    }

    try {
      void client.live
        .connect({
          model: opts.model,
          config: opts.providerConfig,
          callbacks: {
            onopen: () => {
              if (state !== "failed") liveInfo("socket-open")
            },
            onmessage: (message) => {
              if (state === "failed") return
              const events = normalizeGeminiFrame(message as GeminiMessage)
              if (events.length === 0) {
                const sc = (message as GeminiMessage).serverContent
                const raw = describeGeminiMessage(message)
                liveNoteEmptyGemini(Object.keys(message as object), {
                  sc: sc ? Object.keys(sc).join(",") : "",
                  gen: sc?.generationComplete === true,
                  turn: sc?.turnComplete === true,
                  inN: sc?.inputTranscription?.text?.length ?? 0,
                  outN: sc?.outputTranscription?.text?.length ?? 0,
                  parts: sc?.modelTurn?.parts?.length ?? 0,
                  ...raw,
                })
              }
              for (const event of events) {
                opts.onEvent(event)
              }
            },
            onerror: (err: ErrorEvent) => {
              liveWarn("socket-error", {
                message: redactsTransportDetails ? undefined : String(err?.message ?? err),
              })
              opts.onEvent({ type: "error", message: String(err?.message ?? err) })
              failOnce(new Error(String(err?.message ?? err)))
            },
            onclose: (evt: { reason?: string; code?: number }) => {
              liveInfo("socket-close", {
                code: evt?.code,
                reason: redactsTransportDetails ? undefined : evt?.reason,
              })
              opts.onEvent({ type: "closed", reason: evt?.reason, code: evt?.code })
              failOnce(new Error(evt?.reason ?? "live session closed before it was ready"))
            },
          },
        })
        .then(accept, failOnce)
    } catch (error) {
      failOnce(error)
    }
  })
}
