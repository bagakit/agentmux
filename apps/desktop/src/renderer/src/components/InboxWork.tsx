import { useMemo } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { focusProjectZone, useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import { workbenchSelectionCatalog } from '../lib/desktop-focus-navigation'
import { workbenchNavigationTabs } from '../lib/workbench-navigation-catalog'
import { useWorkbenchTabNameMetadata, useWorkbenchTabRecord, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import { useAppStore } from '../store'

const OpenIcon = semanticIconComponent('navigation.forward')
const AgentIcon = semanticIconComponent('object.agent')

type Position = { zoneId: string; tabId: string; regionId: string }

function InboxTab({ spaceId, position }: { spaceId: string; position: Position }) {
  const tab = useAppStore(state => state.tabs[position.tabId])
  const sessions = useWorkbenchTabSessions(tab)
  const names = useWorkbenchTabRecord('agentNames', tab)
  const metadata = useWorkbenchTabNameMetadata(tab)
  if (!tab || tab.space?.zoneId !== position.zoneId || tab.regions[position.regionId]?.kind !== 'agent') return null
  const title = workbenchTabDisplayName(tab, sessions, names, {}, metadata)
  return <button type="button" className="project-home__recent-item" title={title}
    onClick={() => void focusProjectZone(spaceId, position.zoneId, { tabId: tab.id, regionId: position.regionId })}>
    <span className="project-home__recent-icon"><AgentIcon size={13} /></span>
    <span><strong>{title}</strong><small>Open original tab</small></span>
    <OpenIcon size={13} aria-hidden="true" />
  </button>
}

/** Keep original, unfiled tabs reachable without inventing a Topic or matching by cwd. */
export function InboxWork({ spaceId }: { spaceId: string }) {
  const catalog = useDesktopProjectCatalog()
  const tabs = useAppStore(state => workbenchNavigationTabs(state.tabs))
  const locations = useAppStore(state => catalog.projectsById.get(spaceId)?.directoryZoneIds.length
    ? workbenchSelectionCatalog(state).locations : undefined)
  const positions = useMemo(() => {
    const directories = new Set(catalog.projectsById.get(spaceId)?.directoryZoneIds)
    if (!locations) return []
    const displayed = new Set(locations.filter(item => item.spaceId === spaceId).map(item => item.tabId))
    const result: Position[] = []
    for (const tab of Object.values(tabs)) {
      const zoneId = tab.space?.zoneId
      if (!zoneId || !displayed.has(tab.id) || tab.source || tab.workspaceId !== SCRATCH_WORKSPACE_ID || tab.topicId ||
          !directories.has(zoneId) || catalog.byZone.has(zoneId)) continue
      const agent = Object.values(tab.regions).find(region => region.kind === 'agent')
      if (agent) result.push({ zoneId, tabId: tab.id, regionId: agent.regionId })
    }
    return result
  }, [catalog, tabs, spaceId, locations])
  if (!positions.length) return null
  return <section className="project-home__card" aria-label="Unfiled work">
    <div className="project-home__card-heading"><span><AgentIcon size={14} />Unfiled work</span></div>
    <div className="project-home__recent-list">
      {positions.map(position => <InboxTab key={position.tabId} spaceId={spaceId} position={position} />)}
    </div>
  </section>
}
