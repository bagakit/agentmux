// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMoteApp, moteClick, settleMoteApp, type MoteAppFixture } from './fixtures/mote-app'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { defaultAgent, defaultTab, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'

vi.mock('../src/renderer/src/components/EditorPane', () => ({
  EditorPane: () => createElement('div', { 'data-original-editor': true }),
}))

let app: MoteAppFixture
const settings = () => document.querySelector<HTMLElement>('.mote-quick-mode-dialog')
const button = (root: ParentNode, name: string) => {
  const item = [...root.querySelectorAll<HTMLButtonElement>('button')]
    .find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name)
  expect(item, name).toBeDefined()
  return item!
}

beforeEach(() => {
  app = createMoteApp()
  useAppStore.setState({ toolsOpen: true, explorerCollapsed: { [scratchWorkspace.id]: false } })
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
})
afterEach(async () => {
  await app.dispose()
  vi.useRealTimers()
  useLauncherState.setState({ drafts: {} })
})

async function openProfile() {
  await app.mount()
  const profileTab = document.querySelector<HTMLButtonElement>('[role="tab"][data-surface-mode="profile"]')
  expect(profileTab).not.toBeNull()
  await moteClick(profileTab!)
  const profile = document.querySelector<HTMLElement>('[aria-label="Mote profile"][role="tabpanel"]')
  expect(profile).not.toBeNull()
  return profile!
}

it('Mote interaction returns settings focus to the exact entry', async () => {
  const profile = await openProfile()
  const before = useAppStore.getState(), save = vi.spyOn(api.motePreferences, 'save')
  const identity = profile.querySelector('[aria-label="Mote identity"]')!
  const overview = button(identity, 'Mote settings')
  expect(profile.querySelectorAll('[data-mote-settings-entry="settings"]')).toHaveLength(1)
  expect(profile.querySelectorAll('[aria-label="Edit behavior settings"]')).toHaveLength(1)
  expect(profile.querySelector('.mote-quick-mode__current')?.textContent).toContain('Current conversation')
  expect(profile.querySelector('.mote-quick-mode__current')?.matches('button, [tabindex]')).toBe(false)
  expect(profile.querySelector('.mote-heartbeat__identity')).toBeNull()
  const priority = profile.querySelector<HTMLButtonElement>('[data-mote-settings-entry="priority"]')!
  const care = button(profile, 'Automatic care')

  for (const entry of [overview, priority, care]) {
    button(identity, 'Edit profile').focus()
    await moteClick(entry)
    const dialog = settings()!
    expect(dialog).not.toBeNull()
    if (entry === priority) expect(dialog.querySelector('details.mote-settings__priority')?.hasAttribute('open')).toBe(true)
    if (entry === care) expect(dialog.querySelector('.mote-quick-mode-dialog__body')?.firstElementChild?.className).toBe('mote-quick-mode__heartbeat')
    await moteClick(button(dialog, 'Cancel'))
    expect(settings()).toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(entry))
  }
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(save).not.toHaveBeenCalled()
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.stop).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
})

it('Mote interaction keeps focus stable while profile details load', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const savedProfile = '# Mote\n\nOriginal research profile.\n'
  vi.spyOn(api.files, 'readPublic').mockImplementation(async params => {
    const originalRoot = scratchTopicDirectoryName(PMO_TEAMS_TOPIC_ID)
    const path = originalRoot + '/' + params.path
    const resource = { ...params.expectedResource, zoneId: params.zoneId, zonePath: scratchWorkspace.path + '/' + originalRoot, path }
    if (params.path !== 'topic.md') return { resource, result: { status: 'deleted' } }
    await held
    return { resource, result: { status: 'read', document: { path, content: savedProfile, revision: 'sha256:' + 'a'.repeat(64) } } }
  })
  const profile = await openProfile()
  const entry = button(profile, 'Edit profile')
  await moteClick(entry)
  const dialog = document.querySelector<HTMLElement>('.mote-profile-dialog')!
  const name = dialog.querySelector<HTMLInputElement>('[aria-label="Mote name"]')!
  const cancel = button(dialog, 'Cancel')
  expect(name.disabled).toBe(true)
  expect(document.activeElement).toBe(dialog.querySelector('h2'))
  cancel.focus()
  await act(async () => release())
  await settleMoteApp()
  await vi.waitFor(() => expect(name.value, dialog.textContent ?? '').toBe('Mote'))
  expect(name.disabled).toBe(false)
  expect(document.activeElement).toBe(cancel)
  await moteClick(cancel)
  await vi.waitFor(() => expect(document.activeElement).toBe(entry))
})

