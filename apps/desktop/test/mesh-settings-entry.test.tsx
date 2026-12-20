// @vitest-environment happy-dom
import { act, useContext } from 'react'
import { expect, it, vi } from 'vitest'
import type { SettingsNavigation as Navigation } from '../src/renderer/src/components/SettingsNavigation'
import { desktopObservationSchema } from '../src/shared/desktop-focus-observation'
import type { AgentMuxDesktopFocusResult } from '@agentmux/core/control'
const entry = vi.hoisted(() => {
  const value = { evaluations: 0, attempts: 0, mode: 'ready' as 'ready' | 'held' | 'failed', release: undefined as (() => void) | undefined,
    navigation: null as React.ContextType<typeof Navigation>,
    load(load: () => Promise<unknown>) {
      value.attempts++
      if (value.mode === 'failed') return Promise.reject(new Error('Private Mesh module unavailable'))
      if (value.mode === 'held') return new Promise((resolve, reject) => { value.release = () => { void load().then(resolve, reject) } })
      return load()
    } }
  Object.assign(globalThis, { __agentmuxMeshEntryFixture: value }); return value
})
vi.mock('../src/renderer/src/components/ProjectRail', async importOriginal => {
  const original = await importOriginal<typeof import('../src/renderer/src/components/ProjectRail')>()
  const { SettingsNavigation } = await import('../src/renderer/src/components/SettingsNavigation')
  return { ...original, ProjectRail: (props: React.ComponentProps<typeof original.ProjectRail>) => {
    entry.navigation = useContext(SettingsNavigation); return <original.ProjectRail {...props} />
  } }
})
import { focusEditorAppFixture as app } from './focus-editor-app-navigation.test'
import { useAppStore } from '../src/renderer/src/store'
import { settingsCatalog } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
async function inspect() {
  const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'inspect.client' })
  if (result.operation !== 'inspect.client') throw Error('The original public client observation is required')
  return desktopObservationSchema.parse(result.observation.desktop)
}
async function ready() { await vi.waitFor(async () => { await act(async () => {}); expect(app.host.querySelector('[data-cluster-page="node"]')).not.toBeNull() }, { timeout: 5000 }) }
async function openNode(field?: string, hostId = 'local') { await act(async () => entry.navigation!.open('network-node', undefined, field, hostId)) }
async function openMesh() { await act(async () => entry.navigation!.open('hosts', undefined, 'mesh-paths')) }
function sameWork(before: ReturnType<typeof useAppStore.getState>) {
  const after = useAppStore.getState()
  expect(after.config).toBe(before.config); expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(after.sessions.find(session => session.id === app.originalAgent.id)!.control).toBe(before.sessions.find(session => session.id === app.originalAgent.id)!.control)
}
it('keeps the Mesh catalog available and retries the original failed field inside actual App', async () => {
  expect(entry.evaluations).toBe(0); entry.mode = 'failed'; entry.attempts = 0
  expect(settingsCatalog.searchResults('Mesh network overview').some(result => result.module.id === 'hosts')).toBe(true)
  expect(settingsCatalog.channelEntries.length).toBeGreaterThan(0); expect(entry.evaluations).toBe(0)
  const before = useAppStore.getState(), controls = [vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'write'), vi.spyOn(api.sessions, 'launchAgent')]
  await openMesh(); await app.until(() => Boolean(app.host.querySelector('[data-settings-editor-state="failed"]')))
  expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'hosts', visible: false, hostId: null })
  expect(app.host.querySelector('[data-settings-target-issue]')).toBeNull()
  expect(app.host.textContent).toContain('Could not open Mesh settings')
  const back = [...app.host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Back to Overview')!
  await act(async () => back.click()); expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'overview', visible: true })
  await openMesh(); await app.settle(); expect(entry.attempts).toBe(1)
  const retry = [...app.host.querySelectorAll<HTMLButtonElement>('[data-settings-editor-state="failed"] button')]
    .find(button => button.textContent === 'Try Again')
  expect(retry).toBeDefined()
  entry.mode = 'held'
  await act(async () => { retry!.focus(); retry!.click() })
  await app.until(() => Boolean(app.host.querySelector('[data-settings-editor-state="loading"]')))
  expect(entry.attempts).toBe(2)
  expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'hosts', visible: false })
  await act(async () => entry.release!())
  const field = () => app.host.querySelector('[data-settings-field="mesh-paths"][data-settings-search-highlight]')
  await app.until(() => Boolean(field()))
  expect(document.activeElement).toBe(field())
  expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'hosts', visible: true })
  expect(controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0]); sameWork(before)
})

