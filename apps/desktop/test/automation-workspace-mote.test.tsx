// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Row } from '@agentmux/automation'
import { automationHomeRef } from '@agentmux/core/continuous-progress-scheduler'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { contextRoute, selectedSubscription } from '../src/renderer/src/components/settings/context/ContextHome'
import * as local from '../src/renderer/src/components/settings/context/LocalMotePane'
import { api } from '../src/renderer/src/lib/api'
import { createAutomationBatches, parseBatchJournal } from '../src/renderer/src/lib/automation-batches'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, homeZoneId } from '../src/shared/space-addresses'
import { customAgent, defaultAgent, moteConfig, moteTopics, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'
import { composerDOM } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

const dom = composerDOM()
function home(path: string) {
  const spaceId = directoryIdentity('local', path)
  const expectedResource = { hostId: 'local', workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path }
  const target = { spaceId, zoneId: homeZoneId(spaceId), expectedResource }
  return { target, name: 'Analyst', path, id: JSON.stringify(target), scheduleScope: spaceId, archived: false, issue: undefined }
}
const original = home(customAgent.workspacePath), neighbor = home(defaultAgent.workspacePath)
const homeRef = automationHomeRef(original.target.spaceId)
const subscriptionId = 'original-subscription'
const scheduleId = 'original-schedule'
const panel = () => document.querySelector<HTMLElement>('.automation-window__body')!

function rule(kind: 'event' | 'schedule', title: string): Row {
  const common = { hostId: 'local', homeRef, subscriptionId }
  return {
    ref: kind === 'schedule' ? { kind, hostId: 'local', scheduleId } : { ...common, kind, event: 'mention' },
    homeRef, target: { kind: 'mote', id: homeRef, label: homeRef }, title,
    state: 'active', basis: 'initial', origin: kind === 'schedule' ? 'manual' : 'subscription',
    actions: ['inspect', 'manage'], ruleLabel: kind === 'event' ? 'mention' : 'daily'
  }
}

async function open(kind: 'event' | 'schedule', remote = false, homes = [neighbor, original]) {
  seedMoteWorkface()
  if (remote) useAppStore.setState({
    config: { ...moteConfig, hosts: [...moteConfig.hosts, { id: 'other', kind: 'ssh', hostname: 'other', label: 'Other' }] },
    hostTransports: { other: { state: 'connected', transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 } }
  })
  vi.spyOn(local, 'useLocalMoteHomes').mockImplementation(active => ({
    homes: active ? homes : [], retry: vi.fn(),
    directory: { topics: moteTopics, error: null, discoveryError: null, status: 'ready', complete: true, reading: false }
  }))
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const read = vi.spyOn(api.automation, 'workspace').mockImplementation((async (host: string) => ({
    rows: [rule(kind, host + ' arrangement')], asOf: 1, coverage: [], ownerRuntimeId: 'original'
  })) as typeof api.automation.workspace)
  const hooks = vi.fn()
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={hooks} />)
  await dom.click('.aw-tabs [data-view=all]')
  const owner = remote ? 'other' : 'local'
  const query = expect.objectContaining({ view: 'all' })
  if (remote) expect(read).toHaveBeenCalledWith(owner, 'automation.list', query,
    expect.objectContaining({ host: expect.objectContaining({ id: owner }) }))
  else expect(read).toHaveBeenCalledWith(owner, 'automation.list', query)
  const row = dom.container.querySelector<HTMLButtonElement>('.aw-rule[title^="' + owner + ' arrangement"]')!
  const receiver = row.closest('.aw-rule-pair')!
  expect(receiver.textContent).not.toContain(scratchWorkspace.path)
  if (remote) {
    expect(dom.container.querySelector('.aw-rule[title^="local arrangement"]')?.closest('.aw-rule-pair')?.textContent).toContain(original.name)
    expect(receiver.textContent).not.toContain(original.name)
  } else if (homes.length === 2) expect(receiver.textContent).toContain(original.name)
  await act(async () => row.click())
  await dom.click('.aw-detail section button.small-button')
  expect(panel()).toBeTruthy()
  return hooks
}

