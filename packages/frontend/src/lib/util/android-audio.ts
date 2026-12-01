import { isAndroidApp } from "./android-app.js"

type Session = { session: string }
type StopListener = (session: Session) => void
type Subscription = { remove(): Promise<void> }
export type AndroidMicrophone = {
  prepare?(options: Session, signal?: AbortSignal): Promise<void>
  start(options: Session): Promise<void>
  stop(options: Session): Promise<void>
  addListener(event: "stopRequested", listener: StopListener): Promise<Subscription>
}

type Port = {
  postMessage(message: string): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}
type AndroidWindow = Window & {
  DriveCodingMicrophone?: Port
  Capacitor?: { getPlatform?(): string; Plugins?: { ProbeMicrophone?: AndroidMicrophone } }
}

let verifiedProfile = false
async function requireAndroidProfile(): Promise<void> {
  // Check the currently loaded document as well as a fresh response from its origin.
  if (
    !document.querySelector('meta[name="drive-coding-android-profile"][content="1"]') ||
    window.length > 0
  ) {
    throw new Error(
      "This page has no isolated Android microphone profile. Reopen drive-coding to reload it.",
    )
  }
  if (verifiedProfile) return
  const response = await fetch(window.location.href, {
    method: "HEAD",
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  })
  const policy = response.headers.get("Content-Security-Policy") ?? ""
  if (
    !response.ok ||
    response.headers.get("X-Drive-Coding-Android-Profile") !== "1" ||
    !policy.includes("frame-src 'none'")
  ) {
    throw new Error(
      "This server needs the drive-coding Android web profile to enable the microphone",
    )
  }
  verifiedProfile = true
}

const clients = new WeakMap<Port, AndroidMicrophone>()

function webMessageMicrophone(port: Port): AndroidMicrophone {
  const client = clients.get(port)
  if (client) return client
  const listeners = new Set<StopListener>()
  const pending = new Map<string, (error?: Error) => void>()
  port.onmessage = ({ data }) => {
    try {
      const message = JSON.parse(data) as {
        id?: string
        ok?: boolean
        error?: string
        event?: string
        session?: string
      } | null
      if (message?.event === "stopRequested" && typeof message.session === "string") {
        for (const listener of listeners) listener({ session: message.session })
      } else if (typeof message?.id === "string") {
        pending.get(message.id)?.(
          message.ok === true
            ? undefined
            : new Error(message.error || "Android microphone request failed"),
        )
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
        port.postMessage(JSON.stringify({ id, action, session }))
      } catch (error) {
        complete(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  const microphone: AndroidMicrophone = {
    async prepare(session, signal) {
      await requireAndroidProfile()
      signal?.throwIfAborted()
      await send("prepare", session)
    },
    start: (session) => send("start", session),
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

export function androidMicrophone(): AndroidMicrophone | undefined {
  if (typeof window === "undefined") return
  const { DriveCodingMicrophone, Capacitor } = window as AndroidWindow
  if (isAndroidApp()) {
    if (typeof DriveCodingMicrophone?.postMessage !== "function") {
      throw new Error("Update Android System WebView to use the drive-coding microphone")
    }
    return webMessageMicrophone(DriveCodingMicrophone)
  }
  // The explicitly separate developer probe still uses its local Capacitor plugin.
  if (Capacitor?.getPlatform?.() === "android") return Capacitor.Plugins?.ProbeMicrophone
}

export async function captureAudio(constraints: MediaStreamConstraints): Promise<MediaStream> {
  if (!isAndroidApp()) return navigator.mediaDevices.getUserMedia(constraints)
  const microphone = androidMicrophone()
  const session = { session: crypto.randomUUID() }
  try {
    await microphone?.prepare?.(session)
    return await navigator.mediaDevices.getUserMedia(constraints)
  } finally {
    void microphone?.stop(session).catch(() => {})
  }
}
