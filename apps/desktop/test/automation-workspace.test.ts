import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxControlServer, connectAgentMuxRpc } from '@agentmux/core'
import type { BatchApply, BatchPreview, Row } from '@agentmux/automation'
import { expect, it, vi } from 'vitest'
import { arrangement, workspaceFixture } from '../../host/test/automation-workspace-fixture'
import { callAutomationWorkspace } from '../src/main/automation-workspace-ipc'
import { createAutomationBatches, parseBatchJournal } from '../src/renderer/src/lib/automation-batches'
import type { AgentMuxDesktopApi } from '../src/shared/contracts'

type Call = AgentMuxDesktopApi['automation']['workspace']
it('retains the exact original batch through Desktop, Unix, Core, Host and a lost response', async ({ onTestFinished }) => {
  const directory = await mkdtemp(join(tmpdir(), 'aw-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const fixture = await workspaceFixture(directory, [arrangement('chosen'), arrangement('another')])
  onTestFinished(fixture.stop)
  const server = new AgentMuxControlServer({ coreClients: () => [], socketPath: join(directory, 's'),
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
  const rows = (await call('local', 'automation.list', { scope: { kind: 'authorized' }, view: 'all' })).rows
  const row = rows.find(r => r.ref.kind === 'schedule' && r.ref.scheduleId === 'chosen')!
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
  }, () => {})
  const row: Row = { ref: { hostId: 'local', kind: 'schedule', scheduleId: 'same' }, target: { kind: 'agent', id: 'a', label: 'Agent' },
    title: 'private', ruleLabel: 'daily', state: 'active', origin: 'manual', basis: 'one', actions: ['pause'] }
  const selected = [row, { ...row, ref: { ...row.ref, hostId: 'remote' } }]
  const plan = await controller.preview('pause', selected)
  expect(plan.items.map(i => i.ready)).toEqual([true, true])
  await expect(controller.apply(plan)).rejects.toMatchObject({ undispatched: true })
  expect(call.mock.calls.map(([host, name]) => [host, name])).toEqual([['local', 'automation.batch.preview'], ['remote', 'automation.batch.preview']])
})

it('keeps excluded rows in the original count without submitting, inspecting or saving diagnostic text for them', async () => {
  const row = (hostId: string, scheduleId: string): Row => ({
    ref: { hostId, kind: 'schedule', scheduleId }, target: { kind: 'agent', id: 'agent', label: 'private label' },
    title: 'private title', ruleLabel: 'private trigger', origin: 'manual', state: 'active', basis: 'one', actions: ['pause']
  })
  const selection = [row('local', 'stale'), row('local', 'same'), row('blocked', 'same'), row('offline', 'same')]
  const denied = Object.assign(new Error('private diagnostic'), { code: 'CONTROL_PERMISSION_DENIED' })
  let raw: string | null = null
  const save = vi.fn(async (entries: unknown) => { raw = JSON.stringify(entries) })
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
  const open = () => createAutomationBatches(call as unknown as Call, journal, () => {})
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
  expect(save).toHaveBeenCalledOnce()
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

it('reads earlier submitted-only journals using their original operation without reconstructing a preview', async () => {
  const batchId = 'old-batch', operation = { itemId: 'old-item', operationId: 'old-operation' }
  const raw = JSON.stringify([{ id: batchId, action: 'pause', groups: [{
    hostId: 'peer', request: { batchId, planId: 'old-plan', items: [operation] },
    selected: [{ ...operation, ref: { kind: 'schedule', hostId: 'peer', scheduleId: 'original' }, basis: 'old',
      target: { kind: 'agent', id: 'agent-1' } }]
  }] }])
  const inspect = vi.fn(async () => ({ batchId, hostId: 'local', items: [{ ...operation, status: 'confirmed' }] }))
  const save = vi.fn()
  const batches = createAutomationBatches(inspect as unknown as Call, { load: async () => parseBatchJournal(raw), save }, () => {})
  expect((await batches.restore([]))[0]?.items[0]?.status).toBe('unknown')
  expect((await batches.controller.inspect(batchId)).items[0]?.status).toBe('confirmed')
  expect(inspect.mock.calls).toEqual([['peer', 'automation.batch.inspect', { batchId }]])
  expect(save).not.toHaveBeenCalled()
})