it('Mote interaction bounds conflicting heartbeat reads and can refresh the original arrangement', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(10_000)
  const topic = moteTopics[0]!
  const main = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id,
    groupId: 'mote-group', tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
  const sourceRevision = 5, documentRevision = 'sha256:' + 'a'.repeat(64)
  const schedule: ContinuousProgressLoop = { loopId: 'original-heartbeat', hostId: main.hostId,
    agentSessionId: main.sessionId, providerId: defaultAgent.providerId, workspacePath: defaultAgent.workspacePath,
    everyMs: 1_800_000, intervalMs: 1_800_000, prompt: 'Original guidance', revision: sourceRevision, status: 'active', nextCheckAt: 60_000,
    creationOperationId: 'original-heartbeat-operation', futureIntentId: 'original-heartbeat-intent',
    managedSource: { sourceId: 'original-mote', revision: 'legacy:' + documentRevision } }
  const path = topic.directoryPath.slice(scratchWorkspace.path.length + 1) + '/MOTE.md'
  const read = vi.spyOn(api.motePreferences, 'read').mockImplementation(async ({ target }) => ({
    target, kind: 'quick', status: 'ready', main: true, issue: null,
    defaults: { executorId: 'fixture', conversation: main, presence: { enabled: true, intervalMs: 1_800_000 } },
    source: { resource: { ...target.expectedResource, zoneId: target.zoneId, zonePath: topic.directoryPath, path },
      result: { status: 'read', document: { path, content: 'Original settings', revision: documentRevision } } },
    choices: null, maintenance: { status: 'active', schedule, issue: null }
  }))
  let inspectedRevision = sourceRevision, conflictingInspects = 0
  const inspect = vi.spyOn(api.schedule, 'inspect').mockImplementation(async () => {
    // Bound the fixture too: the pre-fix implementation would otherwise spin forever.
    if (inspectedRevision !== schedule.revision && ++conflictingInspects > 3) return new Promise<never>(() => {})
    return { schedule: { ...schedule, revision: inspectedRevision }, executionScope: 'connected-host' }
  })
  const profile = await openProfile()
  const care = button(profile, 'Automatic care'), refresh = button(profile, 'Refresh actual schedule')
  await vi.waitFor(() => expect(care.dataset.moteCare, profile.querySelector('.mote-heartbeat__issue')?.textContent ??
    `prefs=${read.mock.calls.length}, inspect=${inspect.mock.calls.length}`).toBe('active'))
  expect(inspect).toHaveBeenCalledWith({ scheduleId: schedule.loopId }, main.hostId)
  const readCount = read.mock.calls.length, inspectCount = inspect.mock.calls.length
  expect(readCount).toBeGreaterThan(0)
  const initial = useAppStore.getState()
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const expectCalls = (sourceReads: number, scheduleInspects: number) => {
    expect(read).toHaveBeenCalledTimes(readCount + sourceReads)
    expect(inspect).toHaveBeenCalledTimes(inspectCount + scheduleInspects)
  }

  inspectedRevision = 4
  await advance(5_000)
  expectCalls(1, 2)
  expect(care.dataset.moteCare).toBe('unknown')
  expect(profile.querySelector('.mote-heartbeat__issue')?.textContent).toContain('The original arrangement changed')
  expect(refresh.disabled).toBe(false)
  await advance(4_000)
  expectCalls(1, 2)
  await advance(1_000)
  expectCalls(2, 3)
  expect(care.dataset.moteCare).toBe('unknown')

  inspectedRevision = sourceRevision
  await moteClick(refresh)
  expectCalls(3, 4)
  expect(care.dataset.moteCare).toBe('active')
  expect(profile.querySelector('.mote-heartbeat__issue')).toBeNull()
  expect(useAppStore.getState().tabs).toBe(initial.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(initial.agentComposerDrafts)
  expect(app.launch).not.toHaveBeenCalled()
  expect(app.stop).not.toHaveBeenCalled()
  expect(app.send).not.toHaveBeenCalled()
})
