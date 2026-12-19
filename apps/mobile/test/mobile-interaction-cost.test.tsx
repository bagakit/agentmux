import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionUserMessage } from '@agentmux/core'
import type { InputHistoryRead } from '@agentmux/client-ui/use-agent-input-history'
import { MobileMailbox } from '../src/conversation/MobileMailbox'
import type { PromptAttempt } from '../src/conversation/local-drafts'
import { MobileSpatialNavigation } from '../src/navigation/MobileSpatialNavigation'
import { createBrowserPlatform } from '../src/platform/browser'
import { button, click, fixture, mount, mounted, session } from './conversation-fixture'

afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

// Count visits to the actual arrays consumed by the mounted component, including
// filter, iterator, and indexed accesses before the browser commits a single row.
function measured<T>(rows: T[], visit: () => void) {
  return new Proxy(rows, { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) visit()
    return Reflect.get(target, key, receiver)
  } })
}

it.each([8, 512])('skips %i input records while the mailbox is closed, both before use and after a visit', async count => {
  const original = session(), platform = createBrowserPlatform()
  const read = vi.fn<InputHistoryRead>(async ({ source }) => ({
    hostId: 'local', agentSessionId: original.agentSessionId, source, revision: 'original-head',
    availability: 'empty', order: 'newest-first', items: [], nextCursor: null, budgetBytes: 4096,
    userMessages: [], scan: { examined: 0, complete: true }
  }))
  const visits = { messages: 0, local: 0, attempts: 0 }
  function sheet(size: number, version: number, connected = true) {
    const ids = Array.from({ length: size }, (_, i) => version + '-' + i)
    const messages = measured(ids.map((id): AgentSessionUserMessage => ({
      id, rawId: id, agentSessionId: original.agentSessionId, author: { kind: 'unknown' },
      source: { kind: 'native', providerId: 'codex', nativeSessionId: 'native-original', recordId: id },
      content: 'Original ' + id, contentParts: [{ kind: 'text', text: 'Original ' + id }]
    })), () => visits.messages++)
    const local = measured(ids.map(id => ({ id, text: 'Local ' + id })), () => visits.local++)
    const attempts = measured(ids.map((id): [string, PromptAttempt] => [id, {
      operationId: id, runId: 'run-original', draft: 'Pending ' + id, phase: 'unknown'
    }]), () => visits.attempts++)
    return <MobileMailbox session={original} connected={connected} platform={platform}
      describeSpeaker={() => ({ name: 'Human' })} refresh={() => {}} historyScope="original-session"
      readHistory={read} messages={messages} localEntries={local} promptAttempts={attempts}
      onHistoryCopy={async () => true} onHistoryFill={async () => {}} />
  }
  const view = await mount(sheet(count, 0))
  const trigger = view.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!
  for (const version of [1, 2]) {
    await view.render(sheet(count, version, false))
    expect(trigger.getAttribute('aria-label')).toContain('连接中断')
    expect(visits).toEqual({ messages: 0, local: 0, attempts: 0 })
    expect(read).toHaveBeenCalledTimes((version - 1) * 2)
    await view.render(sheet(1, version))
    expect(visits).toEqual({ messages: 0, local: 0, attempts: 0 })
    await click(trigger)
    const dialog = document.querySelector<HTMLElement>('.mobile-message-tools')!
    expect(dialog.textContent).toContain('Original ' + version + '-0')
    expect(dialog.textContent).toContain('Local ' + version + '-0')
    expect(dialog.textContent).toContain('Pending ' + version + '-0')
    expect(read).toHaveBeenCalledTimes(version * 2)
    for (const value of Object.values(visits)) expect(value).toBeGreaterThan(0)
    await click(button(dialog, '关闭通信记录'))
    expect(view.element.querySelector('.mobile-message-tools__trigger')).toBe(trigger)
    visits.messages = visits.attempts = visits.local = 0
  }
})

it.each([8, 512])('expands an exact Space member without revisiting %i unrelated regions or addresses', async count => {
  const f = fixture(), open = vi.fn()
  const visits = { regions: 0, addresses: 0 }
  const ids = ['chosen', ...Array.from({ length: count }, (_, i) => 'unrelated-' + i)]
  const catalog = {
    spaces: [{ spaceId: 'original', kind: 'folder', name: 'Original', hostId: 'host-original', directoryPath: '/original', projectId: null }],
    zones: [{ zoneId: 'zone', workspaceId: 'workspace', hostId: 'host-original', kind: 'home', directoryPath: '/original', branch: null }],
    bindings: [{ spaceId: 'original', zoneId: 'zone' }],
    tabs: ids.map(id => ({ tabId: 'tab-' + id, zoneId: id === 'chosen' ? 'zone' : 'other', workspaceId: 'workspace', name: id, regionIds: [id] })),
    regions: measured(ids.map(id => ({ tabId: 'tab-' + id, regionId: id, kind: 'agent', agentSessionId: 'session-' + id, runId: 'run-' + id,
      execution: { hostId: 'remote', runtimeId: 'remote-runtime', cwd: '/work' }, creationOperationId: 'operation-' + id })), () => visits.regions++),
    locations: measured(ids.map(id => ({ spaceId: id === 'chosen' ? 'original' : 'another', zoneId: id === 'chosen' ? 'zone' : 'other',
      workspaceId: 'workspace', displayWorkspaceId: 'display', groupId: 'group', tabId: 'tab-' + id, regionId: id })), () => visits.addresses++),
    agentPresentation: [{ agentSessionId: 'session-chosen', hostId: 'remote', providerId: 'codex', name: 'Chosen Agent', project: 'Original', group: 'working' }]
  }
  f.client.forwardRpc = vi.fn().mockResolvedValue({ catalog })
  const view = await mount(<MobileSpatialNavigation home="space" connected client={f.client} openSession={open} />)
  const toggle = view.element.querySelector<HTMLButtonElement>('.mobile-space-row')!
  expect(visits.regions).toBeGreaterThanOrEqual(ids.length)
  expect(visits.addresses).toBeGreaterThanOrEqual(ids.length)
  visits.regions = visits.addresses = 0
  await click(toggle)
  expect(view.element.querySelectorAll('.mobile-agent-row__open')).toHaveLength(1)
  await click(view.element.querySelector('.mobile-agent-row__open')!)
  expect(open).toHaveBeenCalledExactlyOnceWith('session-chosen', expect.objectContaining({
    name: 'Chosen Agent', context: expect.objectContaining({ spaceId: 'original', regionId: 'chosen' }),
    member: { sourceRuntimeId: 'original-runtime', target: {
      reference: { runtimeId: 'original-runtime', spaceId: 'original' }, regionId: 'chosen', runtimeId: 'remote-runtime',
      agentSessionId: 'session-chosen', expectedAdmission: { kind: 'creation', operationId: 'operation-chosen' }, expectedRun: { runId: 'run-chosen' }
    } }
  }))
  expect(visits).toEqual({ regions: 0, addresses: 0 })
  expect(f.client.forwardRpc).toHaveBeenCalledOnce()
  expect(f.submit).not.toHaveBeenCalled()
})
