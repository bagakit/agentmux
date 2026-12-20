import { contextScopeId } from '@agentmux/core/mote-preferences'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createInterface } from 'node:readline'
import { expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc, type UserContextChange } from '@agentmux/core'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'
import { ContextStore } from '../src/context/store.js'
import { scopeKey } from '../src/automation-hook-journal.js'
import { liveIntervalMs } from '../src/automation-rules.js'

const grant = { ...ref, scopeId: contextScopeId(target), source }
const change = { kind: 'subscription', ...grant }
const setting = { source, retention: 'full', enabled: true } as const

it('watches commits from a second CLI, a user and a heartbeat without opening storage or sharing their contents', async () => {
  const f = fixture(), root = dirname(f.path)
  const server = new AgentMuxControlServer({ socketPath: join(root, 'watch.sock'), userContext: f.host.owner,
    automationHooks: f.host.automationHooks })
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  const env = objectCliEnvironment(root), args = ['--endpoint', 'unix:' + server.path, 'context']
  const cli = spawn(process.execPath, [resolve(import.meta.dirname, '../../../packages/core/bin/amux'), ...args, 'watch', '--review'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const exit = new Promise<number | null>((done, fail) => { cli.once('exit', done); cli.once('error', fail) })
  let errors = '', opened = false
  cli.stderr.on('data', text => { errors += text })
  const frames: UserContextChange[] = [], hints: UserContextChange[] = []
  createInterface({ input: cli.stdout }).on('line', line => {
    const frame = JSON.parse(line)
    if (frame.result?.method === 'context.watch' && frame.result.subscriptionId) opened = true
    if (frame.params?.event?.type === 'change') frames.push(frame.params.event.data)
  })
  try {
    await expect(rpc.subscribe('context.watch', { target } as never, { onInitial() {}, onEvent() {} }))
      .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    const observer = await rpc.subscribe('context.watch', {}, {
      onInitial: initial => expect(initial).toEqual({}),
      onEvent: event => { if (event.type === 'change') hints.push(event.data) }
    })
    await vi.waitFor(() => expect(opened, errors).toBe(true), { timeout: 15000 })
    expect(existsSync(f.path)).toBe(false)
    const received = await runCompiledObjectCli([...args, 'source', '--input', '-'], env, JSON.stringify(setting))
    expect(received.code, received.stdout + received.stderr).toBe(0)
    await f.grant()
    await f.grant()
    await f.set(true)
    await f.set(true)
    f.batch('one')
    await f.tick('heartbeat')
    await rpc.call('context.review', { ...ref, sequence: 1 })
    await rpc.call('context.review', { ...ref, sequence: 1 })
    const pause = { target, ...ref, receiving: false, expectedRevision: 0 }
    await rpc.call('context.delivery', pause)
    await rpc.call('context.delivery', pause)
    await expect(rpc.call('context.delivery', { ...pause, receiving: true })).rejects.toThrow()
    await rpc.call('context.sharing', {})
    await f.history()
    await rpc.call('context.revoke', ref)
    // Acknowledging one version twice moves progress once. Existing readers
    // still recheck the subscription, while the CLI can distinguish the cause.
    const expected = (kind: 'subscription' | 'review') => [
      { kind: 'source', source }, change, { kind: 'hook', ...grant }, { kind: 'collection', source },
      { kind: 'activity', ...grant }, { kind, ...grant }, change, change]
    await vi.waitFor(() => { expect(hints).toEqual(expected('subscription')); expect(frames).toEqual(expected('review')) })
    await observer.dispose()
    await rpc.call('context.source', { ...setting, displayName: 'private name' })
    await vi.waitFor(() => expect(frames).toEqual([...expected('review'), { kind: 'source', source }]))
    expect(hints).toEqual(expected('subscription'))
    cli.kill('SIGINT')
    expect(await exit).toBe(0)
    expect((await rpc.call('context.sources', { source })).sources[0]?.displayName).toBe('private name')
    expect((await rpc.call('context.sharing', {})).items).toEqual([])
  } finally {
    if (cli.exitCode === null) cli.kill('SIGINT')
    await exit
    await rpc.dispose()
    await server.stop()
  }
}, 60000)

it('publishes a committed Hook batch once, ignores idle pages and does not feed history reads back into activity', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5)
  const store = new ContextStore(':memory:')
  try {
    const sub = store.grant({ ...ref, source, target, userId: 'local' }, 'mote')
    const rule = { event: 'mention', thread: 'shared', prompt: 'private task', debounceMs: 0, maxWaitMs: 1000, revision: 0 } as const
    store.hooks.set({ ...ref, target, enabled: true, rule }, 'mote', () => true)
    const rules = store.hooks.rules!, scope = scopeKey(target, 'mote')
    const hints: UserContextChange[] = [], stop = new AbortController()
    store.changes.watch(data => { hints.push(data) }, () => {}, stop.signal)
    rules.page(sub, scope, null, 'idle', false, [])
    expect(hints).toEqual([])
    rules.postpone(sub.subscriptionId, 'idle', 'check account', 1)
    rules.postpone(sub.subscriptionId, 'idle', 'check account', 2)
    rules.page(sub, scope, 'idle', 'ready', false, [])
    expect(hints.splice(0)).toEqual([{ kind: 'hook', ...grant }, { kind: 'hook', ...grant }])
    const signal = { id: 'item', senderId: 'sender', kind: 'text', text: 'private', at: 5, automationEvent: 'mention' } as const
    expect(() => rules.page(sub, scope, 'stale', 'failed', false, [signal])).toThrow()
    expect(hints).toEqual([])
    rules.page(sub, scope, 'ready', 'matched', false, [signal])
    const activity = { kind: 'activity', ...grant }
    expect(hints.splice(0)).toEqual([{ kind: 'collection', source }, activity])
    const [batch] = rules.ready(Number.MAX_SAFE_INTEGER)
    rules.retry(batch!)
    clock.mockReturnValue(6)
    rules.retry(batch!)
    // The stale retry cannot extend a newer deadline. A fresh one can, without a second hint.
    const [retry] = rules.ready(5 + liveIntervalMs)
    expect(retry?.id).toBe(batch!.id)
    clock.mockReturnValue(5 + liveIntervalMs)
    rules.retry(retry!)
    expect(rules.ready(6 + liveIntervalMs)).toEqual([])
    expect(hints.splice(0)).toEqual([activity])
    clock.mockReturnValue(5 + 2 * liveIntervalMs)
    expect(rules.claim(batch!)).toBe(true)
    rules.settlePreparation(batch!.id, false, 'waiting', 7 + liveIntervalMs)
    rules.settlePreparation(batch!.id, false, 'waiting', 8 + liveIntervalMs)
    expect(rules.preparing(7 + liveIntervalMs)).toEqual([])
    expect(rules.preparing(8 + liveIntervalMs)).toHaveLength(1)
    expect(hints.splice(0)).toEqual([activity, activity])
    rules.settlePreparation(batch!.id, false, 'checking again', 9 + liveIntervalMs)
    rules.finish(batch!.id, 'accepted')
    rules.finish(batch!.id, 'accepted')
    expect(hints.splice(0)).toEqual([activity, activity])
    // Resolving the address of a changed batch takes one indexed read per
    // commit. More windows do not multiply the database work.
    const queries = vi.spyOn(DatabaseSync.prototype, 'prepare')
    try {
      rules.finish(batch!.id, 'accepted', undefined, 'waiting')
      const one = queries.mock.calls.length
      const releases = Array.from({ length: 32 }, () => store.changes.watch(() => {}, () => {}, new AbortController().signal))
      queries.mockClear()
      rules.finish(batch!.id, 'accepted')
      expect(queries.mock.calls.length).toBe(one)
      expect(hints.splice(0)).toEqual([activity, activity])
      for (const release of releases) release()
      stop.abort()
      queries.mockClear()
      rules.finish(batch!.id, 'completed')
      expect(queries.mock.calls.length).toBeLessThan(one)
    } finally { queries.mockRestore() }
    expect(rules.execution(batch!.id)?.status).toBe('completed')
    expect(hints).toEqual([])
    rules.page(sub, scope, 'matched', 'another', false, [{ ...signal, id: 'another' }])
    const [pending] = rules.ready(Number.MAX_SAFE_INTEGER)
    store.changes.watch(data => { hints.push(data) }, () => {}, new AbortController().signal)
    store.delivery({ ...ref, target, receiving: false, expectedRevision: 0 })
    expect(rules.execution(pending!.id)?.status).toBe('cancelled')
    expect(hints).toEqual([change, activity])
  } finally { clock.mockRestore(); store.close() }
})

