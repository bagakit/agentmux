import { describe, expect, it } from 'vitest'
import { createBrowserPageDispatch } from '../src/browser-page-dispatch.js'
import type { BrowserCdpSender } from '../src/browser-page-snapshot.js'
import { browserSnapshotBaseline, projectBrowserChanges } from '../src/browser-snapshot-changes.js'
import { parseBrowserSnapshotQuery, projectBrowserSnapshot } from '../src/browser-snapshot-query.js'
import type { BrowserScopedSnapshot, BrowserSnapshotQuery } from '../src/model/browser-snapshot-query.js'
import type { BrowserPageNode } from '../src/model/page.js'

const page = { navigationId: 'navigation', url: 'https://example.invalid/', title: 'Controls' }
const main = { frameId: 'root', loaderId: 'root-loader' }

function fixture() {
  const commands: string[] = []
  const frames = new Map<string, BrowserCdpSender>()
  const ledgers: unknown[] = []
  const content = {
    controls: [] as Record<string, unknown>[],
    loaderId: main.loaderId,
    clickables: 0,
    root: 10001
  }
  let handle = 0
  const sendCommand: BrowserCdpSender = async (method, params) => {
    commands.push(method)
    switch (method) {
      case 'Page.getFrameTree': return { frameTree: { frame: { id: main.frameId, loaderId: content.loaderId } } }
      case 'Page.createIsolatedWorld': return { executionContextId: 1 }
      case 'Accessibility.enable':
      case 'Runtime.releaseObject': return {}
      case 'Accessibility.getFullAXTree': {
        const controls = content.controls.map((state, i) => ({
          nodeId: String(i + 1), backendDOMNodeId: i + 1, role: { value: 'checkbox' }, name: { value: 'Choice' },
          value: { value: 'private' },
          properties: Object.entries(state).map(([name, value]) => ({ name, value: { value } }))
        }))
        return { nodes: [
          { nodeId: 'r', backendDOMNodeId: content.root, role: { value: 'generic' }, childIds: controls.map(node => node.nodeId) },
          ...controls
        ] }
      }
      case 'Runtime.evaluate':
        if (params?.returnByValue === false) return { result: { objectId: 'root' } }
        if (params?.returnByValue) return { result: { value: JSON.stringify(Array(content.clickables).fill('outside')) } }
        return { result: { objectId: String(++handle + 20000) } }
      case 'DOM.describeNode': return { node: { backendNodeId: params?.objectId === 'root' ? content.root : Number(params?.objectId) } }
      case 'DOM.resolveNode': return { object: { objectId: 'root' } }
      case 'Runtime.callFunctionOn': return { result: { value: Array(content.clickables).fill(false) } }
      default: throw new Error(`Unexpected ${method}`)
    }
  }
  const dispatch = createBrowserPageDispatch({
    session: { sendCommand, frames, endedReason: null, frameDiscoveryFailure: null, observe: () => () => {} },
    pageInfo: () => page, async readLedger() { return null }, async writeLedger(ledger) { ledgers.push(ledger) },
    note() {}, async gotoUrl() {}, async captureScreenshot() { return {} }
  })
  const snapshot = (query?: BrowserSnapshotQuery) => dispatch('snapshot', [query]) as Promise<BrowserScopedSnapshot>
  return { snapshot, dispatch, content, commands, ledgers, frames }
}

