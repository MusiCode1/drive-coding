export {
  type AgentSocketMeta,
  agentSocketPath,
  listAgentSockets,
  probeAgentSocket,
  readAgentMeta,
  removeAgentFiles,
  type SocketProbe,
  writeAgentMeta,
} from "./agent-sockets.js"
export {
  deploymentDir,
  deploymentName,
  ensureDeploymentDir,
  snapshotPathIn,
} from "./deployment-dir.js"
export { SIDECAR_CAPABLE, sidecarKinds, socketDirForEnv } from "./sidecar-policy.js"
