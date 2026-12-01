import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { verifyContents } from "./verify-product.mjs"

const valid = {
  badging: "package: name='io.drivecoding.android' versionCode='1'\n",
  manifest: `E: manifest
  E: application
    A: android:usesCleartextTraffic(0x010104ec)=(type 0x12)0x0
    E: activity
      A: android:name="io.drivecoding.android.ProductActivity"
    E: service
      A: android:name="io.drivecoding.android.CallService"
      A: android:exported(0x01010010)=(type 0x12)0x0
      A: android:foregroundServiceType(0x01010599)=(type 0x11)0x80\n`,
  networkPolicy: "A: cleartextTrafficPermitted=(type 0x12)0x0\n",
  files: "AndroidManifest.xml\nclasses.dex\n",
}
verifyContents(valid)
assert.throws(
  () => verifyContents({ ...valid, badging: valid.badging.replace("android'", "android.probe'") }),
  /ID/,
)
assert.throws(
  () => verifyContents({ ...valid, badging: `${valid.badging}application-debuggable` }),
  /debuggable/,
)
assert.throws(
  () =>
    verifyContents({ ...valid, manifest: valid.manifest.replace("0x12)0x0", "0x12)0xffffffff") }),
  /cleartext/,
)
assert.throws(
  () => verifyContents({ ...valid, networkPolicy: `${valid.networkPolicy}E: domain-config` }),
  /network/,
)
assert.throws(
  () => verifyContents({ ...valid, files: `${valid.files}assets/public/probe.js` }),
  /Probe/,
)
assert.throws(
  () => verifyContents({ ...valid, manifest: valid.manifest.replace("0x11)0x80", "0x11)0x1") }),
  /private/,
)
console.log("APK audit: accepted product fixture and rejected six invalid fixtures.")

const main = fileURLToPath(
  new URL("../product/src/main/java/io/drivecoding/android/", import.meta.url),
)
const test = fileURLToPath(
  new URL(
    "../product/src/test/java/io/drivecoding/android/ProductPolicyTest.java",
    import.meta.url,
  ),
)
const classes = mkdtempSync(join(tmpdir(), "drive-coding-android-policy-"))
function run(tool, args) {
  const name = process.platform === "win32" ? `${tool}.exe` : tool
  const command = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", name) : name
  const result = spawnSync(command, args, { stdio: "inherit" })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${tool} failed with status ${result.status}.`)
}
try {
  run("javac", [
    "-d",
    classes,
    join(main, "CapturePermit.java"),
    join(main, "NavigationPolicy.java"),
    join(main, "PermissionPrompt.java"),
    test,
  ])
  run("java", ["-cp", classes, "io.drivecoding.android.ProductPolicyTest"])
} finally {
  rmSync(classes, { recursive: true, force: true })
}
