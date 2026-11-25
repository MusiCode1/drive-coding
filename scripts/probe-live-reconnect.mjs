#!/usr/bin/env bun
/**
 * Live S1 verification. Use Bun's default (Node) package resolution.
 *
 * MODE=kill                           bun --no-env-file scripts/probe-live-reconnect.mjs
 * MODE=idle                           bun --no-env-file scripts/probe-live-reconnect.mjs
 * MODE=idle KEEPALIVE=off             bun --no-env-file scripts/probe-live-reconnect.mjs
 * MODE=bad-handle                     bun --no-env-file scripts/probe-live-reconnect.mjs
 * MODE=long                           bun --no-env-file scripts/probe-live-reconnect.mjs
 * bun --no-env-file scripts/probe-live-reconnect.mjs --local
 * bun --no-env-file scripts/probe-live-reconnect.mjs --local=stale-only
 * bun --no-env-file scripts/probe-live-reconnect.mjs --local=before-question
 * bun --no-env-file scripts/probe-live-reconnect.mjs --local=missing-reply
 *
 * Live modes need GEMINI_API_KEY supplied by the caller. Run through heavy-run
 * in tmux. --local uses synthetic mint, socket and response data with no network.
 */
import { randomInt } from "node:crypto"
import { createRequire } from "node:module"
import { setTimeout as sleep } from "node:timers/promises"

process.exitCode = 1

class ProbeFailure extends Error {}

function check(condition, message) {
  if (!condition) throw new ProbeFailure(message)
}

async function waitFor(read, timeoutMs, label) {
  const deadline = performance.now() + timeoutMs
  do {
    const result = read()
    if (result) return result
    await sleep(20)
  } while (performance.now() < deadline)
  throw new ProbeFailure(`timed out waiting for ${label}`)
}

function closeKind(event) {
  if (event.code !== 1008) return "other"
  if (/session not found/i.test(event.reason ?? "")) return "handle_rejected"
  if (/client inactivity/i.test(event.reason ?? "")) return "inactivity"
  if (/go\s*away/i.test(event.reason ?? "")) return "go_away"
  return "other"
}

class Attempt {
  started = null
  speaking = false
  hasOutput = false
  lastTurn = null
  lastHandle = undefined
  usable = false
  reply = null

  constructor(id, record) {
    this.id = id
    this.record = (event, fields) => record(event, { attempt: id, ...fields })
  }

  observe(event, actionNames) {
    switch (event.type) {
      case "session_started":
        this.started = this.record(event.type)
        break
      case "resumption": {
        if (event.resumable && event.handle) this.lastHandle = event.handle
        this.usable = event.resumable && !!this.lastHandle
        const mark = this.record(event.type, { usable: this.usable, newHandle: !!event.handle })
        if (this.usable && event.handle) this.checkpoint = mark
        break
      }
      case "transcript":
        if (event.role !== "assistant" || !event.text.trim()) break
        this.startOutput()
        this.hasOutput = true
        if (this.reply && !this.reply.done) this.reply.text += event.text
        break
      case "audio":
        if (!event.pcm.byteLength) break
        this.startOutput()
        this.hasOutput = true
        break
      case "action":
        // A tool can hold a turn open, but only speech counts as an answer.
        this.startOutput()
        this.record(event.type, {
          name: actionNames.includes(event.name) ? event.name : "unknown",
          inAnswerWindow: this.inAnswerWindow,
        })
        break
      case "turn_done":
        if (event.role !== "assistant") break
        this.speaking = false
        this.lastTurn = this.record(event.type, { output: this.hasOutput })
        this.hasOutput = false
        if (this.reply && !this.reply.done) this.reply.done = this.lastTurn
        break
      case "closed":
        this.record(event.type, { code: event.code, kind: closeKind(event) })
        break
      case "error":
        this.record(event.type)
        break
      case "go_away":
        this.record(event.type, { timeLeftMs: event.timeLeftMs })
        break
    }
  }

  startOutput() {
    if (!this.speaking) this.record("assistant_output_started")
    this.speaking = true
  }

  get inAnswerWindow() {
    return !!this.reply && !this.reply.done
  }

  beginQuestion(text) {
    this.reply = { start: this.record("question", { text }), text: "", done: null }
  }
}

