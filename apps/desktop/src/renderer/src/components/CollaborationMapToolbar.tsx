import { useMemo, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { InputGroup } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import * as Menu from './HoverDropdownMenu'
import { CollaborationMapSearchInput } from './CollaborationMapSearchInput'
import { FocusViewSwitch } from './FocusViewSwitch'
import { TopRowLeadingChrome } from './TopRowChrome'
import { COLLABORATION_LABELS } from '../lib/collaboration-relation-presentation'
import { FocusRelationKey } from './FocusRelationMark'
import { collaborationRelationKinds, type CollaborationAgent, type CollaborationRelation } from '../lib/agent-collaboration'
import { collaborationAgentName } from '../lib/collaboration-map-presentation'

export function CollaborationMapToolbar({ embedded, active, agents, hasPaths, selectedKinds, onToggleKind, onLocate, sourcesOpen, onSources, issues, loading, connectionVisibility, participants, onRefresh }: {
  embedded?: boolean; active: boolean; agents: ReadonlyMap<string, CollaborationAgent>; hasPaths: boolean; selectedKinds: ReadonlySet<CollaborationRelation['kind']>
  onToggleKind(kind: CollaborationRelation['kind']): void; onLocate(id: string): void
  sourcesOpen: boolean; onSources(): void; issues: number; loading: boolean; connectionVisibility: string; participants: number; onRefresh(): void
}) {
  const [filtersOpen, setFiltersOpen] = useState(false)
  const available = collaborationRelationKinds(hasPaths)
  const shown = available.filter(kind => selectedKinds.has(kind)).length
  const status = `${agents.size} Agents · Connections: ${connectionVisibility} · ${participants} participants observed${loading ? ' · Reading…' : ''}${issues ? ` · ${issues} source issues` : ''}`
  const tools = <div className="collaboration-map__tools">
      {!embedded ? <MapSearch agents={agents} active={active} onLocate={onLocate} /> : null}
      <Menu.Root open={active && filtersOpen} onOpenChange={setFiltersOpen}>
        <Menu.Trigger asChild><Button type="button" className="collaboration-map__filter" aria-label="Filter map relations" title="Filter map relations" data-active={shown !== available.length || undefined}>
          <SemanticIcon name="object.link" size={14} /><span>Relations</span>{shown !== available.length ? <small>{shown}</small> : null}
        </Button></Menu.Trigger>
        <Menu.Portal><Menu.Content className="tab-context-menu collaboration-filter-menu" align="end" sideOffset={6} collisionPadding={8}>
          <Menu.Label className="tab-context-menu__hint">Show relations</Menu.Label>
          {available.map(kind => <Menu.CheckboxItem key={kind} className="tab-context-menu__item" data-kind={kind} checked={selectedKinds.has(kind)} onCheckedChange={() => onToggleKind(kind)} onSelect={event => event.preventDefault()}>
            <span className="collaboration-filter-menu__check"><Menu.ItemIndicator><SemanticIcon name="status.selected" size={13} /></Menu.ItemIndicator></span>
            <FocusRelationKey kind={kind} />{COLLABORATION_LABELS[kind]}
          </Menu.CheckboxItem>)}
        </Menu.Content></Menu.Portal>
      </Menu.Root>
      <Button type="button" className="collaboration-map__sources" aria-label="Map sources" title={status} aria-expanded={sourcesOpen} data-issue={issues > 0 || undefined} onClick={onSources}>
        <SemanticIcon name={issues ? 'status.warning' : 'object.inbox'} size={14} /><span>Sources</span>{issues ? <small>{issues}</small> : loading ? <span className="collaboration-map__reading" role="status" aria-label="Reading sources" /> : null}
      </Button>
      <IconButton type="button" aria-label="Refresh graph sources" title="Refresh graph sources" onClick={onRefresh}><SemanticIcon name="action.refresh" size={14} /></IconButton>
    </div>
  return embedded ? tools : <header className="collaboration-map__header"><TopRowLeadingChrome /><FocusViewSwitch />{tools}</header>
}

function MapSearch({ agents, active, onLocate }: { agents: ReadonlyMap<string, CollaborationAgent>; active: boolean; onLocate(id: string): void }) {
  const [query, setQuery] = useState('')
  const matches = useMemo(() => {
    const value = query.trim().toLocaleLowerCase()
    return value ? [...agents.values()].flatMap(agent => {
      const name = collaborationAgentName(agent)
      return name.toLocaleLowerCase().includes(value) || agent.sessionId.toLocaleLowerCase().includes(value)
        ? [{ id: agent.id, name, detail: (agent.subject?.hostId ?? agent.provenance ?? 'Host unconfirmed') + ' · ' + agent.sessionId }] : []
    }) : []
  }, [agents, query])
  return <InputGroup className="collaboration-map__search">
    <SemanticIcon name="action.search" size={14} />
    <CollaborationMapSearchInput choices={active ? matches : undefined} preselect aria-label="Find Agent in map"
      placeholder="Find Agent" value={query} onChange={event => setQuery(event.target.value)}
      onLocate={id => { onLocate(id); setQuery('') }} />
  </InputGroup>
}
