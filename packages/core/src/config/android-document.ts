export const ANDROID_SHELL_UA = "DriveCodingAndroid/1"

export function advertisedAndroidShell(userAgent: string): string | undefined {
  return userAgent
    .split(/\s+/)
    .find((token) => token === "DriveCodingAndroid" || token.startsWith("DriveCodingAndroid/"))
}

export const ANDROID_PROFILE_REVISION = "3"
export const ANDROID_PROFILE_HEADER = "X-Drive-Coding-Android-Profile"
export const ANDROID_PROFILE_ATTRIBUTE = "data-drive-coding-android-profile"
export const ANDROID_PROFILE_SELECTOR = `meta[http-equiv="Content-Security-Policy"][${ANDROID_PROFILE_ATTRIBUTE}="${ANDROID_PROFILE_REVISION}"]`

const SCRIPT_POLICY =
  "frame-src 'none'; child-src 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'"
const WORKER_POLICY = "; script-src-attr 'none'; worker-src 'self' blob:"
export const ANDROID_FRAME_ANCESTORS = "; frame-ancestors 'none'"

export function androidDocumentPolicy(scriptHashes: readonly string[]): string {
  const hashes = scriptHashes.map((hash) => ` 'sha256-${hash}'`).join("")
  return `${SCRIPT_POLICY}${hashes}${WORKER_POLICY}`
}

export function matchesAndroidDocumentPolicy(policy: string): boolean {
  return (
    policy.startsWith(SCRIPT_POLICY) &&
    policy.endsWith(WORKER_POLICY) &&
    /^(?: 'sha256-[A-Za-z0-9+/]{43}=')*$/.test(
      policy.slice(SCRIPT_POLICY.length, -WORKER_POLICY.length),
    )
  )
}