// The Node SDK uses its own ws dependency. Its first send is setup. Capture that
// socket only while the real adapter connects, without inspecting setup or URLs.
async function realTransport() {
  const frontend = createRequire(new URL("../packages/frontend/package.json", import.meta.url))
  const backend = createRequire(new URL("../packages/backend/package.json", import.meta.url))
  const sdkEntry = frontend.resolve("@google/genai/node")
  const { WebSocket } = await import(createRequire(sdkEntry).resolve("ws"))
  const { GoogleGenAI } = await import(backend.resolve("@google/genai/node"))
  const { geminiLive } = await import("../packages/frontend/src/lib/adapters/voice/live/gemini.ts")
  const sockets = new Set()

  check(typeof WebSocket?.prototype.terminate === "function", "SDK socket cannot be terminated")
  return {
    provider: geminiLive,
    async connect(opts) {
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (...args) {
        sockets.add(this)
        return Reflect.apply(send, this, args)
      }
      try {
        return await geminiLive.connect(opts)
      } finally {
        WebSocket.prototype.send = send
      }
    },
    kill() {
      const [socket] = sockets
      check(socket?.readyState === WebSocket.OPEN, "no active SDK socket to kill")
      socket.terminate()
    },
    cleanup() {
      // A timed-out setup can leave a socket alive after connect rejects.
      for (const socket of sockets) socket.terminate()
      sockets.clear()
    },
    env: { GEMINI_API_KEY: process.env.GEMINI_API_KEY },
    createClient: (apiKey) =>
      new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1alpha", timeout: 4_000 } }),
  }
}

const question = "מה המספר שביקשתי לזכור? ענה רק בספרות"

