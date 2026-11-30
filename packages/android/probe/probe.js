const startWithout = document.querySelector("#without-service")
const startWith = document.querySelector("#with-service")
const stopButton = document.querySelector("#stop")
const status = document.querySelector("#status")
const measurements = document.querySelector("#measurements")
const receiverAudio = document.querySelector("#receiver")
const service = window.Capacitor?.Plugins?.ProbeMicrophone
let session

function report(event, details = {}) {
  const track = session?.stream?.getAudioTracks()[0]
  const sample = {
    event,
    time: Date.now(),
    mode: session?.mode,
    visibility: document.visibilityState,
    track: track?.readyState,
    muted: track?.muted,
    rtc: session?.transmitter?.connectionState,
    ...details,
  }
  console.info(`DC_MIC_PROBE ${JSON.stringify(sample)}`)
  return sample
}

function controls(running, allowStop) {
  startWithout.disabled = running
  startWith.disabled = running
  stopButton.disabled = !allowStop
}

function iceComplete(connection) {
  if (connection.iceGatheringState === "complete") return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      connection.removeEventListener("icegatheringstatechange", changed)
      reject(new Error("Local WebRTC ICE gathering timed out"))
    }, 8000)
    function changed() {
      if (connection.iceGatheringState !== "complete") return
      clearTimeout(timer)
      connection.removeEventListener("icegatheringstatechange", changed)
      resolve()
    }
    connection.addEventListener("icegatheringstatechange", changed)
  })
}

async function connectPeers(call) {
  const { transmitter, receiver, stream } = call
  receiver.ontrack = (event) => {
    call.audioReceiver = event.receiver
    receiverAudio.srcObject = event.streams[0] ?? new MediaStream([event.track])
    void receiverAudio
      .play()
      .catch((error) => report("receiver-play-error", { message: error.message }))
  }
  transmitter.onconnectionstatechange = () => report("connection-state")
  transmitter.addTrack(stream.getAudioTracks()[0], stream)
  transmitter.createDataChannel("probe")
  await transmitter.setLocalDescription(await transmitter.createOffer())
  await iceComplete(transmitter)
  await receiver.setRemoteDescription(transmitter.localDescription)
  await receiver.setLocalDescription(await receiver.createAnswer())
  await iceComplete(receiver)
  await transmitter.setRemoteDescription(receiver.localDescription)
}

async function measure(call) {
  if (call.measuring) return
  call.measuring = true
  try {
    const [received, sent] = await Promise.all([
      call.receiver.getStats(),
      call.transmitter.getStats(),
    ])
    if (session !== call) return
    const input = [...received.values()].find(
      (entry) => entry.type === "inbound-rtp" && entry.kind === "audio",
    )
    const source = [...sent.values()].find(
      (entry) => entry.type === "media-source" && entry.kind === "audio",
    )
    const sample = report("sample", {
      receivedLevel: call.audioReceiver?.getSynchronizationSources()[0]?.audioLevel,
      sourceEnergy: source?.totalAudioEnergy,
      packets: input?.packetsReceived,
      energy: input?.totalAudioEnergy,
      duration: input?.totalSamplesDuration,
      samples: input?.totalSamplesReceived,
    })
    measurements.textContent = JSON.stringify(sample, null, 2)
  } catch (error) {
    if (session === call) report("measurement-error", { message: error.message })
  } finally {
    call.measuring = false
  }
}

async function stop() {
  const call = session
  if (!call) return
  controls(true, false)
  clearInterval(call.timer)
  call.transmitter?.close()
  call.receiver?.close()
  for (const track of call.stream?.getTracks() ?? []) track.stop()
  receiverAudio.srcObject = null
  let error
  if (call.mode === "service") {
    try {
      await service.stop({ session: call.id })
    } catch (cause) {
      error = cause.message
    }
  }
  report("stopped", { error })
  session = undefined
  controls(false, false)
  status.textContent = error ? `Stopped locally: ${error}` : "Stopped"
}

async function start(mode) {
  if (session) return
  if (mode === "service" && !service) {
    status.textContent = "The Android microphone plugin is unavailable"
    return
  }
  const call = { id: crypto.randomUUID(), mode }
  session = call
  controls(true, false)
  status.textContent = "Starting"
  try {
    call.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const track = call.stream.getAudioTracks()[0]
    for (const event of ["mute", "unmute", "ended"]) {
      track.addEventListener(event, () => report(`track-${event}`))
    }
    if (mode === "service") {
      await service.start({ session: call.id })
      report("service-ready")
    }
    call.transmitter = new RTCPeerConnection()
    call.receiver = new RTCPeerConnection()
    await connectPeers(call)
    call.timer = setInterval(() => void measure(call), 1000)
    report("started")
    status.textContent = "Probe running"
    controls(true, true)
  } catch (error) {
    report("start-error", { name: error.name, message: error.message })
    await stop()
    status.textContent = `${error.name}: ${error.message}`
  }
}

document.addEventListener("visibilitychange", () => report("visibility"))
document.addEventListener("freeze", () => report("freeze"))
document.addEventListener("resume", () => report("resume"))
startWithout.addEventListener("click", () => void start("control"))
startWith.addEventListener("click", () => void start("service"))
stopButton.addEventListener("click", () => void stop())
