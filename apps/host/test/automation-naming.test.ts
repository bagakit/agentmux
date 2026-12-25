import { fixturePath, fixtureEpoch, fixtureDay, fixtureClock } from '../../../test/fixture-values.mjs'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { automationRuleKey, type AutomationParamsMap, type Row } from '@agentmux/automation'
import { AgentMuxControlServer, AgentMuxError, connectAgentMuxRpc, type AgentMuxRpcCallContext, type ContinuousProgressLoop } from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { createAutomationAgentOwner } from '../src/automation-owner.js'
import { createAutomationPort } from '../src/automation-workspace.js'
import { arrangement, workspaceFixture } from './automation-workspace-fixture.js'

const user: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } }
const all = { scope: { kind: 'authorized' }, view: 'all' } as const
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of cleanup.splice(0).reverse()) await dispose() })

function select({ ref, basis, title }: Row) { return { ref, basis, expectedTitle: title } }
function apply(row: Row, title: string, operationId = 'save') { return { ...select(row), title, operationId } }
function undo(row: Row, defaultTitle: string, appliedOperationId = 'save', operationId = 'undo') {
  return { ...select(row), appliedOperationId, defaultTitle, operationId }
}

async function open(records: ContinuousProgressLoop[], folder?: string) {
  const root = folder ?? await mkdtemp(join(tmpdir(), 'amux-names-'))
  if (!folder) cleanup.push(() => rm(root, { recursive: true, force: true }))
  const f = await workspaceFixture(root, records)
  cleanup.push(f.stop)
  const labels = new Map<string, string>()
  let revision = 0
  const label = (session: string, name: string) => { labels.set(session, name); revision++ }
  const current = vi.fn((version: number) => version === revision)
  const readNames = vi.fn(async () => {
    const version = revision
    const snapshot = new Map(labels)
    return Object.assign((id: string) => snapshot.get(id), { isCurrent: () => current(version) })
  })
  const port = createAutomationPort({ ...f, now: () => 100, readLocalAgentDisplayNames: readNames })
  return { ...f, root, label, readNames, current, port,
    list: async () => (await port.call('automation.list', all, user)).rows,
    preview: async (rows: Row[], context = user) =>
      (await port.call('automation.naming.preview', { items: rows.map(select) }, context)).items,
    change: async (items: AutomationParamsMap['automation.naming.apply']['items'], context = user) =>
      (await port.call('automation.naming.apply', { items }, context)).items.map(row => row.status),
    undo: async (items: AutomationParamsMap['automation.naming.undo']['items'], context = user) =>
      (await port.call('automation.naming.undo', { items }, context)).items.map(row => row.status) }
}