it('opens the exact subscription in the original local Home despite a same-name neighbor', async () => {
  const hooks = await open('event')
  await act(async () => panel().querySelector('button')!.click())
  expect(hooks).toHaveBeenCalledOnce()
  const field = hooks.mock.calls[0]![0]
  expect(contextRoute(field)).toEqual({ target: original.target, subscriptionId })
  expect(selectedSubscription(field, neighbor.target)).toBeUndefined()
})

it.each(['remote', 'missing', 'ambiguous'])('offers no local event action for a %s Home', async mode => {
  const homes = mode === 'missing' ? [neighbor] : [neighbor, original]
  if (mode === 'ambiguous') homes.push({ ...original, id: 'alternate' })
  const hooks = await open('event', mode === 'remote', homes)
  expect(panel().querySelector('[role="status"]')?.textContent).toContain('unavailable')
  expect(panel().querySelector('button')).toBeNull()
  expect(hooks).not.toHaveBeenCalled()
})

it.each(['original', 'foreign', 'remote'])('checks the %s schedule against its owner and opaque Home before offering edits', async mode => {
  const remote = mode === 'remote'
  const mote = mode === 'foreign' ? neighbor.target : original.target
  const prompt = 'Instructions from ' + mode
  const inspect = vi.spyOn(api.schedule, 'inspect').mockResolvedValue({
    executionScope: 'connected-host',
    schedule: {
      loopId: scheduleId, hostId: 'local', agentSessionId: '', providerId: '', workspacePath: scratchWorkspace.path,
      intervalMs: 60000, everyMs: 60000, nextCheckAt: Date.now() + 60000, status: 'active', revision: 1, prompt,
      moteWork: { kind: 'internal', thread: 'shared', mote }
    }
  })
  const hooks = await open('schedule', remote)
  expect(inspect.mock.calls).toEqual([[{ scheduleId }, remote ? expect.objectContaining({ host: expect.objectContaining({ id: 'other' }), runtimeId: 'original' }) : undefined]])
  if (mode === 'foreign') {
    expect(panel().textContent).toContain('unconfirmed')
    expect(panel().textContent).not.toContain(prompt)
  } else expect(panel().textContent).toContain(prompt)
  const control = panel().querySelector<HTMLButtonElement>('.schedule-arrangement__toggle')
  if (mode === 'original') expect(control?.disabled).toBe(false)
  else expect(control).toBeNull()
  expect(hooks).not.toHaveBeenCalled()
})

it('keeps Agent and Thread destinations searchable when their shared Home arrives later', async () => {
  seedMoteWorkface()
  const homes: ReturnType<typeof home>[] = []
  vi.spyOn(local, 'useLocalMoteHomes').mockImplementation(() => ({
    homes: [...homes], retry: vi.fn(),
    directory: { topics: moteTopics, error: null, discoveryError: null, status: 'ready', complete: true, reading: false }
  }))
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const rows = (['agent', 'thread', 'mote'] as const).map((kind, i): Row => ({
    ...rule('event', 'Event ' + i), ref: { kind: 'event', hostId: 'local', homeRef, subscriptionId, event: ['mention', 'group', 'direct'][i]! },
    target: kind === 'mote' ? { kind, id: homeRef, label: 'Mote' } : { kind, id: kind + '-42', label: kind + '-42' }
  }))
  const read = vi.spyOn(api.automation, 'workspace').mockResolvedValue({ asOf: 1, coverage: [], rows })
  const render = () => dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await render()
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-rule')
  homes.push(original)
  await render()
  const receiver = [...dom.container.querySelectorAll('.aw-detail dt')].find(term => term.textContent === 'Receiver')
  expect(receiver?.nextElementSibling?.textContent).toMatch(/^(?:Agent · )?agent-42$/)
  await dom.click('.aw-detail-back button')
  await dom.click('.aw-filter-button')
  const input = dom.container.querySelector<HTMLInputElement>('input[type=search]')!
  for (const [i, label] of ['agent-42', 'thread-42', original.name].entries()) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, label)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const results = dom.container.querySelectorAll('.aw-rule')
    expect(results).toHaveLength(1)
    expect(results[0]!.textContent).toContain('Event ' + i)
    expect(results[0]!.closest('.aw-rule-pair')?.textContent).toContain(label)
  }
  expect(read).toHaveBeenCalledOnce()
})

