// @vitest-environment happy-dom
import { act } from 'react'
import { chooseField } from './helpers/selection-field'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxHostExecutorOwner } from '@agentmux/core'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'
import type { AppConfig, HostExecutorConfiguration } from '../src/shared/contracts'
const dom = composerDOM()
let directory: string, config: AppConfig, owner: AgentMuxHostExecutorOwner
let release: () => void, receipt: HostExecutorConfiguration | undefined
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'amux-host-registration-'))
  config = await api.config.get()
  const catalog = await api.providers.list()
  owner = new AgentMuxHostExecutorOwner({ path: join(directory, 'executors.json'), runtimeId: 'controlled-runtime', catalog: () => catalog })
  useAppStore.setState({ config, providerCatalog: catalog, providerCatalogsByHost: { local: catalog }, activeWorkspaceId: null, hostExecutorInventories: {},
    detectExecutors: vi.fn(async () => {}), discoverHostExecutors: vi.fn(async () => {}) })
  receipt = undefined
  let first = true
  const pending = new Promise<void>(done => { release = done })
  vi.spyOn(api.executors, 'register').mockImplementation(async (hostId, input) => {
    const result = { ...await owner.configure(input), routeHostId: hostId }
    if (first) { first = false; receipt = result; await pending }
    return result
  })
})
afterEach(async () => { await act(async () => { release(); await Promise.allSettled(vi.mocked(api.executors.register).mock.results.map(result => result.value)) }); await rm(directory, { recursive: true, force: true }) })
async function fill(label: string, value: string) {
  const node = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="Host Executor ${label}"]`)!
  expect(node).not.toBeNull()
  await act(async () => {
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const field = (label: string) => dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="Host Executor ${label}"]`)!
const submit = () => dom.click('.settings-host-executor-actions .primary-button')
async function waitForReceipt() {
  for (let i = 0; i < 100 && !receipt; i++) await act(async () => { await new Promise(done => setTimeout(done, 5)) })
  expect(receipt, 'The actual Core registry write completed before its delayed API reply').toBeDefined()
}
async function mount() {
  await dom.render(<SettingsPanel initialSection="agents" onClose={() => {}} />)
  await act(async () => {
    const scope = dom.container.querySelector<HTMLButtonElement>('[aria-label="Executor configuration scope"]')!
    await chooseField(scope, 'host')
  })
  await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === 'Register command')!.click())
  await fill('ID', 'controlled-wrapper'); await fill('name', 'Captured registration')
  await fill('command', '/bin/sh'); await fill('arguments', '-c "printf literal"'); await fill('environment', '{"LITERAL":"$HOME stays literal"}')
}
it('preserves every later registration field through the actual Settings -> API -> Core receipt', async () => {
  await mount(); const argsNode = field('arguments')
  await submit(); await waitForReceipt()
  await fill('ID', 'later-wrapper'); await fill('name', 'Later authored name'); await fill('command', '/bin/echo')
  await fill('arguments', '"later literal" ""'); await fill('environment', '{"LATER":"not submitted"}')
  const providers = useAppStore.getState().providerCatalog
  await act(async () => { const select = dom.container.querySelector<HTMLSelectElement>('[aria-label="Host Executor Provider"]')!; select.value = providers[1]!.id; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await dom.click('.settings-host-executor-actions input[type="checkbox"]')
  await act(async () => release())
  expect(field('arguments')).toBe(argsNode); expect(field('arguments').value).toBe('"later literal" ""')
  expect(field('environment').value).toBe('{"LATER":"not submitted"}')
  expect(field('ID').value).toBe('later-wrapper'); expect(field('name').value).toBe('Later authored name'); expect(field('command').value).toBe('/bin/echo')
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Host Executor Provider"]')!.value).toBe(providers[1]!.id)
  expect(dom.container.querySelector<HTMLInputElement>('.settings-host-executor-actions input')!.checked).toBe(false)
  expect(dom.container.textContent).toContain('Your later edits are not registered yet')
  const disk = JSON.parse(await readFile(join(directory, 'executors.json'), 'utf8'))
  expect(disk.executors['controlled-wrapper']).toMatchObject({ label: 'Captured registration', command: '/bin/sh', args: ['-c', 'printf literal'], env: { LITERAL: '$HOME stays literal' } })
  expect(disk.executors).not.toHaveProperty('later-wrapper')
  expect(api.executors.register).toHaveBeenCalledOnce()
})
it('uses only the original acknowledged revision for later explicit same-target edits and preserves a conflict', async () => {
  await mount(); await submit(); await waitForReceipt()
  await fill('arguments', '"second literal"'); await act(async () => release())
  const originalRevision = receipt!.executor.configRevision
  await submit()
  await act(async () => { await vi.mocked(api.executors.register).mock.results[1]!.value })
  expect(vi.mocked(api.executors.register).mock.calls[1]![1].expectedRevision).toBe(originalRevision)
  expect(field('arguments')).toBeNull()
  const calls = vi.mocked(api.executors.register).mock.calls
  const second = await vi.mocked(api.executors.register).mock.results[1]!.value
  await owner.configure({ ...calls[1]![1], expectedRevision: second.executor.configRevision, config: { ...calls[1]![1].config, label: 'External writer' } })
  await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === 'Register command')!.click())
  await fill('name', 'Keep my conflicting draft'); await submit()
  await act(async () => { await vi.mocked(api.executors.register).mock.results[2]!.value.catch(() => {}) })
  expect(field('name').value).toBe('Keep my conflicting draft')
  expect(dom.container.querySelector('[role="alert"]')!.textContent).toContain('configuration changed')
  expect(api.executors.register).toHaveBeenCalledTimes(3)
  expect(vi.mocked(api.executors.register).mock.calls[2]![1].expectedRevision).toBe(second.executor.configRevision)
})
it('closes an unchanged submission and retains its literal values when reopened', async () => {
  await mount(); await submit(); await waitForReceipt(); await act(async () => release())
  expect(field('arguments')).toBeNull()
  await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === 'Register command')!.click())
  expect(field('arguments').value).toBe('-c "printf literal"')
  expect(field('environment').value).toBe('{"LITERAL":"$HOME stays literal"}')
})

