/**
 * presence-poller.svelte.ts — סקר presence בסשן (slice liveness C3+C4).
 *
 * POST /api/agents/:id/presence כל 12ש׳ כשבסשן+גלוי; שקט ברקע; מיידי בפוקוס;
 * לוקח בעלות מחדש דרך notifySessionAttached כש-attached=false.
 *
 * banner — state נפרד מ-session.error (לא נוגע ב-crashReason / openedElsewhere).
 */
import type { MachineStats } from "@drive-coding/core"
import type { ViewerTarget } from "@drive-coding/core/session"
import { notifySessionAttached, postPresence } from "$lib/adapters/agents-api"
import type { PresenceBanner } from "$lib/engines/disconnect-banner"
// slice sse-liveness Commit 4ב: PRESENCE_INTERVAL_MS/PRESENCE_BANNER_DELAY_MS
// רוכזו ל-liveness-thresholds.ts (מקום-אחד לכל ספי-החיוּת). מיוצאים-מחדש
// מכאן, לא נמחקו — 12 assertions ב-presence-poller.test.svelte.ts מייבאים
// אותם דרך הקובץ הזה.
import { PRESENCE_BANNER_DELAY_MS, PRESENCE_INTERVAL_MS } from "$lib/engines/liveness-thresholds"
import { beUrl } from "$lib/util/be-url"
import { diagnosedRefresh, isCloudflareChallenge } from "$lib/util/cloudflare-detect"
import { connInfo, connWarn } from "$lib/util/conn-log"
import {
  initPageVisibility,
  isPageHidden,
  onPageBecameVisible,
} from "$lib/util/page-visibility.svelte"
import type { AgentSession } from "./agent-session.svelte"

export { PRESENCE_BANNER_DELAY_MS, PRESENCE_INTERVAL_MS }

export type DisconnectBannerKind = PresenceBanner

export class PresencePoller {
  /** באנר ניתוק — נפרד מ-session.error (§C4, handover decision #2). */
  banner = $state<DisconnectBannerKind | null>(null)

  /** מדדי RAM/CPU מה-presence tick — slice machine-stats-in-session. */
  machine = $state<MachineStats | null>(null)

  readonly #session: AgentSession
  #intervalId: ReturnType<typeof setInterval> | null = null
  #bannerTimer: ReturnType<typeof setTimeout> | null = null
  #failureSince: number | null = null
  #cloudflare = false
  #abort: AbortController | null = null
  #disposeVisibility: (() => void) | null = null
  #unsubVisible: (() => void) | null = null
  #target?: ViewerTarget

  constructor(session: AgentSession) {
    this.#session = session
  }

