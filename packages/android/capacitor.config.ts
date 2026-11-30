import type { CapacitorConfig } from "@capacitor/cli"

const liveTestPort = process.env.DRIVE_CODING_ANDROID_TEST_PORT
if (
  liveTestPort !== undefined &&
  (!/^[0-9]+$/.test(liveTestPort) || Number(liveTestPort) < 1 || Number(liveTestPort) > 65535)
) {
  throw new Error("DRIVE_CODING_ANDROID_TEST_PORT must be a valid loopback port")
}

const config: CapacitorConfig = {
  appId: "io.drivecoding.android.probe",
  appName: "drive-coding Mic Probe",
  webDir: "build/web",
  // Debug builds can load a loopback-only test server via adb reverse.
  ...(liveTestPort ? { server: { url: `http://localhost:${liveTestPort}`, cleartext: true } } : {}),
}

export default config
