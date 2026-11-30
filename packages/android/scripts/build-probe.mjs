import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const packageDir = fileURLToPath(new URL("../", import.meta.url))
const webDir = new URL("../build/web/", import.meta.url)
const androidDir = fileURLToPath(new URL("../android/", import.meta.url))

function run(command, args, cwd, shell = false) {
  const result = spawnSync(command, args, { cwd, shell, stdio: "inherit" })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

rmSync(webDir, { recursive: true, force: true })
mkdirSync(webDir, { recursive: true })
cpSync(new URL("../probe/", import.meta.url), webDir, { recursive: true })

const require = createRequire(import.meta.url)
run(
  process.execPath,
  [require.resolve("@capacitor/cli/bin/capacitor"), "sync", "android"],
  packageDir,
)
const windows = process.platform === "win32"
run(
  windows ? "gradlew.bat" : "./gradlew",
  ["--no-daemon", ":app:assembleDebug"],
  androidDir,
  windows,
)
