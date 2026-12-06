import { describe, expect, it } from 'vitest'
import { createBrowserPageDispatch } from '@agentmux/browser/page'
import { parseBrowserSnapshotQuery } from '@agentmux/browser/page'
import type { BrowserCdpSession } from '../src/main/browser-cdp-session.js'
import type { BrowserCdpSender } from '@agentmux/browser/page'
import type { BrowserScopedSnapshot } from '@agentmux/browser/model'
import type { BrowserRefLedger } from '@agentmux/browser/page'
import { isNativeScroll, isNativeTextStep, nativeInputDouble } from './browser-native-input-double.js'

const TREE = [
  { nodeId: 'root', role: { value: 'RootWebArea' }, childIds: ['left', 'right'] },
  { nodeId: 'left', backendDOMNodeId: 20, role: { value: 'generic' }, childIds: ['a', 'text', 'b'] },
  { nodeId: 'a', backendDOMNodeId: 30, role: { value: 'button' }, name: { value: 'Save' } },
  { nodeId: 'text', backendDOMNodeId: 40, role: { value: 'StaticText' }, name: { value: 'Explanation' } },
  { nodeId: 'b', backendDOMNodeId: 50, role: { value: 'button' }, name: { value: 'Save' } },
  { nodeId: 'right', backendDOMNodeId: 60, role: { value: 'generic' }, childIds: ['c', 'far'] },
  { nodeId: 'c', backendDOMNodeId: 70, role: { value: 'button' }, name: { value: 'Save' } },
  { nodeId: 'far', backendDOMNodeId: 80, role: { value: 'button' }, name: { value: 'Far away' } }
]

