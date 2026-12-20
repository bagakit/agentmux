// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, onTestFinished, expect, it, vi } from 'vitest'
import type { AgentMuxRuntimeFence } from '@agentmux/core'
import type { Row } from '@agentmux/automation'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { composerDOM } from './helpers/composer-dom-fixture'
import { moteConfig, seedMoteWorkface } from './fixtures/mote-workface'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { unwrapIpcResult } from '../src/shared/ipc-result'
import { NotesStorageOwner } from '../src/main/notes-storage-owner'
import type { DesktopRuntimeClient } from '../src/main/desktop-host'

const dom = composerDOM()
afterEach(() => { bridge.invoke.mockClear(); vi.unstubAllEnvs() })

it.each(['replacement', 'unavailable', 'reconfigured'])('checks the original schedule through registered IPC after %s', async mode => {
  // This IPC path needs no Notes migration or startup of a local execution Runtime.
  vi.spyOn(NotesStorageOwner.prototype, 'initialize').mockImplementation(function (this: NotesStorageOwner) {
    return this.inspect()
  })
  const { runtime, dispose } = await owningBridge()
  onTestFinished(dispose)
  seedMoteWorkface()
  const host = { kind: 'ssh' as const, id: 'peer', hostname: 'remote', label: 'Peer' }
  const scheduleId = 'shared-id'
  const row: Row = { ref: { kind: 'schedule', hostId: 'local', scheduleId }, title: 'Daily summary',
    state: 'active', basis: 'one', origin: 'manual', actions: ['inspect', 'manage'], ruleLabel: 'daily',
    target: { kind: 'agent', id: 'same-agent', label: 'Analyst' } }
  // Neither the saved alias nor the transport snapshot contains a Runtime ID.
  // Only Main's authenticated list read can pin the original selection.
  let owner: AgentMuxRuntimeFence | null = { runtimeId: 'original', ownerInstanceId: 'first' }
  const reads: (AgentMuxRuntimeFence | undefined)[] = []
  const forwardRpc = async (method: string, _input: unknown, _context: unknown, fence?: AgentMuxRuntimeFence) => {
    if (method === 'runtime.owner.identity') {
      if (!owner) throw Error('Original Host unavailable. Refresh the original connection.')
      return { owner }
    }
    if (method === 'automation.list') return { rows: [row], asOf: 1, coverage: [] }
    if (method !== 'schedule.inspect') throw Error('Unexpected operation ' + method)
    reads.push(fence)
    return { executionScope: 'connected-host', schedule: {
      loopId: scheduleId, targetAgentId: row.target.id, prompt: 'Private message from ' + owner?.runtimeId
    } }
  }
  runtime.commit({ hosts: [{ id: host.id, config: host, executionHost: { dispose: vi.fn() } as never,
    client: { onEvent: () => () => {}, dispose: vi.fn(), forwardRpc } as unknown as DesktopRuntimeClient }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  useAppStore.setState({ config: { ...moteConfig, hosts: [host] },
    hostTransports: { peer: { state: 'connected', transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 } } })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  vi.spyOn(api.automation, 'workspace').mockImplementation((...args) =>
    bridge.api!.automation.workspace(...args).then(unwrapIpcResult))
  vi.spyOn(api.schedule, 'inspect').mockImplementation(bridge.api!.schedule.inspect)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-rule')
  const manage = () => dom.click('.aw-detail section button.small-button')
  const panel = () => document.querySelector<HTMLElement>('.automation-window__body')!
  const configure = (hostname: string) => runtime.commit({ hosts: [], configs: [{ ...host, hostname }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  if (mode === 'reconfigured') configure('different-address')
  else owner = mode === 'unavailable' ? null : { runtimeId: 'replacement', ownerInstanceId: 'second' }
  await manage()
  expect(reads).toEqual([])
  expect(panel().textContent).not.toContain('Private message')
  expect(panel().textContent).toContain('Refresh')
  if (mode === 'reconfigured') configure(host.hostname)
  owner = { runtimeId: 'original', ownerInstanceId: 'reconnected' }
  await act(async () => document.querySelector<HTMLButtonElement>('.automation-window__target header button')!.click())
  await manage()
  expect(reads).toEqual([owner])
  expect(panel().textContent).toContain('Private message from original')
  expect(panel().querySelector('.schedule-arrangement__toggle')).toBeNull()
})