  /** פעם אחת מ-+layout — מאזיני visibility/focus. */
  init(): void {
    if (this.#disposeVisibility) return
    this.#disposeVisibility = initPageVisibility()
    this.#unsubVisible = onPageBecameVisible(() => {
      if (this.#target && !isPageHidden()) {
        void this.tick("focus")
      }
    })
  }

  dispose(): void {
    this.stop()
    this.#unsubVisible?.()
    this.#unsubVisible = null
    this.#disposeVisibility?.()
    this.#disposeVisibility = null
  }

  /** נקרא מ-$effect ב-layout לפי מצב סשן + נראות. */
  sync(opts: { inSession: boolean; agentId: string | null; hidden: boolean }): void {
    const target = this.#session.ingestView()?.viewerTarget
    if (!opts.inSession || !target || target.agentId !== opts.agentId) {
      this.stop()
      return
    }
    const changed = target !== this.#target
    if (changed) {
      this.stop()
      this.#target = target
    }
    if (opts.hidden) {
      this.#stopInterval()
      this.#abortInFlight()
      return
    }
    this.#ensureInterval()
    if (changed) void this.tick("initial")
  }

  stop(): void {
    this.#target = undefined
    this.#stopInterval()
    this.#abortInFlight()
    this.clearBanner()
    this.machine = null
  }

  onSseReconnected(): void {
    this.clearBanner()
  }

  clearBanner(): void {
    // רק על מעבר — clearBanner נקרא בכל tick מוצלח, ויומן בכל 12ש׳ הוא רעש.
    if (this.banner !== null) connInfo("banner-cleared", { was: this.banner })
    this.banner = null
    this.#failureSince = null
    this.#cloudflare = false
    if (this.#bannerTimer !== null) {
      clearTimeout(this.#bannerTimer)
      this.#bannerTimer = null
    }
  }

  async tick(_reason: "interval" | "focus" | "initial"): Promise<void> {
    const target = this.#target
    if (!target || !this.#owns(target) || isPageHidden() || this.#abort) return
    if (this.#session.status !== "connected") {
      this.#handleFailure(new Error("transport disconnected"), target)
      return
    }

    const sessionId = this.#session.sessionState.sessionId
    const attempt = new AbortController()
    this.#abort = attempt
    const isCurrent = () => this.#abort === attempt && this.#owns(target)
    try {
      const res = await postPresence(target, attempt.signal)
      if (!isCurrent()) return
      if (!res.agent) {
        this.#handleGone(target.agentId)
        return
      }
      this.clearBanner()
      this.machine = res.machine
      if (!res.agent.attached && sessionId && sessionId === this.#session.sessionState.sessionId) {
        await notifySessionAttached(target.agentId, sessionId, {
          replace: true,
          apiBase: target.apiBase,
          signal: attempt.signal,
        }).catch(() => {})
      }
    } catch (err) {
      if (isCurrent()) this.#handleFailure(err, target)
    } finally {
      if (this.#abort === attempt) this.#abort = null
    }
  }

  #owns(target: ViewerTarget): boolean {
    return (
      this.#target === target &&
      this.#session.ingestView()?.viewerTarget === target &&
      this.#session.agentId === target.agentId
    )
  }

  async refreshPage(): Promise<void> {
    await diagnosedRefresh(this.#target ? `${this.#target.apiBase}/` : beUrl("/"))
  }

  #ensureInterval(): void {
    if (this.#intervalId !== null) return
    this.#intervalId = setInterval(() => {
      void this.tick("interval")
    }, PRESENCE_INTERVAL_MS)
  }

  #stopInterval(): void {
    if (this.#intervalId !== null) {
      clearInterval(this.#intervalId)
      this.#intervalId = null
    }
  }

  #abortInFlight(): void {
    this.#abort?.abort()
    this.#abort = null
  }

  /**
   * `POST /presence` על סוכן שאינו קיים מחזיר 200 `{ok:true, agent:null}`.
   * `agent === null` הוא סיגנל ודאי — סוכן שאיננו, לא תקלה חולפת.
   *
   * 🔴 אל תעצור את הסקר. `sync()` קורא ל-`#ensureInterval()` ללא תנאי, והעצירה
   * אינה מחזיקה. הגארד ב-`#applyBanner` הופך סקרים חוזרים ל-no-op על הבאנר.
   */
  #handleGone(agentId: string): void {
    if (this.banner === "gone") return
    connWarn("presence-gone", { agentId })
    if (this.#bannerTimer !== null) {
      clearTimeout(this.#bannerTimer)
      this.#bannerTimer = null
    }
    this.#failureSince = null
    this.banner = "gone"
  }

  #handleFailure(err: unknown, target: ViewerTarget): void {
    const { cloudflare } = classifyPresenceError(err)
    if (cloudflare) this.#cloudflare = true

    const now = Date.now()
    if (this.#failureSince === null) {
      this.#failureSince = now
      if (this.#bannerTimer !== null) clearTimeout(this.#bannerTimer)
      this.#bannerTimer = setTimeout(() => {
        this.#bannerTimer = null
        if (this.#owns(target) && this.#failureSince !== null) this.#applyBanner()
      }, PRESENCE_BANNER_DELAY_MS)
      return
    }

    if (now - this.#failureSince >= PRESENCE_BANNER_DELAY_MS) {
      this.#applyBanner()
    }
  }

  #applyBanner(): void {
    if (this.banner === "gone") return // מצב סופי — לא נדרס בהמתנה
    const next = this.#cloudflare ? "cloudflare" : "reconnecting"
    if (this.banner !== next) {
      connWarn("banner", {
        kind: next,
        sinceMs: this.#failureSince ? Date.now() - this.#failureSince : 0,
      })
    }
    this.banner = next
  }
}

/** @internal — לטסטים */
export function classifyPresenceError(err: unknown): { cloudflare: boolean } {
  const message = err instanceof Error ? err.message : String(err)
  const statusMatch = /postPresence failed: (\d+)/.exec(message)
  const status = statusMatch ? Number(statusMatch[1]) : null
  const bodyStart = message.indexOf(" ")
  const body = bodyStart >= 0 ? message.slice(bodyStart) : message
  const fakeRes =
    status !== null
      ? ({
          status,
          headers: { get: () => null },
        } as unknown as Response)
      : null
  return { cloudflare: isCloudflareChallenge(fakeRes, body) }
}
