// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentSessionNameMetadata } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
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

it('updates mounted Tab, Region and Focus names for the original Host without asking for history', async () => {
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
  try {
    await act(async () => root.render(<><Labels tab={tab} /><FocusNavigationPreview /></>))
    expect([tabName(), regionName(), focusName()]).toEqual(Array(3).fill(original.label))
    const select = createFocusProjectionSelector(), before = select(useAppStore.getState())

    await act(async () => useAppStore.setState(state => ({ sessionNameMetadata: sessionNameMetadataRecord([foreign, descriptor], state.sessionNameMetadata) })))
    expect([tabName(), regionName(), focusName()]).toEqual(Array(3).fill(descriptor.promptTitle))
    const after = select(useAppStore.getState())
    expect(after.contexts.find(row => row.id === other.id)).toBe(before.contexts.find(row => row.id === other.id))
    expect(useAppStore.getState().agentNames).toEqual({})
    expect(history).not.toHaveBeenCalled(); expect(batch).not.toHaveBeenCalled()

    await act(async () => useAppStore.setState({ timelines: { [original.id]: { agentSessionId: original.control.agentSessionId, revision: 1,
      items: [{ id: 'written-prompt', agentSessionId: original.control.agentSessionId, kind: 'user_message', source: 'user',
        status: 'complete', title: 'Prompt', content: 'Text from the opened original history', createdAt: 1, updatedAt: 1 }] } } }))
    expect([tabName(), regionName(), focusName()]).toEqual(Array(3).fill('Text from the opened original history'))

    await act(async () => useAppStore.setState({ agentNames: { [original.id]: 'My chosen name' } }))
    expect([tabName(), regionName(), focusName()]).toEqual(Array(3).fill('My chosen name'))
  } finally {
    await act(async () => root.unmount())
    container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
  }
})
