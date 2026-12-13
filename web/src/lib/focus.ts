const CONTROLS =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])'

// When the focused element leaves the page, as a removed row or a form remounted with what the server stored, the
// focus goes to the next control at its place rather than back to the top of the page. Returns the cleanup.
export function keepFocus(): () => void {
  let focused: Node | null = null

  function remember(event: FocusEvent) {
    focused = event.target as Node
  }

  const observer = new MutationObserver((records) => {
    const lost = focused
    if (!lost || lost.isConnected || document.activeElement !== document.body) return
    focused = null
    const removal = records.find((record) => Array.from(record.removedNodes).some((node) => node.contains(lost)))
    if (removal) nearestControl(removal)?.focus()
  })

  document.addEventListener('focusin', remember)
  observer.observe(document.body, { childList: true, subtree: true })
  return () => {
    document.removeEventListener('focusin', remember)
    observer.disconnect()
  }
}

// The first control after the place of the removed node, else the last one before it.
function nearestControl({ target, previousSibling }: MutationRecord): HTMLElement | undefined {
  const sibling = previousSibling?.isConnected ? previousSibling : null
  const start = sibling ?? target
  if (!start.isConnected) return undefined

  const controls = Array.from(document.querySelectorAll<HTMLElement>(CONTROLS)).filter((control) =>
    control.checkVisibility(),
  )
  const isAfter = (control: HTMLElement) =>
    (start.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && !sibling?.contains(control)
  return controls.find(isAfter) ?? controls.findLast((control) => !isAfter(control))
}