describe('AX state and change queries through Browser page dispatch', () => {
  it('normalizes declared tristates and preserves explicit false, unknowns and private fields separately', async () => {
    const { content, snapshot, dispatch, commands, ledgers } = fixture()
    for (const changes of ['true', null, 1, {}]) await expect(dispatch('snapshot', [{ changes }])).rejects.toThrow(/changes/)
    expect(commands).toEqual([])
    content.controls = [
      { checked: 'mixed', pressed: true, disabled: true, selected: false, expanded: true, required: false, value: 'private' },
      { checked: true, pressed: 'false' }, { checked: false, pressed: 'mixed' }, { checked: 'true' }, { checked: 'false' },
      { checked: 'other', pressed: 1, disabled: 'false', required: null, selected: 'mixed', expanded: 0, valuetext: 'private' }, {}
    ]
    const original = await snapshot()
    expect(original.changes).toBeUndefined()
    expect(original.nodes.map(node => node.state)).toEqual([
      { checked: 'mixed', pressed: true, disabled: true, selected: false, expanded: true, required: false },
      { checked: true, pressed: false }, { checked: false, pressed: 'mixed' }, { checked: true }, { checked: false },
      undefined, undefined
    ])
    expect(JSON.stringify(original)).not.toMatch(/private|loaderId|root-loader|backendNodes/)
    expect(JSON.stringify(ledgers)).not.toMatch(/private|state|checked|pressed/)
    content.controls[0] = { required: false, expanded: true, disabled: true, selected: false, pressed: 'true', checked: 'mixed' }
    expect((await snapshot({ changes: true })).nodes).toEqual([])
    content.controls[0] = { checked: false }
    const text = await dispatch('snapshotText', [{ changes: true }])
    expect(text).toContain('checked=false')
    expect(text).not.toContain('private')
    expect((await snapshot({ changes: false })).nodes).toHaveLength(7)
  })

  it('detects a same-URL loader change, retargeted CSS root, and unknown coverage outside a clipped region', async () => {
    const { content, snapshot } = fixture()
    content.controls = [{ checked: false }]
    const query = { within: '#panel', changes: true }
    expect((await snapshot(query)).changes).toEqual({ kind: 'full', reason: 'no-baseline' })
    content.loaderId = 'new-document'
    expect((await snapshot(query)).changes).toEqual({ kind: 'full', reason: 'document-changed' })
    content.root++
    expect((await snapshot(query)).changes).toEqual({ kind: 'full', reason: 'scope-changed' })
    expect((await snapshot(query)).changes).toEqual({ kind: 'delta', added: 0, updated: 0, removed: 0 })
    content.clickables = 50
    const clipped = await snapshot(query)
    expect(clipped.changes).toEqual({ kind: 'full', reason: 'incomplete' })
    expect(clipped.nodes.map(node => node.name)).toEqual(['Choice'])
    content.clickables = 0
    expect((await snapshot(query)).changes).toEqual({ kind: 'full', reason: 'incomplete' })
    expect((await snapshot(query)).nodes).toEqual([])
  })

  it.each([8, 96])('keeps all %i outside read failures visible without retrying or ignoring a same-label discovery gap', async count => {
    const { content, snapshot, commands, frames } = fixture()
    content.controls = [{ checked: false }]
    const query = { within: '#root', changes: true }
    const control = await snapshot(query)
    const local = commands.splice(0)
    expect(control.nodes).toHaveLength(1)
    const ids = Array.from({ length: count }, (_, index) => index === 0 ? '(attached document discovery)' : `frame-${index}`)
    for (const id of ids) {
      frames.set(`sender-${id}`, async method => {
        commands.push(method)
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id, parentId: main.frameId, loaderId: id } } }
        if (method === 'Accessibility.enable') return {}
        throw new Error('unreadable')
      })
    }
    const result = await snapshot(query)
    expect(result.changes).toEqual({ kind: 'delta', added: 0, updated: 0, removed: 0 })
    expect(result.nodes).toEqual([])
    expect(result).not.toHaveProperty('identity')
    expect(result).not.toHaveProperty('documentFailures')
    expect(result.observation).not.toHaveProperty('documentFailures')
    expect(result.missingFrames).toEqual(ids.map(frameId => ({ frameId, reason: 'unreadable' })))
    expect(result.observation.omittedFrames).toEqual(ids)
    expect(commands.filter(name => name === 'Accessibility.getFullAXTree')).toHaveLength(count + 1)
    expect(commands.length).toBe(local.length + 4 * count)
    expect(result.observation.work).toMatchObject({ axTrees: count + 1, cdpCommands: commands.length })

    frames.set('unknown', async () => { throw new Error('unidentified sender') })
    const gap = await snapshot(query)
    expect(gap.missingFrames.filter(failure => failure.frameId === ids[0])).toHaveLength(2)
    expect(gap.changes).toEqual({ kind: 'full', reason: 'incomplete' })
    frames.delete('unknown')
    expect((await snapshot(query)).changes).toEqual({ kind: 'full', reason: 'incomplete' })
    expect((await snapshot(query)).changes?.kind).toBe('delta')
  })

  it.each([8, 960])('reads one AX tree per request and sends one changed control beside %i unchanged controls', async count => {
    const { content, snapshot, commands } = fixture()
    content.controls = Array.from({ length: count + 1 }, () => ({ checked: false }))
    const full = await snapshot({ maxNodes: 1000 })
    expect(full.nodes).toHaveLength(count + 1)
    const first = commands.splice(0)
    expect(first.filter(name => name === 'Accessibility.getFullAXTree')).toHaveLength(1)
    expect(first.length).toBeLessThanOrEqual(7)
    const same = await snapshot({ maxNodes: 1000, changes: true })
    expect(same.nodes).toEqual([])
    expect(commands.splice(0)).toEqual(first)
    content.controls[0] = { checked: 'true' }
    const changed = await snapshot({ maxNodes: 1000, changes: true })
    expect(commands).toEqual(first)
    expect(changed.changes).toEqual({ kind: 'delta', added: 0, updated: 1, removed: 0 })
    expect(changed.nodes).toMatchObject([{ backendNodeId: 1, state: { checked: true } }])
    expect(changed.observation).toMatchObject({ returned: 1, matched: count + 1, truncated: false,
      work: { axTrees: 1, axNodes: count + 2, layoutTrees: 0, cdpCommands: commands.length } })
    expect(Buffer.byteLength(JSON.stringify(changed))).toBeLessThan(Buffer.byteLength(JSON.stringify(full)))
  })
})

