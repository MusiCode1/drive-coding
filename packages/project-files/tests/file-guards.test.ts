import { chmod, mkdir, mkdtemp, open, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { browseDirectory } from "../src/browse.js"
import { dcFilesRead, dcFilesReadStream, dcFilesStat } from "../src/client/dc-files-client.js"
import {
  DEFAULT_BLOCKED_SERVICE_PATHS,
  isBlockedServicePath,
  MAX_CONCURRENT_OPS,
} from "../src/limits.js"
import { isUnderResolvedRoots, resolveProjectRoots } from "../src/path.js"
import { mapFsErrorToReadCode, prepareProjectFileRead, statProjectFile } from "../src/read.js"
import { startDcFilesServer } from "../src/service/dc-files-server.js"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return { ...actual, readlink: vi.fn(actual.readlink) }
})

const temps: string[] = []

afterEach(async () => {
  for (const t of temps.splice(0)) {
    await rm(t, { recursive: true, force: true })
  }
})

async function mkFixture() {
  const root = await mkdtemp(join(tmpdir(), "pf-guard-"))
  temps.push(root)
  const volume = join(root, "vol")
  const linkRoot = join(root, "projects-link")
  await mkdir(volume, { recursive: true })
  await symlink(volume, linkRoot)
  await writeFile(join(volume, "inside.txt"), "ok")
  await mkdir(join(volume, "sub"), { recursive: true })
  await writeFile(join(volume, "sub", "nested.txt"), "nested")
  return { root, volume, linkRoot }
}