it('previews and changes only public names through real Unix RPC without running or editing schedules', async () => {
  const historical = arrangement('calendar', { createdByAgent: { hostId: 'local', agentSessionId: 'creator' },
    calendar: { kind: 'daily', time: fixtureClock(10, 45), timezone: 'Asia/Shanghai',
      policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } } })
  delete historical.everyMs
  const f = await open([historical, arrangement('heartbeat', { managedSource: { sourceId: 'managed', revision: 'v1' } }),
    arrangement('unknown', { status: 'stopped' }), arrangement('protected', { displayTitle: 'Every 1 min' })])
  f.label('creator', '原创建者')
  f.label('original-calendar', '发布助手')
  f.label('original-heartbeat', '团队协作')
  const original = await f.store.load()
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'names.sock'), coreClients: () => [], automation: f.port })
  await server.start()
  cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(async () => rpc.dispose())
  const list = async () => (await rpc.call('automation.list', all)).rows
  const rows = await list()
  expect(rows.every(row => row.actions.includes('naming'))).toBe(true)
  expect(rows.map(r => r.title)).toEqual([`发布助手 · 每天 ${fixtureClock(10, 45)}`, '团队协作的心跳任务-01', 'Every 1 min', 'Every 1 min'])
  const preview = await rpc.call('automation.naming.preview', { items: rows.map(select) })
  expect(preview.items).toMatchObject([
    { status: 'ready', reason: 'target-time', suggestedTitle: `发布助手 · 每天 ${fixtureClock(10, 45)} Asia/Shanghai` },
    { status: 'ready', reason: 'target-kind', suggestedTitle: '团队协作 · 心跳任务 · 间隔 1 min' },
    { status: 'ready', reason: 'needs-purpose' }, { status: 'protected' }])
  expect(preview.items[2]).not.toHaveProperty('suggestedTitle')
  expect(JSON.stringify(preview)).not.toMatch(/Reminder|private body|原创建者|workspace/u)
  expect(await f.store.readReceipt(db => db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'automation_title%'").all())).toEqual([])
  const items = [apply(rows[2]!, '人工补充用途', 'unknown-receiver'), apply(rows[3]!, '不能覆盖', 'created'),
    apply(rows[0]!, '检查发布清单'), apply(rows[1]!, rows[1]!.title, 'unchanged')]
  const saved = await rpc.call('automation.naming.apply', { items })
  expect(saved.items.map(r => r.status)).toEqual(['confirmed', 'denied', 'confirmed', 'unchanged'])
  const current = await list()
  expect(current.map(r => r.title)).toEqual(['检查发布清单', rows[1]!.title, '人工补充用途', rows[3]!.title])
  f.label('original-calendar', '值班助手')
  const previewUndo = await rpc.call('automation.naming.preview', { items: current.map(select) })
  const restored = `值班助手 · 每天 ${fixtureClock(10, 45)}`
  expect(previewUndo.items).toMatchObject([{ status: 'undoable', appliedOperationId: 'save', defaultTitle: restored },
    { status: 'ready' }, { status: 'undoable', defaultTitle: 'Every 1 min' }, { status: 'protected' }])
  const back = { items: [undo(current[0]!, restored), undo(current[2]!, 'Every 1 min', 'unknown-receiver', 'undo-other')] }
  const undone = await rpc.call('automation.naming.undo', back)
  expect(undone.items.map(r => r.status)).toEqual(['confirmed', 'confirmed'])
  f.label('original-calendar', '新值班助手')
  f.label('original-heartbeat', '下一组')
  expect(await rpc.call('automation.naming.apply', { items })).toEqual(saved)
  expect(await rpc.call('automation.naming.undo', back)).toEqual(undone)
  expect((await list()).map(r => r.title)).toEqual([`新值班助手 · 每天 ${fixtureClock(10, 45)}`, '下一组的心跳任务-01', 'Every 1 min', 'Every 1 min'])
  expect(await f.store.load()).toEqual(original)
  expect(f.probes).toEqual([])
})

it('distinguishes equal delays by the saved instant and never substitutes a path, raw ID or sender', async () => {
  const records = ['first', 'second', 'path', 'raw', 'missing'].map((id, index) => {
    const row = arrangement(id, { afterMs: 60000, nextCheckAt: fixtureEpoch(20815, (12 + index) * 3600 + 15 * 60 + 42),
      createdByAgent: { hostId: 'local', agentSessionId: 'author' } })
    delete row.everyMs
    return row
  })
  const f = await open(records)
  f.label('original-first', '版本跟进')
  f.label('original-second', '版本跟进')
  f.label('original-path', fixturePath('private/path'))
  f.label('original-raw', 'agent-raw')
  f.label('author', '创建者')
  const rows = await f.list()
  const preview = await f.preview(rows)
  expect(preview).toMatchObject([
    { reason: 'target-time', suggestedTitle: `版本跟进 · 一次性任务 · ${fixtureDay(20815)} ${fixtureClock(12, 15, 42)} UTC` },
    { reason: 'target-time', suggestedTitle: `版本跟进 · 一次性任务 · ${fixtureDay(20815)} ${fixtureClock(13, 15, 42)} UTC` },
    ...Array(3).fill({ reason: 'needs-purpose' })])
  for (const item of preview.slice(2)) expect(item).not.toHaveProperty('suggestedTitle')
})

it('protects the exact same text manually saved before application or after a batch', async () => {
  const f = await open([arrangement('first'), arrangement('second')])
  const original = await f.list()
  expect((await f.preview(original)).map(r => r.status)).toEqual(['ready', 'ready'])
  const manual = async (row: Row, title: string, op: string) =>
    f.port.call('automation.rename', apply(row, title, op), user)
  await manual(original[0]!, '临时', 'manual-1')
  await manual((await f.list())[0]!, original[0]!.title, 'manual-2')
  expect(await f.change([apply(original[0]!, '拒绝', 'reject'), apply(original[1]!, '公开主题')])).toEqual(['denied', 'confirmed'])
  const updated = await f.list()
  expect((await f.preview(updated)).map(r => r.status)).toEqual(['protected', 'undoable'])
  await manual(updated[1]!, '公开主题', 'manual-3')
  expect(await f.undo([undo(updated[1]!, original[1]!.title)])).toEqual(['conflict'])
  expect((await f.preview(updated)).map(r => r.status)).toEqual(['protected', 'protected'])
  expect(await f.list()).toEqual(updated)
})

