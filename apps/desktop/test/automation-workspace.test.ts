import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxControlServer, connectAgentMuxRpc, type AgentMuxRpcCallContext } from '@agentmux/core'
import type { BatchApply, BatchPreview, Row } from '@agentmux/automation'
import { expect, it, onTestFinished, vi } from 'vitest'
import { arrangement, workspaceFixture } from '../../host/test/automation-workspace-fixture'
import { callAutomationWorkspace } from '../src/main/automation-workspace-ipc'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { createAutomationBatches, desktopBatchJournal, parseBatchJournal } from '../src/renderer/src/lib/automation-batches'
import { createWorkbenchUserDocument, WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import type { AgentMuxDesktopApi } from '../src/shared/contracts'

type Call = AgentMuxDesktopApi['automation']['workspace']
const route = (id: string) => ({ host: { id, kind: 'ssh' as const, hostname: id, label: id }, runtimeId: id })
const routes = { current: route, origin: (ref: Row['ref']) => ref.hostId === 'local' ? undefined : route(ref.hostId) }

it('retains the exact original batch through Desktop, Unix, Core, Host and a lost response', async ({ onTestFinished }) => {
  const directory = await mkdtemp(join(tmpdir(), 'aw-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const fixture = await workspaceFixture(directory, [arrangement('chosen'), arrangement('another')])
  onTestFinished(fixture.stop)
  // A one-letter endpoint can alias the random private listener on a
  // case-insensitive volume. A dot keeps these fixture paths distinct.
  const server = new AgentMuxControlServer({ coreClients: () => [], socketPath: join(directory, 'aw.sock'),
    automation: fixture.automation, schedules: fixture.progress })
  await server.start()
  onTestFinished(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  onTestFinished(() => client.dispose())
  const methods: string[] = []
  let held: string | null = null
  const call = (async (host, method, params) => {
    expect(host).toBe('local')
    methods.push(method)
    const result = await callAutomationWorkspace((_host, name, input) => client.call(name, input), host, method, params)
    if (method === 'automation.batch.apply') {
      expect(held).toContain((params as BatchApply).items[0]!.operationId)
      throw Error('lost response')
    }
    return result
  }) as Call
  const journal = { load: async () => parseBatchJournal(held), save: async (next: unknown) => { held = JSON.stringify(next) } }
  // Calendar metadata must survive the Desktop boundary without changing the
  // original rule identity that the existing batch controller uses below.
  const rows = (await call('local', 'automation.list', {
    scope: { kind: 'authorized' }, view: 'all', window: { from: 0, to: 240_100 },
  })).rows
  const row = rows.find(r => r.ref.kind === 'schedule' && r.ref.scheduleId === 'chosen')!
  expect(row.occurrences).toEqual([
    { scheduleId: 'chosen', revision: 1, at: 60_100, kind: 'next-due' },
    { scheduleId: 'chosen', revision: 1, at: 120_100, kind: 'projected', repeat: { everyMs: 60_000, count: 2 } },
  ])
  expect(fixture.probes).toEqual([])
  const { controller } = createAutomationBatches(call, journal, () => {})
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  onTestFinished(() => clock.mockRestore())
  const plan = await controller.preview('pause', [row])
  expect(plan.items[0]!.ready).toBe(true)
  expect((await controller.apply(plan)).items[0]!.status).toBe('unknown')
  expect(held).not.toContain(row.title)
  await expect(controller.apply(plan)).rejects.toMatchObject({ undispatched: true })
  const next = createAutomationBatches(call, journal, () => {})
  expect((await next.restore([]))[0]!.items[0]!.row.title).not.toEqual(row.title)
  expect((await next.restore(rows))[0]!.items[0]!.row.title).toEqual(row.title)
  expect((await next.controller.inspect(plan.id)).items[0]!.status).toBe('confirmed')
  const transferred = { ...row, title: 'New assignment', target: { ...row.target, id: 'successor' } }
  expect((await next.restore([transferred]))[0]!.items[0]!.row.title).not.toEqual(transferred.title)
  expect((await next.restore([]))[0]!.items[0]!.row.title).not.toEqual(row.title)
  expect(methods).toEqual(['automation.list', 'automation.batch.preview', 'automation.batch.apply', 'automation.batch.inspect'])
  expect((await client.call('schedule.inspect', { scheduleId: 'chosen' })).schedule).toMatchObject({ revision: 2, status: 'paused' })
  expect((await client.call('schedule.inspect', { scheduleId: 'another' })).schedule).toMatchObject({ revision: 1, status: 'active' })
  expect(fixture.probes).toEqual([])
})

it('rejects route injection, corrupt journal keys and failed checkpoints before mutation', async () => {
  const ipc = vi.fn()
  await expect(callAutomationWorkspace(ipc, 'local', 'schedule.create', {})).rejects.toThrow()
  await expect(callAutomationWorkspace(ipc, 'local', 'automation.list', {
    scope: { kind: 'authorized' }, view: 'all', principal: { kind: 'user' }
  })).rejects.toThrow()
  expect(ipc).not.toHaveBeenCalled()
  expect(() => parseBatchJournal('[{"id":"forged","groups":[]}]')).toThrow()
  const call = vi.fn(async (_host: string, _method: string, { batchId, items }: BatchPreview) => ({
    batchId, planId: 'original', hostId: 'local', expiresAt: Date.now() + 60000,
    items: items.map(({ itemId }) => ({ itemId, eligibility: 'ready', effect: 'pause-future' }))
  }))
  const { controller } = createAutomationBatches(call as unknown as Call, {
    load: async () => [], save: async () => { throw Error('disk full') }
  }, () => {}, routes)
  const row: Row = { ref: { hostId: 'local', kind: 'schedule', scheduleId: 'same' }, target: { kind: 'agent', id: 'a', label: 'Agent' },
    title: 'private', ruleLabel: 'daily', state: 'active', origin: 'manual', basis: 'one', actions: ['pause'] }
  const selected = [row, { ...row, ref: { ...row.ref, hostId: 'remote' } }]
  const plan = await controller.preview('pause', selected)
  expect(plan.items.map(i => i.ready)).toEqual([true, true])
  await expect(controller.apply(plan)).rejects.toMatchObject({ undispatched: true })
  expect(call.mock.calls.map(([host, name]) => [host, name])).toEqual([['local', 'automation.batch.preview'], ['remote', 'automation.batch.preview']])
})

const localRule: Row = { ref: { kind: 'schedule', hostId: 'local', scheduleId: 'daily' }, basis: 'v1',
  target: { kind: 'agent', id: 'a', label: 'Agent' }, state: 'active', actions: ['pause'], title: 'Daily', ruleLabel: 'daily', origin: 'manual' }

it.each(['ready', 'expired', 'revoked'])('lets the original Hosts decide eligibility across opposite clock offsets (%s)', async mode => {
  const user: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'viewer' } }
  const skew = 180_000
  const now = vi.spyOn(Date, 'now').mockReturnValue(skew + 100)
  onTestFinished(() => now.mockRestore())
  const hosts = new Map<string, Awaited<ReturnType<typeof workspaceFixture>>>()
  const rows: Row[] = []
  for (const [id, delta] of [['local', skew], ['behind', 0], ['ahead', 2 * skew]] as const) {
    const root = await mkdtemp(join(tmpdir(), 'owner-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const owner = await workspaceFixture(root, [arrangement('same', { nextCheckAt: 5 * skew })])
    onTestFinished(owner.stop)
    owner.advance(delta)
    hosts.set(id, owner)
    const page = await owner.automation.call('automation.list', { scope: { kind: 'authorized' }, view: 'all' }, user)
    const row = page.rows[0]!
    rows.push({ ...row, ref: { ...row.ref, hostId: id } })
  }
  let revoked = false
  const call = ((host, method, input) => hosts.get(host)!.automation.call(method, input,
    revoked && host === 'ahead' ? { ...user, principal: { kind: 'device', id: 'viewer' } } : user)) as Call
  const { controller } = createAutomationBatches(call, { load: async () => [], save: vi.fn() }, vi.fn(), routes)
  const plan = await controller.preview('pause', rows)
  expect(plan.items.every(item => item.ready)).toBe(true)
  if (mode === 'expired') hosts.get('ahead')!.advance(120_000)
  revoked = mode === 'revoked'
  const receipt = await controller.apply(plan)
  const accepted = mode === 'ready'
  expect(receipt.items.map(item => item.status)).toEqual(['confirmed', 'confirmed', accepted ? 'confirmed' : 'unknown'])
  if (!accepted) expect(receipt.items[2]?.reason).toContain(revoked ? 'permission denied' : 'Preview expired')
  for (const [id, owner] of hosts) {
    const changed = accepted || id !== 'ahead'
    expect(await owner.store.load()).toMatchObject([{ status: changed ? 'paused' : 'active', revision: changed ? 2 : 1 }])
    const saved = await owner.automation.call('automation.batch.inspect', { batchId: plan.id }, user)
    expect(!!saved).toBe(changed)
    expect(owner.probes).toEqual([])
  }
})

function ready({ batchId, items }: BatchPreview) {
  return { hostId: 'local', batchId, planId: 'plan', expiresAt: Date.now() + 60000,
    items: items.map(({ itemId }) => ({ itemId, eligibility: 'ready', effect: 'pause-future' })) }
}

it.each(['before write', 'after replace'])('retires only an unsent batch from the real writer retry after failure %s', async phase => {
  const directory = await mkdtemp(join(tmpdir(), 'aw-history-'))
  const native = new WorkbenchUserStateStore(join(directory, 'workbench-user-state.json'))
  await native.write(JSON.stringify({ state: {}, version: 1, desktopFragments: { automationBatches: '[]' } }))
  const port = { readWorkbenchState: () => native.read(), importWorkbenchState: (raw: string) => native.importIfAbsent(raw),
    writeWorkbenchState: vi.fn((raw: string) => native.write(raw)) }
  const open = () => createWorkbenchUserDocument(port, () => { throw Error('No browser storage') }, () => {})
  const document = open()
  onTestFinished(async () => {
    try { await document.persistent.flush() }
    finally { await rm(directory, { recursive: true, force: true }) }
  })
  const call = vi.fn(async (_id: string, method: string, params: BatchPreview) =>
    method === 'automation.batch.preview' ? ready(params) : null)
  const { controller } = createAutomationBatches(call as unknown as Call, desktopBatchJournal(document), () => {})
  const original = await controller.preview('pause', [localRule])
  expect((await controller.apply(original)).items[0]?.status).toBe('unknown')
  port.writeWorkbenchState.mockImplementationOnce(async raw => {
    if (phase === 'after replace') await native.write(raw)
    document.persistent.storage.setItem(WORKBENCH_USER_STATE_KEY, { state: { draft: 'Concurrent edit' }, version: 1 })
    throw Error('Write not acknowledged')
  })
  const rejected = await controller.preview('pause', [localRule])
  await expect(controller.apply(rejected)).rejects.toMatchObject({ undispatched: true })
  await document.persistent.flush()
  const cold = open()
  const reopened = createAutomationBatches(call as unknown as Call, desktopBatchJournal(cold), () => {})
  expect((await reopened.restore([])).map(item => item.id)).toEqual([original.id])
  expect(JSON.parse((await native.read())!).state.draft).toBe('Concurrent edit')
  expect(call.mock.calls.filter(([, method]) => method === 'automation.batch.apply')).toHaveLength(1)
})

it('checks a full page of original operations after reopening without persisting a replayable request', async () => {
  let raw: string | null = null
  const submitted: BatchApply[] = []
  const call = vi.fn(async (_host: string, method: string, input: BatchPreview | BatchApply) => {
    if ('action' in input) return ready(input)
    if ('planId' in input) {
      expect(raw).toContain(input.items.at(-1)!.operationId)
      submitted.push(input)
      throw Error('Lost response')
    }
    expect(method).toBe('automation.batch.inspect')
    const original = submitted[0]!
    expect(input).toEqual({ batchId: original.batchId })
    return { hostId: 'local', batchId: original.batchId, items: original.items.map(item => ({ ...item, status: 'confirmed' })) }
  })
  const open = () => createAutomationBatches(call as unknown as Call, {
    load: async () => parseBatchJournal(raw), save: async entries => { raw = JSON.stringify(entries) }
  }, vi.fn())
  const rows = Array.from({ length: 100 }, (_, index): Row => ({ ...localRule,
    ref: { hostId: 'local', kind: 'schedule', scheduleId: 'rule-' + index } }))
  const { controller } = open()
  const plan = await controller.preview('pause', rows)
  await controller.apply(plan)
  const saved = JSON.parse(String(raw))
  const group = saved[0].groups[0]
  const request = submitted[0]!
  const compactBytes = Buffer.byteLength(String(raw))
  const compact = { hostId: group.hostId, selected: group.selected }
  saved[0].groups[0] = compact
  const reduced = JSON.stringify(saved)
  const legacy = JSON.stringify([{ ...saved[0], groups: [{ ...compact, request }] }])
  for (const source of [reduced, legacy]) {
    raw = source
    const restored = open()
    const [history] = await restored.restore(rows)
    expect(history?.items.filter(item => item.status === 'unknown')).toHaveLength(rows.length)
    const receipt = await restored.controller.inspect(plan.id)
    expect(receipt.items.filter(item => item.status === 'confirmed')).toHaveLength(rows.length)
    expect(raw).not.toContain('"planId"')
  }
  expect(submitted).toHaveLength(1)
  expect(group).not.toHaveProperty('request')
  expect(compactBytes).toBeLessThanOrEqual(Buffer.byteLength(legacy) - Buffer.byteLength(JSON.stringify(request)))
  expect(() => parseBatchJournal(legacy.replace(request.items[0]!.operationId, 'different'))).toThrow()
  expect(() => parseBatchJournal(reduced.replace(request.items[0]!.operationId, request.items[1]!.operationId))).toThrow()
  expect(() => parseBatchJournal(reduced.replace(request.items[0]!.operationId, ' '))).toThrow()
})

it('bounds settled history across cold starts without evicting pending or unknown keys', async () => {
  let raw: string | null = null
  const submitted = new Map<string, BatchApply>()
  const call = async (_id: string, method: string, input: BatchPreview | BatchApply) => {
    if ('action' in input) return ready(input)
    if (method === 'automation.batch.apply') submitted.set(input.batchId, input)
    const status = submitted.size === 1 ? 'unknown' : submitted.size === 2 ? 'pending' : 'confirmed'
    return { hostId: 'local', batchId: input.batchId,
      items: submitted.get(input.batchId)!.items.map((item, i) => ({ ...item, status: i === 0 ? 'confirmed' : status })) }
  }
  const open = () => createAutomationBatches(call as Call, {
    load: async () => parseBatchJournal(raw), save: async entries => { raw = JSON.stringify(entries) }
  }, () => {})
  async function add() {
    const { controller } = open()
    await controller.apply(await controller.preview('pause', [localRule,
      { ...localRule, ref: { kind: 'schedule', hostId: 'local', scheduleId: 'other' } }
    ]))
  }
  for (let i = 0; i < 25; i++) await add()
  const ids = [...submitted.keys()]
  const saved = () => parseBatchJournal(raw).map(item => item.id)
  expect(saved()).toEqual([...ids.slice(0, 2), ...ids.slice(-20)])
  expect((await open().controller.inspect(ids[0]!)).items[1]?.status).toBe('confirmed')
  await add()
  expect(saved()).toEqual([ids[1], ...[...submitted.keys()].slice(-20)])
})

it('keeps excluded rows in the original count without submitting, inspecting or saving diagnostic text for them', async () => {
  const row = (hostId: string, scheduleId: string): Row => ({
    ref: { hostId, kind: 'schedule', scheduleId }, target: { kind: 'agent', id: 'agent', label: 'private label' },
    title: 'private title', ruleLabel: 'private trigger', origin: 'manual', state: 'active', basis: 'one', actions: ['pause']
  })
  const selection = [row('local', 'stale'), row('local', 'same'), row('blocked', 'same'), row('offline', 'same')]
  const denied = Object.assign(new Error('private diagnostic'), { code: 'CONTROL_PERMISSION_DENIED' })
  let raw: string | null = null
  const save = vi.fn(async (entries: unknown, _mode: string) => { raw = JSON.stringify(entries) })
  const journal = { load: async () => parseBatchJournal(raw), save }
  let submitted: BatchApply | undefined
  let checks = 0
  const call = vi.fn(async (host: string, method: string, input: BatchPreview | BatchApply) => {
    if (host === 'blocked') throw denied
    if (host === 'offline') throw new Error('private connection')
    if (method === 'automation.batch.preview') {
      return { hostId: 'local', batchId: input.batchId, planId: 'plan', expiresAt: Date.now() + 90000,
        items: input.items.map(({ itemId }, i) => i === 0 ? { itemId, eligibility: 'conflict', reasonCode: 'private change' }
          : { itemId, eligibility: 'ready', effect: 'pause-future' }) }
    }
    if (method === 'automation.batch.apply') submitted = input as BatchApply
    if (method === 'automation.batch.inspect') {
      checks++
      if (checks === 1) throw denied
      if (checks === 2) return null
      if (checks === 3) throw new Error('private diagnostic')
    }
    return { hostId: 'local', batchId: input.batchId, items: submitted!.items.map(item => ({ ...item, status: 'confirmed' })) }
  })
  const open = () => createAutomationBatches(call as unknown as Call, journal, () => {}, routes)
  const original = open()
  const plan = await original.controller.preview('pause', selection)
  expect(plan.items.map(i => i.reason)).toEqual(['Rule changed', undefined, 'Preview permission denied', 'Preview unavailable'])
  const summary = ['skipped', 'confirmed', 'skipped', 'skipped']
  const result = await original.controller.apply(plan)
  expect(result.items.map(i => i.status)).toEqual(summary)
  expect(submitted?.items).toHaveLength(1)
  expect((await original.restore(selection))[0]?.items).toEqual(result.items)
  expect(raw).not.toContain('private')
  const reopened = open()
  const cold = (await reopened.restore([]))[0]!
  expect(cold.items.map(i => i.status)).toEqual(['skipped', 'unknown', 'skipped', 'skipped'])
  expect(cold.items.map(i => i.reason)).toEqual(plan.items.map(i => i.reason))
  for (const issue of ['permission denied', 'No receipt found', 'Receipt check unavailable']) {
    const receipt = await reopened.controller.inspect(plan.id)
    expect(receipt.items[1]?.status).toBe('unknown')
    expect(receipt.items[1]?.reason).toContain(issue)
    expect(JSON.stringify(receipt)).not.toContain('private')
    expect((await reopened.restore([]))[0]?.items).toEqual(receipt.items)
  }
  expect((await reopened.controller.inspect(plan.id)).items.map(i => i.status)).toEqual(summary)
  expect((await reopened.restore(selection))[0]?.items).toEqual(result.items)
  expect(save.mock.calls.map(call => call[1])).toEqual(['checkpoint', 'stage'])
  expect(call.mock.calls.filter(([, name]) => name === 'automation.batch.apply').map(([host]) => host)).toEqual(['local'])
  expect(call.mock.calls.filter(([, name]) => name === 'automation.batch.inspect').map(([host]) => host))
    .toEqual(['local', 'local', 'local', 'local'])
  const stored = parseBatchJournal(raw)
  const first = stored[0]!.groups[0]!
  expect(first.selected[0]).not.toHaveProperty('operationId')
  expect(first.selected[1]!.operationId).toBe(submitted!.items[0]!.operationId)
  expect(stored[0]!.groups[1]).not.toHaveProperty('request')
  const corrupt = JSON.stringify(stored)
  expect(() => parseBatchJournal(corrupt.replace('"excluded":"conflict"', '"excluded":"private data"'))).toThrow()
  expect(() => parseBatchJournal(corrupt.replace('"excluded":"conflict"', '"excluded":"conflict","operationId":"other"'))).toThrow()
})

it.each(['local', 'peer'])('checks earlier %s keys only when the original owner is verifiable', async hostId => {
  const batchId = 'old-batch', operation = { itemId: 'old-item', operationId: 'old-operation' }
  const raw = JSON.stringify([{ id: batchId, action: 'pause', groups: [{
    hostId, request: { batchId, planId: 'old-plan', items: [operation] },
    selected: [{ ...operation, ref: { kind: 'schedule', hostId, scheduleId: 'original' }, basis: 'old',
      target: { kind: 'agent', id: 'agent-1' } }]
  }] }])
  const inspect = vi.fn(async () => ({ batchId, hostId: 'local', items: [{ ...operation, status: 'confirmed' }] }))
  const save = vi.fn()
  const batches = createAutomationBatches(inspect as unknown as Call, { load: async () => parseBatchJournal(raw), save }, () => {}, {
    current: () => ({ host: { id: 'peer', kind: 'ssh', hostname: 'new', label: 'Peer' }, runtimeId: 'replacement' }),
    origin: () => undefined
  })
  expect((await batches.restore([]))[0]?.items[0]?.status).toBe('unknown')
  const [first, second] = await Promise.all([batches.controller.inspect(batchId), batches.controller.inspect(batchId)])
  expect(second).toEqual(first)
  if (hostId === 'local') {
    expect(first.items[0]?.status).toBe('confirmed')
    expect(inspect.mock.calls).toEqual([['local', 'automation.batch.inspect', { batchId }]])
  } else {
    expect(first.items[0]).toMatchObject({ status: 'unknown', reason: expect.stringContaining('original Runtime') })
    expect(inspect).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  }
})

it('checks stored keys only on the authenticated original Runtime and never labels a replacement as that result', async () => {
  const host = { id: 'peer', kind: 'ssh' as const, hostname: 'private', label: 'Peer' }
  const original = { host, runtimeId: 'first' }
  const other = { host, runtimeId: 'replacement' }
  let active = original
  const row: Row = { ref: { kind: 'schedule', hostId: host.id, scheduleId: 'schedule' }, title: 'Original',
    basis: 'one', origin: 'manual', target: { kind: 'agent', id: 'agent', label: 'Agent' }, ruleLabel: 'daily', state: 'active', actions: ['pause'] }
  const clone = { ...row, title: 'Replacement', ref: { ...row.ref } }
  let stored = '', pending!: BatchApply
  const calls = vi.fn(async (_id: string, method: string, input: BatchPreview | BatchApply) => {
    if ('action' in input) return { hostId: 'local', batchId: input.batchId, planId: 'plan', expiresAt: Date.now() + 60000,
      items: input.items.map(({ itemId }) => ({ itemId, eligibility: 'ready', effect: 'pause-future' })) }
    if (method === 'automation.batch.apply') { pending = input; throw Error('lost') }
    return { hostId: 'local', batchId: input.batchId, items: pending.items.map(item => ({ ...item, status: 'confirmed' })) }
  })
  const open = () => createAutomationBatches(calls as unknown as Call, {
    load: async () => parseBatchJournal(stored || null), save: async next => { stored = JSON.stringify(next) }
  }, () => {}, { current: () => active, origin: ref => ref === row.ref ? original : other })
  const first = open().controller
  const plan = await first.preview('pause', [row])
  await first.apply(plan)
  active = other
  const restarted = open()
  const restored = (await restarted.restore([clone]))[0]!
  expect(restored.items[0]?.row.title).not.toBe('Replacement')
  expect((await restarted.controller.inspect(plan.id)).items[0]).toMatchObject({ status: 'unknown', reason: expect.stringContaining('Original Host changed') })
  expect(calls).toHaveBeenCalledTimes(2)
  active = original
  expect((await restarted.controller.inspect(plan.id)).items[0]?.status).toBe('confirmed')
  expect(calls).toHaveBeenLastCalledWith(host.id, 'automation.batch.inspect', { batchId: plan.id }, original)
  expect((await restarted.restore([clone]))[0]?.items[0]?.row.title).not.toBe('Replacement')
  expect((await restarted.restore([row]))[0]?.items[0]?.row.title).toBe('Original')
})

it('uses the current Main carrier for a pinned Runtime and never sends a batch to a replacement', async () => {
  const host = { id: 'peer', kind: 'ssh' as const, hostname: 'original', label: 'Peer' }
  const original = { host, runtimeId: 'first' }
  const owner = { runtimeId: 'first', ownerInstanceId: 'live-instance' }
  const current = vi.fn(() => owner)
  const input = { batchId: 'batch', planId: 'plan', items: [{ itemId: 'item', operationId: 'operation' }] }
  const dispatch = vi.fn().mockResolvedValue({ hostId: 'local', batchId: input.batchId, items: [{ ...input.items[0], status: 'confirmed' }] })
  const apply = () => callAutomationWorkspace(dispatch, host.id, 'automation.batch.apply', input, original, current)
  current.mockReturnValueOnce({ runtimeId: 'replacement', ownerInstanceId: 'same-name' })
  await expect(apply()).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(dispatch).not.toHaveBeenCalled()
  await apply()
  expect(current).toHaveBeenCalledWith(host.id, host)
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(host.id, 'automation.batch.apply', input, { transport: 'unix', runtimeFence: owner })
  const query = { scope: { kind: 'authorized' }, view: 'all' }
  dispatch.mockResolvedValueOnce({ owner }).mockResolvedValueOnce({ rows: [], coverage: [], asOf: 1 })
  const read = await callAutomationWorkspace(dispatch, host.id, 'automation.list', query, { host }, () => null)
  expect(read).toMatchObject({ ownerRuntimeId: 'first' })
  expect(dispatch).toHaveBeenLastCalledWith(host.id, 'automation.list', query, { transport: 'unix', runtimeFence: owner })
})
