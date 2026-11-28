// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MoteDetailsPanel } from '../src/renderer/src/components/MoteDetailsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import * as executorProjection from '../src/renderer/src/lib/executors'
import { serializeMoteQuickMode } from '@agentmux/host/mote-model'
import type { MoteQuickChoices } from '@agentmux/core/mote-preferences'
import { createMoteApp, moteClick, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import { moteTopics, scratchWorkspace } from './fixtures/mote-workface'

const host = { id: 'remote', kind: 'ssh' as const, label: 'Remote', hostname: 'actual-target.invalid' }
const workspace = { ...scratchWorkspace, hostId: host.id }
const topic = { ...moteTopics[0]!, quickMode: { status: 'saved' as const, defaults: { executorId: 'fixture' }, version: 'same-original-choice' } }
const primary = { id: 'fixture', name: 'Remote colleague', providerId: 'codex' }
const alternate = { id: 'remote-alternate', name: 'Remote alternative', providerId: 'claude' }
const launcherBaseline = useLauncherState.getState()
let remoteChoices: NonNullable<MoteQuickChoices['executors']>
let app: MoteAppFixture, container: HTMLDivElement, root: Root
beforeEach(() => {
  remoteChoices = [primary, alternate]
  app = createMoteApp(); container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  useLauncherState.setState({ drafts: {} })
  const config = useAppStore.getState().config!
  useAppStore.setState({ config: { ...config, hosts: [...config.hosts, host] }, hostExecutorInventories: { remote: { state: 'ready', input: host,
    result: { runtimeId: 'remote-runtime', routeHostId: host.id, executors: [
      { executorId: primary.id, label: primary.name, providerId: primary.providerId, command: 'unused', source: 'registered', configRevision: 'original-remote', availability: 'available' },
      { executorId: alternate.id, label: alternate.name, providerId: alternate.providerId, command: 'unused', source: 'registered', configRevision: 'original-remote', availability: 'missing' }
    ] } } } })
  const text = serializeMoteQuickMode('', topic.quickMode.defaults)
  const path = topic.directoryPath.slice(workspace.path.length + 1) + '/MOTE.md'
  vi.spyOn(api.motePreferences, 'read').mockImplementation(async input => {
    if (input.kind !== 'quick') throw new Error('Expected the original Quick preferences read')
    const { target, includeChoices } = input
    expect(target.expectedResource.hostId).toBe(host.id)
    return { kind: 'quick', target, status: 'ready', main: true, defaults: topic.quickMode.defaults, issue: null,
      source: { resource: { ...target.expectedResource, zoneId: target.zoneId, zonePath: topic.directoryPath, path },
        result: { status: 'read', document: { path, content: text, revision: 'sha256:' + '1'.repeat(64) } } },
      choices: includeChoices === false ? null : { executors: remoteChoices,
        conversations: includeChoices === 'executors' ? null : [],
        destinations: includeChoices === 'executors' ? null : [] } }
  })
  vi.spyOn(api.motePreferences, 'save')
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); await app.dispose()
  useLauncherState.setState(launcherBaseline, true)
})
async function mount() { await act(async () => root.render(<MoteDetailsPanel scope={{ workspace, topic, rootPath: topic.directoryPath.slice(workspace.path.length + 1) }} onOpenPath={async () => false} />)); await settleMoteApp() }
async function openExecutorChoices() {
  await moteClick(container.querySelector<HTMLElement>('[aria-label="Mote settings"]')!)
  await moteClick(document.querySelector<HTMLElement>('.mote-settings__priority summary')!)
  const add = await vi.waitFor(() => {
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Add Executor"]')
    expect(trigger).not.toBeNull()
    return trigger!
  })
  await moteClick(add)
  const list = document.querySelector('[role="listbox"][aria-label="Add Executor"]')
  expect(list).not.toBeNull()
  return list!
}
it('Profile and edit use the exact Host inventory when a local Executor has the same ID', async () => {
  const before = useAppStore.getState()
  await mount()
  expect(container.querySelector('.mote-quick-mode__row strong')?.textContent).toBe('Remote colleague')
  const menu = await openExecutorChoices()
  const first = document.querySelector<HTMLElement>('.mote-executor-priority li > span')
  expect(first?.textContent).toBe('Remote colleague')
  expect(first?.title).toBe('fixture · Codex · Last check: Available')
  const option = menu.querySelector<HTMLElement>('[role="option"][data-value="remote-alternate"]')
  expect(option?.textContent).toContain('Claude · Last check: Not found')
  await moteClick(option!)
  expect([...document.querySelectorAll('.mote-executor-priority li > span')].map(row => row.textContent))
    .toEqual(['Remote colleague', 'Remote alternative'])
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(api.motePreferences.save).not.toHaveBeenCalled()
  expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})
it('a stale remote inventory preserves the raw saved ID instead of borrowing a local or former Host label', async () => {
  remoteChoices = [alternate]
  const inventory = useAppStore.getState().hostExecutorInventories.remote!
  useAppStore.setState({ hostExecutorInventories: { remote: { ...inventory, input: { ...host, hostname: 'previous-target.invalid' } } } })
  const before = useAppStore.getState()
  await mount()
  expect(container.querySelector('.mote-quick-mode__row strong')?.textContent).toBe('fixture')
  const menu = await openExecutorChoices()
  const first = document.querySelector<HTMLElement>('.mote-executor-priority li > span')
  expect(first?.textContent).toBe('fixture')
  expect(first?.title).toBe('fixture · Configuration unavailable')
  expect(menu.querySelector('[role="option"][data-value="remote-alternate"]')?.textContent).toContain('Claude · Not checked')
  await moteClick(document.querySelector<HTMLElement>('[aria-label="Remove fixture"]')!)
  expect(document.querySelector('.mote-executor-priority li')).toBeNull()
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(api.motePreferences.save).not.toHaveBeenCalled()
  expect(app.launch).not.toHaveBeenCalled(); expect(app.stop).not.toHaveBeenCalled()
})

it('treats a changed choice on the same Host as unchecked', async () => {
  remoteChoices = [primary, { ...alternate, name: 'Updated remote configuration' }]
  await mount()
  const menu = await openExecutorChoices()
  const option = menu.querySelector('[role="option"][data-value="remote-alternate"]')
  expect(option?.textContent).toContain('Updated remote configuration')
  expect(option?.textContent).toContain('Claude · Not checked')
})

it('keeps the open remote picker idle through unrelated output and local detection updates', async () => {
  const project = vi.spyOn(executorProjection, 'executorsForHost')
  await mount()
  const menu = await openExecutorChoices()
  const reads = vi.mocked(api.motePreferences.read).mock.calls.length
  expect(reads).toBeGreaterThan(0)
  project.mockClear()
  for (let tick = 0; tick < 20; tick++) {
    await act(async () => useAppStore.setState(state => ({
      sessions: state.sessions.map(session => ({ ...session, latestOutputBytes: tick + 1 })),
      executorDetections: { ...state.executorDetections }
    })))
  }
  expect(menu.isConnected).toBe(true)
  expect(project).not.toHaveBeenCalled()
  expect(api.motePreferences.read).toHaveBeenCalledTimes(reads)
})