async function runCase({ mode, run, local, keepalive, transport, modules, number }) {
  const { buildLiveActions, buildLiveSecretaryPrompt, mintLiveTokenForTest, LiveSessionEngine } =
    modules
  const actions = buildLiveActions()
  const actionNames = actions.map(({ name }) => name)
  const systemInstruction = buildLiveSecretaryPrompt({ language: "he", tools: actions })
  const input = `זכור את המספר ${number}. ענה רק בסדר`
  const report = { mode, run, local, keepalive, events: [] }
  const started = performance.now()
  const elapsed = () => performance.now() - started
  function record(event, fields) {
    const mark = { seq: report.events.length + 1, ms: Math.round(elapsed()), event, ...fields }
    report.events.push(mark)
    return mark
  }

  const attempts = new Map()
  let mintId = 0
  let connected
  let swap
  const engine = new LiveSessionEngine({
    keepaliveMs: keepalive ? (local ? 0 : undefined) : null,
    connector: {
      async fetchToken({ resumeHandle } = {}) {
        const attempt = ++mintId
        const origin = connected
        const matchesCheckpoint = !!resumeHandle && origin?.lastHandle === resumeHandle
        const corrupt = mode === "bad-handle" && !!resumeHandle
        record("mint", {
          attempt,
          from: origin?.id,
          hasHandle: !!resumeHandle,
          matchesCheckpoint,
          corrupt,
        })
        const result = await mintLiveTokenForTest(
          {
            systemInstruction,
            actions: actionNames,
            ...(resumeHandle && {
              resumeHandle: corrupt ? "invalid-probe-checkpoint" : resumeHandle,
            }),
          },
          transport.env,
          transport.createClient,
        )
        if (result.status !== 200) {
          record("mint_failed", { attempt, status: result.status })
          throw new ProbeFailure(`mint failed with status ${result.status}`)
        }
        record("mint_ready", { attempt })
        return result.json
      },
      provider: {
        ...transport.provider,
        async connect({ onEvent, ...opts }) {
          const attempt = new Attempt(mintId, record)
          attempts.set(attempt.id, attempt)
          attempt.record("connect")
          const session = await transport.connect({
            ...opts,
            onEvent(event) {
              attempt.observe(event, actionNames)
              onEvent(event)
            },
          })
          connected = attempt
          return {
            close: () => session.close(),
            send(command) {
              const inAnswerWindow = command.type === "action_result" && attempt.inAnswerWindow
              session.send(command)
              if (command.type === "keepalive") attempt.record("keepalive")
              if (command.type === "action_result") {
                attempt.record("action_result_sent", { inAnswerWindow })
              }
            },
          }
        },
      },
    },
    frames: { on: () => () => {}, stop: async () => {} },
  })
  engine.on("state", (state) => record("state", { state }))
  engine.on("action", ({ id, name }) => {
    // Use the VM's response path on the active connection. Report the tool as
    // unavailable during preparation and recall, including for read tools.
    // Only the provider's conversational memory can supply the recall answer.
    engine.sendActionResult(id, name, { status: "error" })
  })
  engine.on("reconnected", (info) => {
    swap = record("reconnected", { ...info, attempt: connected.id })
  })
  engine.on("connection_lost", () => record("connection_lost"))

  const events = (type) => report.events.filter(({ event }) => event === type)
  try {
    await engine.open()
    const first = attempts.get(1)
    check(
      engine.state === "open" && connected === first && first?.started,
      "initial session did not start",
    )

    if (mode === "idle" && keepalive) {
      await sleep(local ? 5_100 : 150_000)
      check(
        engine.state === "open" && connected === first && mintId === 1,
        "idle run did not stay open",
      )
      check(!events("closed").length && !events("error").length, "idle socket dropped")
      check(events("keepalive").length > 0, "quiet period observed no keepalive")
      return
    }

    report.input = input
    const inputMark = first.record("remember", { text: input })
    engine.sendContext(input, "speakable")
    await waitFor(
      () =>
        first.lastTurn?.seq > inputMark.seq &&
        first.lastTurn.output &&
        first.usable &&
        first.checkpoint?.seq >= first.lastTurn.seq,
      local ? 1_000 : 25_000,
      "first completed answer and subsequent usable checkpoint",
    )
    first.record("checkpoint_ready")

    let kill
    if (mode === "kill" || mode === "bad-handle") {
      kill = first.record("kill")
      transport.kill()
    }
    await waitFor(
      () => swap,
      mode === "long"
        ? local
          ? 7_000
          : 660_000
        : mode === "idle"
          ? local
            ? 3_000
            : 180_000
          : mode === "kill"
            ? 5_000
            : 30_000,
      "engine reconnect",
    )
    const replacement = attempts.get(swap.attempt)
    check(
      replacement?.started && replacement !== first,
      "swap did not identify a new started session",
    )
    const mints = events("mint")
    check(
      mints[1]?.hasHandle && mints[1].matchesCheckpoint && mints[1].from === first.id,
      "first reconnect mint did not use the original checkpoint",
    )
    check(events("reconnected").length === 1, "expected exactly one reconnect")
    const closures = events("closed")

    if (mode === "bad-handle") {
      const rejected = closures.find(
        ({ attempt, kind }) => attempt === mints[1].attempt && kind === "handle_rejected",
      )
      check(
        rejected &&
          mints.length === 3 &&
          mints[1].corrupt &&
          !mints[2].hasHandle &&
          mints[2].seq > rejected.seq &&
          replacement.id === mints[2].attempt &&
          !swap.resumed &&
          swap.trigger === "unexpected_close",
        "missing handle rejection followed by fresh mint and swap",
      )
      return
    }

    check(
      swap.resumed && mints.find(({ attempt }) => attempt === swap.attempt)?.matchesCheckpoint,
      "replacement did not resume the original session",
    )
    if (mode === "kill") {
      check(
        swap.trigger === "unexpected_close" && swap.ms - kill.ms <= 5_000,
        "kill did not resume within five seconds",
      )
      check(
        closures.some(
          ({ seq, attempt, code }) => attempt === first.id && seq > kill.seq && code === 1006,
        ),
        "kill did not produce an abnormal socket close",
      )
    }
    if (mode === "idle") {
      check(
        swap.trigger === "unexpected_close" &&
          !events("keepalive").length &&
          closures.some(
            ({ seq, attempt, kind }) =>
              attempt === first.id && kind === "inactivity" && seq < mints[1].seq,
          ),
        "idle control lacked the server inactivity close before the reconnect mint",
      )
    }
    if (mode === "long") {
      const goAway = events("go_away").find(({ attempt }) => attempt === first.id)
      check(
        swap.trigger === "go_away" &&
          goAway?.timeLeftMs > 0 &&
          goAway.seq < swap.seq &&
          swap.ms < goAway.ms + goAway.timeLeftMs,
        "no resume before the server goAway deadline",
      )
    }

    await waitFor(() => !replacement.speaking, local ? 1_000 : 25_000, "unsolicited output to end")
    check(
      connected === replacement && engine.state === "open",
      "connection changed before the question",
    )
    replacement.beginQuestion(question)
    engine.sendContext(question, "speakable")
    try {
      await waitFor(() => replacement.reply.done, local ? 400 : 25_000, "new assistant turn")
    } finally {
      const { start, done, text } = replacement.reply
      report.answer = {
        attempt: replacement.id,
        after: start.seq,
        through: done?.seq ?? null,
        text,
      }
    }
    const normalized = report.answer.text.replace(/[\p{White_Space}\p{P}\p{Cf}]/gu, "")
    check(normalized === String(number), "wrong or empty answer in the new turn")

    if (mode === "long") {
      await sleep(Math.max(0, first.started.ms + (local ? 5_300 : 660_000) - elapsed()))
      check(!events("closed").some(({ kind }) => kind === "go_away"), "server closed on goAway")
    }
    check(
      connected === replacement && engine.state === "open" && events("reconnected").length === 1,
      "replacement did not stay open",
    )
  } catch (error) {
    report.failure = error instanceof ProbeFailure ? error.message : "unexpected probe failure"
    throw error
  } finally {
    // Publish only allowlisted event metadata and the reply collected above.
    console.log(JSON.stringify({ ...report, elapsedMs: Math.round(elapsed()) }))
    engine.close()
    transport.cleanup()
  }
}

