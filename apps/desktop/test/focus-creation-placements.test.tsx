// @vitest-environment happy-dom
import { focusTimelineBranches, type FocusTimelineTrack } from '../src/renderer/src/lib/focus-history-timeline'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FocusCardConnections, FocusCreationMarks, rememberFocusCardPlacement } from '../src/renderer/src/components/FocusCardConnections'
import { FocusContextCards, createFocusCardViewport } from '../src/renderer/src/components/FocusContextCards'
import { FocusCreationBranch } from '../src/renderer/src/components/FocusCreationBranch'
import { FocusPlacementCard } from '../src/renderer/src/components/FocusPlacementCard'
import { focusAgentCreations, focusCreationDirectory, focusCreationTree, focusSelectedCreations, type FocusCreationEdge } from '../src/renderer/src/lib/focus-agent-creations'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { unobservedFocusContext } from '../src/renderer/src/lib/focus-source-model'
import { FocusPlacementScope } from '../src/renderer/src/lib/use-focus-context-placements'

const edges: FocusCreationEdge[] = [{ kind: 'creation', from: 'creator', to: 'child', creator: 'Creator', child: 'Child' }]
let host: HTMLDivElement, root: Root
let geometryReads: number
let observed: Set<Element>
let publishIntersections: () => void
let geometryObservers: number

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  geometryReads = 0
  geometryObservers = 0
  observed = new Set()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) {
      geometryObservers++
      publishIntersections = () => callback([...observed].map(target =>
        ({ target, isIntersecting: !target.closest('[data-offscreen]') }) as IntersectionObserverEntry), this as unknown as IntersectionObserver)
    }
    observe(target: Element) { observed.add(target) }
    unobserve(target: Element) { observed.delete(target) }
    disconnect() { observed.clear() }
  })
  // happy-dom has no layout. Give each physical occurrence its own glyph position.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    geometryReads++
    if (this.matches('[data-test-obstacle]')) return new DOMRect(315, 62, 95, 58)
    const slot = this.closest<HTMLElement>('[data-focus-card-key]')
    if (!slot) return new DOMRect(0, 0, 600, 400)
    const x = Number(slot.dataset.x)
    if (slot.hasAttribute('data-offscreen')) return new DOMRect(x, 800, 100, 80)
    if (this.matches('[data-focus-creation-port]')) return new DOMRect(x + 40, 90, 12, 12)
    return new DOMRect(x, 40, 100, 80)
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Board({ list = false, anotherGroup = false, offscreen = 0, obstacle = false, childOffscreen = false, relations = edges }) {
  const [selected, select] = useState<string | null>(null)
  function creator(x: number, pin = false) {
    return <FocusPlacementCard cardKey="creator" data-x={x} data-focus-agent-pin={pin || undefined}
      data-pin-mode={pin ? 'both' : undefined} data-focus-agent-selected={selected === 'creator' && !pin || undefined}>
      <button className="focus-context" onClick={() => select('creator')}>Creator</button>
      <FocusCreationMarks createdAgents="Created Child" />
    </FocusPlacementCard>
  }
  return <div onClickCapture={rememberFocusCardPlacement}><div className="focus-project-lanes__rows">
    {selected && <FocusCardConnections edges={relations} requirePinnedEndpoint={list} />}
    <section><div className="focus-context-group__cards">{creator(20, true)}</div>
      <FocusPlacementScope.Provider value="first">{creator(210)}
        <FocusPlacementCard cardKey="child" data-x={420} data-offscreen={childOffscreen || undefined}>
          <button className="focus-context" onClick={() => select('child')}>Child</button>
          <FocusCreationMarks incoming={{ kind: 'creation', title: 'Created by Creator' }} />
        </FocusPlacementCard>
      </FocusPlacementScope.Provider>
      {obstacle && <span className="focus-context__copy" data-test-obstacle>Another recap</span>}
      {anotherGroup && <FocusPlacementScope.Provider value="second">{creator(320)}</FocusPlacementScope.Provider>}
      {Array.from({ length: offscreen }, (_, index) => <FocusPlacementCard key={index} cardKey={`irrelevant-${index}`} data-x={320} data-offscreen />)}
    </section>
  </div></div>
}

