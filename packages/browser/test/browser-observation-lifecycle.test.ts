import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBrowserPageDispatch, type BrowserPageContext, type BrowserRefLedger } from '../src/page.js'
import { BrowserRefLedgerStore } from '../src/browser-ref-ledger-store.js'
import type { BrowserScopedSnapshot } from '../src/model/browser-snapshot-query.js'
import type { BrowserReplayTarget } from '../src/model/browser-operation.js'

const url = 'https://fixture.invalid/'
const changes = { changes: true }
const fields = [{ key: 'label', type: 'string', source: { selector: 'button', read: 'text' } }]

function barrier() {
  const started = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  return { started: started.promise, release: () => done.resolve(), pause: () => { started.resolve(); return done.promise } }
}

/** The CDP peer can pause individual protocol replies. All authorization and publication goes through dispatch. */
function page(ledgerPort?: Pick<BrowserPageContext, 'readLedger' | 'writeLedger'>) {
  const state = {
    navigationId: 'n1',
    buttons: [{ id: 11, pressed: false }, { id: 22, pressed: false }],
    commands: [] as string[], actions: [] as string[], targets: [] as BrowserReplayTarget[], notes: [] as string[],
    ledgers: [] as BrowserRefLedger[], reads: 0, controlled: true,
    resolve: async () => {}, write: async () => {}, read: async () => {}
  }
  const context: BrowserPageContext = {
    pageInfo: () => ({ url, title: 'Fixture', navigationId: state.navigationId }),
    gotoUrl: async () => { state.navigationId = 'n2' }, captureScreenshot: async () => ({}),
    readLedger: async () => { state.reads++; return state.ledgers.at(-1) ?? null },
    writeLedger: async next => { await state.write(); state.ledgers.push(next) },
    ...ledgerPort,
    beforeAction() { if (!state.controlled) throw new Error('Human control') },
    recordTarget: target => state.targets.push(target), note: text => state.notes.push(text),
    uploads: { upload: async target => { state.actions.push('upload ' + target.objectId) } },
    structuredOutput: {
      source: () => ({ workspaceId: 'w', browserId: 'b', operationId: 'op', navigationId: state.navigationId }),
      isCurrent: id => id === state.navigationId
    },
    session: {
      frames: new Map(), endedReason: null, frameDiscoveryFailure: null, observe: () => () => {},
      sendCommand: async (method, params) => {
        state.commands.push(method)
        switch (method) {
          case 'Page.getFrameTree': return { frameTree: { frame: { id: 'main', loaderId: 'loader' } } }
          case 'Page.createIsolatedWorld': return { executionContextId: 1 }
          case 'Accessibility.getFullAXTree':
            await state.read()
            return { nodes: [
              { nodeId: 'root', role: { value: 'RootWebArea' }, childIds: state.buttons.map(item => String(item.id)) },
              ...state.buttons.map(({ id, pressed }) => ({ nodeId: String(id), backendDOMNodeId: id,
                role: { value: 'button' }, name: { value: 'Pin' }, properties: [{ name: 'pressed', value: { value: String(pressed) } }] }))
            ] }
          case 'Runtime.evaluate': return { result: { value: params?.expression === 'document.URL' ? url : '[]' } }
          case 'DOM.resolveNode':
            await state.resolve()
            return { object: { objectId: 'object-' + params?.backendNodeId } }
          case 'DOM.describeNode':
            return { node: { backendNodeId: Number(String(params?.objectId).split('-')[1]), frameId: 'main' } }
          case 'Runtime.callFunctionOn': {
            if (params?.returnByValue === false) return { result: { objectId: 'root' } }
            const arg = (params?.arguments as { value: unknown }[] | undefined)?.[0]?.value
            if (arg === url) return { result: { value: true } }
            if (arg) {
              state.actions.push('read ' + params?.objectId)
              return { result: { value: { documentUrl: url, current: true, complete: true,
                fields: [{ key: 'label', status: 'read', value: 'Pin' }],
                work: { visitedElements: 1, elementWalkSteps: 1, selectorChecks: 1, textNodes: 1, textWalkSteps: 1, reads: 1, readBytes: 3 } } } }
            }
            if (!params?.arguments) return { result: { value: [] } }
            state.actions.push('scroll ' + params.objectId)
            return { result: { value: null } }
          }
          case 'Accessibility.enable':
          case 'Runtime.releaseObject': return {}
          default: throw new Error('Unexpected CDP command ' + method)
        }
      }
    }
  }
  const dispatch = createBrowserPageDispatch(context)
  const snapshot = (query?: unknown) => dispatch('snapshot', [query]) as Promise<BrowserScopedSnapshot>
  return { state, dispatch, snapshot }
}

