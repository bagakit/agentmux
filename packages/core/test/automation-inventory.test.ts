import { expect, it, vi } from 'vitest'
import { AutomationPlans, selectAutomationPage } from '@agentmux/automation/runtime'
import {
  automationRuleKey, type BatchApply, type BatchPreview, type BatchReceipt, type Query, type Row,
} from '@agentmux/automation'
import { AUTOMATION_METHODS, parseAutomationParams } from '../src/automation.js'
import { AgentMuxRpcService, type AgentMuxRpcCallContext } from '../src/public-rpc-service.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { AGENTMUX_CLI_COMMANDS } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp, agentMuxCliGroupHelp } from '../src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'

const query: Query = { scope: { kind: 'authorized' }, view: 'all' }
const rule: Row = {
  ref: { kind: 'schedule', hostId: 'local', scheduleId: 'r1' },
  target: { kind: 'agent', id: 'a1', label: 'Local writer' },
  title: 'Check reported results', ruleLabel: 'Daily', origin: 'manual', basis: 'rev1',
  state: 'active', actions: ['pause'], nextEligibleAt: 120_000,
}
const rename = { ref: rule.ref, basis: rule.basis, expectedTitle: rule.title, title: '检查发布风险', operationId: 'rename-1' }
const item = { itemId: 'i1', ref: rule.ref, basis: rule.basis }
const preview: BatchPreview = { batchId: 'b1', action: 'pause', items: [item] }
const apply: BatchApply = { batchId: 'b1', planId: 'p1', items: [{ itemId: 'i1', operationId: 'op1' }] }
const receipt: BatchReceipt = { hostId: 'local', batchId: 'b1', items: [{ itemId: 'i1', operationId: 'op1', status: 'confirmed' }] }
const coverage = [{ source: 'time', state: 'complete' as const }]
const user = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const

it('exposes each management method once with local-user authority and inspection guidance', () => {
  const methods = Object.keys(AUTOMATION_METHODS)
  expect(methods).toEqual(['automation.list', 'automation.rename', 'automation.naming.preview', 'automation.naming.apply',
    'automation.naming.undo', 'automation.batch.preview', 'automation.batch.apply', 'automation.batch.inspect'])
  for (const method of methods) {
    expect(AGENTMUX_CLI_COMMANDS.filter(c => c.method === method)).toHaveLength(1)
    const help = agentMuxCommandHelp(method, 'full')
    expect(help).toContain('Original local user only')
    expect(help).toContain('amux ' + method.replaceAll('.', ' '))
  }
  expect(agentMuxCliGroupHelp('automation')).toContain('automation list')
  expect(agentMuxCommandHelp('automation.list', 'full')).toContain('window:{from,to}')
  expect(agentMuxModuleSkill('automation')).toContain('forecastBlocked')
  expect(agentMuxCliGroupHelp('automation.batch')).toContain('automation batch inspect')
  expect(agentMuxModuleSkill('automation')).toContain('Null leaves')
  expect(agentMuxCliGroupHelp('automation.naming')).toContain('automation naming preview')
  expect(agentMuxModuleSkill('automation')).toContain('automation naming undo')
})

