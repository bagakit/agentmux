/** One visible original and its offset. The bookmark owns neither a DOM tree nor a history page. */
export type RulerPlace = { selector: string; offset: number; original: WeakRef<HTMLElement> }

function originalSelector(node: HTMLElement): string | undefined {
  const attribute = (name: string, value: string) => `[${name}="${CSS.escape(value)}"]`
  const source = node.closest<HTMLElement>('[data-native-source]')?.dataset.nativeSource
  if (source && (node.dataset.nativeRecordId || node.dataset.nativeStepId)) {
    const name = node.dataset.nativeRecordId ? 'data-native-record-id' : 'data-native-step-id'
    const record = attribute(name, node.getAttribute(name)!)
    const owner = attribute('data-native-source', source)
    return `${owner}${record}, ${owner} ${record}`
  }
  if (node.dataset.segmentKey) return attribute('data-segment-key', node.dataset.segmentKey)
  if (node.dataset.deferredProcessId && node.dataset.messageSourceKey)
    return '[data-deferred-process-id]' + attribute('data-message-source-key', node.dataset.messageSourceKey)
  const group = node.closest<HTMLElement>('[data-conversation-process-key]')
  if (group?.dataset.conversationProcessKey && node.matches('.wf-head'))
    return attribute('data-conversation-process-key', group.dataset.conversationProcessKey) + ' .wf-observation__header > .wf-head'
}

/** Observed shells belong to this reader. Unrelated loaded history never enters this search. */
export function captureRulerPlace(feed: HTMLElement, shells: Iterable<Element>): RulerPlace | undefined {
  const bounds = feed.getBoundingClientRect()
  const top = Math.max(bounds.top, feed.querySelector('.activity-ruler')?.getBoundingClientRect().bottom ?? bounds.top)
  let first: RulerPlace | undefined
  for (const shell of shells) {
    if (!(shell instanceof HTMLElement) || !feed.contains(shell)) continue
    const rect = shell.getBoundingClientRect()
    if (rect.bottom <= top || rect.top >= bounds.bottom || !rect.height) continue
    const offset = rect.top - bounds.top
    if (first && first.offset <= offset) continue
    const selector = originalSelector(shell)
    if (selector) first = { selector, offset, original: new WeakRef(shell) }
  }
  return first
}

export function restoreRulerPlace(feed: HTMLElement, place: RulerPlace): HTMLElement | null {
  const original = place.original.deref()
  const node = original && feed.contains(original) && original.matches(place.selector)
    ? original : feed.querySelector<HTMLElement>(place.selector)
  const rect = node?.getBoundingClientRect()
  if (!node || !rect?.height || !feed.clientHeight) return null
  feed.scrollTop += rect.top - feed.getBoundingClientRect().top - place.offset
  return node
}