it('preserves page two, detail and focus across peer changes but retires a replaced owner and its late reads', async () => {
  seedMoteWorkface()
  const other = { kind: 'ssh' as const, id: 'other', hostname: 'remote', label: 'Peer' }
  const transport = (runtimeId: string) => ({
    state: 'connected' as const, transport: 'ssh' as const, fallback: false, observedAt: 2, establishedAt: 1, runtimeId
  })
  const config = { ...moteConfig, hosts: [...moteConfig.hosts, other] }
  useAppStore.setState({ config, hostTransports: { other: transport('first') } })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const page = (id: string, nextCursor?: string) => ({ rows: [{
    ...rule('schedule', id), ref: { kind: 'schedule' as const, hostId: 'local', scheduleId: id }
  }], asOf: 1, coverage: [], nextCursor })
  const old = deferred<ReturnType<typeof page>>()
  const replacement = deferred<ReturnType<typeof page>>()
  const read = vi.spyOn(api.automation, 'workspace').mockResolvedValueOnce(page('First', 'second'))
    .mockReturnValueOnce(old.promise).mockResolvedValueOnce(page('Second'))
    .mockResolvedValueOnce(page('Peer item')).mockReturnValueOnce(replacement.promise)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-results > button:last-child')
  await dom.click('.aw-rule[title^="Second"]')
  const detail = () => dom.container.querySelector('.aw-detail')
  const focused = dom.container.querySelector<HTMLButtonElement>('.aw-detail-back button')!
  focused.focus()
  await act(async () => useAppStore.setState({
    config: { ...config, hosts: config.hosts.map(host => ({ ...host, label: host.label + ' renamed' })) }
  }))
  expect(detail()?.getAttribute('aria-label')).toBe('Second')
  expect(document.activeElement).toBe(focused)
  await act(async () => useAppStore.setState({ hostTransports: { other: null } }))
  expect(detail()?.getAttribute('aria-label')).toBe('Second')
  expect(document.activeElement).toBe(focused)
  await act(async () => useAppStore.setState({ hostTransports: { other: transport('second') } }))
  await act(async () => old.resolve(page('Stale peer')))
  expect(dom.container.textContent).not.toContain('Stale peer')
  expect(document.activeElement).toBe(focused)
  await dom.click('.aw-rule[title^="Peer item"]')
  await act(async () => useAppStore.setState({ hostTransports: { other: transport('replacement') } }))
  expect(detail()).toBeNull()
  expect(dom.container.textContent).not.toContain('Peer item')
  await act(async () => replacement.resolve(page('New peer')))
  expect(dom.container.textContent).toContain('New peer')
  expect(dom.container.textContent).toContain('Second')
  expect(read.mock.calls.map(([host]) => host)).toEqual(['local', 'other', 'local', 'other', 'other'])
})

function lastBatchWrite(writes: Parameters<typeof desktopUserFragments.write>[]) {
  const value = writes.filter(([member]) => member === 'automationBatches').at(-1)?.[1]
  if (typeof value !== 'string') throw Error('No saved Automation history')
  return value
}