describe('page observation publication', () => {
  it('asks for a snapshot without probing the page when no program issued any ref', async () => {
    const { state, dispatch, snapshot } = page()
    await expect(dispatch('click', ['@e1'])).rejects.toThrow(/snapshot/)
    expect(state.commands).toEqual([])
    expect((await snapshot()).nodes[0]?.ref).toBe('@e1')
    expect(state.actions).toEqual([])
    const empty = page({ readLedger: async () => ({ url, entries: [] }), writeLedger: async () => {} })
    await expect(empty.dispatch('click', ['@e1'])).rejects.toMatchObject({ fact: { kind: 'locator-changed', effects: 'not-dispatched' } })
    expect(empty.state.commands).toEqual([])
  })

  it('issues just the changed duplicate, preserves its original ordinal and advances the full baseline through an empty delta', async () => {
    const { state, dispatch, snapshot } = page()
    const first = await snapshot()
    expect(first.nodes.map(node => node.ref)).toEqual(['@e1', '@e2'])
    expect(first.changes).toBeUndefined()
    first.nodes[0]!.state!.pressed = true
    first.nodes[1]!.backendNodeId = 99
    state.buttons[1]!.pressed = true
    const delta = await snapshot(changes)
    expect(delta.changes).toEqual({ kind: 'delta', added: 0, updated: 1, removed: 0 })
    expect(delta.nodes).toMatchObject([{ ref: '@e4', backendNodeId: 22, state: { pressed: true } }])
    expect(state.ledgers.at(-1)?.entries).toEqual([{ ref: '@e4', role: 'button', name: 'Pin', nth: 2 }])
    await expect(dispatch('scroll', ['@e2'])).rejects.toThrow(/superseded/)
    await expect(dispatch('scroll', ['@e3'])).rejects.toThrow(/snapshot/)
    await expect(snapshot({ withinRef: '@e3' })).rejects.toThrow(/snapshot/)
    await expect(dispatch('uploadFiles', ['@e3', []])).rejects.toThrow(/latest snapshot/)
    await expect(dispatch('extractStructured', [{ withinRef: '@e3', fields }])).rejects.toThrow(/latest snapshot/)
    expect(state.actions).toEqual([])
    await dispatch('scroll', ['@e4'])
    await dispatch('uploadFiles', ['@e4', []])
    await expect(dispatch('extractStructured', [{ withinRef: '@e4', fields }])).resolves.toMatchObject({
      fields: [{ status: 'observed', value: 'Pin' }]
    })
    expect(state.actions).toEqual(['scroll object-22', 'upload object-22', 'read object-22'])
    expect(state.targets).toEqual(Array(2).fill({ role: 'button', name: 'Pin', ordinal: 2, count: 2 }))
    expect((await snapshot(changes)).nodes).toEqual([])
    expect(state.ledgers.at(-1)?.entries).toEqual([])
    await expect(dispatch('scroll', ['@e4'])).rejects.toThrow(/superseded/)
    state.buttons[0]!.pressed = true
    expect((await snapshot(changes)).nodes.map(node => node.backendNodeId)).toEqual([11])
  })

  it('shares text and object publications, refreshes after navigation and keeps observations available on takeover', async () => {
    const { state, snapshot, dispatch } = page()
    state.controlled = false
    const text = await dispatch('snapshotText', [changes])
    expect(text).toContain('changes full: no-baseline')
    expect(text).toContain('@e1 button: Pin [pressed=false]')
    await expect(dispatch('scroll', ['@e1'])).rejects.toThrow('Human control')
    expect(state.actions).toEqual([])
    state.buttons = [{ id: 22, pressed: true }]
    const changed = await dispatch('snapshotText', [changes])
    expect(changed).toContain('changes delta: 0 added, 1 updated, 1 removed')
    expect(changed).toContain('@e3 button: Pin [pressed=true]')
    expect(state.ledgers.at(-1)?.entries.map(entry => entry.ref)).toEqual(['@e3'])
    expect((await snapshot(changes)).nodes).toEqual([])
    await dispatch('gotoUrl', [url])
    const fresh = await snapshot(changes)
    expect(fresh.changes).toEqual({ kind: 'full', reason: 'navigation-changed' })
    state.controlled = true
    await dispatch('scroll', [fresh.nodes[0]!.ref])
    expect(state.actions).toEqual(['scroll object-22'])
  })

  it('keeps the last delivered graph and comparison basis through failed probes, captures and ledger writes', async () => {
    const { state, snapshot, dispatch } = page()
    const first = await snapshot()
    state.buttons[0]!.pressed = true
    await expect(dispatch('waitForElement', ['Absent', 0])).rejects.toThrow(/Timed out/)
    await dispatch('scroll', [first.nodes[0]!.ref])
    state.read = async () => { throw new Error('AX read failed') }
    await expect(snapshot(changes)).rejects.toThrow(/AX read failed/)
    state.read = async () => {}
    state.write = async () => { throw new Error('ledger unavailable') }
    await expect(snapshot(changes)).rejects.toThrow('ledger unavailable')
    expect(state.ledgers).toHaveLength(1)
    await dispatch('scroll', [first.nodes[1]!.ref])
    expect(state.actions).toEqual(['scroll object-11', 'scroll object-22'])
    state.write = async () => {}
    const delta = await snapshot(changes)
    expect(delta.nodes.map(node => node.backendNodeId)).toEqual([11])
    state.buttons[0]!.pressed = false
    const waited = await dispatch('waitForElement', ['Pin', 0]) as BrowserScopedSnapshot
    expect(waited.nodes).toHaveLength(2)
    expect(waited.changes).toBeUndefined()
    expect((await snapshot(changes)).nodes).toEqual([])
  })

  it('orders concurrent publications including persistence and never promotes a guessed pending ref', async () => {
    const { state, snapshot, dispatch } = page()
    await snapshot()
    const gate = barrier()
    state.write = gate.pause
    state.buttons[1]!.pressed = true
    const first = snapshot(changes)
    await gate.started
    const guessed = snapshot({ withinRef: '@e4' })
    const denied = expect(guessed).rejects.toThrow(/snapshot/)
    state.buttons[0]!.pressed = true
    const second = snapshot(changes)
    try {
      await dispatch('scroll', ['@e1'])
      await expect(dispatch('uploadFiles', ['@e4', []])).rejects.toThrow(/latest snapshot/)
      expect(state.actions).toEqual(['scroll object-11'])
      expect(state.commands.filter(method => method === 'Accessibility.getFullAXTree')).toHaveLength(2)
    } finally { gate.release() }
    await denied
    expect((await first).nodes.map(node => node.ref)).toEqual(['@e4'])
    expect((await second).nodes.map(node => node.ref)).toEqual(['@e5'])
    expect(state.ledgers.map(ledger => ledger.entries.map(entry => entry.ref))).toEqual([['@e1', '@e2'], ['@e4'], ['@e5']])
    await expect(dispatch('scroll', ['@e4'])).rejects.toThrow(/superseded/)
    await dispatch('scroll', ['@e5'])
    expect(state.actions).toEqual(['scroll object-11', 'scroll object-11'])
  })

  it('never authorizes a stale capture if navigation overtakes the ledger acknowledgement', async () => {
    const { state, snapshot, dispatch } = page()
    await snapshot()
    const gate = barrier()
    state.write = gate.pause
    state.buttons[0]!.pressed = true
    const pending = snapshot(changes)
    await gate.started
    try { await dispatch('gotoUrl', [url]) } finally { gate.release() }
    await expect(pending).rejects.toThrow(/navigated/)
    await expect(dispatch('uploadFiles', ['@e3', []])).rejects.toThrow(/latest snapshot/)
    expect(state.actions).toEqual([])
    const fresh = await snapshot(changes)
    expect(fresh.changes).toEqual({ kind: 'full', reason: 'navigation-changed' })
    await dispatch('uploadFiles', [fresh.nodes[0]!.ref, []])
    expect(state.actions).toEqual(['upload object-11'])
  })

  it('records the original action target while a newer publication revokes an upload and a structured read', async () => {
    const { state, snapshot, dispatch } = page()
    await snapshot()
    const gate = barrier()
    state.resolve = gate.pause
    const action = dispatch('scroll', ['@e2'])
    const upload = dispatch('uploadFiles', ['@e2', []])
    const structured = dispatch('extractStructured', [{ withinRef: '@e2', fields }])
    await gate.started
    state.buttons.shift()
    try { await snapshot() } finally { gate.release() }
    await expect(upload).rejects.toThrow(/upload snapshot changed/)
    await expect(structured).rejects.toThrow(/structured observation snapshot changed/)
    await action
    expect(state.targets).toEqual([{ role: 'button', name: 'Pin', ordinal: 2, count: 2 }])
    expect(state.actions).toEqual(['scroll object-22'])
  })
})

