import { useCallback, useRef } from 'react'

/** Reveal a newly mounted disclosure without moving focus onto a confirmation. */
export function useInlinePanel() {
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useCallback((element: HTMLElement | null) => {
    if (!element) return
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return () => {
      // A click outside the disclosure has already chosen a different target.
      if (element.contains(element.ownerDocument.activeElement)) trigger.current?.focus()
    }
  }, [])
  return { trigger, panel }
}
