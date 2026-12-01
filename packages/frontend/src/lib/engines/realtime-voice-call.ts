/**
 * realtime-voice-call.ts — owns one WebRTC call with an agent's realtime voice front-end (engines layer).
 *
 * The browser holds the media: mic track out, model audio in, plus the `oai-events` data channel
 * that carries transcripts and delegation events (GPT-Live "Frameless Bidi" events, as used by
 * Codex). The SDP answer comes from `negotiate` — the `_drive/voice/start` contract.
 *
 * Slice: codex-voice-poc.
 */

import { type AndroidMicrophone, androidMicrophone } from "../util/android-audio.js"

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
  attemptId?: string
  signal?: AbortSignal
  negotiate(offerSdp: string): Promise<string>
  onEvent(event: RealtimeVoiceEvent): void
  onNativeStop?(): void
}

const NATIVE_START_TIMEOUT_MS = 60_000
const DISCONNECT_GRACE_MS = 15_000
const CONNECTION_TIMEOUT_MS = 20_000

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
  let stream: MediaStream | undefined
  let peer: RTCPeerConnection | undefined
  let audio: HTMLAudioElement | undefined
  let channel: RTCDataChannel | undefined
  let stopNative: (() => void) | undefined
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined
  let connectionTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let resolveCancellation: (call: RealtimeVoiceCall) => void = () => {}
  const cancelled = new Promise<RealtimeVoiceCall>((resolve) => {
    resolveCancellation = resolve
  })

  const stop = () => {
    if (stopped) return
    stopped = true
    opts.signal?.removeEventListener("abort", stop)
    clearTimeout(disconnectTimer)
    clearTimeout(connectionTimer)
    for (const track of stream?.getTracks() ?? []) {
      track.removeEventListener("ended", onTrackEnded)
      track.stop()
    }
    if (channel) channel.onmessage = null
    if (peer) {
      peer.ontrack = null
      peer.onconnectionstatechange = null
      peer.close()
    }
    if (audio) audio.srcObject = null
    stopNative?.()
    resolveCancellation(call)
    opts.onEvent({ type: "state", state: "closed" })
  }
  const call: RealtimeVoiceCall = {
    stop,
    setMicEnabled(on) {
      if (stopped) return
      for (const track of stream?.getAudioTracks() ?? []) track.enabled = on
    },
  }
  const fail = (message: string) => {
    if (stopped) return
    opts.onEvent({ type: "error", message })
    stop()
  }
  const onTrackEnded = () => fail("Microphone capture ended")
  if (opts.signal?.aborted) return call
  opts.signal?.addEventListener("abort", stop, { once: true })

  async function prepareAndroidMicrophone(
    microphone: AndroidMicrophone,
  ): Promise<() => Promise<void>> {
    const session = opts.attemptId ?? crypto.randomUUID()
    const stopService = () => void microphone.stop({ session }).catch(() => {})
    let listener: Awaited<ReturnType<AndroidMicrophone["addListener"]>> | undefined
    let requested = false
    const nativeSetup = new AbortController()
    const timer = setTimeout(
      () => fail("Android microphone setup timed out"),
      NATIVE_START_TIMEOUT_MS,
    )
    stopNative = () => {
      nativeSetup.abort()
      clearTimeout(timer)
      void listener?.remove().catch(() => {})
      if (requested) stopService()
    }
    listener = await microphone.addListener("stopRequested", (event) => {
      if (stopped || event.session !== session) return
      stop()
      opts.onNativeStop?.()
    })
    if (stopped) void listener.remove().catch(() => {})
    if (!stopped && microphone.prepare) {
      requested = true
      await microphone.prepare({ session }, nativeSetup.signal)
      if (stopped) stopService()
    }
    return async () => {
      if (stopped) return
      requested = true
      try {
        await microphone.start({ session })
        if (stopped) stopService()
      } finally {
        clearTimeout(timer)
      }
    }
  }

  async function initialize(): Promise<RealtimeVoiceCall> {
    opts.onEvent({ type: "state", state: "connecting" })
    const microphone = androidMicrophone()
    const startProduct = microphone?.prepare && (await prepareAndroidMicrophone(microphone))
    if (stopped) return call
    const capture = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (stopped) {
      for (const track of capture.getTracks()) track.stop()
      return call
    }
    stream = capture
    for (const track of capture.getTracks()) track.addEventListener("ended", onTrackEnded)
    if (startProduct) await startProduct()
    else if (microphone) await (await prepareAndroidMicrophone(microphone))()
    if (stopped) return call

    const pc = new RTCPeerConnection()
    peer = pc
    const output = new Audio()
    audio = output
    output.autoplay = true
    for (const track of capture.getTracks()) pc.addTrack(track, capture)
    pc.ontrack = (e) => {
      output.srcObject = e.streams[0] ?? null
      void output.play().catch(() => {})
    }
    pc.onconnectionstatechange = () => {
      clearTimeout(disconnectTimer)
      if (pc.connectionState === "connected") {
        clearTimeout(connectionTimer)
        opts.onEvent({ type: "state", state: "live" })
      }
      if (pc.connectionState === "failed") fail("WebRTC connection failed")
      if (pc.connectionState === "disconnected") {
        disconnectTimer = setTimeout(() => fail("WebRTC disconnected"), DISCONNECT_GRACE_MS)
      }
    }
    channel = pc.createDataChannel("oai-events")
    channel.onmessage = (e) => {
      const mapped = mapDataChannelEvent(String(e.data))
      if (mapped) opts.onEvent(mapped)
    }
    const offer = await pc.createOffer()
    if (stopped) return call
    await pc.setLocalDescription(offer)
    if (stopped) return call
    const answer = await opts.negotiate(pc.localDescription?.sdp ?? "")
    if (stopped) return call
    connectionTimer = setTimeout(() => fail("WebRTC connection timed out"), CONNECTION_TIMEOUT_MS)
    await pc.setRemoteDescription({ type: "answer", sdp: answer })
    return call
  }
  return Promise.race([initialize(), cancelled]).catch((err) => {
    stop()
    throw err
  })
}
