export { parseSidecarArgs, runSidecar } from "./bin/agent-sidecar.js"
export {
  type AgentBackend,
  createBackend,
  defaultModeFor,
  HOSTABLE,
  lineSplitter,
  SIDECAR_BACKENDS,
  type SidecarMode,
} from "./sidecar-backend.js"
