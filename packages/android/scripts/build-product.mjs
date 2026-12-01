import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import { verifyProduct } from "./verify-product.mjs"

const product = fileURLToPath(new URL("../product/", import.meta.url))
const wrapperJar = fileURLToPath(
  new URL("../android/gradle/wrapper/gradle-wrapper.jar", import.meta.url),
)
const required = [
  "JAVA_HOME",
  "DRIVE_CODING_ANDROID_APP_ORIGIN",
  "DRIVE_CODING_ANDROID_ACCESS_ORIGIN",
  "DRIVE_CODING_ANDROID_VERSION_CODE",
  "DRIVE_CODING_ANDROID_VERSION_NAME",
  "DRIVE_CODING_ANDROID_KEYSTORE",
  "DRIVE_CODING_ANDROID_STORE_PASSWORD",
  "DRIVE_CODING_ANDROID_KEY_ALIAS",
  "DRIVE_CODING_ANDROID_KEY_PASSWORD",
]

try {
  const absent = required.filter((name) => !process.env[name]?.trim())
  if (absent.length) throw new Error(`Required build inputs: ${absent.join(", ")}`)
  if (process.env.DRIVE_CODING_ANDROID_TEST_PORT !== undefined) {
    throw new Error("Unset DRIVE_CODING_ANDROID_TEST_PORT before building the Android product.")
  }
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  if (!sdk || !existsSync(join(sdk, "platforms", "android-36", "android.jar"))) {
    throw new Error("Set ANDROID_HOME to an Android SDK with platform android-36 installed.")
  }
  const java = join(
    process.env.JAVA_HOME,
    "bin",
    process.platform === "win32" ? "java.exe" : "java",
  )
  if (!existsSync(java)) throw new Error("Set JAVA_HOME to a Java 21 JDK.")
  const gradle = process.env.DRIVE_CODING_ANDROID_GRADLE
  if (gradle && (!isAbsolute(gradle) || !existsSync(gradle))) {
    throw new Error(
      "DRIVE_CODING_ANDROID_GRADLE must name an absolute path to the Gradle executable.",
    )
  }
  const options = process.argv.slice(2)
  if (options.some((arg) => arg !== "--offline"))
    throw new Error("The supported build option is --offline.")
  const wrapperArgs = gradle ? [] : ["-cp", wrapperJar, "org.gradle.wrapper.GradleWrapperMain"]
  const result = spawnSync(
    gradle || java,
    [
      ...wrapperArgs,
      "--no-daemon",
      "--no-configuration-cache",
      "--no-build-cache",
      ...options,
      ":assembleRelease",
    ],
    { cwd: product, stdio: "inherit" },
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
  const output = join(product, "build", "outputs", "apk", "release")
  const metadata = JSON.parse(readFileSync(join(output, "output-metadata.json"), "utf8"))
  if (metadata.variantName !== "release" || metadata.elements.length !== 1) {
    throw new Error("Expected one release APK.")
  }
  const apk = join(output, metadata.elements[0].outputFile)
  verifyProduct(sdk, apk)
  console.log(`Verified signed product APK: ${apk}`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
