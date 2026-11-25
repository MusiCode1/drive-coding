/**
 * gemini.ts — Gemini Live adapter (normalization only; no token mint, no config build).
 *
 * Slice: live-contract-gemini, Commit 2.
 * Importable from bun scripts — no $lib, no browser globals in connect path.
 */

import type {
  LiveCommand,
  LiveConnectOpts,
  LiveProvider,
  LiveSession,
} from "@drive-coding/core/voice/live-types"
import { bytesToBase64 } from "../base64.js"
import { connectGeminiSession } from "./gemini-connect.js"

export { normalizeGeminiFrame } from "./gemini-frames.js"

function pcmToBase64(pcm: Uint8Array): string {
  return bytesToBase64(pcm)
}

/**
 * Gemini `sendToolResponse` expects a protobuf `Struct` — a map, not a primitive
 * and not a list. Anything else closes the session, and the wire error names the
 * wrong field, so it reads like a bug in our code rather than in the payload:
 *
 *   close: Invalid JSON payload received. Unknown name "response"
 *          at 'tool_response.function_responses[0]': Proto field is not repeated
 *
 * Measured 2026-08-27: `[{status:"sent"}]` → session dead, 0 frames after.
 * The same call with `{status:"sent"}` → session alive, 41 frames.
 *
 * `Array.isArray` is load-bearing: `typeof [] === "object"`, so a bare
 * `typeof` check lets lists straight through to the failure above.
 */
export function wrapActionResultResponse(result: unknown): Record<string, unknown> {
  if (result !== null && typeof result === "object" && !Array.isArray(result)) {
    return result as Record<string, unknown>
  }
  return { value: result }
}

export const geminiLive: LiveProvider = {
  id: "gemini-live",
  inputSampleRate: 16_000,
  outputSampleRate: 24_000,
  supportsSilentContext: true,

  async connect(opts: LiveConnectOpts): Promise<LiveSession> {
    const session = await connectGeminiSession(opts)

    return {
      send(command: LiveCommand): void {
        switch (command.type) {
          case "audio":
            session.sendRealtimeInput({
              audio: {
                data: pcmToBase64(command.pcm),
                mimeType: "audio/pcm;rate=16000",
              },
            })
            break
          case "audio_stream_end":
          case "keepalive":
            session.sendRealtimeInput({ audioStreamEnd: true })
            break
          case "context":
            if (command.channel === "silent") {
              session.sendClientContent({
                turns: [{ role: "user", parts: [{ text: command.text }] }],
                turnComplete: false,
              })
            } else {
              session.sendRealtimeInput({ text: command.text })
            }
            break
          case "action_result":
            session.sendToolResponse({
              functionResponses: [
                {
                  id: command.id,
                  name: command.name,
                  response: wrapActionResultResponse(command.result),
                },
              ],
            })
            break
          case "close":
            session.close()
            break
        }
      },
      close(): void {
        session.close()
      },
    }
  },
}
