import { useMemo } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ProjectFact } from '@agentmux/core/spatial-graph'
import { focusProjectZone } from '../lib/project-topic-navigation'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { useWorkbenchTabNameMetadata, useWorkbenchTabRecord, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import { useAppStore } from '../store'

const OpenIcon = semanticIconComponent('navigation.forward')
const AgentIcon = semanticIconComponent('object.agent')
const TabsIcon = semanticIconComponent('object.tabs')

type Position = { zoneId: string; tabId: string; regionId: string }

function ProjectTab({ spaceId, position }: { spaceId: string; position: Position }) {
  const tab = useAppStore(state => state.tabs[position.tabId])
  const sessions = useWorkbenchTabSessions(tab)
  const names = useWorkbenchTabRecord('agentNames', tab)
  const metadata = useWorkbenchTabNameMetadata(tab)
  if (!tab || tab.regions[position.regionId]?.kind !== 'agent') return null
  const title = workbenchTabDisplayName(tab, sessions, names, {}, metadata)
  return <button type="button" className="project-home__recent-item" title={title}
    onClick={() => void focusProjectZone(spaceId, position.zoneId, { tabId: tab.id, regionId: position.regionId })}>
    <span className="project-home__recent-icon"><AgentIcon size={13} /></span>
    <span><strong>{title}</strong></span>
    <OpenIcon size={13} aria-hidden="true" />
  </button>
}

/** Topic work has its own entry. Keep each remaining displayed Agent Tab once, even when shared. */
export function ProjectOpenTabs({ project }: { project: ProjectFact }) {
  const tabs = useAppStore(state => workbenchNavigationTabs(state.tabs))
  const locations = useAppStore(state => workbenchSelectionCatalog(state).locations)
  const positions = useMemo(() => {
    const directories = new Set(project.directoryZoneIds)
    for (const id of project.topicZoneIds) directories.delete(id)
    const result = new Map<string, Position>()
    for (const { spaceId, zoneId, tabId, regionId } of locations) {
      if (spaceId !== project.spaceId || !zoneId || !directories.has(zoneId)) continue
      const tab = tabs[tabId]
      if (!tab || tab.source || tab.topicId || tab.regions[regionId]?.kind !== 'agent') continue
      if (!result.has(tabId) || tab.layout.activeRegionId === regionId) result.set(tabId, { zoneId, tabId, regionId })
    }
    return [...result.values()]
  }, [project, tabs, locations])
  if (!positions.length) return null
  return <section className="project-home__card" aria-label="Open tabs">
    <div className="project-home__card-heading"><span><TabsIcon size={14} />Open tabs</span><small>{positions.length}</small></div>
    <div className="project-home__recent-list">
      {positions.map(position => <ProjectTab key={position.tabId} spaceId={project.spaceId} position={position} />)}
    </div>
  </section>
}
