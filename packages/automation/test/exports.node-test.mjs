import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { performance } from 'node:perf_hooks'
import * as api from '@agentmux/automation'
import { AutomationPlans, AutomationRuntime, selectAutomationPage } from '@agentmux/automation/runtime'

function *catalog(count) {
  for (let i = 0; i < count; i++) {
    const position = String(i).padStart(8, '0')
    yield { position, row: {
      ref: { hostId: 'local', kind: 'schedule', scheduleId: position },
      target: { kind: 'agent', id: 'writer', label: 'Writer' },
      origin: 'manual', title: 'Review ' + i, ruleLabel: 'Hourly', basis: 'v1',
      state: 'active', nextEligibleAt: count - i, actions: ['inspect', 'pause']
    } }
  }
}

test('a built ESM consumer can parse a page, confirm an exact subset and queue it', async () => {
  assert.equal('AutomationRuntime' in api, false)
  const query = api.parseAutomationParams('automation.list', { scope: { kind: 'authorized' }, view: 'upcoming', limit: 2 })
  const { rows } = selectAutomationPage(query, catalog(3))
  const page = api.parseAutomationResult('automation.list', { asOf: 1, rows, coverage: [] }, query)
  const preview = api.parseAutomationParams('automation.batch.preview', {
    batchId: 'b', action: 'pause', items: page.rows.map(({ ref, basis }) => ({ ref, basis, itemId: ref.scheduleId }))
  })
  const owner = new AutomationPlans('local', () => 'p')
  const plan = api.parseAutomationResult('automation.batch.preview',
    owner.preview('owner', preview, () => ({ eligibility: 'ready' })), preview)
  const request = api.parseAutomationParams('automation.batch.apply', {
    batchId: plan.batchId, planId: plan.planId, items: [{ itemId: '00000002', operationId: 'single' }]
  })
  const selected = owner.select('owner', request)
  assert.deepEqual(selected.items, [{ ...preview.items[0], operationId: 'single' }])
  const runtime = new AutomationRuntime()
  const target = ['agent', 'writer']
  const receipt = await runtime.dispatch(target, async () => ({
    hostId: 'local', batchId: request.batchId, items: [{ ...request.items[0], status: 'confirmed' }]
  }), new AbortController().signal)
  assert.deepEqual(api.parseAutomationResult('automation.batch.apply', receipt, request), receipt)
  await setImmediate() // the queue releases its tail independently of the caller
  assert.equal(runtime.busy(target), false)
})

test('renames on the owning connection with a public title independent of the private message', () => {
  const { ref, title: expectedTitle, basis } = catalog(1).next().value.row
  const title = '🪐'.repeat(80)
  const input = api.parseAutomationParams('automation.rename', {
    ref, basis, expectedTitle, title: ' ' + title, operationId: 'rename'
  })
  const result = { ref, basis, title, operationId: 'rename' }
  assert.equal(api.normalizeAutomationTitle(input.title), title)
  assert.deepEqual(api.parseAutomationResult('automation.rename', result, input, 'local'), result)
  assert.throws(() => api.parseAutomationResult('automation.rename', result, input, 'other'))
})

test('retains a page and a bounded set of previews under sequential load', t => {
  const query = { scope: { kind: 'authorized' }, view: 'upcoming', limit: 100 }
  let id = 0
  const plans = new AutomationPlans('local', () => String(++id), () => 0)
  function measure(count) {
    const start = performance.now()
    const { rows } = selectAutomationPage(query, catalog(count))
    assert.equal(rows.length, query.limit)
    assert.equal(rows.at(-1).nextEligibleAt, query.limit)
    const items = rows.map(({ ref, basis }) => ({ ref, basis, itemId: ref.scheduleId }))
    const preview = { batchId: 'batch', action: 'pause', items }
    for (let i = 0; i < 64; i++) plans.preview('owner', preview, () => ({ eligibility: 'ready' }))
    const request = { batchId: 'batch', items: [{ itemId: items[0].itemId, operationId: 'op' }] }
    assert.equal(plans.select('owner', { ...request, planId: String(id - 32) }), undefined)
    assert.equal(plans.select('owner', { ...request, planId: String(id - 31) }).items.length, 1)
    return performance.now() - start
  }
  measure(10_000)
  global.gc()
  const before = process.memoryUsage().heapUsed
  const ms = Array.from({ length: 7 }, () => measure(100_000)).sort((a,b) => a - b)
  global.gc()
  const retained = process.memoryUsage().heapUsed - before
  t.diagnostic(JSON.stringify({ rowsPerRound: 100_000, previewItemsPerRound: 6400, medianMs: ms[3], maxMs: ms[6], retained }))
  // Generous regression limits. A retained full inventory or quadratic scan exceeds these.
  assert.ok(retained < 12 * 1024 * 1024)
  assert.ok(ms[3] < 2000)
})
