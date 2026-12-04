// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { projectConversationRecords } from '@agentmux/core/conversation'
import type { AgentTimelineItem } from '@agentmux/core'
import type { AgentSessionNameMetadata } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { createFocusAgentDirectorySelector } from '../src/renderer/src/lib/focus-agent-directory'
import { agentContextForRecordFacts, createFocusProjectionSelector, focusRecordFacts } from '../src/renderer/src/lib/focus-context'
import { sessionNameMetadataRecord } from '../src/renderer/src/lib/session-name-metadata'
import { workbenchTabDisplayName } from '../src/renderer/src/lib/workbench-tab-presentation'
import { useWorkbenchRegionLabels, useWorkbenchTabNameMetadata, useWorkbenchTabRecord, useWorkbenchTabSessions } from '../src/renderer/src/lib/workbench-session-subscriptions'
import { createWorkbenchTab, type WorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { FocusNavigationPreview } from '../src/renderer/src/components/FocusNavigationPreview'
import { useAppStore } from '../src/renderer/src/store'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

function Labels({ tab }: { tab: WorkbenchTab }) {
  const sessions = useWorkbenchTabSessions(tab), metadata = useWorkbenchTabNameMetadata(tab), regions = useWorkbenchRegionLabels(tab)
  const names = useWorkbenchTabRecord('agentNames', tab), timelines = useWorkbenchTabRecord('timelines', tab)
  return <div data-names={tab.id}>
    <span data-tab-name>{workbenchTabDisplayName(tab, sessions, names, timelines, metadata)}</span>
    <span data-region-name>{regions[tab.layout.activeRegionId]}</span>
  </div>
}

it('keeps the original directory title when Tab, Region and Focus receive a later history window', async () => {
  const initial = useAppStore.getState(), active = composerSession('desktop-alias')
  const original = { ...active, label: 'Codex · Original project', control: { ...active.control, agentSessionId: 'canonical' } }
  const other = { ...composerSession('other-placement'), label: 'Configuration fallback', hostId: 'remote',
    control: { ...active.control, hostId: 'remote', agentSessionId: 'canonical', run: { runId: 'remote-run' } } }
  const tab = createWorkbenchTab('named-tab', { kind: 'agent', phase: 'attached', regionId: 'region', workspaceId: 'workspace', sessionId: original.id })
  const descriptor: AgentSessionNameMetadata = { hostId: original.hostId, agentSessionId: original.control.agentSessionId,
    providerId: original.providerId, executorId: original.executorId, workspacePath: original.workspacePath,
    state: 'active', label: original.label, promptTitle: 'Review the original work' }
  const foreign = { ...descriptor, hostId: 'unrelated-host', promptTitle: 'Foreign Session title' }
  useAppStore.setState({ config: composerConfig, sessions: [original, other], timelines: {}, agentNames: {},
    sessionNameMetadata: sessionNameMetadataRecord([foreign]), tabs: { [tab.id]: tab } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const history = vi.spyOn(api.sessions, 'timeline'), batch = vi.spyOn(api.sessions, 'timelineObservations')
  const container = document.createElement('div'); document.body.append(container)
  const root = createClientUiRoot(container)
  const tabName = () => container.querySelector('[data-tab-name]')!.textContent
  const regionName = () => container.querySelector('[data-region-name]')!.textContent
  const focusName = () => container.querySelector(`[data-preview-session="${original.id}"] strong`)!.textContent
  const directory = createFocusAgentDirectorySelector()
  const directoryRow = (hostId = original.hostId) => directory(useAppStore.getState()).find(row => row.hostId === hostId)!
  const names = () => [tabName(), regionName(), focusName(), directoryRow().name]
  try {
    await act(async () => root.render(<><Labels tab={tab} /><FocusNavigationPreview /></>))
    expect(names()).toEqual(Array(4).fill(original.label))
    const unaffectedDirectoryRow = directoryRow(other.hostId)
    const select = createFocusProjectionSelector(), before = select(useAppStore.getState())

    await act(async () => useAppStore.setState(state => ({ sessionNameMetadata: sessionNameMetadataRecord([foreign, descriptor], state.sessionNameMetadata) })))
    expect(names()).toEqual(Array(4).fill(descriptor.promptTitle))
    expect(directoryRow(other.hostId)).toBe(unaffectedDirectoryRow)
    const after = select(useAppStore.getState())
    expect(after.contexts.find(row => row.id === other.id)).toBe(before.contexts.find(row => row.id === other.id))
    expect(useAppStore.getState().agentNames).toEqual({})
    expect(history).not.toHaveBeenCalled(); expect(batch).not.toHaveBeenCalled()

    const later = 'A later prompt in the opened history window'
    await act(async () => useAppStore.setState({ timelines: { [original.id]: { agentSessionId: original.control.agentSessionId, revision: 280,
      stream: { epoch: 'original-epoch', sequence: 280, revision: 280, origin: 'beginning', gaps: [],
        positions: [{ id: 'later-prompt', firstSequence: 280, sequence: 280, revision: 'later-prompt-revision' }] },
      items: [{ id: 'later-prompt', agentSessionId: original.control.agentSessionId, kind: 'user_message', source: 'user',
        status: 'complete', title: 'Prompt', content: later, createdAt: 280, updatedAt: 280 }] } } }))
    expect(names()).toEqual(Array(4).fill(descriptor.promptTitle))

    await act(async () => useAppStore.setState({ sessionNameMetadata: sessionNameMetadataRecord([foreign]) }))
    expect(names()).toEqual(Array(4).fill(later))

    await act(async () => useAppStore.setState({ agentNames: { [original.id]: 'My chosen name' } }))
    expect(names()).toEqual(Array(4).fill('My chosen name'))
  } finally {
    await act(async () => root.unmount())
    container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
  }
})

it.each(['private', 'unconfirmed'] as const)('keeps the explicitly %s first input out of Focus titles while its original record stays readable', async contentEligibility => {
  const initial = useAppStore.getState(), original = { ...composerSession('restricted-input'), label: 'Original configuration label' }
  const agentSessionId = original.control.agentSessionId
  const body = 'Restricted first input body'
  const input: AgentTimelineItem = { agentSessionId, id: 'original-input', kind: 'user_message', source: 'user', createdAt: 1,
    updatedAt: 1, status: 'complete', title: 'Input', content: body, contentEligibility }
  const later = 'Later public input'
  const timeline = { agentSessionId, revision: 2, items: [input, { ...input, id: 'later-input', createdAt: 2,
    updatedAt: 2, content: later, contentEligibility: 'public' as const }] }
  const captured = projectConversationRecords({ agentSessionId, timeline })
  const native = projectConversationRecords({ agentSessionId, historyPage: { agentSessionId, source: { providerId: 'codex', nativeSessionId: 'original-native' },
    items: [{ id: 'native-first', kind: 'user-message', startedAt: 1, contentParts: [{ kind: 'text', text: body, contentEligibility }] }], nextCursor: null } })
  useAppStore.setState({ config: composerConfig, sessions: [original], timelines: { [original.id]: timeline }, agentNames: {}, sessionNameMetadata: {} })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'); document.body.append(container)
  const root = createClientUiRoot(container)
  try {
    expect(captured.map(record => record.content)).toEqual([body, later])
    expect(native.map(record => record.content)).toEqual([body])
    await act(async () => root.render(<FocusNavigationPreview />))
    expect(container.querySelector(`[data-preview-session="${original.id}"] strong`)?.textContent).toBe(original.label)
    expect(createFocusAgentDirectorySelector()(useAppStore.getState())).toMatchObject([{ name: original.label }])
    expect(agentContextForRecordFacts(original, focusRecordFacts(captured), undefined, undefined, null).name).toBe(original.label)
    expect(agentContextForRecordFacts(original, focusRecordFacts(native), undefined, undefined, null).name).toBe(original.label)
  } finally {
    await act(async () => root.unmount())
    container.remove(); useAppStore.setState(initial, true); vi.unstubAllGlobals()
  }
})
