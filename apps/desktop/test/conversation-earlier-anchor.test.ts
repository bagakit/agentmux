// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { conversationReadingAnchor, restoreConversationAnchor } from '@agentmux/client-ui/conversation-reading-anchor'
import { conversationReadingNode } from '../../../packages/client-ui/src/lib/conversation-body-work'

const surfaces: HTMLElement[] = []
afterEach(() => { getSelection()?.removeAllRanges(); surfaces.splice(0).forEach(surface => surface.remove()); vi.restoreAllMocks() })

// Model the browser's real scroll clamp, with geometry depending on the actual applied scroll.
// The private full-App probe separately records native Chromium rectangles and frame positions.
function foldedPage(quantize = (value: number) => value) {
  const viewport = document.createElement('div'), row = document.createElement('div')
  row.dataset.nativeRecordId = 'original'
  viewport.style.paddingBottom = '24px'; viewport.append(row); document.body.append(viewport); surfaces.push(viewport)
  let scroll = 0, end = 478
  const setScroll = vi.fn((target: number) => { scroll = Math.max(0, Math.min(quantize(target), viewport.scrollHeight - viewport.clientHeight)) })
  Object.defineProperties(viewport, {
    clientHeight: { value: 600 },
    scrollHeight: { get: () => Math.max(600, end + 24) },
    scrollTop: { get: () => scroll, set: setScroll }
  })
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600)
  row.getBoundingClientRect = () => new DOMRect(0, 258 - scroll, 300, 20)
  return { viewport, row, setScroll, growBelow(pixels: number) { end += pixels } }
}

it('clamps the original row to the natural reading extent and restores its exact offset as more content fits', () => {
  const { viewport, row, growBelow, setScroll } = foldedPage()
  const anchor = { kind: 'record' as const, id: 'original', offset: 180 }
  restoreConversationAnchor(viewport, anchor)
  expect(viewport.scrollTop).toBe(0); expect(row.getBoundingClientRect().top).toBe(258)
  growBelow(150); restoreConversationAnchor(viewport, anchor)
  expect(viewport.scrollTop).toBe(52); expect(row.getBoundingClientRect().top).toBe(206)
  growBelow(26); restoreConversationAnchor(viewport, anchor)
  expect(viewport.scrollTop).toBe(78); expect(row.getBoundingClientRect().top).toBe(180)
  setScroll.mockClear(); restoreConversationAnchor(viewport, anchor)
  expect(setScroll).not.toHaveBeenCalled()
})

it('leaves scrolling alone when the retained row or its geometry is missing', () => {
  const { viewport, row, setScroll } = foldedPage()
  restoreConversationAnchor(viewport, { kind: 'record', id: 'missing', offset: 180 })
  row.getBoundingClientRect = () => new DOMRect(0, 258, 300, 0)
  restoreConversationAnchor(viewport, { kind: 'record', id: 'original', offset: 180 })
  expect(setScroll).not.toHaveBeenCalled()
})

it.each([
  { kind: 'record', extra: 0 }, { kind: 'record', extra: 4240 }, { kind: 'layout', extra: 0 }
])('keeps the $kind offset when a prepended placeholder expands with $extra more pixels of earlier rows', ({ kind, extra }) => {
  const { viewport, row, growBelow } = foldedPage()
  growBelow(20000)
  let prepend = 0, expanded = 0
  const earlier = document.createElement('div')
  if (kind === 'layout') {
    delete row.dataset.nativeRecordId
    row.dataset.conversationLayoutKey = 'captured'
    earlier.dataset.conversationLayoutKey = 'earlier'
  } else earlier.dataset.nativeRecordId = 'earlier'
  earlier.getBoundingClientRect = () => new DOMRect(0, prepend - 16 - viewport.scrollTop, 300, 128 + expanded)
  row.getBoundingClientRect = () => new DOMRect(0, prepend + expanded + 242 - viewport.scrollTop, 300, 1600)
  const original = conversationReadingAnchor(viewport)!
  expect(original.kind).toBe(kind)
  viewport.prepend(earlier)
  prepend = 4286
  restoreConversationAnchor(viewport, original)
  expect(earlier.getBoundingClientRect().top).toBe(-16)
  expect(row.getBoundingClientRect().top).toBe(242)
  const enumerate = vi.spyOn(viewport, 'querySelectorAll')
  const capture = () => conversationReadingAnchor(viewport, undefined, false, [earlier, row], original)
  const retained = capture()!
  prepend += extra
  expanded = 1472
  restoreConversationAnchor(viewport, retained)
  expect(row.getBoundingClientRect().top).toBe(242)
  expect(viewport.scrollTop).toBe(prepend + expanded)
  expect(enumerate).not.toHaveBeenCalled()
})

