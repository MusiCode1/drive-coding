import {
  ANDROID_FRAME_ANCESTORS,
  ANDROID_PROFILE_HEADER,
  ANDROID_PROFILE_REVISION,
  ANDROID_PROFILE_SELECTOR,
  matchesAndroidDocumentPolicy,
} from "@drive-coding/core/config/android-document"

export async function requireAndroidProfile(): Promise<void> {
  // Only the active document can supply its early enforced meta policy.
  const meta = document.head?.firstElementChild
  if (
    window.top !== window ||
    window.length !== 0 ||
    !meta?.matches(ANDROID_PROFILE_SELECTOR) ||
    !matchesAndroidDocumentPolicy(meta.getAttribute("content") ?? "")
  ) {
    throw new Error(
      "This page has no isolated Android microphone profile. Reopen drive-coding to reload it.",
    )
  }
  const response = await fetch(window.location.href, {
    method: "HEAD",
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  })
  const policies = (response.headers.get("Content-Security-Policy") ?? "").split(",")
  if (
    !response.ok ||
    response.headers.get(ANDROID_PROFILE_HEADER) !== ANDROID_PROFILE_REVISION ||
    !policies.some((value) => {
      const policy = value.trim()
      return (
        policy.endsWith(ANDROID_FRAME_ANCESTORS) &&
        matchesAndroidDocumentPolicy(policy.slice(0, -ANDROID_FRAME_ANCESTORS.length))
      )
    })
  ) {
    throw new Error(
      "This server needs the drive-coding Android web profile to enable the microphone",
    )
  }
}
