import { Buffer } from "node:buffer"
import { type } from "arktype"

const dimension = (min: number, max: number) =>
  type("number").narrow((value) => Number.isInteger(value) && value >= min && value <= max)

const TerminalWsControl = type({
  type: "'input'",
  data: "string",
})
  .or({ type: "'resize'", cols: dimension(2, 500), rows: dimension(1, 300) })
  .or({
    type: "'ack'",
    bytes: type("number").narrow((value) => Number.isSafeInteger(value) && value > 0),
  })

export function parseTerminalWsControl(raw: unknown): typeof TerminalWsControl.infer | undefined {
  const text =
    typeof raw === "string" ? raw : raw instanceof Buffer ? raw.toString("utf8") : undefined
  if (!text) return undefined
  try {
    const result = TerminalWsControl(JSON.parse(text))
    return result instanceof type.errors ? undefined : result
  } catch {
    return undefined
  }
}