it('rejects untrusted callers and revoked authority before invoking a Host capability', async ({ onTestFinished }) => {
  const call = vi.fn(async () => { throw new Error('Unexpected invocation') })
  const rpc = new AgentMuxRpcService({ coreClients: () => [], automation: { call } })
  onTestFinished(() => rpc.dispose())
  const forged = [
    {}, { ...user, caller: { agentSessionId: 'a1', capability: 'agent' } },
    { ...user, transport: 'http' }, { ...user, principal: { kind: 'device', id: user.principal.id } },
    { ...user, principal: { kind: 'user', id: 'somebody-else' } }, { ...user, routeDelegation: {} },
  ] as AgentMuxRpcCallContext[]
  for (const actor of forged) {
    const code = actor.routeDelegation ? 'HOST_ROUTE_AUTHORITY_INVALID' : 'CONTROL_PERMISSION_DENIED'
    await expect(rpc.call('automation.list', query, actor)).rejects.toMatchObject({ code })
    await expect(rpc.call('automation.list', { ...query, window: { from: 0, to: 1 } }, actor)).rejects.toMatchObject({ code })
    await expect(rpc.call('automation.rename', rename, actor)).rejects.toMatchObject({ code })
    const target = { ref: rule.ref, basis: rule.basis, expectedTitle: rule.title }
    await expect(rpc.call('automation.naming.preview', { items: [target] }, actor)).rejects.toMatchObject({ code })
    await expect(rpc.call('automation.naming.apply', { items: [rename] }, actor)).rejects.toMatchObject({ code })
    await expect(rpc.call('automation.naming.undo', { items: [{ ...target, defaultTitle: 'original',
      appliedOperationId: 'applied', operationId: 'undo' }] }, actor)).rejects.toMatchObject({ code })
    await expect(rpc.call('automation.batch.apply', apply, actor)).rejects.toMatchObject({ code })
  }
  await expect(rpc.call('automation.rename', rename, { ...user, assertCurrent() { throw new Error('revoked') } })).rejects.toThrow('revoked')
  await expect(rpc.call('automation.batch.apply', apply, { ...user, assertCurrent() { throw new Error('revoked') } })).rejects.toThrow('revoked')
  await expect(rpc.call('automation.list', { ...query, user: 'local' } as Query, user)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(call).not.toHaveBeenCalled()
})

it('binds public rename receipts to one original rule, title, revision and intent', () => {
  const parse = (input: unknown) => parseAutomationParams('automation.rename', input)
  expect(parse({ ...rename, title: '  检查发布风险  ' })).toEqual(rename)
  for (const title of ['', ' ', 'two\nlines', '\u0000', '\uD800', '🪐'.repeat(81)])
    expect(() => parse({ ...rename, title })).toThrow()
  for (const edits of [{ prompt: 'private' }, { expectedTitle: undefined }, { basis: '' }, { operationId: '' }])
    expect(() => parse({ ...rename, ...edits })).toThrow()
  const { expectedTitle, ...receipt } = rename
  expect(parseRpcNativeResult('automation.rename', receipt, rename)).toEqual(receipt)
  for (const edits of [{ ref: { ...rule.ref, scheduleId: 'other' } }, { basis: 'rev2' },
    { operationId: 'other' }, { expectedTitle }, { title: 'other' }, { prompt: 'private' }])
    expect(() => parseRpcNativeResult('automation.rename', { ...receipt, ...edits }, rename)).toThrow()
})

it('validates a complete original selection and opaque identities without normalizing authority', () => {
  const bad = [
    { ...preview, action: 'resume' }, { ...preview, items: [] },
    { ...preview, items: [item, { ...item, itemId: 'i2', ref: { scheduleId: 'r1', kind: 'schedule', hostId: 'local' } }] },
    { ...preview, items: [item, { ...item, ref: { ...rule.ref, scheduleId: 'other' } }] },
    { ...preview, items: [item, { ...item, itemId: 'i2', ref: { ...rule.ref, hostId: 'other' } }] },
    { ...preview, items: [{ ...item, basis: '' }] }, { ...preview, items: [{ ...item, ref: { ...rule.ref, agentId: 'forged' } }] },
  ]
  for (const data of bad) expect(() => parseAutomationParams('automation.batch.preview', data)).toThrow()
  expect(() => parseAutomationParams('automation.batch.apply', { ...apply, items: [...apply.items, { itemId: 'i2', operationId: 'op1' }] })).toThrow()
  expect(() => parseAutomationParams('automation.batch.inspect', { batchId: 'b1', planId: 'p1' })).toThrow()
  expect(() => parseAutomationParams('automation.list', { ...query, scope: { kind: 'authorized', id: 'a1' } })).toThrow()
  expect(automationRuleKey({ kind: 'progress', hostId: 'local', agentId: 'a:b', loopId: 'c' }))
    .not.toEqual(automationRuleKey({ kind: 'progress', hostId: 'local', agentId: 'a', loopId: 'b:c' }))
})

it('refuses foreign targets, leaked content, duplicate rules and unrelated operation receipts', () => {
  const page = { asOf: 1, rows: [rule], coverage }
  const read = (rows: unknown[], input: Query = query) => parseRpcNativeResult('automation.list', { ...page, rows }, input)
  expect(() => read([rule, rule])).toThrow()
  expect(() => read([{ ...rule, prompt: 'private' }])).toThrow()
  const latestInstant = 8_640_000_000_000_000
  expect(read([{ ...rule, nextEligibleAt: latestInstant }])).toMatchObject({ rows: [{ nextEligibleAt: latestInstant }] })
  expect(() => read([{ ...rule, nextEligibleAt: latestInstant + 1 }])).toThrow()
  expect(() => read([{ ...rule, last: { kind: 'failed', at: latestInstant + 1 } }])).toThrow()
  expect(() => read([rule], { ...query, scope: { kind: 'agent', id: 'other' } })).toThrow()
  expect(() => read([rule], { ...query, view: 'attention' })).toThrow()
  const plan = { hostId: 'local', batchId: 'b1', planId: 'p1', expiresAt: 3000, items: [{ itemId: 'i1', eligibility: 'ready', effect: 'pause-future' }] }
  for (const edit of [{ hostId: 'other' }, { batchId: 'b2' }, { items: [{ ...plan.items[0], itemId: 'other' }] },
    { items: [{ ...plan.items[0], effect: 'resume-schedule' }] }])
    expect(() => parseRpcNativeResult('automation.batch.preview', { ...plan, ...edit }, preview)).toThrow()
  for (const edit of [{ itemId: 'i2' }, { operationId: 'op2' }, { status: 'delivered' }])
    expect(() => parseRpcNativeResult('automation.batch.apply', { ...receipt, items: [{ ...receipt.items[0], ...edit }] }, apply)).toThrow()
  expect(() => parseRpcNativeResult('automation.batch.inspect', receipt, { batchId: 'different' })).toThrow()
  expect(parseRpcNativeResult('automation.batch.inspect', null, { batchId: 'b1' })).toBeNull()
})

it('reads one page plus lookahead with constant work as unrelated inventory grows', () => {
  for (const count of [21, 100_000]) {
    let visits = 0
    function* rows() {
      for (let i = 0; i < count; i++) {
        visits++
        yield { row: { ...rule, ref: { ...rule.ref, kind: 'schedule' as const, scheduleId: 'item-' + i } },
          position: String(i).padStart(6, '0') }
      }
    }
    const input = { ...query, limit: 20 }
    const result = selectAutomationPage(input, rows())
    const page = parseRpcNativeResult('automation.list', { asOf: 1, rows: result.rows, coverage }, input)
    expect(page.rows).toHaveLength(20)
    expect(visits).toBe(21)
    expect(result.next).toEqual([0, '000019'])
  }
})

it('limits saved previews to the newest 32 selections and binds each to its original actor and expiry', () => {
  let now = 0, sequence = 0
  const plans = new AutomationPlans('local', () => 'p' + ++sequence, () => now)
  const queue = Array.from({ length: 33 }, () => plans.preview('local-user', preview, () => ({ eligibility: 'ready' })))
  const select = (index: number, actor = 'local-user') => plans.select(actor, { ...apply, planId: queue[index]!.planId })
  expect(select(0)).toBeUndefined()
  expect(select(1)?.items).toEqual([{ ...item, operationId: 'op1' }])
  expect(select(1, 'another-user')).toBeUndefined()
  now = queue[32]!.expiresAt
  expect(select(32)).toBeUndefined()
})

it('reports an unavailable owner without treating absent coverage as an empty inventory', async ({ onTestFinished }) => {
  const rpc = new AgentMuxRpcService({ coreClients: () => [] })
  onTestFinished(() => rpc.dispose())
  await expect(rpc.call('automation.list', query, user)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
})

it('binds inventory and receipts to the original Host independently of the execution target', () => {
  const page = { asOf: 1, rows: [{ ...rule, targetHostId: 'worker' }], coverage }
  expect(parseRpcNativeResult('automation.list', page, query)).toEqual(page)
  expect(() => parseRpcNativeResult('automation.list',
    { ...page, rows: [{ ...rule, ref: { ...rule.ref, hostId: 'worker' } }] }, query)).toThrow()
  const foreign = { ...receipt, hostId: 'worker' }
  expect(() => parseRpcNativeResult('automation.batch.apply', foreign, apply)).toThrow()
  expect(() => parseRpcNativeResult('automation.batch.inspect', foreign, { batchId: receipt.batchId })).toThrow()
  expect(parseRpcNativeResult('automation.batch.inspect', receipt, { batchId: receipt.batchId })).toEqual(receipt)
})
