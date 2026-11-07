import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import test from "node:test"

const guard = resolve(fileURLToPath(new URL("./network-guard.mjs", import.meta.url)))

test("preload דוחה יעד חיצוני בלי רשת ומשאיר loopback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dc-e2e-guard-"))
  const log = join(dir, "guard.jsonl")
  const server = createServer((_req, res) => {
    res.writeHead(204)
    res.end()
  })
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen(undefined)))
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const script = `
    const log = []
    try { await fetch("https://example.com/secret?token=no") } catch (err) { log.push(String(err)) }
    try { await fetch("https://api.elevenlabs.io/v1/voices") } catch (err) { log.push(String(err)) }
    try { await fetch("https://api.elevenlabs.io/v1/models") } catch (err) { log.push(String(err)) }
    try { await fetch("https://generativelanguage.googleapis.com/v1beta/models") } catch (err) { log.push(String(err)) }
    try { await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent", { method: "POST" }) } catch (err) { log.push(String(err)) }
    const local = await fetch("http://127.0.0.1:${address.port}/ok")
    log.push("local " + local.status)
    console.log(JSON.stringify(log))
  `
  const child = spawn("bun", ["--preload", guard, "-e", script], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, E2E_NET_GUARD_LOG: log },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let stdout = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    stdout += chunk
  })
  const code = await new Promise((resolveExit) => child.once("exit", resolveExit))
  server.close()
  try {
    assert.equal(code, 0)
    assert.match(stdout, /e2e-net-guard unexpected example.com/)
    assert.match(stdout, /e2e-net-guard probe api.elevenlabs.io/)
    assert.match(stdout, /e2e-net-guard probe generativelanguage.googleapis.com/)
    assert.match(stdout, /e2e-net-guard unexpected api.elevenlabs.io/)
    assert.match(stdout, /e2e-net-guard unexpected generativelanguage.googleapis.com/)
    assert.match(stdout, /local 204/)
    const lines = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    assert.equal(lines.some((line) => line.host === "example.com" && line.unexpected === true), true)
    assert.equal(lines.some((line) => line.method === "GET" && line.host === "api.elevenlabs.io" && line.path.endsWith("/v1/voices") && line.unexpected === false), true)
    assert.equal(lines.some((line) => line.method === "GET" && line.host === "generativelanguage.googleapis.com" && line.path.endsWith("/v1beta/models") && line.unexpected === false), true)
    assert.equal(lines.some((line) => line.host === "api.elevenlabs.io" && line.path.endsWith("/v1/models") && line.unexpected === true), true)
    assert.equal(lines.some((line) => line.method === "POST" && line.host === "generativelanguage.googleapis.com" && line.unexpected === true), true)
    assert.equal(JSON.stringify(lines).includes("token"), false)
    assert.equal(lines.some((line) => line.host === "127.0.0.1"), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("redirect מ-loopback החוצה נעצר לפני תעבורה, ו-redirect פנימי נשאר", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dc-e2e-guard-"))
  const log = join(dir, "guard.jsonl")
  let redirected = 0
  let landed = 0
  const landing = createServer((_req, res) => {
    landed += 1
    res.writeHead(204)
    res.end()
  })
  await new Promise((resolveListen) => landing.listen(0, "127.0.0.1", () => resolveListen(undefined)))
  const landingAddress = landing.address()
  assert.ok(landingAddress && typeof landingAddress === "object")
  const redirector = createServer((_req, res) => {
    redirected += 1
    const target = redirected === 1 ? "http://example.invalid/out?token=no" : `http://127.0.0.1:${landingAddress.port}/landed`
    res.writeHead(302, { location: target })
    res.end()
  })
  await new Promise((resolveListen) => redirector.listen(0, "127.0.0.1", () => resolveListen(undefined)))
  const redirectAddress = redirector.address()
  assert.ok(redirectAddress && typeof redirectAddress === "object")
  const script = `
    const log = []
    try { await fetch("http://127.0.0.1:${redirectAddress.port}/out") } catch (err) { log.push(String(err)) }
    const local = await fetch("http://127.0.0.1:${redirectAddress.port}/in")
    log.push("local " + local.status)
    console.log(JSON.stringify(log))
  `
  const child = spawn("bun", ["--preload", guard, "-e", script], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, E2E_NET_GUARD_LOG: log },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let stdout = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    stdout += chunk
  })
  const code = await new Promise((resolveExit) => child.once("exit", resolveExit))
  redirector.close()
  landing.close()
  try {
    assert.equal(code, 0)
    assert.match(stdout, /e2e-net-guard unexpected example.invalid/)
    assert.match(stdout, /local 204/)
    assert.equal(redirected, 2)
    assert.equal(landed, 1)
    const lines = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    assert.equal(lines.some((line) => line.host === "example.invalid" && line.unexpected === true), true)
    assert.equal(JSON.stringify(lines).includes("token"), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
