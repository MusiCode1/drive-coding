/** Parse client JSON control frames (text or Buffer, isBinary=false). */
export function parseTerminalWsControl(
  raw: unknown,
):
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "ack"; bytes: number }
  | undefined {
  const text =
    typeof raw === "string"
      ? raw
      : raw instanceof Buffer
        ? raw.toString("utf8")
        : raw instanceof Uint8Array
          ? new TextDecoder().decode(raw)
          : undefined
  if (!text) return undefined
  try {
    const msg = JSON.parse(text) as {
      type: string
      data?: string
      cols?: number
      rows?: number
      bytes?: number
    }
    if (msg.type === "input" && typeof msg.data === "string") {
      return { type: "input", data: msg.data }
    }
    if (msg.type === "resize" && typeof msg.cols === "number" && typeof msg.rows === "number") {
      return { type: "resize", cols: msg.cols, rows: msg.rows }
    }
    if (msg.type === "ack" && typeof msg.bytes === "number" && Number.isFinite(msg.bytes)) {
      return { type: "ack", bytes: msg.bytes }
    }
  } catch {
    return undefined
  }
  return undefined
}
