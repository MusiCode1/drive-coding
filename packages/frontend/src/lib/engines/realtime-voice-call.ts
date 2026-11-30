/**
 * realtime-voice-call.ts — owns one WebRTC call with an agent's realtime voice front-end (engines layer).
 *
 * The browser holds the media: mic track out, model audio in, plus the `oai-events` data channel
 * that carries transcripts and delegation events (GPT-Live "Frameless Bidi" events, as used by
 * Codex). The SDP answer comes from `negotiate` — the `_drive/voice/start` contract.
 *
 * Slice: codex-voice-poc.
 */

export type RealtimeVoiceState = "connecting" | "live" | "closed"

export type RealtimeVoiceEvent =
  | { type: "state"; state: RealtimeVoiceState }
  | { type: "transcript"; role: "user" | "assistant"; text: string }
  | { type: "delegation"; text: string }
  | { type: "error"; message: string }

export interface RealtimeVoiceCall {
  stop(): void
  /** Pause/resume: the mic track stops sending; the call stays up. */
  setMicEnabled(on: boolean): void
}

export interface RealtimeVoiceCallOptions {
  negotiate(offerSdp: string): Promise<string>
  onEvent(event: RealtimeVoiceEvent): void
  onNativeStop?(): void
}

type AndroidMicListener = { remove(): Promise<void> }
type AndroidMicrophone = {
  start(options: { session: string }): Promise<void>
  stop(options: { session: string }): Promise<void>
  addListener(
    event: "stopRequested",
    listener: (options: { session: string }) => void,
  ): Promise<AndroidMicListener>
}

function androidMicrophone(): AndroidMicrophone | undefined {
  const { Capacitor } = window as Window & {
    Capacitor?: {
      getPlatform?(): string
      Plugins?: { ProbeMicrophone?: AndroidMicrophone }
    }
  }
  if (Capacitor?.getPlatform?.() === "android") return Capacitor.Plugins?.ProbeMicrophone
}

type DataChannelEvent = {
  type?: string
  turn?: { role?: string; transcript?: string }
  item?: { content?: Array<{ type?: string; text?: string }> }
  message?: string
  error?: { message?: string }
}

/** Maps one data-channel event (GPT-Live "Frameless Bidi" shape) to what the UI needs. */
export function mapDataChannelEvent(raw: string): RealtimeVoiceEvent | null {
  let event: DataChannelEvent
  try {
    event = JSON.parse(raw) as DataChannelEvent
  } catch {
    return null
  }
  if (event.type === "turn.done") {
    const role = event.turn?.role
    const text = event.turn?.transcript?.trim() ?? ""
    if ((role === "user" || role === "assistant") && text) return { type: "transcript", role, text }
    return null
  }
  if (event.type === "delegation.created") {
    const text = (event.item?.content ?? [])
      .map((part) => (part.type === "input_text" ? (part.text ?? "") : ""))
      .join("")
      .trim()
    return text ? { type: "delegation", text } : null
  }
  if (event.type === "error") {
    return { type: "error", message: event.error?.message ?? event.message ?? "unknown error" }
  }
  return null
}

export async function startRealtimeVoiceCall(
  opts: RealtimeVoiceCallOptions,
): Promise<RealtimeVoiceCall> {
  opts.onEvent({ type: "state", state: "connecting" })
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const pc = new RTCPeerConnection()
  const audio = new Audio()
  audio.autoplay = true
  const microphone = androidMicrophone()
  const nativeSession = microphone ? crypto.randomUUID() : null
  let nativeListener: AndroidMicListener | undefined
  let stopped = false

  const setMicEnabled = (on: boolean) => {
    for (const track of stream.getAudioTracks()) track.enabled = on
  }

  const stop = () => {
    if (stopped) return
    stopped = true
    pc.close()
    for (const track of stream.getTracks()) track.stop()
    audio.srcObject = null
    void nativeListener?.remove().catch(() => {})
    if (microphone && nativeSession) {
      void microphone.stop({ session: nativeSession }).catch(() => {})
    }
    opts.onEvent({ type: "state", state: "closed" })
  }

  const call = { stop, setMicEnabled }
  try {
    if (microphone && nativeSession) {
      nativeListener = await microphone.addListener("stopRequested", ({ session }) => {
        if (stopped || session !== nativeSession) return
        stop()
        opts.onNativeStop?.()
      })
      await microphone.start({ session: nativeSession })
      if (stopped) return call
    }
    for (const track of stream.getTracks()) pc.addTrack(track, stream)
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0] ?? null
      void audio.play().catch(() => {})
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") opts.onEvent({ type: "state", state: "live" })
      if (pc.connectionState === "failed") {
        opts.onEvent({ type: "error", message: "WebRTC connection failed" })
        stop()
      }
    }
    const channel = pc.createDataChannel("oai-events")
    channel.onmessage = (e) => {
      const mapped = mapDataChannelEvent(String(e.data))
      if (mapped) opts.onEvent(mapped)
    }
    await pc.setLocalDescription(await pc.createOffer())
    const answer = await opts.negotiate(pc.localDescription?.sdp ?? "")
    if (stopped) return call
    await pc.setRemoteDescription({ type: "answer", sdp: answer })
  } catch (err) {
    stop()
    throw err
  }
  return call
}