it.each(['history', 'slow peer'])('keeps a separate directory request per Host during %s', async mode => {
  seedMoteWorkface()
  const peer = { kind: 'ssh' as const, id: 'peer', hostname: 'remote', label: 'Peer' }
  useAppStore.setState({ config: { ...moteConfig, hosts: [...moteConfig.hosts, peer] },
    hostTransports: { peer: { state: 'connected', runtimeId: 'original', transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 } } })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  vi.spyOn(desktopUserFragments, 'write').mockImplementation(() => {})
  vi.spyOn(desktopUserFragments, 'checkpoint').mockResolvedValue()
  const nextPage = deferred<void>()
  const release = deferred<void>()
  const reads: string[] = []
  const applied: string[] = []
  const inspected: string[] = []
  let localReceipt: import('@agentmux/automation').BatchReceipt | undefined
  const inventory = (title: string): Row => ({ ...rule('schedule', title),
    ref: { kind: 'schedule', hostId: 'local', scheduleId: title } })
  vi.spyOn(api.automation, 'workspace').mockImplementation((async (host, method, input) => {
    if ('scope' in input) {
      reads.push(host + (input.cursor ?? ''))
      if (input.cursor) await nextPage.promise
      const title = input.cursor ? 'Second' : host
      return { asOf: 1, coverage: [], rows: [inventory(title)], ...(host === 'peer' && !input.cursor && { nextCursor: '-next' }) }
    }
    if ('action' in input) return { batchId: input.batchId, hostId: 'local', planId: 'plan',
      expiresAt: Date.now() + 60000, items: input.items.map(({ itemId }) => ({ itemId, eligibility: 'ready', effect: 'pause-future' })) }
    if ('planId' in input) {
      applied.push(host)
      const receipt = { batchId: input.batchId, hostId: 'local', items: input.items.map(item => ({ ...item, status: 'confirmed' as const })) }
      if (host === 'peer') await release.promise
      else localReceipt = receipt
      if (mode === 'history') throw Error('Response lost')
      return receipt
    }
    inspected.push(host)
    return inspected.length === 1 ? null : localReceipt
  }) as typeof api.automation.workspace)
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>('.aw-sheet ' + selector)!.click())
  const result = () => document.querySelector('.aw-sheet')!.textContent
  const next = () => click('.aw-actions button:last-child')
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  if (mode === 'history') await dom.click('.aw-results > button:last-child')
  await dom.click('.aw-bulk')
  if (mode === 'history') await click('.aw-items label:first-child input')
  else await click('.aw-sheet-tools button')
  await next()
  await next()
  if (mode === 'history') {
    await next()
    expect(result()).toContain('No receipt found')
    expect(reads).toEqual(['local', 'peer', 'peer-next'])
    await next()
    expect(result()).toContain('1 / 1')
    expect(reads).toEqual(['local', 'peer', 'peer-next', 'local'])
    await act(async () => nextPage.resolve())
    expect(dom.container.querySelectorAll('.aw-rule')).toHaveLength(3)
    expect(dom.container.textContent).toContain('Second')
    expect(applied).toEqual(['local'])
    expect(inspected).toEqual(['local', 'local'])
  } else {
    expect(result()).toContain('1 / 2')
    expect(reads).toEqual(['local', 'peer', 'local'])
    await act(async () => release.resolve())
    expect(result()).toContain('2 / 2')
    expect(applied).toEqual(['local', 'peer'])
    expect(reads).toEqual(['local', 'peer', 'local', 'peer'])
  }
})