it.each(['label', 'connection'] as const)('binds an acknowledged revision to the execution target, independent of a %s change', async change => {
  await mount(); await submit(); await waitForReceipt()
  await fill('arguments', 'later'); await act(async () => release())
  await act(async () => {
    const current = useAppStore.getState().config!
    useAppStore.setState({ config: { ...current, hosts: current.hosts.map((host, i) => i ? host : change === 'label'
      ? { ...host, label: 'A display rename' } : { id: host.id, label: host.label, kind: 'ssh', hostname: 'another-host.invalid' }) } })
  })
  if (change === 'connection') {
    await dom.click('[aria-label="Host executors"] .settings-pane-toolbar .small-button')
    expect(field('arguments').value).toBe('')
    expect(field('environment').value).toBe('{}')
    await act(async () => { useAppStore.setState({ config }) })
    expect(field('arguments').value).toBe('later')
  }
  await submit()
  await act(async () => { await vi.mocked(api.executors.register).mock.results[1]!.value.catch(() => {}) })
  expect(vi.mocked(api.executors.register).mock.calls[1]![1].expectedRevision).toBe(receipt!.executor.configRevision)
  expect(field('arguments')).toBeNull()
})

it('retains the original draft and never replays a write whose response is unavailable', async () => {
  vi.mocked(api.executors.register).mockImplementationOnce(async (_hostId, input) => {
    await owner.configure(input)
    throw new Error('Original registration response unavailable')
  })
  await mount(); await submit()
  await act(async () => { await vi.mocked(api.executors.register).mock.results[0]!.value.catch(() => {}) })
  expect(field('arguments').value).toBe('-c "printf literal"')
  expect(field('environment').value).toBe('{"LITERAL":"$HOME stays literal"}')
  expect(dom.container.querySelector('[role="alert"]')!.textContent).toContain('Original registration response unavailable')
  expect(api.executors.register).toHaveBeenCalledOnce()
  expect(JSON.parse(await readFile(join(directory, 'executors.json'), 'utf8')).executors['controlled-wrapper']).toBeDefined()
})

