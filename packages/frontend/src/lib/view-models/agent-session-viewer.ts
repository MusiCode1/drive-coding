import type { SessionState } from "@drive-coding/core/session"
import { createAgent, type CreateAgentInput, deleteAgent } from "$lib/adapters/agents-api"
import { createRemoteView } from "$lib/session/create-session-view"
import type { SessionTransport } from "$lib/session/session-transport"
import type { SessionView, ViewCloseIntent } from "$lib/session/session-view"
import type { ElicitationParams, ElicitationResponse } from "$lib/types/elicitation"
import type { PermissionParams, PermissionResponse } from "$lib/types/permission"
import { beUrl } from "$lib/util/be-url"

export class ViewerAttachAttempt {
  readonly #base = beUrl("").replace(/\/$/, "")
  intent?: ViewCloseIntent

  createAgent(input: CreateAgentInput) {
    return this.#base ? createAgent(input, undefined, this.#base) : createAgent(input)
  }

  deleteAgent(agentId: string): void {
    void (
      this.#base ? deleteAgent(agentId, this.#base) : deleteAgent(agentId)
    ).catch(() => {})
  }

  connect(
    agentId: string,
    transport: SessionTransport,
    onViewCreated: (view: SessionView) => void,
    onSseReconnected: () => void,
  ) {
    return createRemoteView({
      agentId,
      transport,
      baseUrl: this.#base,
      onViewCreated,
      onSseReconnected,
    })
  }
}

export function bindViewerPageHide(leave: () => void): () => void {
  if (typeof window === "undefined") return () => {}
  window.addEventListener("pagehide", leave)
  return () => window.removeEventListener("pagehide", leave)
}

type Dialog<Params, Response> = {
  requestId?: number
  params: Params
  resolve: (response: Response) => void
}

type ReplyContext = {
  view: SessionView
  isCurrent: () => boolean
  onFailure: () => void
}

class PendingReply<Params, Response> {
  #answeredId?: number

  sync(
    incoming: SessionState["pending"]["permission"] | SessionState["pending"]["elicitation"],
    displayed: Dialog<Params, Response> | null,
    { view, isCurrent, onFailure }: ReplyContext,
  ): Dialog<Params, Response> | null {
    if (!incoming) return null
    const { requestId } = incoming
    if (requestId === this.#answeredId || requestId === displayed?.requestId) return displayed
    return {
      requestId,
      params: incoming.params as unknown as Params,
      resolve: (response) => {
        if (!isCurrent()) return
        this.#answeredId = requestId
        try {
          void view.respond(requestId, response).catch(() => {
            if (!isCurrent() || this.#answeredId !== requestId) return
            this.#answeredId = undefined
            onFailure()
          })
        } catch {
          // A test view or other synchronous implementation may throw during teardown.
        }
      },
    }
  }
}

/** Tracks answered request IDs for the lifetime of the current view. */
export class ViewerPendingReplies {
  readonly permission = new PendingReply<PermissionParams, PermissionResponse>()
  readonly elicitation = new PendingReply<ElicitationParams, ElicitationResponse>()
}
