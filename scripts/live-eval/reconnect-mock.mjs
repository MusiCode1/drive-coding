/** Offline provider for the same engine, mint helper and probe assertions. */
export function mockTransport({ mode, keepalive, local, number }) {
  let attempt = 0
  let firstEvents
  const timers = new Set()
  function schedule(delay, callback) {
    const timer = setTimeout(() => {
      timers.delete(timer)
      callback()
    }, delay)
    timers.add(timer)
  }
  const end = { type: "turn_done", role: "assistant" }
  const emitText = (emit, text) =>
    emit({ type: "transcript", role: "assistant", text, final: false })
  return {
    provider: {
      id: "probe-mock",
      inputSampleRate: 16_000,
      outputSampleRate: 24_000,
      supportsSilentContext: true,
    },
    env: { GEMINI_API_KEY: "synthetic-probe-key" },
    createClient: () => ({
      authTokens: { create: async () => ({ name: "synthetic-probe-token" }) },
    }),
    async connect({ onEvent: emit, providerConfig }) {
      const id = ++attempt
      if (mode === "bad-handle" && id === 2) {
        if (providerConfig.sessionResumption.handle !== "invalid-probe-checkpoint") {
          throw new Error("corrupted checkpoint did not reach provider")
        }
        emit({ type: "closed", code: 1008, reason: "BidiGenerateContent session not found" })
        throw new Error("setup rejected")
      }
      if (id === 1) firstEvents = emit
      emit({ type: "session_started" })
      if (local === "before-question" && id === 2) {
        emitText(emit, String(number))
        schedule(80, () => emit(end))
      }
      return {
        close() {
          emit({ type: "closed", code: 1000 })
        },
        send(command) {
          if (command.type !== "context" || command.channel !== "speakable") return
          if (id === 1) {
            // The correct number in the first connection must never count on recall.
            emitText(emit, String(number))
            emit(end)
            emit({ type: "resumption", handle: "synthetic-checkpoint", resumable: true })
            if (mode === "idle" && !keepalive) {
              schedule(60, () => emit({ type: "closed", code: 1008, reason: "client inactivity" }))
            }
            if (mode === "long") {
              schedule(5_100, () => emit({ type: "go_away", timeLeftMs: 3_000 }))
            }
          } else {
            if (command.text.includes(String(number)))
              throw new Error("question includes the answer")
            if (local === "stale-only") emitText(firstEvents, String(number))
            if (local === "missing-reply") return
            if (local === "positive") {
              const digits = String(number)
              emitText(emit, digits.slice(0, 2))
              emitText(emit, ` ${digits.slice(2)}.`)
            } else if (local === "stale-only") {
              emitText(emit, String(number === 1_000 ? 1_001 : 1_000))
            }
            emit(end)
          }
        },
      }
    },
    kill() {
      firstEvents({ type: "error", message: "synthetic socket interruption" })
      firstEvents({ type: "closed", code: 1006 })
    },
    cleanup() {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}
