import { closeSync, opendirSync, openSync, readFileSync, readSync } from "node:fs"
import { join } from "node:path"

export { linuxClkTck } from "./clk-tck.js"

import type { ProcIo } from "./process-metrics-engine.js"

export function productionProcIo(cgroupRoot = "/sys/fs/cgroup"): ProcIo {
  const walkIo = {
    readFile(path: string): string | undefined {
      try {
        const fd = openSync(path, "r")
        try {
          const bytes = Buffer.alloc(16 * 1024)
          const n = readSync(fd, bytes)
          return bytes.subarray(0, n).toString("utf8")
        } finally {
          closeSync(fd)
        }
      } catch {
        return undefined
      }
    },
    readDir(path: string): string[] | undefined {
      try {
        const dir = opendirSync(path)
        try {
          const children: string[] = []
          for (let i = 0; i < 256; i++) {
            const entry = dir.readSync()
            if (!entry) return children.sort()
            if (entry.isDirectory()) children.push(entry.name)
          }
          return children.sort()
        } finally {
          dir.closeSync()
        }
      } catch {
        return undefined
      }
    },
  }

  return {
    cgroupRoot,
    walkIo,
    readStat(pid) {
      try {
        return readFileSync(`/proc/${pid}/stat`, "utf8")
      } catch {
        return undefined
      }
    },
    readCgroup(pid) {
      try {
        return readFileSync(`/proc/${pid}/cgroup`, "utf8")
      } catch {
        return undefined
      }
    },
    readStatus(pid) {
      try {
        return readFileSync(`/proc/${pid}/status`, "utf8")
      } catch {
        return undefined
      }
    },
    readCgroupMemory(controlGroup) {
      const rel = controlGroup.replace(/^\//, "")
      try {
        return readFileSync(join(cgroupRoot, rel, "memory.current"), "utf8")
      } catch {
        return undefined
      }
    },
    readCgroupCpuStat(controlGroup) {
      const rel = controlGroup.replace(/^\//, "")
      try {
        return readFileSync(join(cgroupRoot, rel, "cpu.stat"), "utf8")
      } catch {
        return undefined
      }
    },
  }
}
