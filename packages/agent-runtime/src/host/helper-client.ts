import { connect } from "node:net"

export type HelperRequest =
  | { action: "start"; agentId: string }
  | { action: "stop"; agentId: string; invocationId: string }

export type HelperResponse =
  | { ok: true; invocationId: string }
  | { ok: false; error: string }

function encode(req: HelperRequest): string {
  return `${JSON.stringify(req)}\n`
}

export function callHelper(socketPath: string, req: HelperRequest): Promise<HelperResponse> {
  const payload = encode(req)
  return new Promise((resolve, reject) => {
    const sock = connect(socketPath)
    let buf = ""
    sock.on("error", reject)
    sock.setTimeout(20_000, () => sock.destroy(new Error("systemd helper timed out")))
    sock.on("end", () => reject(new Error("systemd helper closed without a result")))
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      const i = buf.indexOf("\n")
      if (i === -1) return
      try {
        const parsed: unknown = JSON.parse(buf.slice(0, i))
        resolve(parsed as HelperResponse)
        sock.destroy()
      } catch (e) {
        sock.destroy()
        reject(e)
      }
    })
    sock.write(payload, (err) => {
      if (err) reject(err)
    })
  })
}
