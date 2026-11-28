import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { MoteDialogueViewProvider } from '../lib/mote-dialogue-view'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { moteConnectionTarget } from '../lib/mote-connection-default'
import { useMoteWorkfaceScope } from '../lib/mote-workface'
import { useSpaceContentPresentation } from '../lib/space-content-presentation'
import { SidebarToggleChrome, WindowSidebarLayoutContext } from './TopRowChrome'
import { useAppStore } from '../store'
import { MotePageNavigation } from './MotePageNavigation'
import { type MoteExternalKind, type MoteThreadPage } from './MoteThreadNavigation'
import { handsonOperation } from '../lib/mote-handson'

export type MoteContentSection = 'profile' | 'ideas' | 'calendar'
export type MoteSpaceSection = MoteContentSection | 'discussion' | 'threads'
const MoteSpaceContext = createContext<{
  actionsHost: HTMLDivElement | null
  topicId: string
  section: MoteSpaceSection
  entryToken?: string | undefined
  originalWorkface?: boolean | undefined
  threadReference?: WorkbenchProjectionSelection | undefined
  threadEvent?: { eventId: string; token: string } | undefined
  navigationRevision: number
  threadView: MoteThreadPage
  externalKind: MoteExternalKind
  selectExternalKind(kind: MoteExternalKind): void
  selectThreads(view: MoteThreadPage, event?: { eventId: string; token: string }): void
  select(section: MoteSpaceSection, reference?: WorkbenchProjectionSelection): void
  showOriginalWorkface(): void
} | null>(null)
export const useMoteSpace = () => useContext(MoteSpaceContext)

