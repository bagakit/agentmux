// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentCatalogEntry, AgentMuxRpcResult } from '@agentmux/core'
import { ProviderComparisonPane } from '../src/renderer/src/components/settings/ProviderComparisonPane'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const entry = (id: string, label: string, timeline: AgentCatalogEntry['capabilities']['timeline'], permission: AgentCatalogEntry['capabilities']['permission']): AgentCatalogEntry => ({
  id, label, executable: id, expectedProcess: id, promptDelivery: 'positional-argv',
  readySignal: { kind: 'foreground-process', expectedProcess: id },
  hookStrategy: { kind: 'none' }, acpStrategy: { kind: 'none' }, resumeStrategy: { kind: 'none' },
  capabilities: { terminal: true, timeline, permission, providerResume: false, replyCorrelation: 'none' },
  launchOptions: []
})
const catalog = (hostId: string, ...entries: AgentCatalogEntry[]) => ({
  routeHostId: hostId, runtimeId: null, observedAt: 1, catalog: entries
})
const hosts = [
  { id: 'local', label: 'This Mac', kind: 'local' },
  { id: 'remote', label: 'Other Host', kind: 'ssh', hostname: 'remote' }
] as const

function rows() {
  return [...dom.container.querySelectorAll<HTMLTableRowElement>('tbody tr')].map(row => row.dataset.providerId)
}

async function filter(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Filter providers"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('compares the selected Host and hands off the exact Provider even when another Host replies late', async () => {
  let resolveLocal!: (value: AgentMuxRpcResult<'agent.provider.ls'>) => void
  const local = new Promise<AgentMuxRpcResult<'agent.provider.ls'>>(resolve => { resolveLocal = resolve })
  const grok = entry('grok', 'Remote Grok', 'complete-events', 'observe')
  const remote = catalog('remote', { ...grok, capabilities: { ...grok.capabilities, followUpPrompts: 'assistant-reply' } },
    entry('antigravity', 'Antigravity', 'streaming', 'respond'))
  const read = vi.spyOn(api.providers, 'forHost').mockImplementation(hostId => hostId === 'local' ? local : Promise.resolve(remote))
  vi.spyOn(api.executors, 'discover').mockRejectedValue(new Error('Executor inventory unavailable'))
  const open = vi.fn()
  await dom.render(<ProviderComparisonPane active hosts={hosts} onExecutors={open} onHooks={vi.fn()} />)
  const host = dom.container.querySelector<HTMLSelectElement>('[aria-label="Provider Host"]')!
  await act(async () => {
    host.value = 'remote'
    host.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => resolveLocal(catalog('local', entry('grok', 'Local Grok', 'unavailable', 'none'))))
  expect(read.mock.calls).toEqual([['local'], ['remote']])
  expect(rows()).toEqual(['grok', 'antigravity'])
  const first = dom.container.querySelector<HTMLTableRowElement>('tbody tr[data-provider-id="grok"]')!
  const second = dom.container.querySelector<HTMLTableRowElement>('tbody tr[data-provider-id="antigravity"]')!
  const followUps = [...dom.container.querySelectorAll('th[scope="col"]')].findIndex(header => header.textContent === 'Follow-ups')
  expect(first.cells[followUps]?.querySelector('.provider-comparison__fact')?.textContent).toBe('Supported')
  expect(second.cells[followUps]?.querySelector('.provider-comparison__fact')?.textContent).toBe('None declared')
  expect(first.querySelector('th[scope="row"]')?.textContent).toBe('Remote Grokgrok')
  expect(first.querySelector('[data-semantic-icon="object.activity"]')?.parentElement?.textContent).toBe('Recorded events')
  expect(first.querySelector('[data-semantic-icon="status.permission"]')?.parentElement?.textContent).toBe('Observe')
  expect(second.querySelector('[data-semantic-icon="status.streaming"]')?.parentElement?.textContent).toBe('Live stream')
  expect(second.querySelector('[data-semantic-icon="status.permission-safe"]')?.parentElement?.textContent).toBe('Respond')
  expect(first.textContent).toContain('Unconfirmed')
  expect(first.textContent).not.toContain('0 entries')
  await dom.click('[aria-label="Manage Remote Grok executors"]')
  expect(open).toHaveBeenCalledExactlyOnceWith('remote', 'grok')
})

