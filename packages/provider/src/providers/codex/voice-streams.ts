/**
 * voice-streams.ts — the codex voice mapping (voice-wire.ts) as a pair of NDJSON line streams, so the
 * connection only plugs them between itself and codex-acp.
 *
 * Slice: codex-voice-poc.
 */

import { randomUUID } from "node:crypto"
import { Transform, type TransformCallback } from "node:stream"
import { StringDecoder } from "node:string_decoder"
import { createVoiceAttempts, type VoiceRpcReply } from "./voice-attempts.js"
import { createCodexVoiceWire } from "./voice-wire.js"

function lineTransform(map: (line: string) => string[]): Transform {
  let buffer = ""
  const decoder = new StringDecoder("utf8")
  return new Transform({
    transform(chunk: Buffer | string, _enc: BufferEncoding, done: TransformCallback) {
      buffer += typeof chunk === "string" ? decoder.end() + chunk : decoder.write(chunk)
      let idx = buffer.indexOf("\n")
      while (idx !== -1) {
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 1)
        if (line.length > 0) for (const out of map(line)) this.push(`${out}\n`)
        idx = buffer.indexOf("\n")
      }
      done()
    },
    flush(done: TransformCallback) {
      buffer += decoder.end()
      if (buffer.length > 0) for (const out of map(buffer)) this.push(`${out}\n`)
      buffer = ""
      done()
    },
  })
}

/** `toAgent`: FE→codex-acp. `fromAgent`: codex-acp→FE. Both share one mapping state. */
export function createCodexVoiceStreams(): { toAgent: Transform; fromAgent: Transform } {
  const wire = createCodexVoiceWire()
  const pending = new Map<string, (reply: VoiceRpcReply) => void>()
  const attempts = createVoiceAttempts((method, params) => {
    if (toAgent.destroyed) {
      return Promise.resolve({ error: { code: -32000, message: "Voice provider disconnected" } })
    }
    const id = `drive-voice-${randomUUID()}`
    return new Promise<VoiceRpcReply>((resolve) => {
      pending.set(id, resolve)
      toAgent.push(`${wire.toAgent(JSON.stringify({ jsonrpc: "2.0", id, method, params }))}\n`)
    })
  })
  const toAgent = lineTransform((line) => {
    if (line.includes("_drive/voice/")) {
      const request = parseFrame(line)
      if (
        request?.id != null &&
        typeof request.method === "string" &&
        attempts.handles(request.method)
      ) {
        const { id, method, params } = request
        void attempts.handle(method, params).then((reply) => {
          if (!fromAgent.destroyed && !fromAgent.readableEnded) {
            fromAgent.push(`${JSON.stringify({ jsonrpc: "2.0", id, ...reply })}\n`)
          }
        })
        return []
      }
    }
    return [wire.toAgent(line)]
  })
  const fromAgent = lineTransform((line) => {
    if (line.includes('"drive-voice-')) {
      const frame = parseFrame(line)
      if (frame && typeof frame.id === "string" && frame.method === undefined) {
        const reply = pending.get(frame.id)
        if (reply) {
          const response = voiceReply(frame)
          if (response) {
            pending.delete(frame.id)
            reply(response)
          }
          return []
        }
      }
    }
    return wire.fromAgent(line)
  })
  const dispose = () => {
    attempts.dispose()
    for (const resolve of pending.values()) {
      resolve({ error: { code: -32000, message: "Voice provider disconnected" } })
    }
    pending.clear()
  }
  toAgent.once("close", dispose)
  fromAgent.once("close", dispose)
  return { toAgent, fromAgent }
}

type Frame = {
  jsonrpc?: string
  id?: string | number
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

function voiceReply(frame: Frame): VoiceRpcReply | undefined {
  if (frame.jsonrpc !== "2.0" || "result" in frame === "error" in frame) return undefined
  if ("result" in frame) return { result: frame.result }
  if (typeof frame.error?.code === "number" && typeof frame.error.message === "string") {
    return { error: frame.error }
  }
  return undefined
}

function parseFrame(line: string): Frame | undefined {
  try {
    const frame: unknown = JSON.parse(line)
    return typeof frame === "object" && frame !== null ? (frame as Frame) : undefined
  } catch {
    return undefined
  }
}