it('waits for the actual delayed Host in public Settings navigation and retains its editor draft through hiding and closing', async () => {
  entry.mode = 'held'; entry.attempts = 0
  const previousEvaluations = entry.evaluations
  useAppStore.setState(state => ({ config: { ...state.config!, hosts: [...state.config!.hosts,
    { id: 'mesh-draft', kind: 'ssh', label: 'Original draft device', hostname: 'unprepared.invalid' }] } }))
  const before = useAppStore.getState(); let pending!: Promise<unknown>, settled = false
  await act(async () => { pending = useAppStore.getState().executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'focus',
    target: { kind: 'settings', sectionId: 'hosts', hostId: 'local' }, inputPolicy: 'preserve' }).then(value => { settled = true; return value }) })
  await app.until(() => Boolean(app.host.querySelector('[data-settings-editor-state="loading"]')))
  expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'network-node', visible: false, hostId: null })
  await app.settle(); expect(settled).toBe(false)
  await act(async () => entry.release!()); await ready()
  const receipt = await pending as AgentMuxDesktopFocusResult
  // The original bounded public wait may end before a cold module compiles.
  // Its receipt stays honest; the next original observation reads the real Host.
  expect(receipt.overlays.settingsPage).toMatchObject(receipt.overlays.settingsPage!.visible
    ? { sectionId: 'hosts', hostId: 'local' } : { sectionId: 'network-node', hostId: null })
  expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'hosts', visible: true, hostId: 'local' })
  expect(entry.evaluations).toBe(previousEvaluations + 1)
  await openNode('connection', 'mesh-draft'); await ready()
  const mesh = app.host.querySelector('[data-cluster-page="node"]'), input = app.host.querySelector<HTMLInputElement>('[data-host-name]')!
  expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Unsaved original Mesh name'); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); input.setSelectionRange(2, 9) })
  const attempts = entry.attempts
  await act(async () => entry.navigation!.open('profile')); await app.settle()
  await openNode('connection', 'mesh-draft'); await ready()
  expect(app.host.querySelector('[data-cluster-page="node"]')).toBe(mesh); expect(app.host.querySelector('[data-host-name]')).toBe(input)
  expect(input.value).toBe('Unsaved original Mesh name'); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 9])
  await act(async () => { await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: crypto.randomUUID(), operation: 'focus', target: { kind: 'settings', sectionId: null }, inputPolicy: 'preserve' }) })
  await openNode('connection', 'mesh-draft'); await ready(); expect(app.host.querySelector('[data-host-name]')).toBe(input); expect(input.value).toBe('Unsaved original Mesh name')
  expect(entry.attempts).toBe(attempts); sameWork(before)
})

it('delivers the original incoming field once its delayed Node editor exists', async () => {
  entry.mode = 'held'; entry.attempts = 0
  await openNode('incoming'); await app.until(() => Boolean(app.host.querySelector('[data-settings-editor-state="loading"]')))
  expect(app.host.querySelector('[data-settings-target-issue]')).toBeNull()
  await act(async () => entry.release!()); await ready()
  await app.until(() => Boolean(app.host.querySelector('[data-settings-field="incoming"][data-settings-search-highlight]')))
  const target = app.host.querySelector('[data-settings-field="incoming"]')!
  expect(document.activeElement).toBe(target)
  expect(app.host.querySelector('[data-settings-target-issue]')).toBeNull()
  expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'network-node', visible: true })
})

it('keeps later user focus and a later Settings route ahead of the delayed Node field', async () => {
  entry.mode = 'held'
  await openNode('incoming'); await app.until(() => Boolean(app.host.querySelector('[data-settings-editor-state="loading"]')))
  const later = document.body.appendChild(document.createElement('input')); later.value = 'Later user input'
  try {
    await app.settle(); await act(async () => later.focus())
    await act(async () => entry.release!()); await ready()
    expect(document.activeElement).toBe(later); expect(later.value).toBe('Later user input')
    expect(app.host.querySelector('[data-settings-field="incoming"][data-settings-search-highlight]')).toBeNull()
    await act(async () => entry.navigation!.open('profile')); await app.settle()
    expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'profile', visible: true })
  } finally { later.remove() }
})

it('keeps a later Settings page when the old Node module finishes after navigation', async () => {
  entry.mode = 'held'
  const before = useAppStore.getState()
  await openNode('incoming'); await app.until(() => Boolean(app.host.querySelector('[data-settings-editor-state="loading"]')))
  await act(async () => entry.navigation!.open('profile')); await app.settle()
  await act(async () => entry.release!()); await app.settle()
  expect((await inspect()).overlays.settingsPage).toMatchObject({ sectionId: 'profile', visible: true })
  expect(app.host.querySelector('[data-cluster-page="node"]')).toBeNull()
  sameWork(before)
})

it('carries a Space review through the delayed Node pane to the original SSH receiver without a write', async () => {
  const { meshAccessReviewField } = await import('../src/renderer/src/components/SettingsNavigation')
  entry.mode = 'held'
  const host = { id: 'mesh-receiver', runtimeId: 'receiver-runtime', kind: 'ssh' as const, label: 'Office', hostname: 'office.invalid' }
  await act(async () => {
    useAppStore.setState(state => ({ config: { ...state.config!, hosts: [...state.config!.hosts, host] } }))
  })
  const before = useAppStore.getState()
  const owner = { runtimeId: host.runtimeId, ownerInstanceId: 'original-instance' }
  const domain = 'office-mesh'
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async method => {
    if (method === 'mesh.networks') return { owner, networks: [{ domain, mode: 'signed' }] } as never
    throw new Error('Receiver is temporarily unavailable')
  })
  await openNode(meshAccessReviewField(domain, { hostId: host.id, runtimeId: host.runtimeId, fingerprint: 'sha256:' + 'a'.repeat(64) }), host.id)
  await app.until(() => Boolean(app.host.querySelector('[data-settings-editor-state="loading"]')))
  await act(async () => entry.release!())
  await ready()
  await app.until(() => Boolean(app.host.querySelector('[data-mesh-settings] [role="alert"]')))
  expect(call).toHaveBeenCalledWith('settings.mesh.inspect', {
    target: { hostId: host.id, expectedRuntimeId: host.runtimeId }, domain, observationOnly: true
  }, expect.objectContaining({ expectedOwner: owner }))
  expect(call.mock.calls.some(([method]) => method === 'settings.mesh.configure')).toBe(false)
  expect(app.host.querySelector('[data-settings-target-issue]')).toBeNull()
  sameWork(before)
})