function node(backendNodeId: number, fields?: Partial<BrowserPageNode>): BrowserPageNode {
  return { backendNodeId, frameId: main.frameId, role: 'button', name: 'Same', depth: 0, ref: `@e${backendNodeId}`, ...fields }
}

function baseline(nodes = [node(1)], options?: BrowserSnapshotQuery) {
  const query = parseBrowserSnapshotQuery(options)
  const local = query.within || query.withinRef || query.scope === 'viewport'
  const snapshot = projectBrowserSnapshot({ ...page, missingFrames: [], nodes }, {
    document: local ? main.frameId : null, backendNodes: null, omittedFrames: [], unlocated: 0,
    work: { axTrees: 1, axNodes: nodes.length + 1, layoutTrees: 0, cdpCommands: 7 }
  }, query)
  return browserSnapshotBaseline(snapshot, {
    documents: [main], supplementIncomplete: false,
    ...(query.within || query.withinRef ? { regionBackendNodeId: 1 } : {}),
    ...(query.scope === 'viewport' ? { viewport: { x: 0, y: 0, width: 100, height: 100 } } : {})
  }, query)
}

describe('bounded semantic comparison', () => {
  it('inspects identities linearly while preserving a last-row update after a front insertion', () => {
    for (const count of [8, 960]) {
      let reads = 0
      const original = Array.from({ length: count }, (_, i) => node(i + 1))
      const current = [node(1001), ...structuredClone(original)]
      current[count]!.state = { checked: 'mixed' }
      for (const row of [...original, ...current]) {
        const id = row.backendNodeId
        Object.defineProperty(row, 'backendNodeId', { get() { reads++; return id } })
      }
      const result = projectBrowserChanges(baseline(original, { maxNodes: 1000 }), baseline(current, { maxNodes: 1000 }))
      expect(result.changes).toEqual({ kind: 'delta', added: 1, updated: 1, removed: 0 })
      expect(result.nodes.map(row => row.backendNodeId)).toEqual([1001, count])
      expect(reads).toBeLessThanOrEqual(10 * count)
    }
  })

  it('separates new, changed and removed identities without old refs or shifted-row noise', () => {
    const before = baseline([node(1), node(2), node(3, { role: 'text', ref: '' }), node(4)])
    const next = baseline([node(5), node(1, { ref: '@e6' }), node(2, { ref: '@e7' }), node(3, { role: 'text', ref: '', name: 'New' })])
    const result = projectBrowserChanges(before, next)
    expect(result.changes).toEqual({ kind: 'delta', added: 1, updated: 1, removed: 1 })
    expect(result.nodes.map(row => [row.backendNodeId, row.ref])).toEqual([[5, '@e5'], [3, '']])
    expect(result.observation).toMatchObject({ matched: 4, returned: 2, truncated: false })
    expect(next.snapshot.observation.returned).toBe(4)
    expect(projectBrowserChanges(next, baseline([])).changes).toEqual({ kind: 'delta', added: 0, updated: 0, removed: 4 })
    expect(projectBrowserChanges(baseline([]), baseline([])).changes).toEqual({ kind: 'delta', added: 0, updated: 0, removed: 0 })
  })

  it('detects reorders of identical labels, depth, role and loss of each known state', () => {
    const reordered = projectBrowserChanges(baseline([node(1), node(2)]), baseline([node(2), node(1)]))
    expect(reordered.nodes.map(row => row.backendNodeId)).toEqual([2, 1])
    expect(reordered.changes).toEqual({ kind: 'delta', added: 0, updated: 2, removed: 0 })
    const fields: Partial<BrowserPageNode>[] = [
      { role: 'tab' }, { depth: 1 }, { state: { checked: false } }, { state: { pressed: 'mixed' } },
      { state: { selected: true } }, { state: { expanded: false } }, { state: { disabled: true } }, { state: { required: false } }
    ]
    for (const field of fields) {
      const change = projectBrowserChanges(baseline([node(1, field)]), baseline())
      expect(change.changes, JSON.stringify(field)).toEqual({ kind: 'delta', added: 0, updated: 1, removed: 0 })
      expect(change.nodes).toEqual([node(1)])
    }
  })

  it('keeps same-backend frames distinct, including sender changes and empty document navigations', () => {
    const child = { frameId: 'child', loaderId: 'child-loader', sessionId: 'remote' }
    const before = baseline([node(1), node(1, { frameId: 'child', sessionId: 'remote', ref: '@e2' })])
    before.identity.documents.push(child, { frameId: 'empty', loaderId: 'original' })
    const after = structuredClone(before)
    after.snapshot.nodes[1]!.name = 'Updated'
    expect(projectBrowserChanges(before, after).nodes).toEqual([after.snapshot.nodes[1]])
    after.identity.documents[2]!.loaderId = 'new'
    expect(projectBrowserChanges(before, after).changes).toEqual({ kind: 'full', reason: 'document-changed' })
    after.identity.documents[2]!.loaderId = 'original'
    after.identity.documents[1]!.sessionId = after.snapshot.nodes[1]!.sessionId = 'another'
    expect(projectBrowserChanges(before, after).changes).toEqual({ kind: 'full', reason: 'document-changed' })
  })

  it('compares refreshed withinRef tokens by the resolved root and viewport, not the ref string', () => {
    const a = baseline(undefined, { scope: 'viewport', withinRef: '@e1' })
    const b = baseline(undefined, { scope: 'viewport', withinRef: '@e2' })
    expect(projectBrowserChanges(a, b).changes).toEqual({ kind: 'delta', added: 0, updated: 0, removed: 0 })
    b.identity.viewport!.x++
    expect(projectBrowserChanges(a, b).changes).toEqual({ kind: 'full', reason: 'scope-changed' })
    b.identity.viewport!.x--
    b.identity.regionBackendNodeId = 2
    expect(projectBrowserChanges(a, b).changes).toEqual({ kind: 'full', reason: 'scope-changed' })
  })

  it('returns the current bounded result for either side of a comparison gap', () => {
    const complete = baseline(undefined, { maxNodes: 1 })
    const missing = structuredClone(complete)
    missing.snapshot.missingFrames.push({ frameId: 'unknown', reason: 'unreadable' })
    const unlocated = structuredClone(complete)
    unlocated.snapshot.observation.unlocated = 1
    const navigated = structuredClone(complete)
    navigated.snapshot.navigationId = 'next-navigation'
    const duplicate = baseline([node(1), node(1)])
    const cases = [
      [missing, 'incomplete'], [unlocated, 'incomplete'], [navigated, 'navigation-changed'],
      [baseline([node(1), node(2)], { maxNodes: 1 }), 'truncated'],
      [baseline(undefined, { maxNodes: 1, interactiveOnly: true }), 'scope-changed'], [baseline(), 'scope-changed'],
      [baseline([node(0, { role: 'text', ref: '' })], { maxNodes: 1 }), 'identity-unavailable']
    ] as const
    for (const [other, reason] of cases) {
      for (const [a, b] of [[complete, other], [other, complete]] as const) {
        expect(projectBrowserChanges(a, b)).toEqual({ ...b.snapshot, changes: { kind: 'full', reason } })
      }
    }
    expect(projectBrowserChanges(baseline(), duplicate).changes).toEqual({ kind: 'full', reason: 'identity-unavailable' })
    expect(projectBrowserChanges(duplicate, baseline()).changes).toEqual({ kind: 'full', reason: 'identity-unavailable' })
  })
})