it('tracks the actual landing without compounding rounding across partial layouts', () => {
  const { viewport, row, growBelow } = foldedPage(value => Math.round(value * 2) / 2)
  growBelow(20000)
  let added = 0
  row.getBoundingClientRect = () => new DOMRect(0, added + 242 - viewport.scrollTop, 300, 1600)
  const earlier = document.createElement('div')
  earlier.dataset.nativeRecordId = 'earlier'
  earlier.getBoundingClientRect = () => new DOMRect(0, 4286 - 16 - viewport.scrollTop, 300, added - 4286 + 128)
  let anchor = conversationReadingAnchor(viewport)!
  viewport.prepend(earlier)
  const capture = () => conversationReadingAnchor(viewport, undefined, false, [earlier, row], anchor)!
  for (added of [4286.25, 4286.5, 5758.25]) {
    anchor = restoreConversationAnchor(viewport, anchor)
    expect(viewport.scrollTop).toBe(Math.round(added * 2) / 2)
    anchor = capture()
    expect(anchor.id).toBe('original')
  }
  viewport.scrollTop += 0.5
  expect(capture().id).toBe('earlier')
})

it('lets a fresh gesture, selected text or motion away from the original offset choose a new anchor', () => {
  const { viewport, row, growBelow } = foldedPage()
  growBelow(800)
  const original = conversationReadingAnchor(viewport)!
  const earlier = document.createElement('div')
  earlier.dataset.nativeRecordId = 'earlier'; earlier.textContent = 'Selected body'
  earlier.getBoundingClientRect = () => new DOMRect(0, 10, 300, 120)
  viewport.prepend(earlier)
  const capture = () => conversationReadingAnchor(viewport, undefined, false, [earlier, row], original)
  expect(capture()).toEqual(original)
  expect(conversationReadingAnchor(viewport, undefined, false, [earlier, row])?.id).toBe('earlier')
  const range = document.createRange(); range.selectNodeContents(earlier.firstChild!); getSelection()!.addRange(range)
  expect(capture()?.id).toBe('earlier')
  getSelection()!.removeAllRanges()
  viewport.scrollTop = 1
  expect(capture()?.id).toBe('earlier')
  viewport.scrollTop = 0
  row.remove()
  expect(capture()?.id).toBe('earlier')
})

it('anchors the selected native original before a stale visible leading-group candidate', () => {
  const viewport = document.createElement('div'), group = document.createElement('div'), card = document.createElement('div'), head = document.createElement('button'), row = document.createElement('div')
  group.dataset.conversationProcessKey = 'leading'; card.className = 'wf-card--observation'; card.dataset.observationId = 'stable-leading'
  const header = document.createElement('div'), action = document.createElement('button')
  header.className = 'wf-observation__header'; action.textContent = 'Pin original group'
  head.className = 'wf-head'; head.setAttribute('aria-expanded', 'false'); header.append(head, action); card.append(header); group.append(card)
  row.dataset.nativeRecordId = 'selected'; row.textContent = 'Original selected body'; viewport.append(group, row); document.body.append(viewport); surfaces.push(viewport)
  let added = 0
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  group.getBoundingClientRect = head.getBoundingClientRect = () => new DOMRect(0, 30 - viewport.scrollTop, 600, 32)
  row.getBoundingClientRect = () => new DOMRect(0, 150 + added - viewport.scrollTop, 600, 80)
  const range = document.createRange(); range.selectNodeContents(row.firstChild!); getSelection()!.addRange(range)
  const collapsed = vi.spyOn(getSelection()!, 'isCollapsed', 'get')
  const anchor = conversationReadingAnchor(viewport, undefined, false, [head])
  expect(anchor).toEqual({ kind: 'record', id: 'selected', offset: 150 })
  expect(collapsed).not.toHaveBeenCalled()
  added = 1040; restoreConversationAnchor(viewport, anchor!)
  expect(row.getBoundingClientRect().top).toBe(150); expect(viewport.scrollTop).toBe(1040)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(conversationReadingNode(group)).toBe(head)
  getSelection()!.removeAllRanges(); viewport.scrollTop = 0
  expect(conversationReadingAnchor(viewport, undefined, false, [head])).toEqual({ kind: 'group', id: 'stable-leading', offset: 30 })
})

