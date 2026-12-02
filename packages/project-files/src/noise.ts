export const NOISE_DIRS = new Set<string>(["node_modules"])

export async function isHiddenEntry(
  name: string,
  fullPath: string,
): Promise<boolean> {
  if (name.startsWith(".")) return true
  if (NOISE_DIRS.has(name)) return true
  void fullPath
  return false
}