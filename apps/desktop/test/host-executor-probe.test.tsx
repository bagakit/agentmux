// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'
import { HostExecutorSettings } from '../src/renderer/src/components/settings/HostExecutorSettings'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import type { HostConfig } from '../src/shared/contracts'

const dom = composerDOM()
const remote: HostConfig = { kind: 'ssh', id: 'remote', hostname: 'other.invalid', label: 'Other Host' }
const config = { ...composerConfig, hosts: [...composerConfig.hosts, remote] }
const workspace = config.workspaces[0]!.path
const executor = { executorId: 'shared', label: 'Tools', providerId: 'example', command: 'tools', source: 'configured' as const,
  configRevision: 'original', availability: 'available' as const }
type Target = AgentMuxRpcParams<'agent.provider.probe'>
type Reply = AgentMuxRpcResult<'agent.provider.probe'>
function observation({ hostId, ...target }: Target): Reply {
  return { ...target, routeHostId: hostId, providerId: executor.providerId, handshake: { protocolVersion: 1,
    sessions: { list: true, resume: true, load: false, close: false, additionalDirectories: false },
    prompt: { image: false, audio: false, embeddedContext: false } },
    service: { stage: 'session/list', state: 'authentication-required', rpcCode: -32000 } }
}
function inventory(host: HostConfig, revision = 'original', terminalOnly = false) {
  return { input: host, state: 'ready' as const, result: { routeHostId: host.id, runtimeId: 'runtime-' + host.id,
    executors: [{ ...executor, configRevision: revision, ...(terminalOnly ? { terminalOnly: true as const } : {}) }] } }
}
beforeEach(() => {
  useAppStore.setState({ config, hostExecutorInventories: Object.fromEntries(config.hosts.map(host => [host.id, inventory(host)])) })
})
const open = (hostId = 'local') => dom.render(<HostExecutorSettings config={config} active destination={{ hostId, executorId: executor.executorId }} />)
const check = () => dom.click('.host-executor-probe button')
const result = () => dom.container.querySelector('.host-executor-probe [role="status"]')!.textContent
async function path(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('.host-executor-probe input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('checks just the chosen configuration and separates the handshake from list authentication and recovery', async () => {
  const probe = vi.spyOn(api.providers, 'probe').mockImplementation(async input => observation(input))
  const unrelated = Array.from({ length: 1024 }, (_, i) => composerSession('unrelated-' + i))
  const save = vi.spyOn(api.config, 'save')
  await open()
  await path(workspace)
  await act(async () => useAppStore.setState({ sessions: unrelated }))
  expect(probe).not.toHaveBeenCalled()
  await check()
  expect(probe.mock.calls).toEqual([[{ hostId: 'local', runtimeId: 'runtime-local', executorId: 'shared', configRevision: 'original', workspacePath: workspace }]])
  expect(result()).toContain('ACP v1')
  expect(result()).toContain('Sign in on this Host')
  expect(result()).toContain('Resume')
  expect(result()).toContain('No Session was resumed')
  expect(save).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toBe(unrelated)
  expect(dom.draft()).toBe('Keep my draft')
  await open(remote.id)
  expect(result()).toBe('')
  expect(dom.container.querySelectorAll('.host-executor-probe option')).toHaveLength(0)
  await path(workspace)
  await check()
  expect(probe.mock.calls[1]![0]).toMatchObject({ hostId: remote.id, runtimeId: 'runtime-remote' })
  await act(async () => useAppStore.setState({ hostExecutorInventories: { remote: inventory(remote, 'changed') } }))
  expect(result()).toBe('')
  await path(workspace)
  await check()
  expect(probe.mock.calls[2]![0].configRevision).toBe('changed')
})

it('retires a pending reply even when returning to the same directory and allows targeted retries', async () => {
  let resolve!: (value: Reply) => void
  const pending = new Promise<Reply>(done => { resolve = done })
  const probe = vi.spyOn(api.providers, 'probe').mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error('Route unavailable'))
    .mockImplementationOnce(async input => ({ ...observation(input), handshake: null,
      service: { state: 'unconfirmed', stage: 'initialize', reason: 'response-timeout' } }))
    .mockImplementationOnce(async input => ({ ...observation(input), providerId: 'other' }))
    .mockImplementationOnce(async input => ({ ...observation(input), service: { stage: 'session/list', state: 'ready' } } as Reply))
  await open()
  await path(workspace)
  await check()
  await path(workspace + '/other')
  await path(workspace)
  await check()
  await act(async () => resolve(observation(probe.mock.calls[0]![0])))
  expect(result()).toContain('Route unavailable')
  await check()
  expect(result()).toContain('Handshake · The reply timed out')
  expect(result()).not.toContain('ACP v1')
  await check()
  expect(result()).toContain('another target')
  await check()
  expect(result()).toContain('Available')
  expect(probe).toHaveBeenCalledTimes(5)
  await act(async () => useAppStore.setState({ hostExecutorInventories: { local: inventory(config.hosts[0]!, 'wrapper', true) } }))
  expect(dom.container.querySelector('.host-executor-probe button')).toBeNull()
  expect(dom.container.textContent).toContain('Terminal only')
})