function harness(withFrames = false, initialLedger: BrowserRefLedger | null = null) {
  const calls: { document: string; method: string; params?: Record<string, unknown> }[] = []
  const acted: { document: string; backend: number }[] = []
  const notes: string[] = []
  const page = { pressed: false, failSupplement: false, discoveryFailure: null as string | null }
  let ledger = initialLedger
  let navigationId = 'nav-1'
  // The document whose element a native click targets; its Input command arrives on the top-level session.
  let actingDocument = 'main'
  const frameTree = [
    { nodeId: 'frame-root', role: { value: 'RootWebArea' }, childIds: ['field'] },
    { nodeId: 'field', backendDOMNodeId: 30, role: { value: 'textbox' }, name: { value: 'Frame field' } }
  ]
  const native: Record<string, ReturnType<typeof nativeInputDouble>> = {}
  // The field a native text input prepared; insertText goes to that document's own session.
  let textTarget = 0
  const sender = (document: string): BrowserCdpSender => async (method, params) => {
    calls.push({ document, method, ...(params ? { params } : {}) })
    native[document] ??= nativeInputDouble((objectId) => Number(objectId.split('-').at(-1)))
    // Geometry is asked in the target's own document; Input arrives on the top-level session.
    const geometry = method === 'Input.dispatchMouseEvent' ? native[actingDocument] ??= nativeInputDouble() : native[document]
    if (method === 'Runtime.callFunctionOn' && isNativeTextStep(params) === 'prepare') textTarget = Number(String(params?.objectId).split('-').at(-1))
    const answered = geometry.answer(method, params)
    if (answered !== undefined) {
      // A native press is the click reaching the page.
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') acted.push({ document: actingDocument, backend: geometry.presses.at(-1)!.target })
      // A native text insert reaches the field the prepare step resolved in the acting document.
      if (method === 'Input.insertText') acted.push({ document, backend: textTarget })
      return answered
    }
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: document === 'main' ? 'main-document' : document, loaderId: 'loader-' + document, ...(document === 'main' ? {} : { parentId: 'main-document' }) } } }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 }
    if (document === 'broken' && method === 'Accessibility.getFullAXTree') throw new Error('frame read unavailable')
    if (method === 'Accessibility.getFullAXTree') {
      const nodes = document === 'main' ? TREE : frameTree
      return { nodes: page.pressed ? nodes.map(node => node.backendDOMNodeId === 70
        ? { ...node, properties: [{ name: 'pressed', value: { value: 'true' } }] } : node) : nodes }
    }
    if (method === 'Runtime.evaluate') {
      const expression = String(params?.expression)
      if (expression.includes('Observation within must match exactly one region')) {
        if (expression.includes('#left')) return { result: { objectId: 'region-20' } }
        if (expression.includes('#right')) return { result: { objectId: 'region-60' } }
        return { exceptionDetails: { text: 'matches 0 or more than one' } }
      }
      if (expression.includes('width: innerWidth')) return { result: { value: { width: 900, height: 700 } } }
      if (page.failSupplement) throw new Error('unavailable clickable supplement')
      return { result: { value: '[]' } }
    }
    if (method === 'DOM.describeNode') return { node: { backendNodeId: Number(String(params?.objectId).split('-').at(-1)) } }
    if (method === 'DOM.resolveNode') return { object: { objectId: `node-${params?.backendNodeId}` } }
    if (method === 'Runtime.callFunctionOn') {
      if (String(params?.functionDeclaration).includes('__agentmuxClickable')) return { result: { value: [] } }
      if (isNativeScroll(params)) { actingDocument = document; return { result: { value: null } } }
      acted.push({ document, backend: Number(String(params?.objectId).split('-').at(-1)) })
      return { result: { value: null } }
    }
    if (method === 'DOMSnapshot.captureSnapshot') return {
      strings: ['main-document'], documents: [{ frameId: 0, scrollOffsetX: 0, scrollOffsetY: 100, nodes: { backendNodeId: [30, 40, 50, 70, 80] }, layout: {
        nodeIndex: [0, 1, 2, 3, 4], bounds: [[0, 100, 100, 20], [0, 120, 100, 20], [0, 140, 100, 20], [200, 100, 100, 20], [0, 2000, 100, 20]]
      } }]
    }
    if (method === 'Accessibility.enable' || method === 'Runtime.releaseObject') return {}
    throw new Error(`Unexpected CDP command ${method}`)
  }
  const context = {
    session: { sendCommand: sender('main'), frames: withFrames ? new Map([['frame-one', sender('frame-one')], ['broken', sender('broken')]]) : new Map(),
      get frameDiscoveryFailure() { return page.discoveryFailure } } as unknown as BrowserCdpSession,
    pageInfo: () => ({ url: 'https://fixture.invalid/', title: 'Fixture', navigationId }),
    gotoUrl: async () => {}, captureScreenshot: async () => ({}),
    readLedger: async () => ledger,
    writeLedger: async (next: BrowserRefLedger) => { ledger = next },
    note: (text: string) => notes.push(text)
  }
  return { dispatch: createBrowserPageDispatch(context), context, page, calls, acted, notes, ledger: () => ledger, navigate: () => { navigationId = 'nav-2' } }
}

