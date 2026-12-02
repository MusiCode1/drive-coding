#!/usr/bin/env bun
/**
 * dc-agent-helper — root one-shot handler (stdin JSON, stdout JSON line).
 */
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import {
  canonicalUuid,
  handleHelperRequest,
  parseHelperRequestLine,
  type HelperDeps,
  type HelperResponse,
} from "../dc-agent-helper-core.js"

const CRED_ROOT = () => process.env.DC_LAUNCHER_CRED_DIR ?? "/run/dc-launcher/creds"
const LOCK_DIR = () => process.env.DC_AGENT_HELPER_LOCK_DIR ?? "/run/dc-agent-helper/locks"

function respond(body: HelperResponse): void {
  process.stdout.write(`${JSON.stringify(body)}\n`)
}

function systemctlShow(unit: string, prop: string): string | "error" {
  const res = spawnSync("systemctl", ["show", "-p", prop, "--value", unit], {
    encoding: "utf8",
  })
  if (res.status !== 0) return "error"
  return res.stdout.trim()
}

function systemctlStart(unit: string): boolean {
  return spawnSync("systemctl", ["start", unit], { encoding: "utf8" }).status === 0
}

function systemctlStop(unit: string): boolean {
  return spawnSync("systemctl", ["stop", unit], { encoding: "utf8" }).status === 0
}

function deps(): HelperDeps {
  return {
    systemctlShow,
    systemctlStart,
    systemctlStop,
    credRoot: CRED_ROOT(),
    lockDir: LOCK_DIR(),
    flockRun: (_lockFile, fn) => fn(),
  }
}

function runLocked(body: string): HelperResponse {
  let raw: unknown
  try {
    raw = parseHelperRequestLine(body)
  } catch {
    return { ok: false, error: "invalid request" }
  }
  return handleHelperRequest(raw, deps())
}

function agentIdForLock(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined
  const action = (raw as Record<string, unknown>).action
  const agentId = (raw as Record<string, unknown>).agentId
  if (typeof agentId !== "string") return undefined
  if (action !== "start" && action !== "stop") return undefined
  return canonicalUuid(agentId)
}

async function readRequest(): Promise<string> {
  let body = ""
  for await (const chunk of process.stdin) {
    body += String(chunk)
    if (Buffer.byteLength(body) > 4096) throw new Error("request too large")
    const newline = body.indexOf("\n")
    if (newline >= 0) return body.slice(0, newline)
  }
  return body
}

async function main(): Promise<void> {
  const instance = process.argv[2] ?? ""
  if (process.argv.includes("--locked")) {
    respond(runLocked(await readRequest()))
    return
  }

  if (!/^[0-9]+-[0-9]+-[0-9]+$/.test(instance)) {
    respond({ ok: false, error: "invalid instance" })
    return
  }
  const launcherUid = process.env.DC_LAUNCHER_UID ?? "1001"
  const peerUid = instance.split("-").at(-1) ?? ""
  if (peerUid !== launcherUid) {
    respond({ ok: false, error: "peer uid rejected" })
    return
  }

  const body = await readRequest()

  let raw: unknown
  try {
    raw = parseHelperRequestLine(body)
  } catch {
    respond({ ok: false, error: "invalid request" })
    return
  }

  const agentId = agentIdForLock(raw)
  if (agentId === undefined) {
    respond({ ok: false, error: "invalid request identifiers" })
    return
  }

  const lockFile = join(LOCK_DIR(), `${agentId}.lock`)
  const res = spawnSync("/usr/bin/flock", ["-x", lockFile, process.execPath, fileURLToPath(import.meta.url), "--locked"], {
    encoding: "utf8",
    input: `${body}\n`,
  })
  if (res.status !== 0) {
    respond({ ok: false, error: "lock failed" })
    return
  }
  const line = res.stdout.trim()
  if (line === "") {
    respond({ ok: false, error: "handler produced no output" })
    return
  }
  try {
    respond(JSON.parse(line) as HelperResponse)
  } catch {
    respond({ ok: false, error: "handler output invalid" })
  }
}

if (import.meta.main) {
  main().catch(() => respond({ ok: false, error: "internal error" }))
}