it('restores a regrouped folded header by the original process member', () => {
  const { viewport, row, growBelow } = foldedPage()
  growBelow(600)
  row.removeAttribute('data-native-record-id')
  row.dataset.conversationProcessKey = 'old-group'
  row.dataset.conversationProcessMembers = JSON.stringify([{ id: 'same-member', sources: [] }])
  row.innerHTML = '<div class="wf-card--observation" data-observation-id="old-group"><div class="wf-observation__header"><button class="wf-head" aria-expanded="false">Process</button></div></div>'
  const header = row.querySelector<HTMLElement>('button')!
  header.getBoundingClientRect = row.getBoundingClientRect
  const anchor = conversationReadingAnchor(viewport)!
  expect(anchor).toMatchObject({ kind: 'group', id: 'old-group', member: 'same-member', offset: 258 })
  // The first member, and therefore the group ID, changes after a prepended page.
  row.dataset.conversationProcessKey = 'expanded-group'
  row.dataset.conversationProcessMembers = JSON.stringify([{ id: 'earlier-member', sources: [] }, { id: 'same-member', sources: [] }])
  row.firstElementChild!.setAttribute('data-observation-id', 'expanded-group')
  header.getBoundingClientRect = () => new DOMRect(0, 450 - viewport.scrollTop, 300, 20)
  const placed = restoreConversationAnchor(viewport, anchor)
  expect(header.getBoundingClientRect().top).toBe(258)
  expect(conversationReadingAnchor(viewport, undefined, false, [row], placed)).toMatchObject({
    id: 'expanded-group', member: 'same-member'
  })
})

it('uses only existing visible leaves when both selected Range endpoints are offscreen', () => {
  const viewport = document.createElement('div'), start = document.createElement('div'), group = document.createElement('div'), visible = document.createElement('div'), end = document.createElement('div')
  start.dataset.nativeRecordId = 'start'; visible.dataset.nativeRecordId = 'visible'; end.dataset.nativeRecordId = 'end'; group.dataset.conversationProcessKey = 'group'
  for (const row of [start, group, visible, end]) row.textContent = 'Original body'
  viewport.append(start, group, visible, end); document.body.append(viewport); surfaces.push(viewport)
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  start.getBoundingClientRect = () => new DOMRect(0, -200, 600, 80); end.getBoundingClientRect = () => new DOMRect(0, 700, 600, 80)
  group.getBoundingClientRect = () => new DOMRect(0, 30, 600, 32); visible.getBoundingClientRect = () => new DOMRect(0, 150, 600, 80)
  const range = document.createRange(); range.setStart(start.firstChild!, 1); range.setEnd(end.firstChild!, 2); getSelection()!.addRange(range)
  const scan = vi.spyOn(viewport, 'querySelectorAll')
  expect(conversationReadingAnchor(viewport, undefined, false, [group, visible])).toEqual({ kind: 'record', id: 'visible', offset: 150 })
  expect(scan, 'A crossing selection reuses the observed candidates instead of scanning the window').not.toHaveBeenCalled()
})

