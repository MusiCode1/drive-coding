const tails = new Map<string, Promise<void>>()

export function withAgentQueue<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
  const prior = tails.get(agentId) ?? Promise.resolve()
  const next = prior.catch(() => {}).then(fn)
  tails.set(
    agentId,
    next.then(
      () => {},
      () => {},
    ),
  )
  return next
}