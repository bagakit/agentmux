// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { MoteDialoguePage } from '@agentmux/core/mote-dialogue'
import { createMoteApp, moteType } from './fixtures/mote-app'
import { defaultAgent, defaultTab, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { requestPmoTeamsTopicFloatingOpen } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { originalTopicAddress } from '../src/shared/space-addresses'
import { captureDesktopInput, desktopInputPreserved } from '../src/renderer/src/lib/desktop-presentation'
import { addWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs'

async function inspectInput(requestId: string) {
  const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId, operation: 'inspect.client' })
  if (result.operation !== 'inspect.client') throw new Error('Expected original client inspection')
  return result.observation.desktop.input
}

function deferRole() {
  type Role = { revision: string; reference: NonNullable<MoteDialoguePage['main']['current']> } | null
  let settle!: (value: Role) => void
  const result = new Promise<Role>(resolve => { settle = resolve })
  return { result, settle }
}

it('observes only the current confirmed Main source as the same shared Mote editor changes Agent occurrences', async () => {
  const initialized = await useAppStore.getState().initialize(); initialized?.()
  const app = createMoteApp()
  const topic = moteTopics[0]!
  const reference = { hostId: defaultAgent.control.hostId, sessionId: defaultAgent.control.agentSessionId,
    displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group', tabId: defaultTab.id,
    regionId: defaultTab.layout.activeRegionId }
  const moved = { ...reference, regionId: 'same-agent-second-region' }
  const split = addWorkbenchRegion(defaultTab, reference.regionId, 'right', {
    kind: 'agent', phase: 'attached', workspaceId: scratchWorkspace.id, regionId: moved.regionId, sessionId: defaultAgent.id
  })
  const target = originalTopicAddress(scratchWorkspace, topic, {})!
  const initialRole = deferRole(), unavailableRole = deferRole(), updatedRole = deferRole()
  let role = initialRole
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => ({})
  })
  const reader = vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target: original }) => {
    expect(original.spaceId).toBe(target.spaceId)
    const answer = await role.result
    if (!answer) throw new Error('The original role source could not be read')
    return { main: { target: original, identity: { hostId: scratchWorkspace.hostId, moteId: topic.id }, status: 'ready', resource: null,
      documentRevision: answer.revision, roleRevision: answer.revision, current: answer.reference, issue: null },
      links: [], incarnation: 'original-links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null } satisfies MoteDialoguePage
  })
  vi.spyOn(api.moteDialogue, 'inspectRecovery').mockResolvedValue({ operation: null } as never)
  vi.spyOn(api.moteDialogue, 'ensureRecovery').mockRejectedValue(Error('Isolated original recovery boundary'))
  vi.spyOn(api.motePreferences, 'read').mockResolvedValue({ status: 'unconfirmed', issue: null, source: null,
    choices: { executors: [], conversations: [], destinations: [] }, defaults: {} } as never)
  const editor = () => app.panel().querySelector<HTMLElement>('.mote-composer-surface .tiptap')!
  const noOwner = { provenance: 'observed', scope: 'floating', ownerKind: 'composer', connected: true, inert: false,
    tabId: null, regionId: null, sessionId: null }
  const confirmedOwner = { ...noOwner, tabId: reference.tabId, regionId: reference.regionId, sessionId: defaultAgent.id }
  async function publishRoleFile(version: string, next: ReturnType<typeof deferRole>) {
    const previousReads = reader.mock.calls.length
    role = next
    vi.mocked(api.scratch.readTopic).mockResolvedValue({ ...topic, quickMode: { status: 'saved', version, defaults: {} } })
    await act(async () => useAppStore.getState().refreshScratchTopics(scratchWorkspace.id, true, topic.id))
    await vi.waitFor(() => expect(reader.mock.calls.length).toBeGreaterThan(previousReads))
  }
  try {
    await app.mount()
    await act(async () => requestPmoTeamsTopicFloatingOpen({ targetTopicId: topic.id }))
    await vi.waitFor(() => expect(app.panel().querySelector('.mote-start[data-mode=reading]')).not.toBeNull())
    const originalEditor = editor()
    expect(originalEditor.closest('[data-workbench-region-id]')).toBeNull()
    await moteType(originalEditor, 'Keep the original Main draft')
    const before = captureDesktopInput(useAppStore.getState().tabs)
    expect(before.element).toBe(originalEditor)
    expect(await inspectInput('composer-role-unconfirmed')).toMatchObject({ ...noOwner, visible: true })

    await act(async () => initialRole.settle({ revision: 'first-role', reference }))
    await vi.waitFor(async () => expect(await inspectInput('composer-role-confirmed')).toMatchObject({ ...confirmedOwner, visible: true }))
    const after = captureDesktopInput(useAppStore.getState().tabs)
    expect(after.element).toBe(originalEditor)
    expect(desktopInputPreserved(before, after)).toBe(false)
    expect(desktopInputPreserved(after, captureDesktopInput(useAppStore.getState().tabs))).toBe(true)

    // A shared editor already has an exact address, even with many other open Tabs.
    function readsFor(extraTabs: number) {
      const reads: PropertyKey[] = []
      const tabs: Record<string, typeof defaultTab> = {}
      for (let index = 0; index < extraTabs; index++) {
        const id = 'unrelated-' + index
        tabs[id] = { ...defaultTab, id }
      }
      tabs[defaultTab.id] = defaultTab
      const observed = captureDesktopInput(new Proxy(tabs, {
        ownKeys: target => { reads.push('enumerate'); return Reflect.ownKeys(target) },
        get: (target, key) => { reads.push(key); return Reflect.get(target, key) }
      }))
      expect(observed.fact).toMatchObject(confirmedOwner)
      return reads
    }
    const directReads = readsFor(0)
    expect(new Set(directReads)).toEqual(new Set([defaultTab.id]))
    expect(readsFor(1024)).toEqual(directReads)

    await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [defaultTab.id]: split } })))
    await publishRoleFile('unavailable-role-file', unavailableRole)
    expect(await inspectInput('composer-while-role-refresh-pending')).toMatchObject(confirmedOwner)
    await act(async () => unavailableRole.settle(null))
    expect(await inspectInput('composer-role-source-unavailable')).toMatchObject(noOwner)
    expect(document.activeElement).toBe(originalEditor)

    await publishRoleFile('moved-role-file', updatedRole)
    expect(await inspectInput('composer-while-new-role-pending')).toMatchObject(noOwner)
    await act(async () => updatedRole.settle({ revision: 'moved-role', reference: moved }))
    expect(await inspectInput('composer-before-admitting-moved-source')).toMatchObject(noOwner)
    expect(document.activeElement).toBe(originalEditor)

    const discussion = app.panel().querySelector<HTMLButtonElement>('[role="tab"][data-surface-mode="discussion"]')!
    await act(async () => discussion.click())
    await vi.waitFor(async () => expect(await inspectInput('composer-moved-role-confirmed')).toMatchObject({
      ...confirmedOwner, regionId: moved.regionId
    }))
    expect(editor()).toBe(originalEditor)
    expect(document.activeElement).toBe(originalEditor)
    expect(originalEditor.textContent).toBe('Keep the original Main draft')
    expect(desktopInputPreserved(after, captureDesktopInput(useAppStore.getState().tabs))).toBe(false)
    expect(app.launch).not.toHaveBeenCalled()
    expect(app.stop).not.toHaveBeenCalled()
  } finally {
    for (const pending of [initialRole, unavailableRole, updatedRole]) pending.settle(null)
    await app.dispose()
  }
})
