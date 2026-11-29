import { describe, expect, it } from "vitest"
import {
  SURFACE_ABOUT,
  SURFACE_CAPABILITIES,
  SURFACE_DISPLAY,
  SURFACE_PROMPT_PIECES,
  buildFsFileUrl,
  buildSurfacePrompt,
  buildSurfaceRuntime,
  resolveSurfaceRuntimeEnv,
} from "./index.js"

const runtime = {
  baseUrl: "http://127.0.0.1:4001",
  port: 4001,
  pid: 4242,
  publicBaseUrl: "https://public.example.com",
  agentId: "agent-abc",
  parentAgentId: "parent-xyz",
}

describe("buildFsFileUrl", () => {
  it("encodes file:// absolute paths", () => {
    const url = buildFsFileUrl(
      "https://public.example.com",
      "/tmp/example/Project plan.md",
    )
    expect(url).toBe(
      "https://public.example.com/api/fs/file?uri=" +
        encodeURIComponent(
          "file:///tmp/example/Project%20plan.md",
        ),
    )
  })

  it("accepts an existing file:// URI", () => {
    expect(buildFsFileUrl("http://127.0.0.1:4000", "file:///tmp/a.md")).toBe(
      "http://127.0.0.1:4000/api/fs/file?uri=" + encodeURIComponent("file:///tmp/a.md"),
    )
  })
})

describe("buildSurfaceRuntime", () => {
  it("includes pid, port, base, mcp, agent id, and a public example link", () => {
    const text = buildSurfaceRuntime(runtime)
    expect(text).toContain("**PID:** 4242")
    expect(text).toContain("**Port:** 4001")
    expect(text).toContain("http://127.0.0.1:4001/api/mcp")
    expect(text).toContain("agent-abc")
    expect(text).toContain("https://public.example.com")
    expect(text).toContain("http://127.0.0.1:4001/api/fs/file?uri=")
    expect(text).toContain("https://public.example.com/view/file?uri=file%3A%2F%2F%2Fhome%2Fuser%2FProjects%2Fexample%2FREADME.md")
  })

  it("renders an env table with known values", () => {
    const text = buildSurfaceRuntime(runtime)
    expect(text).toContain("## Environment (this process)")
    expect(text).toContain("| `DRIVE_CODING_BASE` | `http://127.0.0.1:4001` |")
    expect(text).toContain("| `DC_BASE` | `http://127.0.0.1:4001` |")
    expect(text).toContain("| `DRIVE_CODING_AGENT_ID` | `agent-abc` |")
    expect(text).toContain("| `PUBLIC_BASE_URL` | `https://public.example.com` |")
    expect(text).toContain("| `DC_PARENT` | `parent-xyz` |")
    expect(text).toContain("Prefer **`DRIVE_CODING_BASE`**")
    expect(text).toContain("Prefer **`PUBLIC_BASE_URL`**")
  })

  it("shows *(unset)* for missing optional env keys", () => {
    const text = buildSurfaceRuntime({
      baseUrl: "http://127.0.0.1:4001",
      port: 4001,
      pid: 1,
    })
    expect(text).toContain("| `DRIVE_CODING_AGENT_ID` | *(unset)* |")
    expect(text).toContain("| `PUBLIC_BASE_URL` | *(unset)* |")
    expect(text).toContain("| `DC_PARENT` | *(unset)* |")
    expect(text).toContain("| `DRIVE_CODING_BASE` | `http://127.0.0.1:4001` |")
  })

  it("lets explicit env override derived values", () => {
    const text = buildSurfaceRuntime({
      ...runtime,
      env: { DRIVE_CODING_BASE: "http://override:9", DC_BASE: "http://override:9" },
    })
    expect(text).toContain("| `DRIVE_CODING_BASE` | `http://override:9` |")
    expect(resolveSurfaceRuntimeEnv(runtime).DRIVE_CODING_AGENT_ID).toBe("agent-abc")
  })
})

describe("buildSurfacePrompt", () => {
  it("exports all piece ids", () => {
    expect([...SURFACE_PROMPT_PIECES]).toEqual([
      "about",
      "runtime",
      "capabilities",
      "display",
      "memory",
      "charter",
    ])
  })

  it("composes only selected pieces in catalog order", () => {
    const text = buildSurfacePrompt({
      pieces: ["display", "about"],
      runtime,
    })
    expect(text.startsWith(SURFACE_ABOUT)).toBe(true)
    expect(text.endsWith(SURFACE_DISPLAY)).toBe(true)
    expect(text).not.toContain(SURFACE_CAPABILITIES.slice(0, 40))
    expect(text.indexOf(SURFACE_ABOUT)).toBeLessThan(text.indexOf(SURFACE_DISPLAY))
  })

  it("includes runtime when requested", () => {
    const text = buildSurfacePrompt({
      pieces: ["runtime", "capabilities"],
      runtime,
    })
    expect(text).toContain("**PID:** 4242")
    expect(text).toContain(SURFACE_CAPABILITIES.slice(0, 30))
  })

  it("throws when runtime piece is selected without runtime info", () => {
    expect(() => buildSurfacePrompt({ pieces: ["runtime"] })).toThrow(/runtime/)
  })

  it("full compose contains every static section", () => {
    const text = buildSurfacePrompt({
      pieces: [...SURFACE_PROMPT_PIECES],
      runtime,
    })
    expect(text).toContain(SURFACE_ABOUT)
    expect(text).toContain(SURFACE_CAPABILITIES)
    expect(text).toContain(SURFACE_DISPLAY)
    expect(text).toContain("**Port:** 4001")
    expect(text).toContain("## Environment (this process)")
  })
})

// ─── slice charter-in-hook ───────────────────────────────────────────────────
// The charter rides the same payload the provider hook already fetches, so it
// reaches the model as system-level context instead of being glued onto the
// first user turn. An agent without a charter is the normal case: the section
// must vanish, not render empty.
describe("memory piece (slice session-memory C1)", () => {
  it("renders notes and fields when present", () => {
    const out = buildSurfacePrompt({
      pieces: ["memory"],
      userNotes: "check the sync",
      sessionFields: { branch: "dev" },
    })
    expect(out).toContain("# Session memory")
    expect(out).toContain("## Notes")
    expect(out).toContain("check the sync")
    expect(out).toContain("## Fields")
    expect(out).toContain("**branch**: dev")
  })

  it("omits the section when notes and fields are absent", () => {
    const out = buildSurfacePrompt({ pieces: ["memory"] })
    expect(out).toBe("")
  })

  it("places memory before charter in catalog order", () => {
    const out = buildSurfacePrompt({
      pieces: ["charter", "memory"],
      charter: "Verify the patch.",
      userNotes: "note",
    })
    expect(out.indexOf("# Session memory")).toBeLessThan(out.indexOf("# Your assignment"))
  })
})

describe("charter piece", () => {
  it("renders the charter under its own heading, last", () => {
    const out = buildSurfacePrompt({ pieces: ["about", "charter"], charter: "You are the verifier." })
    expect(out).toContain("# Your assignment\n\nYou are the verifier.")
    expect(out.indexOf("# Your assignment")).toBeGreaterThan(out.indexOf("About drive-coding"))
  })

  it("omits the section when there is no charter", () => {
    const out = buildSurfacePrompt({ pieces: ["about", "charter"] })
    expect(out).not.toContain("# Your assignment")
  })

  it("omits the section for whitespace-only charter", () => {
    const out = buildSurfacePrompt({ pieces: ["about", "charter"], charter: "   \n  " })
    expect(out).not.toContain("# Your assignment")
  })
})
