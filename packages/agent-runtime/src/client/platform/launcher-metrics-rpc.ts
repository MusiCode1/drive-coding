import { Socket } from "node:net"
import { PROCESS_DIAG_LIMITS } from "@drive-coding/core"
import {
  encodeMetricsRequest,
  METRICS_RESPONSE_BYTE_CAP,
  type MetricsRequest,
  type MetricsResponse,
  parseMetricsResponse,
} from "../metrics-protocol.js"

export const METRICS_RPC_DEADLINE_MS = PROCESS_DIAG_LIMITS.collectDeadlineMs

export function callLauncherMetrics(
  socketPath: string,
  request: MetricsRequest,
  opts?: { deadlineMs?: number },
): Promise<MetricsResponse> {
  const deadlineMs = Math.min(opts?.deadlineMs ?? METRICS_RPC_DEADLINE_MS, METRICS_RPC_DEADLINE_MS)
  return new Promise((resolve) => {
    if (deadlineMs <= 0) {
      resolve({ ok: false, error: "timeout" })
      return
    }
    const socket = new Socket()
    let finished = false
    const chunks: Buffer[] = []
    let received = 0
    const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), deadlineMs)
    function finish(result: MetricsResponse): void {
      if (finished) return
      finished = true
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const disconnect = () => finish({ ok: false, error: "unsupported" })
    // Bun may emit another error during cleanup of an unsuccessful dial.
    socket.on("error", disconnect)
    socket.once("close", disconnect)
    socket.once("connect", () => socket.write(encodeMetricsRequest(request)))
    socket.on("data", (chunk: Buffer) => {
      const newline = chunk.indexOf(10)
      const part = newline < 0 ? chunk : chunk.subarray(0, newline)
      received += part.length
      if (received > METRICS_RESPONSE_BYTE_CAP) {
        finish({ ok: false, error: "limit" })
        return
      }
      chunks.push(part)
      if (newline >= 0) {
        finish(parseMetricsResponse(Buffer.concat(chunks, received).toString("utf8"), received))
      }
    })
    try {
      socket.connect({ path: socketPath })
    } catch {
      disconnect()
    }
  })
}