it('uses a selected original leaf when Range boundaries are offsets on its process container', () => {
  const viewport = document.createElement('div'), group = document.createElement('div'), card = document.createElement('div'), head = document.createElement('button'), row = document.createElement('div')
  group.dataset.conversationProcessKey = 'selected'; card.className = 'wf-card--observation'; card.dataset.observationId = 'stable-parent'
  head.className = 'wf-head'; head.setAttribute('aria-expanded', 'false'); card.append(head, row); group.append(card)
  row.dataset.nativeRecordId = 'selected'; row.textContent = 'Original selected body'; viewport.append(group); document.body.append(viewport); surfaces.push(viewport)
  let added = 0
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  group.getBoundingClientRect = () => new DOMRect(0, 30 - viewport.scrollTop, 600, 200 + added)
  head.getBoundingClientRect = () => new DOMRect(0, 30 - viewport.scrollTop, 600, 32)
  row.getBoundingClientRect = () => new DOMRect(0, 150 + added - viewport.scrollTop, 600, 80)
  const range = document.createRange(); range.selectNodeContents(group); getSelection()!.addRange(range)
  const anchor = conversationReadingAnchor(viewport, undefined, false, [head, row])
  expect(anchor, 'Element offsets describe selected descendants, not the stable process heading').toEqual({ kind: 'record', id: 'selected', offset: 150 })
  added = 1040; restoreConversationAnchor(viewport, anchor!)
  expect(row.getBoundingClientRect().top).toBe(150); expect(getSelection()!.getRangeAt(0)).toBe(range)
})


for (const kind of ['segment', 'record', 'group'] as const) it(`restores a known ${kind} by its quoted JSON identity without enumerating the reading window`, () => {
  const { viewport, row, growBelow } = foldedPage()
  growBelow(200)
  const id = JSON.stringify(['local', 'original-session', kind, 'record"quote\\path'])
  const attribute = kind === 'segment' ? 'data-segment-key' : kind === 'record' ? 'data-native-record-id' : 'data-observation-id'
  row.removeAttribute('data-native-record-id'); row.setAttribute(attribute, id)
  const outside = document.createElement('div'), neighbor = document.createElement('div'), duplicate = document.createElement('div')
  outside.setAttribute(attribute, id); neighbor.setAttribute(attribute, id + '-neighbor'); duplicate.setAttribute(attribute, id)
  const outsideRect = vi.fn(() => new DOMRect(0, 900, 300, 20)), neighborRect = vi.fn(() => new DOMRect(0, 700, 300, 20)), duplicateRect = vi.fn(() => new DOMRect(0, 800, 300, 20))
  outside.getBoundingClientRect = outsideRect; neighbor.getBoundingClientRect = neighborRect; duplicate.getBoundingClientRect = duplicateRect
  document.body.prepend(outside); surfaces.push(outside); viewport.prepend(neighbor); viewport.append(duplicate)
  const body = document.createElement('p'); body.textContent = 'Original selected anchor body'; row.append(body)
  let target: HTMLElement = row
  const nested = document.createElement('button'), nestedRect = vi.fn(() => new DOMRect(0, 1000, 300, 20))
  if (kind === 'group') {
    row.className = 'wf-card--observation'
    nested.className = 'wf-head'; nested.setAttribute('aria-expanded', 'false'); nested.getBoundingClientRect = nestedRect
    const child = document.createElement('div'), nestedHeader = document.createElement('div')
    nestedHeader.className = 'wf-observation__header'; nestedHeader.append(nested); child.append(nestedHeader); row.prepend(child)
    target = document.createElement('button'); target.className = 'wf-head'; target.setAttribute('aria-expanded', 'false')
    const header = document.createElement('div'); header.className = 'wf-observation__header'
    target.getBoundingClientRect = row.getBoundingClientRect; header.append(target); row.append(header)
  }
  const range = document.createRange(); range.selectNodeContents(body.firstChild!); getSelection()!.addRange(range)
  const enumerate = vi.spyOn(viewport, 'querySelectorAll')
  restoreConversationAnchor(viewport, { kind, id, offset: 180 })
  expect(target.getBoundingClientRect().top, 'The original first matching target keeps its saved offset').toBe(180)
  expect(viewport.scrollTop).toBe(78)
  expect(getSelection()!.getRangeAt(0)).toBe(range); expect(getSelection()!.toString()).toBe('Original selected anchor body')
  expect(outsideRect).not.toHaveBeenCalled(); expect(neighborRect).not.toHaveBeenCalled(); expect(duplicateRect).not.toHaveBeenCalled(); expect(nestedRect).not.toHaveBeenCalled()
  expect(enumerate, 'Restoring a known identity must not enumerate the reading window').not.toHaveBeenCalled()
})
