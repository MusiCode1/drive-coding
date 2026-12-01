import {
  ANDROID_PROFILE_SELECTOR,
  matchesAndroidDocumentPolicy,
} from "@drive-coding/core/config/android-document"

export function requireAndroidProfile(): void {
  // The trusted response applies this policy during parsing. A separate fetch
  // cannot establish which policy the active document received.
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
}