it('keeps command and environment on the original Host and binds late catalog choices to the submitted Provider', async () => {
  const providers = useAppStore.getState().providerCatalog
  const hosts: AppConfig['hosts'] = [...config.hosts, { kind: 'ssh', id: 'remote', label: 'B', hostname: 'example.invalid' }]
  useAppStore.setState({ config: { ...config, hosts } })
  await mount()
  const switchHost = async (id: string) => act(async () => {
    const select = dom.container.querySelector<HTMLSelectElement>('[aria-label="Executor Host"]')!
    select.value = id
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await switchHost('remote')
  expect(field('ID').value).toBe('')
  expect(field('environment').value).toBe('{}')
  await submit()
  expect(api.executors.register).not.toHaveBeenCalled()
  await act(async () => { useAppStore.setState({ providerCatalogsByHost: { local: providers, remote: [providers[1]!] } }) })
  expect(field('Provider').value).toBe(providers[1]!.id)
  await fill('ID', 'remote-wrapper'); await fill('name', 'Remote'); await fill('command', '/bin/sh')
  await submit(); await waitForReceipt()
  expect(api.executors.register).toHaveBeenCalledWith('remote', expect.objectContaining({
    config: expect.objectContaining({ providerId: providers[1]!.id, env: {} })
  }))
  await act(async () => release())
  await switchHost('local')
  expect(field('ID').value).toBe('controlled-wrapper')
  expect(field('environment').value).toContain('LITERAL')
})

it('starts registration on the Provider chosen in Manage', async () => {
  const catalog = useAppStore.getState().providerCatalog.slice(0, 2)
  vi.spyOn(api.providers, 'forHost').mockResolvedValue({ routeHostId: 'local', catalog, runtimeId: null, observedAt: 1 })
  await dom.render(<SettingsPanel onClose={() => {}} />)
  await dom.click('nav [data-settings-target="agents:providers"]')
  await dom.click(`[aria-label="Manage ${catalog[1]!.label} executors"]`)
  await dom.click('[aria-label="Host executors"] .settings-pane-toolbar .small-button')
  expect(field('Provider').value).toBe(catalog[1]!.id)
  await fill('ID', 'managed-wrapper'); await fill('name', 'Managed'); await fill('command', '/bin/sh')
  await submit(); await waitForReceipt()
  expect(api.executors.register).toHaveBeenCalledWith('local', expect.objectContaining({
    config: expect.objectContaining({ providerId: catalog[1]!.id })
  }))
})

it('retires a replaced route’s catalog and a manual refresh superseded by a store publication', async () => {
  const catalog = useAppStore.getState().providerCatalog
  const refresh = vi.spyOn(api.providers, 'forHost').mockResolvedValue({ routeHostId: 'local', catalog: [catalog[0]!], runtimeId: null, observedAt: 1 })
  await mount()
  await act(async () => { useAppStore.setState({ config: { ...config, hosts: [
    { id: 'local', label: 'Replaced', kind: 'ssh', hostname: 'new.invalid' }
  ] } }) })
  await dom.click('[aria-label="Host executors"] .settings-pane-toolbar .small-button')
  expect(field('Provider').value).toBe('')
  const reload = () => act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Refresh Providers')!.click())
  await reload()
  expect(field('Provider').value).toBe(catalog[0]!.id)
  let releaseCatalog!: () => void
  refresh.mockImplementationOnce(() => new Promise(resolve => {
    releaseCatalog = () => resolve({ routeHostId: 'local', catalog: [catalog[0]!], runtimeId: null, observedAt: 2 })
  }))
  await reload()
  await act(async () => { useAppStore.setState({ providerCatalogsByHost: { local: [catalog[1]!] } }) })
  expect(field('Provider').value).toBe(catalog[1]!.id)
  await act(async () => releaseCatalog())
  expect(field('Provider').value).toBe(catalog[1]!.id)
})
