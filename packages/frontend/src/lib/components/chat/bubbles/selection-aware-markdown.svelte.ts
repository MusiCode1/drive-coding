/** Keep selected Markdown nodes in place until the selection leaves the bubble. */
export function selectionAwareMarkdown(readText: () => string) {
  const markdown = $state<{ node?: HTMLDivElement; text: string }>({ text: "" })

  $effect.pre(() => {
    const next = readText()
    const node = markdown.node
    if (!node) {
      markdown.text = next
      return
    }

    const doc = node.ownerDocument
    const hasSelection = () => {
      const selection = doc.getSelection()
      return (
        selection !== null &&
        !selection.isCollapsed &&
        (node.contains(selection.anchorNode) || node.contains(selection.focusNode))
      )
    }

    if (!hasSelection()) {
      markdown.text = next
      return
    }

    function resume() {
      if (hasSelection()) return
      markdown.text = next
      doc.removeEventListener("selectionchange", resume)
    }
    doc.addEventListener("selectionchange", resume)
    return () => doc.removeEventListener("selectionchange", resume)
  })

  return markdown
}
