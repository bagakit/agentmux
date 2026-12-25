import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { arrangement, workspaceFixture } from '../../../apps/host/test/automation-workspace-fixture.js'
import { AgentMuxControlServer, AgentMuxRpcService, connectAgentMuxRpc } from '../../core/src/index.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../core/test/helpers/object-cli-rpc.js'
import type { AutomationMethod, AutomationParamsMap, AutomationResultMap } from '../src/index.js'

it('carries a compiled CLI selection through Unix to the original Host rule and durable receipt', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'au-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const { automation, progress, probes, stop } = await workspaceFixture(root, [arrangement('selected'), arrangement('untouched')])
  onTestFinished(stop)
  const server = new AgentMuxControlServer({ coreClients: () => [], socketPath: join(root, 'c.sock'), automation, schedules: progress })
  await server.start()
  onTestFinished(() => server.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  onTestFinished(() => client.dispose())
  const env = objectCliEnvironment(root, { HOME: root })
  async function cli<M extends AutomationMethod>(method: M, input: AutomationParamsMap[M], code = 0): Promise<AutomationResultMap[M]> {
    const args = ['--endpoint', 'unix:' + server.path, ...method.split('.'), '--input', '-']
    const result = await runCompiledObjectCli(args, env, JSON.stringify(input))
    expect(result.code, result.stderr + result.stdout).toBe(code)
    const reply = JSON.parse(result.stdout)
    expect(reply).toMatchObject({ ok: true, operation: method })
    return reply.result
  }

  const query = { scope: { kind: 'agent', id: 'agent-selected' }, view: 'all' } as const
  const page = await cli('automation.list', query)
  expect(page).toEqual(await client.call('automation.list', query))
  expect(page.rows).toHaveLength(1)
  expect(JSON.stringify(page)).not.toContain('private body')
  expect(page.rows[0]).not.toHaveProperty('occurrences')
  const calendar = { ...query, window: { from: 60_100, to: 240_100 } }
  const projected = await cli('automation.list', calendar)
  expect(projected).toEqual(await client.call('automation.list', calendar))
  expect(projected.rows).toEqual([{ ...page.rows[0], forecastBlocked: false, occurrences: [
    { scheduleId: 'selected', revision: 1, at: 60_100, kind: 'next-due' },
    { scheduleId: 'selected', revision: 1, at: 120_100, kind: 'projected', repeat: { everyMs: 60_000, count: 2 } },
  ] }])
  const { ref, basis } = page.rows[0]!
  const batchId = 'pause-one', itemId = 'item-1', operationId = 'operation-1'
  const selection = { batchId, action: 'pause' as const, items: [{ itemId, ref, basis }] }
  const plan = await cli('automation.batch.preview', selection)
  const stale = await client.call('automation.batch.preview', { ...selection, batchId: 'stale-preview' })
  expect(plan.items).toEqual([{ itemId, eligibility: 'ready', effect: 'pause-future' }])
  const apply = { batchId, planId: plan.planId, items: [{ itemId, operationId }] }
  const service = new AgentMuxRpcService({ coreClients: () => [], automation })
  onTestFinished(() => service.dispose())
  const actor = 'local-user:' + (process.getuid?.() ?? 'current')
  await expect(service.call('automation.batch.apply', apply, {
    transport: 'unix', principal: { kind: 'device', id: actor },
  })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(service.call('automation.batch.apply', apply, {
    transport: 'unix', principal: { kind: 'user', id: actor }, assertCurrent() { throw new Error('authority revoked') },
  })).rejects.toThrow('authority revoked')
  expect(await cli('automation.batch.inspect', { batchId }, 1)).toBeNull()
  const inspect = async (scheduleId: string) => (await client.call('schedule.inspect', { scheduleId })).schedule
  expect(await inspect('selected')).toMatchObject({ revision: 1, status: 'active' })
  const original = await inspect('selected')
  const title = '检查发布风险'
  const rename = { ref, basis, expectedTitle: page.rows[0]!.title, title, operationId: 'rename-one' }
  expect(page.rows[0]!.actions).toContain('naming')
  const target = { ref, basis, expectedTitle: rename.expectedTitle }
  const suggestions = await cli('automation.naming.preview', { items: [target] })
  expect(suggestions.items).toMatchObject([{ ...target, status: 'ready', reason: 'needs-purpose' }])
  expect(JSON.stringify(suggestions)).not.toContain('private body')
  const write = { items: [{ ...target, title, operationId: 'name-1' }] }
  const named = await cli('automation.naming.apply', write)
  expect(named.items).toMatchObject([{ ...target, operationId: 'name-1', status: 'confirmed' }])
  expect(await cli('automation.naming.apply', write)).toEqual(named)
  const saved = { ...target, expectedTitle: title }
  const undoable = await cli('automation.naming.preview', { items: [saved] })
  expect(undoable.items).toEqual([{ ...saved, status: 'undoable', appliedOperationId: 'name-1', defaultTitle: target.expectedTitle }])
  const undo = { items: [{ ...saved, appliedOperationId: 'name-1', defaultTitle: target.expectedTitle, operationId: 'undo-1' }] }
  const result = await cli('automation.naming.undo', undo)
  expect(result.items).toMatchObject([{ ...saved, operationId: 'undo-1', status: 'confirmed' }])
  expect((await cli('automation.list', query)).rows).toEqual(page.rows)
  expect(await inspect('selected')).toEqual(original)
  expect(page.rows[0]!.actions).toContain('rename')
  expect(await cli('automation.rename', rename)).toEqual({ ref, basis, title, operationId: 'rename-one' })
  expect((await cli('automation.list', { ...calendar, query: title })).rows).toEqual([{ ...projected.rows[0], title }])
  expect(await inspect('selected')).toEqual(original)
  // Retrying a confirmed undo must not clear an intervening manual save of the exact same text.
  expect(await cli('automation.naming.undo', undo)).toEqual(result)
  expect((await cli('automation.naming.apply', { items: [{ ...write.items[0]!, operationId: 'stale-name' }] }, 1))
    .items[0]?.status).not.toBe('confirmed')
  expect((await cli('automation.list', query)).rows[0]?.title).toBe(title)
  // A public label change leaves a previously reviewed pause on the same revision.
  const receipt = await cli('automation.batch.apply', apply)
  expect(receipt).toEqual({ hostId: 'local', batchId, items: [{ itemId, operationId, status: 'confirmed' }] })
  expect(await cli('automation.batch.inspect', { batchId })).toEqual(receipt)
  const conflict = await cli('automation.batch.apply', {
    batchId: stale.batchId, planId: stale.planId, items: [{ itemId, operationId: 'stale-operation' }],
  }, 1)
  expect(conflict.items).toMatchObject([{ itemId, status: 'conflict', operationId: 'stale-operation' }])
  expect(await cli('automation.batch.inspect', { batchId: stale.batchId }, 1)).toEqual(conflict)
  expect(await inspect('selected')).toMatchObject({ revision: 2, status: 'paused', lastMutation: { operationId, phase: 'settled' } })
  const paused = (await cli('automation.list', calendar)).rows[0]!
  expect(paused.forecastBlocked).toBe(true)
  expect(paused.occurrences).toEqual([{ scheduleId: 'selected', revision: 2, at: 60_100, kind: 'next-due' }])
  expect(await inspect('untouched')).toMatchObject({ revision: 1, status: 'active' })
  expect(probes).toEqual([])
}, 45_000)
