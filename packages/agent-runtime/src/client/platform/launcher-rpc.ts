import { connect } from "node:net"
import {
  encodeControlRequest,
  parseControlResponse,
  type LauncherControlRequest,
} from "../control-protocol.js"

export function callLauncher(
  socketPath: string,
  request: LauncherControlRequest,
): Promise<ReturnType<typeof parseControlResponse>> {
  const payload = encodeControlRequest(request)
  return new Promise((resolve, reject) => {
    const sock = connect(socketPath)
    let buf = ""
    sock.on("error", reject)
    sock.setTimeout(30_000, () => sock.destroy(new Error("launcher RPC timed out")))
    sock.on("end", () => reject(new Error("launcher closed without a result")))
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      const i = buf.indexOf("\n")
      if (i === -1) return
      try {
        resolve(parseControlResponse(buf.slice(0, i)))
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
