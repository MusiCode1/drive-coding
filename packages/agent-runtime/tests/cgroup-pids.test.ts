import { describe, expect, it } from "vitest"
import { collectCgroupProcessIds } from "../src/host/cgroup-pids.js"

describe("collectCgroupProcessIds", () => {
  it("rejects cgroup paths escaping root", () => {
    const res = collectCgroupProcessIds(
      "/user.slice/../escape",
      "/sys/fs/cgroup",
      { maxPids: 10 },
      { readFile: () => "1\n", readDir: () => [] },
    )
    expect(res.pids).toEqual([])
  })

  it("walks child cgroup directories", () => {
    const files = new Map<string, string>([
      ["/sys/fs/cgroup/user.slice/u/cgroup.procs", "10\n"],
      ["/sys/fs/cgroup/user.slice/u/child/cgroup.procs", "11\n"],
    ])
    const dirs = new Map<string, string[]>([["/sys/fs/cgroup/user.slice/u", ["child"]]])
    const res = collectCgroupProcessIds(
      "/user.slice/u",
      "/sys/fs/cgroup",
      { maxPids: 10 },
      {
        readFile: (p) => files.get(p),
        readDir: (p) => dirs.get(p),
      },
    )
    expect(res.pids.sort((a, b) => a - b)).toEqual([10, 11])
  })
})
