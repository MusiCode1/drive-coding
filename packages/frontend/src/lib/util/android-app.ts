export function isAndroidApp(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /(?:^|\s)DriveCodingAndroid\/1(?:\s|$)/.test(navigator.userAgent)
  )
}