it('recognizes old manual titles and subscriptions without guessing their source from the text', async () => {
  const subscription = { requestDigest: '0'.repeat(64), definition: {
    title: 'Every 1 min', description: 'private subscription', defaultTiming: { everyMs: 60000 }, source: 'official' as const,
    reference: { pluginId: 'p', version: '1', scheduleId: 'one', digest: '1'.repeat(64) } } }
  const f = await open([arrangement('old'), arrangement('sub', { subscription }), arrangement('free')])
  await f.store.writeBatch(db => {
    db.exec('CREATE TABLE automation_titles (ref TEXT PRIMARY KEY, title TEXT NOT NULL)')
    db.prepare('INSERT INTO automation_titles VALUES (?, ?)').run(
      automationRuleKey({ hostId: 'local', kind: 'schedule', scheduleId: 'old' }), 'Every 1 min')
  })
  const rows = await f.list()
  expect(rows.map(row => row.title)).toEqual(Array(3).fill('Every 1 min'))
  expect((await f.preview(rows)).map(r => r.status)).toEqual(['protected', 'protected', 'ready'])
  expect(await f.change(rows.map((row, i) => apply(row, '新主题', 'op-' + i)))).toEqual(['denied', 'denied', 'confirmed'])
  expect((await f.list()).map(r => r.title)).toEqual(['Every 1 min', 'Every 1 min', '新主题'])
})