it('shows the original denominator and check failure in the batch sheet without repeating a submission', async () => {
  seedMoteWorkface()
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const save = vi.spyOn(desktopUserFragments, 'write').mockImplementation(() => {})
  const checkpoint = vi.spyOn(desktopUserFragments, 'checkpoint').mockResolvedValue()
  const rows = ['Ready', 'Changed'].map((title): Row => ({
    ...rule('schedule', title), ref: { kind: 'schedule', hostId: 'local', scheduleId: title }
  }))
  let receipt: import('@agentmux/automation').BatchReceipt | undefined
  let checks = 0
  const calls = vi.spyOn(api.automation, 'workspace').mockImplementation((async (_host, method, input) => {
    if (method === 'automation.list') return { rows, asOf: 1, coverage: [] }
    if ('action' in input) return { batchId: input.batchId, planId: 'p', hostId: 'local', expiresAt: Date.now() + 60000,
      items: input.items.map(({ itemId }, index) => index ? { itemId, eligibility: 'conflict' }
        : { itemId, eligibility: 'ready', effect: 'pause-future' }) }
    if ('planId' in input) {
      receipt = { hostId: 'local', batchId: input.batchId, items: input.items.map(item => ({ ...item, status: 'confirmed' })) }
      throw Error('lost reply')
    }
    if (++checks === 1) throw Object.assign(new Error('private diagnostic'), { code: 'CONTROL_PERMISSION_DENIED' })
    return receipt
  }) as typeof api.automation.workspace)
  const click = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>('.aw-sheet ' + selector)!.click())
  const result = () => document.querySelector('.aw-sheet')!.textContent
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-bulk')
  await click('.aw-sheet-tools button')
  await click('.aw-actions button:last-child')
  await click('.aw-actions button:last-child')
  expect(result()).toContain('0 / 2')
  expect(result()).toContain('Rule changed')
  await click('.aw-actions button:last-child')
  expect(result()).toContain('Receipt check permission denied')
  expect(result()).not.toContain('private diagnostic')
  await click('.aw-actions button:last-child')
  expect(result()).toContain('1 / 2')
  await click('.aw-actions button')
  await dom.click('.aw-tools button:first-child')
  await click('.aw-items button')
  expect(result()).toContain('1 / 2')
  expect(result()).toContain('Rule changed')
  expect(checkpoint.mock.calls.filter(([key]) => key === 'automationBatches')).toHaveLength(1)
  expect(parseBatchJournal(lastBatchWrite(save.mock.calls)).at(-1)?.settled).toBe(true)
  expect(calls.mock.calls.filter(([, method]) => method === 'automation.batch.apply')).toHaveLength(1)
  expect(receipt?.items).toHaveLength(1)
})

it.each(['selection', 'preview', 'checkpoint', 'exclusion-save-failure', 'rename'])('keeps each batch on the original Host after a change during %s', async phase => {
  seedMoteWorkface()
  const host = { id: 'peer', label: 'Remote label', kind: 'ssh' as const, hostname: 'private-address', identityFile: 'private-path' }
  function connect(runtimeId: string, hostname = host.hostname, label = host.label) {
    useAppStore.setState({ config: { ...moteConfig, hosts: [...moteConfig.hosts, { ...host, hostname, label }] },
      hostTransports: { peer: { runtimeId, state: 'connected', transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 } } })
  }
  connect('first')
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const write = vi.spyOn(desktopUserFragments, 'write').mockImplementation(() => {})
  const changedDuringSave = phase === 'checkpoint' || phase === 'exclusion-save-failure'
  const checkpoint = vi.spyOn(desktopUserFragments, 'checkpoint').mockImplementation(async () => {
    if (changedDuringSave) connect('replacement')
    if (phase === 'exclusion-save-failure' && checkpoint.mock.calls.length === 2) throw Error('disk full')
  })
  const calls = vi.spyOn(api.automation, 'workspace').mockImplementation((async (id, method, input) => {
    if (method === 'automation.list') return { rows: [rule('schedule', id + ' item')], coverage: [], asOf: 1 }
    if ('action' in input) return { hostId: 'local', batchId: input.batchId, planId: 'plan', expiresAt: Date.now() + 10000,
      items: input.items.map(({ itemId }) => ({ itemId, eligibility: 'ready', effect: 'pause-future' })) }
    if ('planId' in input) return { hostId: 'local', batchId: input.batchId,
      items: input.items.map(item => ({ ...item, status: 'confirmed' })) }
    return null
  }) as typeof api.automation.workspace)
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>('.aw-sheet ' + selector)!.click())
  const next = () => click('.aw-actions button:last-child')
  const activity = (method: string) => calls.mock.calls.filter(([, name]) => name === method).map(([id]) => id)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-bulk')
  await click('.aw-sheet-tools button')
  if (phase === 'selection') await act(async () => connect('replacement'))
  if (phase === 'rename') await act(async () => connect('first', host.hostname, 'New label'))
  await next()
  expect(activity('automation.batch.preview')).toEqual(phase === 'selection' ? ['local'] : ['local', 'peer'])
  if (phase === 'preview') await act(async () => connect('first', 'different-address'))
  await next()
  const result = document.querySelector('.aw-sheet')!.textContent
  expect(result).toContain(phase === 'rename' ? '2 / 2' : '1 / 2')
  if (phase !== 'rename') expect(result).toContain('Original Host changed')
  expect(activity('automation.batch.apply')).toEqual(phase === 'rename' ? ['local', 'peer'] : ['local'])
  expect(checkpoint.mock.calls.filter(([key]) => key === 'automationBatches')).toHaveLength(changedDuringSave ? 2 : 1)
  if (phase === 'exclusion-save-failure') {
    expect(result).toContain('Could not save this exclusion')
    await click('.aw-actions button')
    await dom.click('.aw-tools button:first-child')
    await click('.aw-items button')
    expect(document.querySelector('.aw-sheet')!.textContent).toContain('Could not save this exclusion')
    return
  }
  const saved = lastBatchWrite(write.mock.calls)
  if (phase !== 'rename') {
    const entries = parseBatchJournal(saved)
    const batch = entries.at(-1)!
    const peer = batch.groups.find(group => group.hostId === 'peer')!
    expect(peer).not.toHaveProperty('request')
    expect(peer.selected[0]).toMatchObject({ excluded: 'host-changed' })
    expect(peer.selected[0]).not.toHaveProperty('operationId')
    const restored = createAutomationBatches(api.automation.workspace, { load: async () => entries, save: vi.fn() }, vi.fn())
    const [latest] = await restored.restore([])
    expect(latest?.items.map(item => item.status)).toEqual(['unknown', 'skipped'])
    const checked = await restored.controller.inspect(batch.id)
    expect(checked.items[1]).toMatchObject({ status: 'skipped', reason: expect.stringContaining('Original Host changed') })
    expect(activity('automation.batch.inspect')).toEqual(['local'])
    expect(activity('automation.batch.apply')).toEqual(['local'])
  }
  expect(saved).toContain('"runtimeId":"first"')
  expect(saved).not.toContain('private-address')
  expect(saved).not.toContain('private-path')
  if (phase === 'rename') expect(calls.mock.calls.find(([id, name]) => id === 'peer' && name === 'automation.batch.apply')?.[3])
    .toMatchObject({ runtimeId: 'first', host: { id: 'peer', label: 'New label' } })
})