/** Local presentation only. The original workbench subtree stays in place in every mode. */
export function MoteSpaceFrame({ workspaceId, active, children, withNavigation }: {
  workspaceId: string | undefined; active: boolean; children: ReactNode
  withNavigation?(frame: ReactNode): ReactNode
}) {
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null)
  const scope = useMoteWorkfaceScope(workspaceId, undefined, active)
  const presentation = useSpaceContentPresentation()
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const objectTarget = scope ? moteConnectionTarget(scope, bindings) : null
  const preferredProjects = useAppStore(state => state.projectRailOpen)
  const sidebars = useContext(WindowSidebarLayoutContext)
  const projectRailOpen = sidebars?.projectRailOpen ?? preferredProjects
  const owner = scope ? JSON.stringify([scope.workspace.hostId, scope.workspace.id, scope.workspace.path, scope.topic.id, scope.rootPath]) : ''
  const [content, setContent] = useState<{ owner: string; section: MoteSpaceSection; revision: number; entryToken?: string; originalWorkface?: boolean; threadReference?: WorkbenchProjectionSelection; threadEvent?: { eventId: string; token: string } }>({ owner, section: 'discussion', revision: 0 })
  const [threads, setThreads] = useState({ owner, view: 'members' as MoteThreadPage, externalKind: 'group' as MoteExternalKind })
  const currentThreads = threads.owner === owner ? threads : { owner, view: 'members' as MoteThreadPage, externalKind: 'group' as MoteExternalKind }
  const consumedEntry = useRef<string | undefined>(undefined)
  const explicitEntry = useAppStore(state => state.moteDiscussionEntry)
  useEffect(() => {
    if (!active || !scope || explicitEntry?.workspaceId !== scope.workspace.id || explicitEntry.topicId !== scope.topic.id || consumedEntry.current === explicitEntry.token) return
    consumedEntry.current = explicitEntry.token
    if (explicitEntry.memberReference || explicitEntry.eventId !== undefined) {
      const view = explicitEntry.memberReference ? 'members' : handsonOperation(explicitEntry.eventId) === undefined ? 'work' : 'handson'
      setThreads(previous => ({ ...(previous.owner === owner ? previous : { owner, externalKind: 'group' as MoteExternalKind }), view }))
    }
    setContent(previous => ({ owner, section: explicitEntry.memberReference || explicitEntry.eventId !== undefined ? 'threads' : 'discussion', revision: previous.revision + 1,
      ...(explicitEntry.memberReference ? { threadReference: explicitEntry.memberReference } : explicitEntry.eventId !== undefined ? { threadEvent: { eventId: explicitEntry.eventId, token: explicitEntry.token } } : { entryToken: explicitEntry.token }) }))
    presentation?.collapse()
  }, [explicitEntry?.token, owner, active])
  const section: MoteSpaceSection = presentation?.expanded ? content.owner === owner && !['discussion', 'threads'].includes(content.section) ? content.section : 'profile' : content.owner === owner && content.section === 'threads' ? 'threads' : 'discussion'
  const select = (next: MoteSpaceSection, reference?: WorkbenchProjectionSelection) => {
    if (next === 'threads' && reference) setThreads(previous => ({ ...(previous.owner === owner ? previous : { owner, externalKind: 'group' as MoteExternalKind }), view: 'members' }))
    setContent(previous => ({ owner, section: next, revision: previous.revision + 1, ...(next === 'discussion' ? { entryToken: crypto.randomUUID() } : {}),
      ...(next === 'threads' && reference ? { threadReference: reference } : {}) }))
    if (next === 'discussion' || next === 'threads') presentation?.collapse()
    else presentation?.expand()
  }
  const visible = active && scope !== null && presentation !== null
  const selectThreads = (view: MoteThreadPage, event?: { eventId: string; token: string }) => {
    setThreads(previous => ({ ...(previous.owner === owner ? previous : { owner, externalKind: 'group' as MoteExternalKind }), view }))
    setContent(previous => ({ owner, section: 'threads', revision: previous.revision + 1, ...(event ? { threadEvent: event } : {}) }))
    presentation?.collapse()
  }
  const showOriginalWorkface = () => {
    setContent(previous => ({ owner, section: 'discussion', revision: previous.revision + 1, originalWorkface: true }))
    presentation?.collapse()
  }
  const selectExternalKind = (externalKind: MoteExternalKind) => setThreads(previous => ({ ...(previous.owner === owner ? previous : currentThreads), owner, externalKind }))
  const spaceToolsAvailable = !scope || !presentation || section === 'discussion'
  const pageSidebars = { ...sidebars, spaceToolsAvailable }
  const frame = <MoteDialogueViewProvider scope={scope} active={visible}><MoteSpaceContext.Provider value={scope && presentation ? { actionsHost, topicId: scope.topic.id, section, select, showOriginalWorkface, threadView: currentThreads.view, externalKind: currentThreads.externalKind, selectExternalKind, selectThreads, navigationRevision: content.revision, threadReference: content.owner === owner && section === 'threads' ? content.threadReference : undefined, threadEvent: content.owner === owner && section === 'threads' ? content.threadEvent : undefined, entryToken: content.owner === owner && section === 'discussion' ? content.entryToken : undefined, originalWorkface: content.owner === owner && section === 'discussion' ? content.originalWorkface : undefined } : null}>
    <WindowSidebarLayoutContext.Provider value={{ ...pageSidebars, chromeInFrame: visible }}>
    <div className="mote-space-frame" data-mote-space={visible ? scope.topic.id : undefined} data-mote-space-id={visible ? objectTarget?.spaceId : undefined} data-mote-page={visible ? section : undefined}>
      {scope && presentation ? <MotePageNavigation surface="space" scope={scope} active={visible}
        value={section} onChange={next => select(next)}
        leading={!projectRailOpen ? <SidebarToggleChrome /> : null}
        actions={<div className="mote-main-slot" hidden={section !== 'discussion' && section !== 'threads'} ref={setActionsHost} />} /> : null}
      {children}
    </div>
    </WindowSidebarLayoutContext.Provider>
  </MoteSpaceContext.Provider></MoteDialogueViewProvider>
  return <WindowSidebarLayoutContext.Provider value={pageSidebars}>
    {withNavigation ? withNavigation(frame) : frame}
  </WindowSidebarLayoutContext.Provider>
}
