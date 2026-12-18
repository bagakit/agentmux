import { useMemo } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ProjectFact } from '@agentmux/core/spatial-graph'
import { desktopProjectCatalog, focusProjectZone } from '../lib/project-topic-navigation'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { useWorkbenchTabNameMetadata, useWorkbenchTabRecord, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useAppStore } from '../store'
import { SurveyPanelChoices } from './SurveyPanelChoices'

const OpenIcon = semanticIconComponent('navigation.forward')
const AgentIcon = semanticIconComponent('object.agent')
const TabsIcon = semanticIconComponent('object.tabs')

type Position = { zoneId: string; tabId: string; choices: WorkbenchProjectionSelection[]; shared: boolean }

function ProjectTab({ spaceId, position }: { spaceId: string; position: Position }) {
  const tab = useAppStore(state => state.tabs[position.tabId])
  const sessions = useWorkbenchTabSessions(tab)
  const names = useWorkbenchTabRecord('agentNames', tab)
  const metadata = useWorkbenchTabNameMetadata(tab)
  if (!tab) return null
  const title = workbenchTabDisplayName(tab, sessions, names, {}, metadata)
  const open = (choice: WorkbenchProjectionSelection) => void focusProjectZone(spaceId, position.zoneId, choice)
  const label = <>
    <span className="project-home__recent-icon"><AgentIcon size={13} /></span>
    <span><strong>{title}</strong><small>{position.shared ? 'Shared across projects' : 'Agent tab'}</small></span>
  </>
  if (position.choices.length > 1) return <div className="project-home__recent-item project-home__tab-choices" role="group" aria-label={title}>
    {label}
    <SurveyPanelChoices mode="button" choices={position.choices} facts={useAppStore.getState()} onSelect={open} />
  </div>
  return <button type="button" className="project-home__recent-item" title={title} onClick={() => open(position.choices[0]!)}>
    {label}
    <OpenIcon size={13} aria-hidden="true" />
  </button>
}

/** Topic work has its own entry. Keep each remaining displayed Agent Tab once, even when shared. */
export function useProjectOpenTabs(project: ProjectFact | undefined) {
  const hasDirectories = Boolean(project?.directoryZoneIds.length)
  const tabs = useAppStore(state => hasDirectories ? workbenchNavigationTabs(state.tabs) : null)
  const locations = useAppStore(state => hasDirectories ? workbenchSelectionCatalog(state).locations : null)
  const projects = useAppStore(state => hasDirectories ? desktopProjectCatalog(state).projectsById : null)
  return useMemo(() => {
    if (!project || !tabs || !locations || !projects) return []
    const directories = new Set(project.directoryZoneIds)
    for (const id of project.topicZoneIds) directories.delete(id)
    const result = new Map<string, Position>()
    for (const { spaceId, zoneId, tabId, regionId, displayWorkspaceId, groupId } of locations) {
      if (spaceId !== project.spaceId || !zoneId || !directories.has(zoneId)) continue
      const tab = tabs[tabId]
      if (!tab || tab.source || tab.topicId || tab.regions[regionId]?.kind !== 'agent') continue
      if (tab.layout.activeRegionId !== regionId && tab.regions[tab.layout.activeRegionId]?.kind === 'agent') continue
      const choice = { tabId, regionId, displayWorkspaceId, groupId }
      const item = result.get(tabId)
      if (item) item.choices.push(choice)
      else result.set(tabId, { zoneId, tabId, choices: [choice], shared: false })
    }
    if (!result.size) return []
    const shared = new Set<string>()
    for (const other of projects.values()) {
      if (other.spaceId === project.spaceId) continue
      for (const zoneId of other.directoryZoneIds) if (directories.has(zoneId)) shared.add(zoneId)
    }
    for (const item of result.values()) {
      item.shared = shared.has(item.zoneId)
      if (item.choices.length === 1) continue
      const original = tabs[item.tabId]!.workspaceId
      const home = item.choices.filter(choice => choice.displayWorkspaceId === original)
      if (home.length === 1) item.choices = home
    }
    return [...result.values()]
  }, [project, tabs, locations, projects])
}

export function ProjectOpenTabs({ spaceId, positions }: { spaceId: string; positions: readonly Position[] }) {
  if (!positions.length) return null
  return <section className="project-home__card" aria-label="Open tabs">
    <div className="project-home__card-heading"><span><TabsIcon size={14} />Open tabs</span><small>{positions.length}</small></div>
    <div className="project-home__recent-list">
      {positions.map(position => <ProjectTab key={JSON.stringify([spaceId, position.zoneId, position.tabId])} spaceId={spaceId} position={position} />)}
    </div>
  </section>
}