it('reports scheduled personal collection after commit and isolates a failed reader from healthy work', async () => {
  vi.useFakeTimers({ now: 1 })
  try {
    const f = fixture()
    const hints: UserContextChange[] = [], ended = vi.fn()
    const stop = new AbortController()
    f.host.owner.watch(() => { throw Error('closed') }, ended, stop.signal)
    f.host.owner.watch(change => {
      const db = new DatabaseSync(f.path, { readOnly: true })
      try {
        // A second connection cannot see the new entry before the write commits.
        const table = change.kind === 'source' ? 'personal_sources' : 'personal_signals'
        if (db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get()) hints.push(change)
      } finally { db.close() }
    }, () => {}, stop.signal)
    f.batch('new')
    await f.host.owner.call('context.source', { ...setting, continuous: true }, person)
    await vi.advanceTimersByTimeAsync(1000)
    expect(hints).toEqual([{ kind: 'source', source }, { kind: 'collection', source }])
    expect(ended).toHaveBeenCalledOnce()
    expect(f.collect).toHaveBeenCalledOnce()
    stop.abort()
  } finally { vi.useRealTimers() }
})

it.each([true, false])('publishes a frozen personal window before a stalled read loses authority (dated=%s)', async dated => {
  let release!: () => void
  const stalled = new Promise<void>(resolve => { release = resolve })
  const collect = vi.fn(async () => {
    await stalled
    return { cursor: 'next', more: false, events: [] }
  })
  const { owner } = fixture(false, undefined, undefined, [{
    adapterId: source.adapterId, capabilities: ['history', 'range'], account: async () => source.accountId,
    openWindow: () => 'private-position', collect
  }]).host
  const before = await owner.call('context.source', setting, person)
  const hints: UserContextChange[] = []
  const dispose = owner.watch(change => { hints.push(change) }, () => {}, new AbortController().signal)
  const authority = new AbortController()
  const range = { from: 1, to: 5 }
  const request = owner.call('context.collect', { source, expectedRevision: before.revision, ...(dated && { range }) },
    { assertCurrent: async () => authority.signal.throwIfAborted() })
  try {
    await vi.waitFor(() => expect(collect).toHaveBeenCalledOnce())
    expect(hints).toEqual([{ kind: 'collection', source }])
    const [pending] = (await owner.call('context.sources', { source }, person)).sources
    expect(pending?.revision).not.toBe(before.revision)
    expect(pending).toMatchObject({ range: dated ? range : null, collectedAt: null, issue: null })
  } finally {
    authority.abort(new Error('Reader disconnected'))
    release()
    await expect(request).rejects.toThrow('Reader disconnected')
    dispose()
  }
  expect(hints).toHaveLength(1)
})

it('announces the committed revoke even when its detailed receipt fails to load', () => {
  const store = new ContextStore(':memory:')
  try {
    const { subscriptionId } = store.grant({ ...ref, source, target, userId: 'local' }, 'mote')
    const seen: UserContextChange[] = []
    const ended = vi.fn()
    store.changes.watch(event => seen.push(event), ended, new AbortController().signal)
    vi.spyOn(store, 'get').mockImplementationOnce(() => { throw new Error('Read interrupted') })
    expect(() => store.revoke(subscriptionId)).toThrow('Read interrupted')
    expect(store.get(subscriptionId).subscription.active).toBe(false)
    expect(seen).toEqual([change])
    expect(store.revoke(subscriptionId).active).toBe(false)
    expect(seen).toEqual([change])
    expect(ended).not.toHaveBeenCalled()
  } finally { store.close() }
})
