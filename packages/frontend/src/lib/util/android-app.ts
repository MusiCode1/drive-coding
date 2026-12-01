import { advertisedAndroidShell } from "@drive-coding/core/config/android-document"

export function isAndroidApp(): boolean {
  return (
    typeof navigator !== "undefined" &&
    advertisedAndroidShell(navigator.userAgent ?? "") !== undefined
  )
}
