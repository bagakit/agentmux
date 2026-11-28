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
import { BrowserToolbarPreferences, BrowserToolbarPreview, type BrowserToolbarEdit } from './BrowserToolbarPreferences'
import { saveConfigSlice } from './settings/save-config-slice'

async function saveBrowserToolbar(toolbar: BrowserToolbarConfig, expected: BrowserToolbarConfig): Promise<void> {
  await saveConfigSlice((current, value) => ({ ...current, browser: { ...current.browser, toolbar: value } }), toolbar, expected)
}

export const BrowserToolsPanel = memo(function BrowserToolsPanel({ workspace, visible = true, toolbarEdit }: {
  workspace: WorkspaceRecord | undefined
  visible?: boolean
  toolbarEdit?: BrowserToolbarEdit
}) {
  const toolbar = useAppStore(state => state.config?.browser.toolbar)
  return (
    <section className="browser-tools-panel" aria-label="Browser Tools">
      {toolbar && (toolbarEdit
        ? <BrowserToolbarPreview toolbar={toolbar} onSave={saveBrowserToolbar} visible={visible} edit={toolbarEdit} />
        : <BrowserToolbarPreferences toolbar={toolbar} onSave={saveBrowserToolbar} />)}
      {workspace ? <WorkspaceTools workspace={workspace} visible={visible} />
        : <p role="status">The browser resource is still restoring. Your page remains available.</p>}
    </section>
  )
})

// Toolbar edits should not enumerate workspace sessions, pages or annotations.
const WorkspaceTools = memo(function WorkspaceTools({ workspace, visible }: { workspace: WorkspaceRecord; visible: boolean }) {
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

  return (
    <>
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
    </>
  )
})
