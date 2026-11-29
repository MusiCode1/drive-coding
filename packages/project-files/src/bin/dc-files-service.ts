#!/usr/bin/env bun
/**
 * dc-files — read-only project file service for split deployment (Unix socket RPC).
 */
import { unlink } from "node:fs/promises"
import { startDcFilesServer } from "../service/dc-files-server.js"

const socketPath = process.env.DC_FILES_SOCKET ?? "/shared/files-rpc/project-files.sock"

try {
  await unlink(socketPath).catch(() => undefined)
} catch {
  /* ignore */
}

const blocked = [
  "/shared/control",
  "/shared/acp",
  "/run/dc-launcher/creds",
]

const server = await startDcFilesServer({
  socketPath,
  env: process.env,
  blockedPaths: blocked,
})

const shutdown = () => {
  void server.close().finally(() => process.exit(0))
}
process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)