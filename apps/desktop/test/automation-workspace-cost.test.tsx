// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import * as automation from '@agentmux/automation'
import { useAutomationDirectory } from '../src/renderer/src/components/automation/use-automation-directory'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

const dom = composerDOM()

it('shares a cold history read and leaves unrelated pages and receipt projections untouched', async () => {
  const peers = Array.from({ length: 8 }, (_, index) => 'peer-' + index)
  const configure = (count: number) => {
    const visible = peers.slice(0, count)
    useAppStore.setState({
      config: { ...composerConfig, hosts: [...composerConfig.hosts,
        ...visible.map(id => ({ id, kind: 'ssh' as const, hostname: id, label: id }))] },
      hostTransports: Object.fromEntries(visible.map(id => [id, { state: 'connected', runtimeId: id,
        transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 }]))
    })
  }
  configure(1)
  const keys = vi.spyOn(automation, 'automationRuleKey')
  const history = deferred<string>()
  const load = vi.spyOn(desktopUserFragments, 'load').mockReturnValue(history.promise)
  const save = vi.spyOn(desktopUserFragments, 'write')
  const rules = Array.from({ length: automation.AUTOMATION_PAGE_LIMIT }, (_, index): automation.Row => ({
    ref: { hostId: 'local', kind: 'schedule', scheduleId: 'rule-' + index }, title: 'Saved ' + index,
    target: { kind: 'agent', id: 'agent', label: 'Reviewer' },
    state: 'active', origin: 'manual', actions: ['inspect'], ruleLabel: 'daily', basis: 'confirmed'
  }))
  let renamed = false
  const list = vi.spyOn(api.automation, 'workspace').mockImplementation((async (host, _method, input) => {
    const local = host === 'local'
    const page = 'cursor' in input && input.cursor ? Number(input.cursor) : 0
    const rows = local ? [rules[page]!] : renamed ? rules.map(row => ({ ...row, title: 'Renamed' })) : rules
    return { rows, asOf: 1, coverage: [], ...(local && { nextCursor: String(page + 1) }) }
  }) as typeof api.automation.workspace)
  let directory!: ReturnType<typeof useAutomationDirectory>
  function Directory() {
    directory = useAutomationDirectory()
    return <button onClick={() => directory.more('local')} />
  }
  await dom.render(<Directory />)
  const raw = peers.map(hostId => ({ id: hostId, action: 'pause', groups: [{ hostId, runtimeId: hostId,
    selected: rules.map(({ ref, basis }, index) => ({ ref: { ...ref, hostId }, basis,
      target: { kind: 'agent', id: 'agent' }, itemId: 'item-' + index, operationId: 'operation-' + index })) }] }))
  await act(async () => history.resolve(JSON.stringify(raw)))
  expect.soft(load.mock.calls.filter(([member]) => member === 'automationBatches')).toHaveLength(1)
  for (const count of [1, peers.length]) {
    if (count > 1) await act(async () => configure(count))
    const original = directory.batch.receipts
    expect(original.filter(receipt => receipt.items[0]!.row.title === 'Saved 0')).toHaveLength(count)
    keys.mockClear()
    list.mockClear()
    await dom.click('button')
    expect(list.mock.calls.map(([host]) => host)).toEqual(['local'])
    expect.soft(keys.mock.calls.filter(([ref]) => ref.hostId !== 'local').length).toBe(0)
    expect.soft(directory.batch.receipts.every((receipt, index) => receipt === original[index])).toBe(true)
  }
  renamed = true
  await act(async () => directory.refreshHost(peers[0]!))
  expect(directory.batch.receipts.filter(receipt => receipt.items[0]!.row.title === 'Renamed').map(receipt => receipt.id)).toEqual([peers[0]])
  expect(save.mock.calls.filter(([member]) => member === 'automationBatches')).toHaveLength(0)
})
