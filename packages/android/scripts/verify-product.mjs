import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const appId = "io.drivecoding.android"

export function verifyContents({ badging, manifest, networkPolicy, files }) {
  if (!badging.startsWith(`package: name='${appId}' `))
    throw new Error("Unexpected product application ID.")
  if (badging.includes("application-debuggable")) throw new Error("Product APK is debuggable.")
  const elements = manifest.split(/\n[ \t]*E: /)
  const findElement = (kind, name) =>
    elements.find(
      (element) => element.split(/\s/, 1)[0] === kind && element.includes(`"${appId}.${name}"`),
    )
  const activity = findElement("activity", "ProductActivity")
  const service = findElement("service", "CallService")
  if (!activity || !service) throw new Error("Product launcher or microphone service is missing.")
  if (
    !/android:exported[^\r\n]*\(type 0x12\)0x0(?:\r?\n|$)/.test(service) ||
    !/android:foregroundServiceType[^\r\n]*\(type 0x11\)0x80(?:\r?\n|$)/.test(service)
  ) {
    throw new Error("Product microphone service must be microphone-typed and private.")
  }
  if (!/android:usesCleartextTraffic[^\r\n]*\(type 0x12\)0x0(?:\r?\n|$)/.test(manifest)) {
    throw new Error("Product manifest must explicitly disable cleartext.")
  }
  if (
    !/A: cleartextTrafficPermitted[^\r\n]*\(type 0x12\)0x0(?:\r?\n|$)/.test(networkPolicy) ||
    /debug-overrides|domain-config/.test(networkPolicy)
  ) {
    throw new Error("Product network configuration must disable cleartext for all domains.")
  }
  if (/capacitor|loopback_network_security|assets\/public\/|probe\.js/i.test(files)) {
    throw new Error("Probe or Capacitor files leaked into the product APK.")
  }
}

export function verifyProduct(sdk, apk) {
  const tools = join(sdk, "build-tools", "35.0.0")
  const windows = process.platform === "win32"
  const aapt = join(tools, windows ? "aapt.exe" : "aapt")
  const aapt2 = join(tools, windows ? "aapt2.exe" : "aapt2")
  const java = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, "bin", windows ? "java.exe" : "java")
    : "java"
  function run(command, args) {
    const result = spawnSync(command, args, {
      encoding: "utf8",
    })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`${command} failed with status ${result.status}.`)
    return result.stdout
  }
  const manifest = run(aapt, ["dump", "xmltree", apk, "AndroidManifest.xml"])
  const badging = run(aapt, ["dump", "badging", apk])
  if (!badging.startsWith(`package: name='${appId}' `))
    throw new Error("Unexpected product application ID.")
  const resourceId = /android:networkSecurityConfig[^\r\n]*=@(0x[0-9a-f]+)/.exec(manifest)?.[1]
  const resources = run(aapt2, ["dump", "resources", apk])
  const config =
    /^ +resource (0x[0-9a-f]+) xml\/product_network_security\r?\n +\(\) \(file\) (res\/[^\s]+\.xml) type=XML$/m.exec(
      resources,
    )
  if (!resourceId || !config || config[1] !== resourceId) {
    throw new Error("Product manifest must reference its packaged network security policy.")
  }
  verifyContents({
    badging,
    manifest,
    networkPolicy: run(aapt, ["dump", "xmltree", apk, config[2]]),
    files: run(aapt, ["list", apk]),
  })
  run(java, ["-jar", join(tools, "lib", "apksigner.jar"), "verify", "--verbose", apk])
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
    if (!sdk || !process.argv[2]) throw new Error("Set ANDROID_HOME and pass a release APK path.")
    verifyProduct(sdk, process.argv[2])
    console.log("Verified signed product APK.")
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
