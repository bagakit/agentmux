import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { memo, useMemo } from 'react'
import { useStore } from 'zustand'
import type { BrowserToolbarConfig, WorkspaceRecord } from '../../../shared/contracts'
import { workspaceOwnsSessionPath } from '@agentmux/host/mote-model'
import { formatBrowserAnnotationsContext } from '../lib/browser-annotations'
import { workbenchSurfaces } from '../lib/workbench-tabs'
import { useAppStore } from '../store'
import { BrowserAnnotationsPanel } from './BrowserAnnotationsPanel'
import { BrowserProfilesPanel } from './BrowserProfilesPanel'
import { BrowserToolbarPreferences } from './BrowserToolbarPreferences'
import { saveConfigSlice } from './settings/save-config-slice'

export const BrowserToolsPanel = memo(function BrowserToolsPanel({ workspace, visible = true, onToolbarPreviewChange }: {
  workspace: WorkspaceRecord
  visible?: boolean
  onToolbarPreviewChange?: (toolbar: BrowserToolbarConfig | undefined) => void
}) {
  const config = useAppStore((state) => state.config)
  const layout = useAppStore((state) => state.layouts[workspace.id])
  // Keep the original controls' local drafts while the visited browser controls are hidden.
  // Its data still comes from the same Store; hidden tools do not subscribe to runtime updates.
  const toolStore = useMemo(() => ({
    getState: useAppStore.getState,
    getInitialState: useAppStore.getInitialState,
    subscribe: visible ? useAppStore.subscribe : () => () => {}
  }), [visible])
  const sessions = useStore(toolStore, (state) => state.sessions)
  const topicFacts = useAppStore(state => scratchTopicsForConfig(state.config, state.scratchTopicSnapshots))
  const tabs = useStore(toolStore, (state) => state.tabs)
  const browserAnnotationsByBrowserId = useStore(toolStore, (state) => state.browserAnnotationsByBrowserId)
  const deleteBrowserAnnotation = useAppStore((state) => state.deleteBrowserAnnotation)
  const clearBrowserAnnotations = useAppStore((state) => state.clearBrowserAnnotations)
  const appendAgentComposerDraft = useAppStore((state) => state.appendAgentComposerDraft)
  const selectSession = useAppStore((state) => state.selectSession)
  const allBrowserSurfaces = useMemo(() => Object.values(tabs).flatMap((tab) => workbenchSurfaces(tab))
    .flatMap((candidate) => candidate.kind === 'browser' ? [candidate] : []), [tabs])
  const browserSurfaces = useMemo(() => allBrowserSurfaces.filter((candidate) => candidate.workspaceId === workspace.id), [allBrowserSurfaces, workspace.id])
  const currentNavigationByBrowserId = useMemo(() => Object.fromEntries(browserSurfaces.map((browser) => [
    browser.browserId, browser.navigationId
  ])), [browserSurfaces])
  const browserAnnotations = useMemo(() => Object.values(browserAnnotationsByBrowserId).flat()
    .filter((annotation) => annotation.workspaceId === workspace.id), [browserAnnotationsByBrowserId, workspace.id])
  const workspaceAgentSessions = useMemo(() => sessions.flatMap((session) => (
    session.kind === 'agent' && workspaceOwnsSessionPath(workspace, session, topicFacts) ? [session] : []
  )), [sessions, workspace, topicFacts])

  async function saveBrowserToolbar(toolbar: BrowserToolbarConfig, expected: BrowserToolbarConfig): Promise<void> {
    await saveConfigSlice((current, value) => ({ ...current, browser: { ...current.browser, toolbar: value } }), toolbar, expected)
  }

  return (
    <section className="browser-tools-panel" aria-label="Browser Tools">
      {config ? <BrowserToolbarPreferences
        toolbar={config.browser.toolbar}
        onSave={saveBrowserToolbar}
        visible={visible}
        onPreviewChange={onToolbarPreviewChange}
      /> : null}
      <BrowserProfilesPanel />
      <BrowserAnnotationsPanel
        annotations={browserAnnotations}
        currentNavigationByBrowserId={currentNavigationByBrowserId}
        agentSessions={workspaceAgentSessions}
        onDelete={deleteBrowserAnnotation}
        onClear={() => {
          for (const browserId of new Set(browserAnnotations.map(({ browserId }) => browserId))) {
            clearBrowserAnnotations(browserId)
          }
        }}
        onAddToComposer={(sessionId, currentAnnotations) => {
          appendAgentComposerDraft(sessionId, formatBrowserAnnotationsContext(currentAnnotations))
          selectSession(sessionId, layout?.activeGroupId)
        }}
      />
    </section>
  )
})
