export function isSplitAgentDeployment(env: NodeJS.ProcessEnv = process.env): boolean {
  const socket = env.AGENT_LAUNCHER_SOCKET
  return socket !== undefined && socket.trim() !== ""
}

export function splitChildBaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!isSplitAgentDeployment(env)) return undefined
  const value = env.AGENT_CHILD_BASE_URL?.trim()
  if (!value) throw new Error("split deployment requires AGENT_CHILD_BASE_URL")

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("AGENT_CHILD_BASE_URL must be an HTTP origin")
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("AGENT_CHILD_BASE_URL must be an HTTP origin")
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "")
  if (
    host === "localhost" ||
    host.startsWith("127.") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host === "[::]" ||
    host.startsWith("[::ffff:7f")
  ) {
    throw new Error("AGENT_CHILD_BASE_URL must not contain loopback in split deployment")
  }
  return url.origin
}
