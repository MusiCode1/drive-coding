import {
  createInitialSessionState,
  serializeFrame,
  snapshotFrame,
  snapshotPayload,
  VIEWER_ID_HEADER,
} from "@drive-coding/core/session"
import { afterEach, describe, expect, it, vi } from "vitest"
import { listViews } from "$lib/debug/session-registry"
import { _resetForTests, setBeUrlBase } from "$lib/util/be-url"
import { hostSessionView } from "./__fixtures__/host-session-view"
import { AgentSession } from "./agent-session.svelte"

const permission = {
  requestId: 7,
  params: {
    sessionId: "test-session",
    toolCall: { toolCallId: "tool-7" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" as const }],
  },
}
const elicitation = {
  requestId: 8,
  params: {
    sessionId: "test-session",
    mode: "form" as const,
    message: "Input",
    requestedSchema: { type: "object" as const, properties: {} },
  },
}

afterEach(() => {
  _resetForTests()
  vi.unstubAllGlobals()
})

describe("viewer departure", () => {
  it.each(["permission", "elicitation"] as const)(
    "%s pending only in the view is discarded locally even if release fails",
    async (kind) => {
      const host = hostSessionView(
        {
          pending: {
            permission: kind === "permission" ? permission : null,
            elicitation: kind === "elicitation" ? elicitation : null,
          },
        },
        async () => {
          throw new Error("release failed after dispatch")
        },
      )
      try {
        await host.view.connect()
        const vm = new AgentSession({ view: host.view })
        vm.agentId = "test-agent"
        vm._setStatusForTest("connected")
        vm.pendingPermission = null
        vm.pendingElicitation = null
        const ended = vi.fn()
        vm.onSessionEnd(ended)

        expect(host.view.state.pending[kind]).not.toBeNull()
        expect(vm.pendingPermission).toBeNull()
        expect(vm.pendingElicitation).toBeNull()
        const detach = vm.leaveRunning()
        vm.notifySessionNavigatedAway()
        await vm.leaveRunning()
        await detach
        await host.settle()

        expect(ended.mock.calls).toEqual([["leave-running"]])
        expect(vm.status).toBe("idle")
        expect(vm.ingestView()).toBeNull()
        expect(vm.pendingPermission).toBeNull()
        expect(vm.pendingElicitation).toBeNull()
        expect(host.replies).toEqual([])
        expect(host.view.state.pending[kind]).toBeNull()
        expect(host.view.debugInfo().closed).toBe(true)
        expect(listViews()).not.toContainEqual(host.view.debugInfo())
        expect(host.detaches).toHaveLength(1)
      } finally {
        await host.view.close("detach-viewer")
      }
    },
  )

  it("discards VM-only dialogs without invoking their callbacks", async () => {
    const host = hostSessionView()
    await host.view.connect()
    const vm = new AgentSession({ view: host.view })
    vm._setStatusForTest("connected")
    const resolve = vi.fn()
    vm.pendingPermission = { ...permission, resolve }
    vm.pendingElicitation = { ...elicitation, resolve }
    await vm.leaveRunning()
    expect(resolve).not.toHaveBeenCalled()
    expect(vm.pendingPermission).toBeNull()
    expect(vm.pendingElicitation).toBeNull()
    expect(host.detaches).toHaveLength(1)
  })

  it("keeps a callback from a departed view from replying again", async () => {
    const host = hostSessionView({ pending: { permission, elicitation } })
    await host.view.connect()
    const vm = new AgentSession({ view: host.view })
    vm._setStatusForTest("connected")
    await host.settle()
    const oldPermission = vm.pendingPermission
    const oldElicitation = vm.pendingElicitation
    expect(oldPermission?.requestId).toBe(permission.requestId)
    expect(oldElicitation?.requestId).toBe(elicitation.requestId)
    vm.resolvePermission("allow")
    await vm.leaveRunning()
    oldPermission?.resolve({ outcome: { outcome: "cancelled" } })
    oldElicitation?.resolve({ action: "cancel" })
    await host.settle()
    expect(host.replies).toEqual([
      {
        kind: "permission",
        requestId: 7,
        result: { outcome: { outcome: "selected", optionId: "allow" } },
      },
    ])
  })

  it("pagehide releases the captured viewer once and unbinds its listener", async () => {
    const window = new EventTarget()
    vi.stubGlobal("window", window)
    const host = hostSessionView()
    await host.view.connect()
    const vm = new AgentSession({ view: host.view })
    vm.agentId = "test-agent"
    vm._setStatusForTest("connected")
    const navigated = vi.spyOn(vm, "notifySessionNavigatedAway")
    const unbind = vm.bindConnectionRelease()
    setBeUrlBase("https://be.example/changed")
    try {
      window.dispatchEvent(new Event("pagehide"))
      window.dispatchEvent(new Event("pagehide"))
      await host.settle()
      expect(host.detaches).toEqual([
        {
          url: "http://be.local/api/agents/test-agent/viewer",
          init: {
            method: "DELETE",
            keepalive: true,
            headers: { [VIEWER_ID_HEADER]: host.view.viewerTarget?.viewerId },
          },
        },
      ])
    } finally {
      unbind()
    }
    window.dispatchEvent(new Event("pagehide"))
    expect(navigated).toHaveBeenCalledTimes(2)
  })
})

describe("viewer target ownership", () => {
  it("uses a fresh viewer ID and one DELETE per view across A → B → A", async () => {
    const a = "https://be.example/a"
    const b = "https://be.example/b"
    const state = createInitialSessionState({ sessionId: "test-session" })
    const delayedAck = Promise.withResolvers<Response>()
    const opened: { url: string; id: string | null }[] = []
    const detached: { url: string; id: string | null }[] = []
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      const id = new Headers(init?.headers).get(VIEWER_ID_HEADER)
      if (init?.method === "DELETE") {
        detached.push({ url, id })
        return detached.length === 1 ? delayedAck.promise : new Response(null, { status: 204 })
      }
      if (url.includes("/history")) {
        return Response.json(snapshotPayload(state, undefined, { history: "omit" }))
      }
      opened.push({ url, id })
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(serializeFrame(snapshotFrame(state, undefined, "meta"))),
            )
            init?.signal?.addEventListener("abort", () => controller.close(), { once: true })
          },
        }),
      )
    })
    vi.stubGlobal("fetch", fetcher)
    const vm = new AgentSession()
    const attach = () =>
      vm.attachRemoteToLiveAgent({
        agentId: "same-agent",
        cliKind: "opencode",
        cwd: "/synthetic",
        transport: "http",
      })

    setBeUrlBase(a)
    await attach()
    setBeUrlBase(b)
    await vm.leaveRunning()
    await attach()
    setBeUrlBase(a)
    await vm.leaveRunning()
    await attach()
    const view = vm.ingestView()
    delayedAck.reject(new Error("lost ACK"))
    await new Promise((resolve) => setTimeout(resolve, 0))
    vm.notifySessionNavigatedAway()
    vm.notifySessionNavigatedAway()
    expect(view?.viewerTarget?.apiBase).toBe(a)
    expect(opened.map(({ url }) => url)).toEqual(
      [a, b, a].map((base) => `${base}/api/agents/same-agent/events?snapshot=meta`),
    )
    expect(new Set(opened.map(({ id }) => id)).size).toBe(3)
    expect(opened.every(({ id }) => id && id !== "undefined")).toBe(true)
    expect(detached).toEqual(
      [a, b, a].map((base, index) => ({
        url: `${base}/api/agents/same-agent/viewer`,
        id: opened[index]?.id,
      })),
    )
    expect(
      fetcher.mock.calls.every(([url]) => url.startsWith(`${a}/`) || url.startsWith(`${b}/`)),
    ).toBe(true)
    expect(vm.status).toBe("idle")
  })
})