async function main() {
  const [arg, extra] = process.argv.slice(2)
  const local = arg === "--local" ? "positive" : arg?.startsWith("--local=") ? arg.slice(8) : null
  const mode = process.env.MODE
  const keepalive = process.env.KEEPALIVE
  check(
    !extra &&
      (arg === undefined ||
        ["positive", "stale-only", "before-question", "missing-reply"].includes(local)),
    "invalid probe argument",
  )
  if (!local) {
    check(["kill", "idle", "bad-handle", "long"].includes(mode), "set an explicit live MODE")
    check(
      keepalive === undefined || (mode === "idle" && keepalive === "off"),
      "KEEPALIVE=off is for idle control",
    )
    check(process.env.GEMINI_API_KEY, "supply GEMINI_API_KEY for a live run")
  }

  const modules = Object.assign(
    {},
    await import("../packages/core/src/voice/live-actions.ts"),
    await import("../packages/core/src/voice/live-prompt.ts"),
    await import("../packages/backend/src/delivery/http-live-token.ts"),
    await import("../packages/frontend/src/lib/engines/live-session.ts"),
  )
  // The engine's diagnostic transcript is cumulative. Keep only the scoped
  // evidence printed by this probe, and avoid echoing SDK error/close details.
  const { initLogger } = await import("../packages/core/src/log/index.ts")
  initLogger({ level: "silent", ns: "*", format: "json" })
  const { info, warn } = console
  console.info = () => {}
  console.warn = () => {}
  // Abort even if a pre-setup socket or SDK request outlives the adapter timeout.
  const watchdog = setTimeout(
    () => {
      console.error(JSON.stringify({ verdict: "FAIL", reason: "probe exceeded its time limit" }))
      process.exit(1)
    },
    local ? 45_000 : mode === "long" ? 760_000 : 300_000,
  )
  watchdog.unref()
  try {
    const modes =
      local === "positive"
        ? [
            ["kill", true],
            ["idle", true],
            ["idle", false],
            ["bad-handle", true],
            ["long", true],
          ]
        : local
          ? [["kill", true]]
          : [[mode, keepalive !== "off"]]
    for (const [caseMode, caseKeepalive] of modes) {
      const runs = !local && caseMode === "kill" ? 3 : 1
      for (let run = 1; run <= runs; run++) {
        const number = randomInt(1_000, 10_000)
        const transport = local
          ? (await import("./live-eval/reconnect-mock.mjs")).mockTransport({
              mode: caseMode,
              keepalive: caseKeepalive,
              local,
              number,
            })
          : await realTransport()
        await runCase({
          mode: caseMode,
          run,
          local,
          keepalive: caseKeepalive,
          transport,
          modules,
          number,
        })
      }
    }
  } finally {
    console.info = info
    console.warn = warn
  }
}

try {
  await main()
  console.log(JSON.stringify({ verdict: "PASS" }))
  process.exitCode = 0
} catch (error) {
  console.error(
    JSON.stringify({
      verdict: "FAIL",
      reason: error instanceof ProbeFailure ? error.message : "unexpected probe failure",
    }),
  )
}