function button(x: number) { return host.querySelector<HTMLButtonElement>(`[data-x="${x}"] button`)! }
function renderedFrame() { return act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) }) }
async function selectCard(x: number) {
  await act(async () => button(x).click())
  await act(async () => publishIntersections())
}
async function ring(x: number | null) {
  await vi.waitFor(async () => {
    await renderedFrame()
    const outgoing = host.querySelector('[data-focus-creation-ring="outgoing"]')
    expect(outgoing?.getAttribute('cx') ?? null).toBe(x === null ? null : String(x + 46))
    expect(host.querySelectorAll('.focus-creation-line')).toHaveLength(x === null ? 0 : 1)
    if (x !== null) expect(host.querySelector('[data-focus-creation-ring="incoming"]')?.getAttribute('cx')).toBe('466')
  })
}

it('anchors the first click, hover and keyboard focus to the actual card when a both-mode pin is also in its group', async () => {
  await act(async () => root.render(<Board />))
  const placements = [...host.querySelectorAll<HTMLElement>('[data-focus-card-key="creator"]')]
  expect(placements).toHaveLength(2)
  expect(placements[0]!.id).toBe('')
  expect(document.getElementById(placements[1]!.id)).toBe(placements[1])
  await selectCard(20)
  await ring(20)
  await act(async () => button(210).dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  await ring(210)
  await act(async () => button(210).dispatchEvent(new PointerEvent('pointerout', { bubbles: true })))
  await ring(20)
  await act(async () => button(210).focus())
  await ring(210)
  await act(async () => button(210).click())
  await act(async () => button(210).blur())
  await ring(210)
  await act(async () => button(20).focus())
  await ring(20)
})

it('leaves ordinary list relationships in the tree and draws only edges attached to an actual pinned card', async () => {
  await act(async () => root.render(<Board list />))
  await selectCard(210)
  await ring(null)
  await act(async () => button(20).focus())
  await ring(20)
  await act(async () => button(20).blur())
  await ring(null)
})

it('uses the ordinary card for a related Agent and leaves multiple independent ordinary placements ambiguous until pointed to', async () => {
  await act(async () => root.render(<Board />))
  await selectCard(420)
  await ring(210)
  await act(async () => root.render(<Board anotherGroup />))
  await act(async () => publishIntersections())
  await ring(null)
  await act(async () => button(320).focus())
  await ring(320)
})

it('waits for measured text, then keeps the same route across equivalent relationship updates', async () => {
  const route = () => host.querySelector('.focus-creation-line')?.getAttribute('d')
  await act(async () => root.render(<Board />))
  await act(async () => button(210).click())
  await renderedFrame()
  expect(route()).toBeUndefined()
  await act(async () => publishIntersections())
  await ring(210)
  const clearRoute = route()

  await act(async () => root.render(<Board obstacle />))
  await renderedFrame()
  expect(route()).toBe(clearRoute)
  await act(async () => publishIntersections())
  await vi.waitFor(async () => { await renderedFrame(); expect(route()).not.toBe(clearRoute) })
  await ring(210)
  const detour = route()
  const observerCount = geometryObservers
  geometryReads = 0

  await act(async () => root.render(<Board obstacle relations={edges.map(edge => ({ ...edge }))} />))
  await renderedFrame()
  expect(route()).toBe(detour)
  expect(geometryObservers).toBe(observerCount)
  expect(geometryReads).toBe(0)
})

it('keeps the same focused relationship and moves its hint when the route changes', async () => {
  await act(async () => root.render(<Board />))
  await selectCard(210)
  await ring(210)
  const edge = host.querySelector<SVGGElement>('.focus-creation-edge')!
  const line = edge.querySelector<SVGPathElement>('.focus-creation-line')!
  const originalRoute = line.getAttribute('d')
  line.getTotalLength = () => 100
  line.getPointAtLength = distance => new DOMPoint(distance, line.getAttribute('d') === originalRoute ? 50 : 80)
  await act(async () => edge.focus())
  const anchor = host.querySelector<SVGRectElement>('.focus-creation-connections > rect')!
  expect(anchor.getAttribute('y')).toBe('50')

  host.querySelector<HTMLElement>('[data-focus-card-key="child"]')!.dataset.x = '380'
  await act(async () => host.querySelector('.focus-project-lanes__rows')!.dispatchEvent(new Event('scroll')))
  await vi.waitFor(async () => { await renderedFrame(); expect(line.getAttribute('d')).not.toBe(originalRoute) })
  expect(document.activeElement).toBe(edge)
  expect(edge.getAttribute('data-preview')).toBe('true')
  expect(host.querySelector('.focus-creation-connections > rect')).toBe(anchor)
  expect(anchor.getAttribute('y')).toBe('80')

  await act(async () => edge.blur())
  expect(edge.hasAttribute('data-preview')).toBe(false)
  expect(host.querySelector('.focus-creation-connections > rect')).toBeNull()
})

it('removes a clipped endpoint while new text still awaits its first observation', async () => {
  await act(async () => root.render(<Board />))
  await selectCard(210)
  await ring(210)
  await act(async () => root.render(<Board obstacle childOffscreen />))
  await act(async () => host.querySelector('.focus-project-lanes__rows')!.dispatchEvent(new Event('scroll')))
  await ring(null)
})

it('remeasures the same bounded geometry while an unrelated retained lane grows outside the scrollport', async () => {
  await act(async () => root.render(<Board />))
  await selectCard(210)
  await ring(210)
  const readOnScroll = async () => {
    geometryReads = 0
    await act(async () => {
      host.querySelector('.focus-project-lanes__rows')!.dispatchEvent(new Event('scroll'))
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    return geometryReads
  }
  const small = await readOnScroll()
  expect(small).toBeGreaterThan(0)
  await act(async () => root.render(<Board offscreen={1000} />))
  await vi.waitFor(() => expect([...observed].some(node => node.getAttribute('data-focus-card-key') === 'irrelevant-999')).toBe(true))
  await act(async () => publishIntersections())
  await ring(210)
  expect(await readOnScroll()).toBe(small)
})

function sourceContext(runtimeId: string, agentSessionId: string, name: string) {
  return unobservedFocusContext(runtimeId, agentSessionId, undefined, name, undefined, {
    identity: { runtimeId, agentSessionId }, observation: 'unconfirmed', locations: [], select() {}, open() {}, refresh() {}
  })
}

const creationSources: Parameters<typeof focusCreationDirectory>[0] = [{
  hostId: 'child-host', agentSessionId: 'child', state: 'active',
  history: { executorId: 'executor', workspacePath: '/project', creation: {
    createOperationId: 'create-child', initialPrompt: 'confirmed',
    createdBy: { owner: { kind: 'runtime', runtimeId: 'parent-runtime' }, agentSessionId: 'creator', run: { runId: 'author-run' } }
  } }
}]
const routes = new Map([['child-host', 'child-runtime']])

it('keeps each derived timeline branch on its original visible parent and refuses ambiguous history', () => {
  const parent = sourceContext('parent-runtime', 'creator', 'Original')
  const child = sourceContext('child-runtime', 'child', 'Result')
  const creation = focusAgentCreations(focusCreationDirectory(creationSources, [], routes), [parent, child])
  const row = (current: typeof parent): FocusTimelineTrack => ({
    key: current.id, sessionId: current.id, current, identity: undefined, segments: []
  })
  const original = row(parent), result = row(child)
  const present = new Set([result.key, original.key])
  const tree = focusTimelineBranches([result, original], present, creation)!
  expect(tree.ordered).toEqual([original, result])
  expect(tree.branches.get(result.key)).toMatchObject({ depth: 1, path: { kind: 'creation' } })
  expect(focusTimelineBranches([result, original], new Set([result.key]), creation)).toBeUndefined()
  const other = { ...result, key: 'different-host', current: sourceContext('different-runtime', 'child', 'Result') }
  expect(focusTimelineBranches([other, original], new Set([other.key, original.key]), creation)).toBeUndefined()
  const duplicate = { ...result, key: 'retained', current: undefined, inputReference: { hostId: 'child-host', agentSessionId: 'child' } }
  expect(focusTimelineBranches([original, result, duplicate], new Set([...present, duplicate.key]), creation)).toBeUndefined()
})

it.each([4, 40])('indexes only the creation endpoints when one recap changes among %i unrelated Sources', async count => {
  const parent = sourceContext('parent-runtime', 'creator', 'Original')
  const child = sourceContext('child-runtime', 'child', 'Result')
  const from = focusContextIdentityKey(parent.hostId, parent.id), to = focusContextIdentityKey(child.hostId, child.id)
  const peers = Array.from({ length: count }, (_, i) => i % 4 < 2
    ? sourceContext('peer-' + i, i % 2 ? 'child' : 'creator', 'Other')
    : sourceContext(i % 2 ? 'child-runtime' : 'parent-runtime', 'peer-' + i, 'Other'))
  const project = () => focusAgentCreations(focusCreationDirectory(creationSources, [], routes), [parent, ...peers, child])
  // happy-dom cannot parse nested JSON in the escaped CSS selector. Verify
  // the exact endpoints before using this board's physical placement IDs.
  const renderEdge = (relations: typeof edges) => {
    expect(relations.map(({ from, to }) => [from, to])).toEqual([[from, to]])
    return act(async () => root.render(<Board relations={relations.map(edge => ({ ...edge, from: 'creator', to: 'child' }))} />))
  }
  const initial = focusSelectedCreations(project(), from).edges
  expect(initial).toEqual([{ kind: 'creation', from, to, creator: 'Original', child: 'Result' }])
  await renderEdge(initial)
  await selectCard(210)
  await ring(210)
  const edge = host.querySelector('.focus-creation-edge')
  peers[0] = { ...peers[0]!, recap: { text: 'Fresh reply', source: 'Last assistant message', origin: 'native' } }
  const writes = vi.spyOn(Map.prototype, 'set')
  let current: ReturnType<typeof project>
  let indexed: unknown[]
  try {
    current = project()
    indexed = writes.mock.calls.map(([, value]) => value)
  } finally { writes.mockRestore() }
  expect(indexed).toContain(parent)
  expect(indexed).toContain(child)
  expect(peers.filter(peer => indexed.includes(peer))).toHaveLength(0)
  const relations = focusSelectedCreations(current, to).edges
  expect(relations).toEqual(initial)
  await renderEdge(relations)
  await ring(210)
  expect(host.querySelector('.focus-creation-edge')).toBe(edge)
  const renamed = { ...parent, name: 'Reconnected' }
  const updated = focusAgentCreations(focusCreationDirectory(creationSources, [], routes), [child, ...peers, renamed])
  expect(updated.parents.get(to)?.creatorContext).toBe(renamed)
  await renderEdge(focusSelectedCreations(updated, to).edges)
  await vi.waitFor(() => expect(host.querySelector('.focus-creation-edge')?.getAttribute('aria-label')).toBe('Reconnected created Result'))
})

it('keeps missing and ambiguous creation endpoints unresolved until the exact original returns', () => {
  const parent = sourceContext('parent-runtime', 'creator', 'Original')
  const child = sourceContext('child-runtime', 'child', 'Result')
  const wrong = sourceContext('other-runtime', 'creator', 'Other')
  const key = focusContextIdentityKey(child.hostId, child.id)
  const resolve = (...contexts: typeof parent[]) => focusAgentCreations(focusCreationDirectory(creationSources, [], routes), contexts)
  expect(resolve(child, wrong).parents.get(key)?.creator).toBeNull()
  expect(resolve(child, parent, { ...parent, id: 'other-position' }).parents.get(key)?.creator).toBeNull()
  expect(resolve(parent, child, { ...child, id: 'other-child' }).parents.size).toBe(0)
  expect(resolve(parent, child, wrong, parent).parents.get(key)?.creatorContext).toBe(parent)
  // A direct Host match remains authoritative even when a routed alias exists.
  const { access: _source, ...unrouted } = child
  const direct = { ...unrouted, id: 'child', hostId: 'child-host' }
  const exact = resolve(parent, direct, child)
  expect(exact.parents.size).toBe(1)
  expect(exact.parents.get(focusContextIdentityKey(direct.hostId, direct.id))?.child).toBe(direct)
  expect(resolve(parent, direct, { ...direct }, child).parents.size).toBe(0)
})

it('links each first visible descendant across an unmounted Agent and stops at conflicting presentations', () => {
  const root = sourceContext('parent-runtime', 'creator', 'Original')
  const leaf = sourceContext('child-runtime', 'result', 'Result')
  const sibling = sourceContext('child-runtime', 'review', 'Review')
  const middle = sourceContext('child-runtime', 'child', 'Middle')
  const from = focusContextIdentityKey(root.hostId, root.id)
  const descendants = [leaf, sibling].map(context => ({
    hostId: 'child-host', agentSessionId: context.access!.identity.agentSessionId, state: 'active' as const,
    history: { creation: { createOperationId: 'create-' + context.id, initialPrompt: 'confirmed' as const,
      createdBy: { owner: { kind: 'local' as const }, agentSessionId: 'child', run: { runId: 'middle-run' } } } }
  }))
  const read = (...others: typeof root[]) => focusAgentCreations(focusCreationDirectory([...creationSources, ...descendants], [], routes), [root, leaf, sibling, ...others])
  const released = read()
  const visible = new Set([from, ...[leaf, sibling].map(row => focusContextIdentityKey(row.hostId, row.id))])
  const query = vi.spyOn(released.index, 'project')
  const { edges } = focusSelectedCreations(released, from, visible)
  expect(edges.map(edge => [edge.child, edge.via?.hops, edge.via?.labels()])).toEqual([
    ['Result', 2, 'Original → child · child-host → Result'],
    ['Review', 2, 'Original → child · child-host → Review']
  ])
  expect(released.children.get(from)).toHaveLength(1)
  expect(released.project(visible).parents.size).toBe(2)
  expect(query).toHaveBeenCalledOnce()
  expect(focusSelectedCreations(read(middle, { ...middle, id: 'duplicate' }), from, visible).edges).toEqual([])
  expect(focusSelectedCreations(read(middle), from).edges.map(edge => [edge.child, edge.via])).toEqual([['Middle', undefined]])
})

function forkedChild() {
  const middle = sourceContext('child-runtime', 'child', 'Middle')
  const leaf = sourceContext('child-runtime', 'result', 'Review')
  const parent = sourceContext('parent-runtime', 'creator', 'Original')
  const creation = focusAgentCreations(focusCreationDirectory([...creationSources, {
    hostId: 'child-host', agentSessionId: 'result', state: 'active', history: {
      creation: { createOperationId: 'fork-review', initialPrompt: 'not-requested' },
      forkedFrom: { agentSessionId: 'child', expectedRun: { runId: 'selected-run' },
        expectedNativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'thread' } }
    }
  }], [], routes), [parent, middle, leaf])
  const key = (item: typeof leaf) => focusContextIdentityKey(item.hostId, item.id)
  return { creation, parent, middle, leaf, key }
}

it('retains the direct derivation across an incoming card arrow and a cross-group list reference', async () => {
  const { creation, parent, middle, leaf, key } = forkedChild()
  const all = new Set([parent, middle, leaf].map(key))
  const incoming = focusSelectedCreations(creation, key(leaf), all).edges
  expect(incoming).toMatchObject([{ kind: 'derivation', from: key(middle), to: key(leaf) }])
  await act(async () => root.render(<Board relations={incoming.map(edge => ({ ...edge, from: 'creator', to: 'child' }))} />))
  await selectCard(210)
  await ring(210)
  const arrow = host.querySelector('.focus-creation-edge')!
  expect(arrow.getAttribute('aria-label')).toBe('Review derived from Middle')
  const marker = arrow.querySelector('.focus-creation-line')!.getAttribute('marker-end')!.slice(5, -1)
  expect(document.getElementById(marker)?.querySelector('path')?.getAttribute('fill')).toBe('none')

  const groups = { working: [middle], idle: [], attention: [], results: [] }
  const row = focusCreationTree(groups, creation, all, new Set()).rows.get(key(middle))!
  const open = vi.fn()
  await act(async () => root.render(<FocusCreationBranch branch={row} guides name={middle.name} onOpenRelated={open} />))
  const reference = host.querySelector<HTMLButtonElement>('.focus-creation-references button')!
  expect(reference.getAttribute('aria-label')).toContain('Direct derivation')
  expect(reference.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('object.agent-derivation')
  await act(async () => reference.click())
  expect(open).toHaveBeenCalledWith(leaf, reference)
})

it('explains a mixed hidden chain lazily and keeps the original parent distinct from the visible ancestor', () => {
  const { creation, parent, leaf, key } = forkedChild()
  const visible = new Set([key(parent), key(leaf)])
  const selected = focusSelectedCreations(creation, key(parent), visible)
  expect(selected.edges).toMatchObject([{ kind: 'path', from: key(parent), to: key(leaf), via: { hops: 2 } }])
  const path = selected.edges[0]!.via!
  expect(path.labels()).toBe('Original → Middle → Review')
  expect(path.steps()).toEqual([
    { from: 'Original', to: 'Middle', kind: 'creation', source: 'spawn' },
    { from: 'Middle', to: 'Review', kind: 'derivation', source: 'fork' }
  ])
  expect(path.steps()).toBe(path.steps())
})

it('leaves a pinned slot asleep across equivalent provenance and wakes it when its original parent changes name', async () => {
  const child = sourceContext('child-runtime', 'child', 'Review')
  const renderPin = vi.fn(() => null)
  const cards = { contexts: [child], visible: false, selectedId: null, scrollRef: { current: null },
    viewport: createFocusCardViewport(), goalLinks: new Map(), identities: new Map(), onSelect: vi.fn(),
    pinPlacement: { entries: [{ key: 'review', mode: 'both' as const, context: child }], renderPin, onOpen: vi.fn(), onUnpin: vi.fn() } }
  const render = (name: string) => act(async () => {
    const parent = sourceContext('parent-runtime', 'creator', name)
    const creation = focusAgentCreations(focusCreationDirectory(creationSources, [], routes), [parent, child])
    root.render(<FocusContextCards {...cards} creation={creation} />)
  })
  const title = () => host.querySelector('[data-focus-creation-port="incoming"]')?.getAttribute('aria-label')
  await render('Original')
  expect(title()).toBe('Created by Original')
  renderPin.mockClear()
  await render('Original')
  expect(renderPin).not.toHaveBeenCalled()
  await render('Renamed')
  expect(title()).toBe('Created by Renamed')
  expect(renderPin).toHaveBeenCalledOnce()
  const mark = host.querySelector<HTMLButtonElement>('button[data-focus-creation-port="incoming"]')!
  await act(async () => mark.click())
  const hint = document.getElementById(mark.getAttribute('aria-describedby')!)
  expect(hint?.getAttribute('role')).toBe('tooltip')
  expect(hint?.textContent).toContain('Created by Renamed')
  expect(cards.onSelect).not.toHaveBeenCalled()
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(mark.hasAttribute('aria-describedby')).toBe(false)
  expect(hint?.isConnected).toBe(false)
})