it('rechecks authority and defaults at the writer, preserving independent results during a partial name outage', async () => {
  const f = await open([arrangement('local'), arrangement('other', { hostId: 'other' })])
  f.label('original-local', '发布助手')
  f.label('original-other', '同名但不同主机')
  const initial = await f.list()
  const pending = apply(initial[0]!, '核对发布')
  const peer = apply(initial[1]!, '已知用途', 'peer')
  expect((await f.preview(initial))[1]).toMatchObject({ status: 'ready', reason: 'needs-purpose' })
  f.readNames.mockClear()
  const revoked = { ...user, assertCurrent: async () => {
    if (f.readNames.mock.calls.length) throw new AgentMuxError('Access revoked', 'CONTROL_PERMISSION_DENIED')
  } }
  expect(await f.change([pending], revoked)).toEqual(['denied'])
  f.readNames.mockClear()
  const controller = new AbortController()
  const cancel = { ...user, signal: controller.signal, assertCurrent: async () => {
    if (f.readNames.mock.calls.length) controller.abort()
  } }
  expect(await f.change([pending], cancel)).toEqual(['unknown'])
  expect(await f.list()).toEqual(initial)
  await expect(f.preview(initial, { ...user, caller: { agentSessionId: 'local', capability: 'untrusted' } }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.change([pending], { ...user, principal: { kind: 'device', id: 'other' } }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.change([{ ...pending, ref: { ...pending.ref, hostId: 'other' } }]))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  f.readNames.mockRejectedValueOnce(new Error('Offline'))
  expect((await f.preview(initial)).map(r => r.status)).toEqual(['unavailable', 'ready'])
  f.readNames.mockRejectedValueOnce(new Error('Offline'))
  expect(await f.change([pending, peer])).toEqual(['unknown', 'confirmed'])
  f.readNames.mockClear()
  const rename = { ...user, assertCurrent: async () => {
    if (f.readNames.mock.calls.length === 1) f.label('original-local', '新助手')
  } }
  expect(await f.change([pending], rename)).toEqual(['conflict'])
  const fresh = (await f.list())[0]!
  expect(fresh.title).toBe('新助手的LOOP任务-01')
  expect(await f.change([apply(fresh, '已核对')])).toEqual(['confirmed'])
  const named = (await f.list())[0]!
  const request = undo(named, fresh.title)
  f.label('original-local', '再换名')
  expect(await f.undo([request])).toEqual(['conflict'])
  expect(await f.undo([{ ...request, defaultTitle: '再换名的LOOP任务-01', appliedOperationId: 'peer' }])).toEqual(['conflict'])
  expect((await f.list()).map(r => r.title)).toEqual(['已核对', '已知用途'])
})

it('replays only the original actor and exact intent across lost commits, restart and later edits', async () => {
  const f = await open([arrangement('first'), arrangement('second')])
  const rows = await f.list()
  const save = apply(rows[0]!, '新标题')
  const same = apply(rows[1]!, rows[1]!.title, 'same')
  const commit = f.store.writeBatch.bind(f.store)
  vi.spyOn(f.store, 'writeBatch').mockImplementationOnce(async (...args) => {
    await commit(...args)
    throw new Error('Reply lost after commit')
  })
  expect(await f.change([save, same])).toEqual(['unknown', 'unknown'])
  expect((await f.list())[0]!.title).toBe(save.title)
  await f.stop()
  cleanup.pop()
  const g = await open([], f.root)
  const named = await g.list()
  const other: AgentMuxRpcCallContext = { ...user, principal: { kind: 'user', id: 'other' } }
  expect(await g.change([save], other)).toEqual(['denied'])
  expect(await g.change([{ ...save, title: '不同请求' }])).toEqual(['conflict'])
  expect((await g.preview(named, other))[0]?.status).toBe('protected')
  const back = undo(named[0]!, rows[0]!.title)
  expect(await g.undo([back], other)).toEqual(['conflict'])
  expect(await g.change([save, same])).toEqual(['confirmed', 'unchanged'])
  expect(await g.undo([back])).toEqual(['confirmed'])
  expect(await g.change([apply(rows[0]!, '新标题', 'new')])).toEqual(['confirmed'])
  expect(await g.undo([{ ...back, operationId: 'stale' }])).toEqual(['conflict'])
  expect(await g.undo([back])).toEqual(['confirmed'])
  expect((await g.preview(await g.list()))[0]).toMatchObject({ status: 'undoable', appliedOperationId: 'new' })
  const metadata = await g.store.readReceipt(db => db.prepare('SELECT * FROM automation_renames').all())
  expect(metadata).toHaveLength(4)
  expect(JSON.stringify(metadata)).not.toMatch(/新标题|Every|private body/u)
})

it('retains a progress title through succession and handoff without granting a stale undo', async () => {
  const owner = await rpcOwnerFixture(['worker', 'successor', 'other'])
  cleanup.push(owner.close)
  const { agentId } = await owner.client.retainAgentIdentity('worker')
  const other = await owner.client.retainAgentIdentity('other')
  const record = arrangement('loop', { agentSessionId: 'worker', targetAgentId: agentId, workspacePath: owner.root, providerId: 'codex' })
  delete record.everyMs
  delete record.futureIntentId
  const f = await open([record], owner.root)
  f.progress.setAutomationAgentOwner(createAutomationAgentOwner(() => owner.client))
  const first = (await f.list())[0]!
  expect(await f.change([apply(first, '交接清单')])).toEqual(['confirmed'])
  const previous = (await f.list())[0]!
  const successor = (await owner.store.readMetadata('successor'))!
  const creationOperationId = 'new-session'
  await owner.store.compareAndSwap(successor, { ...successor, creation: { createOperationId: creationOperationId, initialPrompt: 'not-requested' } })
  await owner.client.adoptAgentIdentitySession({ agentId, previousSessionId: 'worker', successorSessionId: 'successor', creationOperationId })
  await f.progress.takeoverAutomation({ sourceSessionId: 'successor', recipientSessionId: 'other', operationId: 'move' },
    { assertCurrent: async () => {} })
  const next = (await f.list())[0]!
  expect(next).toMatchObject({ title: '交接清单', ref: { kind: 'progress', agentId: other.agentId } })
  expect((await f.preview([previous]))[0]?.status).toBe('conflict')
  expect((await f.preview([next]))[0]?.status).toBe('protected')
  expect(await f.undo([undo(previous, first.title)])).toEqual(['conflict'])
  expect(await f.undo([undo(next, first.title)])).toEqual(['conflict'])
  expect(owner.inner.kernel.input).not.toHaveBeenCalled()
  expect(f.probes).toEqual([])
})

it('bounds 100 selected names to one snapshot and one original transaction without a catalog scan', async () => {
  const f = await open(Array.from({ length: 220 }, (_, n) => arrangement('loop-' + n)))
  const rows = (await f.list()).slice(0, 100)
  expect(rows).toHaveLength(100)
  f.readNames.mockClear()
  f.current.mockClear()
  const writer = vi.spyOn(f.store, 'writeBatch')
  const durable = vi.spyOn(f.store, 'readArrangement')
  const scan = vi.spyOn(f.progress.timingSource()!, 'scheduleCandidates')
  expect((await f.preview(rows)).every(item => item.status === 'ready')).toBe(true)
  expect(writer).not.toHaveBeenCalled()
  expect(durable).not.toHaveBeenCalled()
  expect(f.readNames).toHaveBeenCalledTimes(1)
  const result = await f.change(rows.map((row, i) => apply(row, '同名', 'name-' + i)))
  expect(result).toEqual(Array(100).fill('confirmed'))
  expect(writer).toHaveBeenCalledTimes(1)
  expect(f.readNames).toHaveBeenCalledTimes(2)
  expect(f.current.mock.calls.length).toBeLessThanOrEqual(4)
  expect(durable).toHaveBeenCalledTimes(100)
  expect(scan).not.toHaveBeenCalled()
  expect(f.probes).toEqual([])
})
