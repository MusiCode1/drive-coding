/** Runtime requirements for the standalone terminal feature. */
export function terminalRuntimeAvailable(): boolean {
  if (typeof process !== "undefined" && process.platform !== "linux") return false
  if (typeof Bun === "undefined") return false
  if (typeof Bun.Terminal !== "function") return false
  const tmux = Bun.which?.("tmux")
  return tmux !== null && tmux !== undefined
}
