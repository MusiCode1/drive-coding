import { requireAndroidProfile } from "./android-document-profile.js"

type Session = { session: string }
type StopListener = (session: Session) => void
type Subscription = { remove(): Promise<void> }
export type AndroidMicrophone = {
  prepare?(options: Session, signal?: AbortSignal): Promise<void>
  start(options: Session): Promise<void>
  stop(options: Session): Promise<void>
  addListener(event: "stopRequested", listener: StopListener): Promise<Subscription>
}
export type ProductMicrophone = AndroidMicrophone & Required<Pick<AndroidMicrophone, "prepare">>

const MICROPHONE_CONTRACT = "drive-coding.android.microphone/1"

export type MicrophonePort = {
  postMessage(message: string): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}
const clients = new WeakMap<MicrophonePort, ProductMicrophone>()

export function webMessageMicrophone(port: MicrophonePort): ProductMicrophone {
  const client = clients.get(port)
  if (client) return client
  const listeners = new Set<StopListener>()
  const pending = new Map<string, (error?: Error) => void>()
  port.onmessage = ({ data }) => {
    try {
      const message = JSON.parse(data) as {
        contract?: string
        id?: string
        ok?: boolean
        error?: string
        event?: string
        session?: string
      } | null
      if (typeof message?.id === "string") {
        const complete = pending.get(message.id)
        if (message.contract !== MICROPHONE_CONTRACT) {
          complete?.(new Error("This Android app has an incompatible microphone bridge"))
        } else if (message.ok === true) {
          complete?.()
        } else {
          complete?.(new Error(message.error || "Android microphone request failed"))
        }
      } else if (
        message?.contract === MICROPHONE_CONTRACT &&
        message.event === "stopRequested" &&
        typeof message.session === "string"
      ) {
        for (const listener of listeners) listener({ session: message.session })
      }
    } catch {
      // Invalid responses cannot resolve pending requests. They expire normally.
    }
  }

  function send(action: "prepare" | "start" | "stop", { session }: Session): Promise<void> {
    const id = crypto.randomUUID()
    return new Promise<void>((resolve, reject) => {
      const complete = (error?: Error) => {
        clearTimeout(timeout)
        pending.delete(id)
        if (error) reject(error)
        else resolve()
      }
      const timeout = setTimeout(
        () => complete(new Error(`Android microphone ${action} timed out`)),
        action === "stop" ? 5_000 : 50_000,
      )
      pending.set(id, complete)
      try {
        port.postMessage(JSON.stringify({ contract: MICROPHONE_CONTRACT, id, action, session }))
      } catch (error) {
        complete(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  const microphone: ProductMicrophone = {
    async prepare(session, signal) {
      signal?.throwIfAborted()
      requireAndroidProfile()
      const cancel = () => void send("stop", session).catch(() => {})
      signal?.addEventListener("abort", cancel, { once: true })
      try {
        await send("prepare", session)
        signal?.throwIfAborted()
      } finally {
        signal?.removeEventListener("abort", cancel)
      }
    },
    async start(session) {
      requireAndroidProfile()
      await send("start", session)
    },
    stop: (session) => send("stop", session),
    async addListener(_event, listener) {
      listeners.add(listener)
      return {
        async remove() {
          listeners.delete(listener)
        },
      }
    },
  }
  clients.set(port, microphone)
  return microphone
}
