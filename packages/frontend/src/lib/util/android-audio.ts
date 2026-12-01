import {
  ANDROID_SHELL_UA,
  advertisedAndroidShell,
} from "@drive-coding/core/config/android-document"
import { isAndroidApp } from "./android-app.js"
import {
  type AndroidMicrophone,
  type MicrophonePort,
  type ProductMicrophone,
  webMessageMicrophone,
} from "./android-microphone-bridge.js"

export type { AndroidMicrophone } from "./android-microphone-bridge.js"

type AndroidWindow = Window & {
  DriveCodingMicrophone?: MicrophonePort
  Capacitor?: { getPlatform?(): string; Plugins?: { ProbeMicrophone?: AndroidMicrophone } }
}

function productMicrophone(): ProductMicrophone {
  if (advertisedAndroidShell(navigator.userAgent) !== ANDROID_SHELL_UA) {
    throw new Error("Update the drive-coding Android app to use the microphone")
  }
  const port = (window as AndroidWindow).DriveCodingMicrophone
  if (typeof port?.postMessage !== "function") {
    throw new Error("Update Android System WebView to use the drive-coding microphone")
  }
  return webMessageMicrophone(port)
}

export function androidMicrophone(): AndroidMicrophone | undefined {
  if (typeof window === "undefined") return
  if (isAndroidApp()) return productMicrophone()
  // The explicitly separate developer probe still uses its local Capacitor plugin.
  const { Capacitor } = window as AndroidWindow
  if (Capacitor?.getPlatform?.() === "android") return Capacitor.Plugins?.ProbeMicrophone
}

export async function captureAudio(
  constraints: MediaStreamConstraints,
  signal?: AbortSignal,
): Promise<MediaStream> {
  signal?.throwIfAborted()
  if (!isAndroidApp()) return navigator.mediaDevices.getUserMedia(constraints)
  const microphone = productMicrophone()
  const session = { session: crypto.randomUUID() }
  let prepared = false
  let released = false
  const release = () => {
    if (released) return
    released = true
    void microphone.stop(session).catch(() => {})
  }
  try {
    await microphone.prepare(session, signal)
    prepared = true
    signal?.throwIfAborted()
    signal?.addEventListener("abort", release, { once: true })
    return await navigator.mediaDevices.getUserMedia(constraints)
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    signal?.removeEventListener("abort", release)
    // While prepare is pending it owns canceling its own native request.
    if (prepared || !signal?.aborted) release()
  }
}