describe("symlink project root", () => {
  it("allows read via lexical root when root is symlink", async () => {
    const { linkRoot, volume } = await mkFixture()
    const resolved = await resolveProjectRoots([linkRoot])
    const lexicalPath = join(linkRoot, "inside.txt")
    const prep = await prepareProjectFileRead({
      path: lexicalPath,
      projectRoots: [linkRoot],
      resolvedRoots: resolved,
      hasRangeHeader: false,
      maxFullBytes: 1024,
    })
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    expect(prep.realPath).toBe(join(volume, "inside.txt"))
    prep.closeStream()
  })

  it("browse returns lexical path under symlink root", async () => {
    const { linkRoot } = await mkFixture()
    const resolved = await resolveProjectRoots([linkRoot])
    const res = await browseDirectory({
      projectRoots: [linkRoot],
      path: linkRoot,
      showHidden: false,
      lexicalPath: true,
      resolvedRoots: resolved,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.path).toBe(linkRoot)
    expect(res.entries.some((e) => e.name === "inside.txt")).toBe(true)
  })

  it("lists internal symlink by target kind", async () => {
    const { linkRoot, volume } = await mkFixture()
    const inner = join(volume, "inner.txt")
    await writeFile(inner, "x")
    const relLink = join(volume, "rel-link")
    await symlink("inner.txt", relLink)
    const extDir = await mkdtemp(join(tmpdir(), "pf-ext-"))
    temps.push(extDir)
    await writeFile(join(extDir, "secret.txt"), "nope")
    const outward = join(volume, "outward")
    await symlink(join(extDir, "secret.txt"), outward)

    const resolved = await resolveProjectRoots([linkRoot])
    const res = await browseDirectory({
      projectRoots: [linkRoot],
      path: linkRoot,
      showHidden: true,
      lexicalPath: true,
      resolvedRoots: resolved,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entries.some((e) => e.name === "rel-link" && e.isDir === false)).toBe(true)
    expect(res.entries.some((e) => e.name === "outward")).toBe(false)
  })
})

it("rejects a verified file when its opened descriptor resolves to a different test file", async () => {
  const { linkRoot, volume } = await mkFixture()
  const request = {
    path: join(linkRoot, "inside.txt"),
    projectRoots: [linkRoot],
    hasRangeHeader: false,
    maxFullBytes: 1024,
  }
  const prepare = () => prepareProjectFileRead(request)
  const sameFile = await prepare()
  expect(sameFile.ok).toBe(true)
  if (sameFile.ok) sameFile.closeStream()

  const resolveFd = vi.mocked(readlink)
  resolveFd.mockResolvedValueOnce(join(volume, "other-fixture.txt"))
  const differentFile = await prepare()
  expect(resolveFd).toHaveBeenLastCalledWith(expect.stringMatching(/^\/proc\/self\/fd\/[0-9]+$/))
  if (differentFile.ok) differentFile.closeStream()
  expect(differentFile).toEqual({ ok: false, code: "forbidden" })
})

describe("blocked service paths", () => {
  it("matches /run/dc-* prefix", () => {
    for (const p of DEFAULT_BLOCKED_SERVICE_PATHS) {
      expect(typeof p).toBe("string")
    }
    expect(isBlockedServicePath("/run/dc-launcher/creds", DEFAULT_BLOCKED_SERVICE_PATHS)).toBe(true)
    expect(isBlockedServicePath("/run/dc-agent/foo", DEFAULT_BLOCKED_SERVICE_PATHS)).toBe(true)
    expect(isBlockedServicePath("/run/other", DEFAULT_BLOCKED_SERVICE_PATHS)).toBe(false)
    expect(isBlockedServicePath("/shared/control/socket", DEFAULT_BLOCKED_SERVICE_PATHS)).toBe(true)
  })

  it("rejects direct read when real path is blocked", async () => {
    const { linkRoot } = await mkFixture()
    const denied = await statProjectFile(
      "/run/dc-agent/ctl",
      [linkRoot],
      DEFAULT_BLOCKED_SERVICE_PATHS,
    )
    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.code).toBe("forbidden")
  })
})

describe("errno mapping", () => {
  it("maps EACCES to forbidden and ENOENT to not_found", () => {
    expect(mapFsErrorToReadCode({ code: "EACCES" })).toBe("forbidden")
    expect(mapFsErrorToReadCode({ code: "ENOENT" })).toBe("not_found")
    expect(mapFsErrorToReadCode({ code: "EISDIR" })).toBe("unsupported_type")
  })

  it("returns not_found for missing file", async () => {
    const { linkRoot } = await mkFixture()
    const st = await statProjectFile(join(linkRoot, "missing.bin"), [linkRoot])
    expect(st.ok).toBe(false)
    if (st.ok) return
    expect(st.code).toBe("not_found")
  })

  it("returns forbidden for unreadable file", async () => {
    const { linkRoot, volume } = await mkFixture()
    const locked = join(volume, "locked.txt")
    await writeFile(locked, "secret")
    await chmod(locked, 0o000)
    try {
      const st = await statProjectFile(join(linkRoot, "locked.txt"), [linkRoot])
      expect(st.ok).toBe(false)
      if (st.ok) return
      expect(st.code).toBe("forbidden")
    } finally {
      await chmod(locked, 0o600)
    }
  })
})

describe("isUnderResolvedRoots", () => {
  it("accepts real path under symlinked root", async () => {
    const { linkRoot, volume } = await mkFixture()
    const resolved = await resolveProjectRoots([linkRoot])
    const realFile = join(volume, "inside.txt")
    const lexical = join(linkRoot, "inside.txt")
    expect(isUnderResolvedRoots(resolved, lexical, realFile)).toBe(true)
  })
})

describe("dc-files server stream lifecycle", () => {
  async function serverFixture() {
    const { root, linkRoot } = await mkFixture()
    const socket = join(root, "svc.sock")
    const env = { DC_LAUNCHER_CWD_ROOTS: linkRoot } as NodeJS.ProcessEnv
    const server = await startDcFilesServer({
      socketPath: socket,
      env,
      blockedPaths: DEFAULT_BLOCKED_SERVICE_PATHS,
    })
    return { socket, server, linkRoot, root }
  }

  it("read completes without destroy on success", async () => {
    const { socket, server, linkRoot } = await serverFixture()
    try {
      const body = await dcFilesRead(socket, {
        path: join(linkRoot, "inside.txt"),
        hasRange: false,
      })
      expect(body.ok).toBe(true)
    } finally {
      await server.close()
    }
  })

  it("returns 503 on ninth concurrent op", async () => {
    const { socket, server, linkRoot } = await serverFixture()
    const path = join(linkRoot, "held.wav")
    const file = await open(path, "w")
    await file.truncate(64 * 1024 * 1024)
    await file.close()
    const held: ReadableStream<Uint8Array>[] = []
    try {
      for (let n = 0; n < MAX_CONCURRENT_OPS; n++) {
        const response = await dcFilesReadStream(socket, {
          path,
          mode: "audio",
          hasRange: true,
          start: 0,
          endInclusive: 64 * 1024 * 1024 - 1,
        })
        if (!response.ok) throw new Error(`failed to hold stream ${n}: ${response.status}`)
        held.push(response.body)
      }
      expect(await dcFilesStat(socket, path)).toEqual({ ok: false, status: 503 })
      await Promise.all(held.map((body) => body.cancel()))
      held.length = 0
      await expect
        .poll(() => dcFilesStat(socket, path), { timeout: 1000 })
        .toMatchObject({ ok: true })
    } finally {
      await Promise.all(held.map((body) => body.cancel()))
      await server.close()
    }
  })
})