it.each([false, true])('pins refresh to the authenticated page when the transport omits the Runtime (target filter %s)', async filtered => {
  seedMoteWorkface()
  const peer = { kind: 'ssh' as const, id: 'peer', hostname: 'original', label: 'Peer' }
  useAppStore.setState({ config: { ...moteConfig, hosts: [...moteConfig.hosts, peer] },
    hostTransports: { peer: { state: 'connected', transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 } } })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const reads: (string | undefined)[] = []
  vi.spyOn(api.automation, 'workspace').mockImplementation((async (id, _method, _input, source) => {
    if (id === 'peer') {
      reads.push(source?.runtimeId)
      if (reads.length === 2) throw Object.assign(Error('Host replaced'), { code: 'RUNTIME_OWNER_MISMATCH' })
    }
    const title = id === 'local' ? 'Healthy' : reads.length === 1 ? 'Original' : 'Replacement'
    return { rows: [rule('schedule', title)], asOf: 1, coverage: [], ownerRuntimeId: title }
  }) as typeof api.automation.workspace)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  if (filtered) await dom.click('.aw-directory button[data-level="item"]:last-of-type')
  await dom.click('.aw-rule[title^="Original"]')
  await dom.click('button[aria-label="Refresh"]')
  expect(dom.container.querySelector('.aw-detail')).toBeNull()
  if (!filtered) expect(dom.container.textContent).toContain('Healthy')
  await dom.click('button[aria-label="Refresh"]')
  expect(reads).toEqual([undefined, 'Original', undefined])
  if (filtered) {
    expect(dom.container.querySelector('.aw-rule')).toBeNull()
    expect(dom.container.textContent).toContain('Target unavailable')
    expect(dom.container.querySelector<HTMLButtonElement>('.aw-bulk')!.disabled).toBe(true)
    await dom.click('.aw-directory button')
    expect(dom.container.textContent).toContain('Healthy')
  }
  expect(dom.container.textContent).toContain('Replacement')
  expect(dom.container.querySelector('.aw-detail')).toBeNull()
})