describe('bounded Browser observation through production dispatch', () => {
  it('projects a unique CSS region without renumbering, and only publishes returned handles', async () => {
    const h = harness()
    const result = await h.dispatch('snapshot', [{ within: '#left', interactiveOnly: true, maxNodes: 1 }]) as BrowserScopedSnapshot
    expect(result.nodes.map((node) => [node.ref, node.backendNodeId])).toEqual([['@e1', 30]])
    expect(result.observation).toMatchObject({ fullObserved: 5, scoped: 3, matched: 2, returned: 1, truncated: true, scope: { kind: 'subtree', document: 'main-document' } })
    expect(h.ledger()?.entries).toEqual([{ ref: '@e1', role: 'button', name: 'Save', nth: 1 }])
    await expect(h.dispatch('click', ['@e1'])).resolves.toBeUndefined()
    expect(h.acted).toEqual([{ document: 'main', backend: 30 }])
    await expect(h.dispatch('click', ['@e2'])).rejects.toThrow(/snapshot/i)
    expect(h.acted).toEqual([{ document: 'main', backend: 30 }])
  })

  it('separates excluded documents from actual failed reads and preserves capture costs', async () => {
    const h = harness(true)
    const result = await h.dispatch('snapshot', [{ within: '#right', maxNodes: 1 }]) as BrowserScopedSnapshot
    expect(result.nodes.map((node) => [node.ref, node.backendNodeId])).toEqual([['@e3', 70]])
    expect(result.observation).toMatchObject({ fullObserved: 6, scoped: 2, matched: 2, returned: 1, truncated: true, omittedFrames: ['frame-one', 'broken'], work: { axTrees: 3, axNodes: 10 } })
    expect(result.missingFrames).toEqual([{ frameId: 'broken', reason: 'frame read unavailable' }])
    expect(h.calls.filter((call) => call.method === 'Accessibility.getFullAXTree').map((call) => call.document)).toEqual(['main', 'frame-one', 'broken'])
    expect(result.observation.work.cdpCommands).toBe(h.calls.length)
  })

  it.each([{ within: '#right' }, { scope: 'viewport' }])('compares %o across an unreadable excluded frame without hiding it or changing ordinals', async options => {
    const h = harness(true)
    const read = () => h.dispatch('snapshot', [{ ...options, changes: true }]) as Promise<BrowserScopedSnapshot>
    const initial = await read()
    const old = initial.nodes.find(node => node.backendNodeId === 70)!
    expect(old.ref).toBeTruthy()
    h.calls.length = 0
    const unchanged = await read()
    expect(unchanged.changes).toEqual({ kind: 'delta', added: 0, updated: 0, removed: 0 })
    expect(unchanged.nodes).toEqual([])
    expect(unchanged.missingFrames).toEqual([{ frameId: 'broken', reason: 'frame read unavailable' }])
    expect(unchanged.observation).toMatchObject({ fullObserved: 6, omittedFrames: ['frame-one', 'broken'],
      work: { axTrees: 3, axNodes: 10, cdpCommands: h.calls.length } })
    expect(h.calls.filter(call => call.method === 'Accessibility.getFullAXTree').map(call => call.document)).toEqual(['main', 'frame-one', 'broken'])
    await expect(h.dispatch('click', [old.ref])).rejects.toThrow(/superseded/)
    expect(h.acted).toEqual([])
    h.page.pressed = true
    const updated = await read()
    expect(updated.changes).toEqual({ kind: 'delta', added: 0, updated: 1, removed: 0 })
    expect(updated.nodes).toMatchObject([{ backendNodeId: 70, state: { pressed: true } }])
    expect(h.ledger()?.entries).toEqual([{ ref: updated.nodes[0]!.ref, role: 'button', name: 'Save', nth: 3 }])
    await h.dispatch('click', [updated.nodes[0]!.ref])
    expect(h.acted).toEqual([{ document: 'main', backend: 70 }])
  })

  it('keeps in-scope, discovery and full-page gaps incomplete on both sides of a comparison', async () => {
    const h = harness(true)
    const read = () => h.dispatch('snapshot', [{ within: '#right', changes: true }]) as Promise<BrowserScopedSnapshot>
    const incomplete = { kind: 'full', reason: 'incomplete' }
    await read()
    h.page.failSupplement = true
    const local = await read()
    expect(local.missingFrames.map(failure => failure.frameId)).toEqual(['main-document', 'broken'])
    expect(local.changes).toEqual(incomplete)
    h.page.failSupplement = false
    expect((await read()).changes).toEqual(incomplete)
    expect((await read()).changes?.kind).toBe('delta')
    h.page.discoveryFailure = 'unconfirmed attachment'
    const unknown = await read()
    expect(unknown.missingFrames).toHaveLength(2)
    expect(unknown.changes).toEqual(incomplete)
    h.page.discoveryFailure = null
    expect((await read()).changes).toEqual(incomplete)
    expect((await read()).changes?.kind).toBe('delta')
    await h.dispatch('snapshot', [])
    const whole = await h.dispatch('snapshot', [{ changes: true }]) as BrowserScopedSnapshot
    expect(whole.changes).toEqual(incomplete)
    expect(whole.observation.omittedFrames).toEqual([])
  })

  it('allows a child withinRef to compare while the main supplement and sibling are unreadable', async () => {
    const h = harness(true)
    const first = await h.dispatch('snapshot', []) as BrowserScopedSnapshot
    const child = first.nodes.find(node => node.sessionId === 'frame-one')!
    h.page.failSupplement = true
    const scoped = await h.dispatch('snapshot', [{ withinRef: child.ref }]) as BrowserScopedSnapshot
    const result = await h.dispatch('snapshot', [{ withinRef: scoped.nodes[0]!.ref, changes: true }]) as BrowserScopedSnapshot
    expect(result.observation.scope.document).toBe('frame-one')
    expect(result.observation.omittedFrames).toEqual(['main-document', 'broken'])
    expect(result.missingFrames.map(failure => failure.frameId)).toEqual(['main-document', 'broken'])
    expect(result.changes).toEqual({ kind: 'delta', added: 0, updated: 0, removed: 0 })
    expect(result.nodes).toEqual([])
  })

  it('never reuses an issued ref after another snapshot, including snapshotText', async () => {
    const h = harness()
    const first = await h.dispatch('snapshot', [{ within: '#left', interactiveOnly: true }]) as BrowserScopedSnapshot
    expect(first.nodes.map((node) => node.ref)).toEqual(['@e1', '@e2'])
    const second = await h.dispatch('snapshot', [{ within: '#right', interactiveOnly: true }]) as BrowserScopedSnapshot
    expect(second.nodes.map((node) => node.ref)).toEqual(['@e7', '@e8'])
    await expect(h.dispatch('click', [first.nodes[0]!.ref])).rejects.toThrow(/superseded/)
    await h.dispatch('click', [second.nodes[0]!.ref])
    expect(h.acted).toEqual([{ document: 'main', backend: 70 }])
    const text = await h.dispatch('snapshotText', [{ within: '#right', maxNodes: 1 }]) as string
    expect(text).toContain('@e11 button: Save')
    expect(text).toContain('truncated=true')
    await expect(h.dispatch('click', [second.nodes[0]!.ref])).rejects.toThrow(/superseded/)
    await h.dispatch('click', ['@e11'])
    expect(h.acted).toEqual([{ document: 'main', backend: 70 }, { document: 'main', backend: 70 }])
  })

  it('uses withinRef actual frame identity and refuses it after publication or navigation', async () => {
    const h = harness(true)
    const first = await h.dispatch('snapshot', []) as BrowserScopedSnapshot
    const target = first.nodes.find((node) => node.sessionId === 'frame-one')!
    expect(target).toMatchObject({ ref: '@e5', backendNodeId: 30 })
    const scoped = await h.dispatch('snapshot', [{ withinRef: target.ref }]) as BrowserScopedSnapshot
    expect(scoped.nodes.map((node) => [node.ref, node.sessionId, node.backendNodeId])).toEqual([['@e10', 'frame-one', 30]])
    expect(scoped.observation).toMatchObject({ scoped: 1, returned: 1, scope: { kind: 'subtree', document: 'frame-one', withinRef: '@e5' }, omittedFrames: ['main-document', 'broken'] })
    await expect(h.dispatch('click', [target.ref])).rejects.toThrow(/superseded/)
    await h.dispatch('fillInput', [scoped.nodes[0]!.ref, 'value'])
    expect(h.acted).toEqual([{ document: 'frame-one', backend: 30 }])
    h.navigate()
    await expect(h.dispatch('click', [scoped.nodes[0]!.ref])).rejects.toThrow(/navigat/i)
  })

  it('keeps full graph ordinals in the durable ledger for a clipped same-named element', async () => {
    const h = harness()
    const first = await h.dispatch('snapshot', []) as BrowserScopedSnapshot
    const secondSave = first.nodes.find((node) => node.backendNodeId === 50)!
    const scoped = await h.dispatch('snapshot', [{ withinRef: secondSave.ref }]) as BrowserScopedSnapshot
    expect(scoped.nodes.map((node) => node.backendNodeId)).toEqual([50])
    expect(h.ledger()?.entries).toEqual([{ ref: scoped.nodes[0]!.ref, role: 'button', name: 'Save', nth: 2 }])
    const nextRun = createBrowserPageDispatch(h.context)
    await nextRun('click', [scoped.nodes[0]!.ref])
    expect(h.acted).toEqual([{ document: 'main', backend: 50 }])
    expect(h.notes).toHaveLength(1)
    expect(h.notes[0]).toMatch(/appearance, not identity/)
  })

  it('reserves prior-run ref names even when a new snapshot has been issued', async () => {
    const h = harness(false, { url: 'https://fixture.invalid/', entries: [{ ref: '@e1', role: 'button', name: 'Far away', nth: 1 }] })
    const result = await h.dispatch('snapshot', [{ within: '#left', maxNodes: 1 }]) as BrowserScopedSnapshot
    expect(result.nodes.map((node) => node.ref)).toEqual(['@e2'])
    await expect(h.dispatch('click', ['@e1'])).resolves.toBeUndefined()
    expect(h.acted).toEqual([{ document: 'main', backend: 80 }])
    expect(h.notes).toHaveLength(1)
  })

  it('viewport projection uses document scroll offsets, and leaves full AX collection intact', async () => {
    const h = harness(true)
    const result = await h.dispatch('snapshot', [{ scope: 'viewport', interactiveOnly: true }]) as BrowserScopedSnapshot
    expect(result.nodes.map((node) => node.backendNodeId)).toEqual([30, 50, 70])
    expect(result.observation).toMatchObject({ fullObserved: 6, scoped: 4, matched: 3, returned: 3, truncated: false, scope: { kind: 'viewport', document: 'main-document' }, omittedFrames: ['frame-one', 'broken'], work: { axTrees: 3, layoutTrees: 1 } })
    expect(h.calls.filter((call) => call.method === 'Accessibility.getFullAXTree')).toHaveLength(3)
    expect(h.calls.filter((call) => call.method === 'DOMSnapshot.captureSnapshot')).toHaveLength(1)
  })

  it('counts the extra full capture needed to recover a prior-run withinRef', async () => {
    const h = harness(false, { url: 'https://fixture.invalid/', entries: [{ ref: '@e1', role: 'button', name: 'Save', nth: 2 }] })
    const result = await h.dispatch('snapshot', [{ withinRef: '@e1' }]) as BrowserScopedSnapshot
    expect(result.nodes.map((node) => node.backendNodeId)).toEqual([50])
    expect(h.notes).toHaveLength(1)
    expect(h.calls.filter((call) => call.method === 'Accessibility.getFullAXTree')).toHaveLength(2)
    expect(result.observation.work).toMatchObject({ axTrees: 2, axNodes: 16 })
  })

  it('invalid or ambiguous CSS scope does not silently become an empty or global result', async () => {
    const h = harness()
    const first = await h.dispatch('snapshot', []) as BrowserScopedSnapshot
    await expect(h.dispatch('snapshot', [{ within: '.ambiguous' }])).rejects.toThrow(/exactly one/)
    await h.dispatch('click', [first.nodes[0]!.ref])
    expect(h.acted).toEqual([{ document: 'main', backend: 30 }])
  })

  it('text reports actual missing and excluded frames beside counts', async () => {
    const h = harness(true)
    const text = await h.dispatch('snapshotText', [{ within: '#left', maxNodes: 1 }]) as string
    expect(text).toContain('6 observed, 3 scoped, 3 matched, 1 returned; truncated=true')
    expect(text).toContain('documents excluded by scope, not failed reads: frame-one, broken')
    expect(text).toContain('(frame broken could not be read: frame read unavailable)')
  })

  it('validates observation options at the real dispatcher before any new capture', async () => {
    const h = harness()
    for (const options of [{ maxNodes: 0 }, { maxNodes: 1001 }, { within: '#left', withinRef: '@e1' }, { scope: 'invented' }, { selector: '#left' }]) {
      await expect(h.dispatch('snapshot', [options])).rejects.toThrow()
    }
    expect(h.calls).toEqual([])
    expect(parseBrowserSnapshotQuery(undefined)).toEqual({ scope: 'page', interactiveOnly: false, maxNodes: 200 })
  })
})
