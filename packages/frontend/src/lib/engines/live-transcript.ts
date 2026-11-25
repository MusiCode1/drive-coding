export type LiveTranscriptEntry = {
  /**
   * Stable identity for keyed rendering.
   *
   * F1: the view keyed on `role + text`, which is NOT unique — two consecutive
   * partial chunks can carry the same role and the same text, and Svelte 5.55
   * throws on duplicate keys **in production too**, so the crash lands on the
   * user rather than on us. Identity belongs to the entry, not to its content.
   */
  id: number
  role: "user" | "assistant"
  text: string
  final: boolean
}

let nextTranscriptId = 0

/**
 * Appends or merges, and returns **the entry that actually landed** — the
 * merged `last` or the newly pushed one. Subscribers need that entry, not the
 * caller's id-less fragment: `id` exists precisely so the view can key on it
 * (see its doc above), and handing out an object without one reintroduces the
 * duplicate-key crash it was added to prevent.
 */
export function appendTranscript(
  transcript: LiveTranscriptEntry[],
  entry: { role: "user" | "assistant"; text: string; final: boolean },
): LiveTranscriptEntry {
  const last = transcript.at(-1)
  if (last && last.role === entry.role && !last.final) {
    last.text += entry.text
    last.final = entry.final
    return last
  }
  const appended: LiveTranscriptEntry = { ...entry, id: nextTranscriptId++ }
  transcript.push(appended)
  return appended
}