describe('observation history and cost', () => {
  it('recovers prior refs only on supported paths, counts the private capture, and never treats it as a baseline', async () => {
    const ledger = { url, entries: [
      { ref: '@e9', role: 'button', name: 'Pin', nth: 2 },
      { ref: '@e1', role: 'button', name: 'Pin', nth: 1 }
    ] }
    const written: BrowserRefLedger[] = []
    const { state, snapshot, dispatch } = page({ readLedger: async () => ledger, writeLedger: async next => { written.push(next) } })
    await expect(dispatch('uploadFiles', ['@e9', []])).rejects.toThrow(/latest snapshot/)
    await expect(dispatch('extractStructured', [{ withinRef: '@e9', fields }])).rejects.toThrow(/latest snapshot/)
    expect(state.commands).toEqual([])
    const scoped = await snapshot({ withinRef: '@e9', changes: true })
    expect(scoped.changes).toEqual({ kind: 'full', reason: 'no-baseline' })
    expect(scoped.nodes).toMatchObject([{ ref: '@e11', backendNodeId: 22 }])
    expect(scoped.observation.work).toMatchObject({ axTrees: 2, axNodes: 6, cdpCommands: state.commands.length })
    expect(written).toEqual([{ url, entries: [{ ref: '@e11', role: 'button', name: 'Pin', nth: 2 }] }])
    expect(state.notes).toHaveLength(1)
    expect(state.notes[0]).toMatch(/appearance, not identity/)
    await dispatch('scroll', ['@e1'])
    expect(state.actions).toEqual(['scroll object-11'])
    expect(state.notes).toHaveLength(2)
  })

  it('keeps distinct, usable numbers when legacy ledger names exceed the numeric range', async () => {
    for (const prior of ['9'.repeat(400), String(Number.MAX_SAFE_INTEGER)]) {
      const { state, snapshot, dispatch } = page({
        readLedger: async () => ({ url, entries: [
          { ref: '@e' + prior, role: 'button', name: 'Pin', nth: 1 },
          { ref: '@e1', role: 'button', name: 'Pin', nth: 2 }
        ] }),
        writeLedger: async () => {}
      })
      const fresh = await snapshot()
      const refs = fresh.nodes.map(node => node.ref)
      expect(new Set(refs).size).toBe(2)
      expect(refs.map(ref => Number.isSafeInteger(Number(ref.slice(2))))).toEqual([true, true])
      for (const ref of [...refs, '@e1']) await dispatch('scroll', [ref])
      expect(state.actions).toEqual(['scroll object-11', 'scroll object-22', 'scroll object-22'])
      expect(state.notes).toHaveLength(1)
    }
  })

  it('can probe a wait independently of unavailable historical identity', async () => {
    const { state, dispatch } = page({
      readLedger: async () => { throw new Error('Historical ledger unavailable') },
      writeLedger: async () => {}
    })
    await expect(dispatch('waitForElement', ['Absent', 0])).rejects.toThrow('Timed out')
    expect(state.commands.filter(method => method === 'Accessibility.getFullAXTree')).toHaveLength(1)
    await expect(dispatch('pageInfo', [])).resolves.toMatchObject({ navigationId: 'n1' })
  })

  it('keeps work per read independent of previous publication count and binds fresh changes to this program', async () => {
    const { state, snapshot, dispatch } = page()
    const first = await snapshot()
    for (const count of [1, 128]) {
      for (let index = 0; index < count; index++) await snapshot()
      state.commands.length = 0
      state.buttons[0]!.pressed = !state.buttons[0]!.pressed
      const next = await snapshot(changes)
      expect(next.nodes.map(node => node.backendNodeId)).toEqual([11])
      expect(next.observation.work).toEqual(first.observation.work)
      expect(next.observation.work.cdpCommands).toBe(state.commands.length)
      expect(state.reads).toBe(1)
      expect(state.ledgers.at(-1)?.entries).toHaveLength(1)
      await expect(dispatch('scroll', [first.nodes[0]!.ref])).rejects.toThrow(/superseded/)
      await dispatch('scroll', [next.nodes[0]!.ref])
    }
    expect(state.actions).toEqual(['scroll object-11', 'scroll object-11'])
  })

  it('preserves v1 storage across an empty delta and avoids another physical replacement for a stationary page', async () => {
    const root = await mkdtemp(join(tmpdir(), 'observation-ledger-'))
    try {
      const path = join(root, 'refs.json')
      function open() {
        const store = new BrowserRefLedgerStore(path)
        return page({ readLedger: () => store.read('target'), writeLedger: next => store.write('target', next) })
      }
      const first = open()
      const initial = await first.snapshot()
      const previous = initial.nodes[0]!.ref
      expect(previous).toBe('@e1')
      first.state.buttons[1]!.pressed = true
      const delta = await first.snapshot(changes)
      const reloaded = await new BrowserRefLedgerStore(path).read('target')
      expect(reloaded).toEqual({ url, entries: [{ ref: delta.nodes[0]!.ref, name: 'Pin', role: 'button', nth: 2 }] })
      expect((await first.snapshot(changes)).nodes).toEqual([])
      const empty = await stat(path, { bigint: true })
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, byBrowserId: { target: { url, entries: [] } } })
      expect((await first.snapshot(changes)).nodes).toEqual([])
      const stationary = await stat(path, { bigint: true })
      expect([stationary.ino, stationary.mtimeNs, stationary.size]).toEqual([empty.ino, empty.mtimeNs, empty.size])
      const second = open()
      const fresh = await second.snapshot(changes)
      expect(fresh.changes).toEqual({ kind: 'full', reason: 'no-baseline' })
      const ref = fresh.nodes[0]!.ref
      expect(ref).toMatch(/^@e\d+$/)
      expect(Number.isSafeInteger(Number(ref.slice(2)))).toBe(true)
      await expect(second.dispatch('scroll', [previous])).rejects.toThrow(/snapshot/)
      await expect(second.dispatch('scroll', [delta.nodes[0]!.ref])).rejects.toThrow(/snapshot/)
      await second.dispatch('scroll', [ref])
      expect(second.state.actions).toEqual(['scroll object-11'])
      const third = open()
      const renewed = await third.snapshot()
      expect(Number(renewed.nodes[0]!.ref.slice(2))).toBeGreaterThan(Number(fresh.nodes[1]!.ref.slice(2)))
      await third.dispatch('scroll', [ref])
      expect(third.state.notes[0]).toMatch(/appearance, not identity/)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('keeps the acknowledged ledger on a failed replacement, including a later write for a different Browser', async () => {
    const root = await mkdtemp(join(tmpdir(), 'observation-retry-'))
    try {
      const directory = join(root, 'store'), path = join(directory, 'refs.json')
      const store = new BrowserRefLedgerStore(path)
      const ledger = { url, entries: [{ ref: '@e7', name: 'Pin', role: 'button', nth: 2 }] }
      await store.write('target', ledger)
      await rename(directory, join(root, 'saved'))
      await writeFile(directory, 'temporarily unavailable')
      await expect(store.write('target', { url, entries: [] })).rejects.toThrow()
      expect(await store.read('target')).toEqual(ledger)
      await rm(directory)
      await rename(join(root, 'saved'), directory)
      await Promise.all(['one', 'two'].map(id => store.write(id, { url, entries: [] })))
      const reloaded = new BrowserRefLedgerStore(path)
      expect(await reloaded.read('target')).toEqual(ledger)
      expect(await reloaded.read('one')).toEqual({ url, entries: [] })
      expect(await reloaded.read('two')).toEqual({ url, entries: [] })
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