it('shows scoped permission declarations independently of launch choices and Executor inventory', async () => {
  const terminal = { id: 'terminal', label: 'Terminal interface' }
  const adapter = { kind: 'adapter' as const }
  const interaction = (choices: AgentCatalogEntry['launchOptions'][number]['choices']) => ({
    id: 'interaction', label: 'Choose interface', choices
  })
  const local = catalog('local',
    { ...entry('native-example', 'Native Example', 'streaming', 'none'),
      structuredSession: { transport: 'native-rpc', permission: 'none' },
      launchOptions: [interaction([terminal, { id: 'rpc', label: 'Native RPC' }, { id: 'alternate', label: 'Alternate' }])] },
    { ...entry('adapter-example', 'Adapter Example', 'streaming', 'observe'), acpStrategy: adapter,
      structuredSession: { transport: 'acp', permission: 'respond' } },
    { ...entry('probe-only', 'Probe Only', 'complete-events', 'observe'), acpStrategy: adapter },
    { ...entry('terminal-example', 'Terminal Example', 'unavailable', 'none'),
      acpStrategy: adapter, launchOptions: [interaction([terminal])] },
    { ...entry('no-declaration', 'No Declaration', 'unavailable', 'none'), launchOptions: [{
      id: 'permission-mode', label: 'Permission mode', choices: [{ id: 'structured', label: 'Unrelated capability' }]
    }] })
  const read = vi.spyOn(api.providers, 'forHost').mockResolvedValue(local)
  const inventory = vi.spyOn(api.executors, 'discover').mockRejectedValue(new Error('Executor inventory unavailable'))
  const detect = vi.spyOn(api.executors, 'detect')
  await dom.render(<ProviderComparisonPane active hosts={hosts} onExecutors={vi.fn()} onHooks={vi.fn()} />)
  const headers = [...dom.container.querySelectorAll('th[scope="col"]')].map(header => header.textContent)
  const mode = headers.indexOf('Structured mode'), permission = headers.indexOf('Permissions')
  expect(mode).toBeGreaterThan(0)
  expect(permission).toBeGreaterThan(0)
  const cell = (id: string, index: number) =>
    dom.container.querySelector<HTMLTableRowElement>(`tbody tr[data-provider-id="${id}"]`)!.cells[index]!
  const fact = (id: string, index: number) => cell(id, index).querySelector('.provider-comparison__fact')?.textContent
  expect(fact('native-example', mode)).toBe('Native RPC, Alternate')
  expect(fact('adapter-example', mode)).toBe('ACP')
  expect(fact('probe-only', mode)).toBe('ACP')
  expect(fact('terminal-example', mode)).toBe('None declared')
  expect(fact('no-declaration', mode)).toBe('None declared')
  expect(cell('native-example', mode).querySelector('.provider-comparison__cell-title')?.textContent).toBe('Structured mode')
  const permissionLabels = (id: string) => [...cell(id, permission).querySelectorAll('.provider-comparison__fact')].map(fact => fact.textContent)
  expect(permissionLabels('native-example')).toEqual(['Base · CLI only', 'RPC · No controls'])
  expect(permissionLabels('adapter-example')).toEqual(['Base · Observe', 'ACP · Respond'])
  expect(permissionLabels('probe-only')).toEqual(['Observe'])
  expect(permissionLabels('terminal-example')).toEqual(['CLI only'])
  expect(fact('native-example', headers.indexOf('Executors'))).toBe('Unconfirmed')
  expect(read).toHaveBeenCalledExactlyOnceWith('local')
  expect(inventory).toHaveBeenCalledExactlyOnceWith('local', { refresh: false })
  expect(detect).not.toHaveBeenCalled()
})

it('filters names, identifiers and executable commands and preserves an arbitrary comparison selection', async () => {
  const local = catalog('local', entry('codex', 'Codex', 'streaming', 'respond'), entry('grok', 'Grok', 'complete-events', 'observe'),
    { ...entry('antigravity', 'Antigravity', 'complete-events', 'observe'), executable: 'agy' })
  const read = vi.spyOn(api.providers, 'forHost').mockResolvedValue(local)
  await dom.render(<ProviderComparisonPane active hosts={hosts} onExecutors={vi.fn()} onHooks={vi.fn()} />)
  expect(rows()).toEqual(['codex', 'grok', 'antigravity'])
  await dom.click('[aria-label="Select Codex for comparison"]')
  await filter('  AGY ')
  expect(rows()).toEqual(['antigravity'])
  await dom.click('[aria-label="Select Antigravity for comparison"]')
  await filter('unmatched')
  expect(dom.container.querySelector('.provider-comparison__empty')?.textContent).toContain('No providers match')
  await dom.click('[aria-label="Clear provider filter"]')
  expect(rows()).toEqual(['codex', 'grok', 'antigravity'])
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Filter providers')
  await dom.click('button[aria-pressed="false"]')
  expect(rows()).toEqual(['codex', 'antigravity'])
  const codex = dom.container.querySelector<HTMLInputElement>('[aria-label="Select Codex for comparison"]')!
  await act(async () => { codex.focus(); codex.click() })
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Select Antigravity for comparison')
  await dom.click('[aria-label="Select Antigravity for comparison"]')
  expect(rows()).toEqual(['codex', 'grok', 'antigravity'])
  expect(read).toHaveBeenCalledOnce()
})

it('retains declarations and the original Executor route after a failed same-Host refresh', async () => {
  const local = catalog('local', entry('codex', 'Codex', 'streaming', 'respond'))
  vi.spyOn(api.providers, 'forHost').mockResolvedValueOnce(local).mockRejectedValueOnce(new Error('Connection unavailable'))
  vi.spyOn(api.executors, 'discover').mockResolvedValue({ routeHostId: 'local', runtimeId: 'fixture', executors: [] })
  const open = vi.fn()
  await dom.render(<ProviderComparisonPane active hosts={hosts} onExecutors={open} onHooks={vi.fn()} />)
  await dom.click('[aria-label="Refresh Provider capabilities"]')
  expect(dom.container.querySelector('.provider-comparison__matrix [role="status"]')?.textContent).toContain('Showing the last catalog from this Host.')
  expect(rows()).toEqual(['codex'])
  expect(dom.container.querySelector('tbody tr')?.textContent).toContain('0 entries')
  await dom.click('[aria-label="Manage Codex executors"]')
  expect(open).toHaveBeenCalledExactlyOnceWith('local', 'codex')
})
