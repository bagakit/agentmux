import { memo, useLayoutEffect, useMemo, useRef, type ComponentProps, type RefObject } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { groupIds } from '@agentmux/layout'
import type { AgentMuxSpaceCatalog } from '@agentmux/core'
import type { WorkspaceRecord } from '../../../shared/contracts'
import type { FocusProjectContent } from '../lib/focus-collection-lanes'
import { FocusProjectLauncherButton } from './FocusProjectLauncher'
import { useAppStore } from '../store'
import { FOCUS_WORKFACE_KINDS, focusWorkfaceDirectory, focusWorkfaceKey, type FocusWorkface, type FocusWorkfaceKind } from '../lib/focus-workfaces'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import { useWorkbenchTabNameMetadata, useWorkbenchTabRecord, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import * as Menu from './HoverDropdownMenu'

const TabIcon = semanticIconComponent('object.tab')
const FolderIcon = semanticIconComponent('object.folder')
const SearchIcon = semanticIconComponent('action.search')
const ClearSearchIcon = semanticIconComponent('action.close')
const FilterIcon = semanticIconComponent('action.filter')
const SelectedIcon = semanticIconComponent('status.selected')
const WarningIcon = semanticIconComponent('status.warning')
const EMPTY_TIMELINES = {}
const kindEntries = Object.entries(FOCUS_WORKFACE_KINDS) as [FocusWorkfaceKind, string][]

export type FocusWorkfaceOpen = (reference: WorkbenchProjectionSelection, level: 'tab' | 'region') => boolean | void
export type FocusWorkfaceFilter = { query: string; kinds: FocusWorkfaceKind[] }

export function FocusWorkfaceControls({ value, onChange, searchRef }: {
  value: FocusWorkfaceFilter; onChange(value: FocusWorkfaceFilter): void; searchRef: RefObject<HTMLInputElement | null>
}) {
  return <>
    <label className="global-board-search focus-workface-search">
      <SearchIcon size={13} />
      <TextInput ref={searchRef} aria-label="Search workfaces" placeholder="Find" title="Find tabs, paths or IDs" value={value.query}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.key !== 'Escape') return
          event.preventDefault(); event.stopPropagation()
          if (value.query) onChange({ ...value, query: '' })
          else searchRef.current?.blur()
        }}
        onChange={event => onChange({ ...value, query: event.target.value })} />
      {value.query ? <button type="button" className="focus-search-clear" aria-label="Clear workface search" title="Clear search · Esc"
        onClick={event => { event.preventDefault(); event.stopPropagation(); onChange({ ...value, query: '' }); searchRef.current?.focus({ preventScroll: true }) }}>
        <ClearSearchIcon size={12} aria-hidden="true" />
      </button> : null}
    </label>
    <Menu.Root>
      <Menu.Trigger asChild><button type="button" className="focus-workface-control" data-active={value.kinds.length > 0 || undefined}
        aria-label={value.kinds.length ? `Filter workface types · ${value.kinds.length} selected` : 'Filter workface types'} title="Filter workface types">
        <FilterIcon size={14} /><span>Types{value.kinds.length ? ` · ${value.kinds.length}` : ''}</span>
      </button></Menu.Trigger>
      <Menu.Portal><Menu.Content className="tab-context-menu focus-workface-type-menu" align="end" collisionPadding={8}>
        <Menu.Label className="focus-filter-menu__heading">Workface types</Menu.Label>
        {kindEntries.map(([kind, label]) => <Menu.CheckboxItem key={kind} className="tab-context-menu__item focus-filter-menu__item" data-focus-workface-filter-kind={kind}
          checked={value.kinds.includes(kind)} onSelect={event => event.preventDefault()}
          onCheckedChange={checked => onChange({ ...value, kinds: checked ? [...value.kinds, kind] : value.kinds.filter(item => item !== kind) })}>
          <span className="focus-filter-menu__check"><Menu.ItemIndicator><SelectedIcon size={13} /></Menu.ItemIndicator></span>
          <span>{label}</span>
        </Menu.CheckboxItem>)}
        {value.kinds.length ? <Menu.Item className="tab-context-menu__item" onSelect={() => onChange({ ...value, kinds: [] })}>Clear type filters</Menu.Item> : null}
      </Menu.Content></Menu.Portal>
    </Menu.Root>
  </>
}

const FocusWorkfaceRow = memo(function FocusWorkfaceRow({ row, query, projectName, current, repeated, onOpen }: {
  row: FocusWorkface; query: string; projectName: string; current: boolean; repeated: boolean; onOpen: FocusWorkfaceOpen
}) {
  const { occurrence, regions } = row
  const tab = useAppStore(state => state.tabs[occurrence.tabId])
  const layoutRoot = useAppStore(state => repeated ? state.layouts[occurrence.displayWorkspaceId]?.root : undefined)
  const groupIndex = useMemo(() => layoutRoot ? groupIds(layoutRoot).indexOf(occurrence.groupId) : -1, [layoutRoot, occurrence.groupId])
  const sessions = useWorkbenchTabSessions(tab)
  const names = useWorkbenchTabRecord('agentNames', tab)
  const metadata = useWorkbenchTabNameMetadata(tab)
  const name = row.name ?? (tab && regions.some(region => Object.hasOwn(tab.regions, region.regionId))
    ? workbenchTabDisplayName(tab, sessions, names, EMPTY_TIMELINES, metadata)
    : FOCUS_WORKFACE_KINDS[regions[0]!.kind])
  if (query && ![name, projectName, row.location, occurrence.tabId, ...regions.flatMap(region =>
    [region.path, region.regionId, FOCUS_WORKFACE_KINDS[region.kind]])].some(text => text?.toLocaleLowerCase().includes(query))) return null
  const open = (level: 'tab' | 'region', target?: string) => {
    const activeRegion = useAppStore.getState().tabs[occurrence.tabId]?.layout.activeRegionId
    const regionId = target ?? regions.find(region => region.regionId === activeRegion)?.regionId ?? regions[0]!.regionId
    if (onOpen({ ...occurrence, regionId }, level) === false) useAppStore.getState().reportError(
      new Error('The selected workface location is unconfirmed. Its original Tab and input are kept.'), { kind: 'indeterminate' })
  }
  const totalByKind = new Map<FocusWorkfaceKind, number>()
  const indexByKind = new Map<FocusWorkfaceKind, number>()
  for (const { kind } of regions) totalByKind.set(kind, (totalByKind.get(kind) ?? 0) + 1)
  const regionLabels = regions.map(({ kind }) => {
    const index = (indexByKind.get(kind) ?? 0) + 1
    indexByKind.set(kind, index)
    return totalByKind.get(kind) === 1 ? FOCUS_WORKFACE_KINDS[kind] : `${FOCUS_WORKFACE_KINDS[kind]} ${index}`
  })
  const display = repeated ? [row.displayName, groupIndex >= 0 ? `Group ${groupIndex + 1}` : occurrence.groupId].join(' · ') : undefined
  const description = [display, row.location].filter(Boolean).join('\n')
  return <li className="focus-workface-row" data-focus-workface-tab={occurrence.tabId} data-current={current || undefined}>
    <button type="button" className="focus-workface-row__open" aria-current={current || undefined}
      aria-label={name} aria-description={description || undefined} title={[name, description].filter(Boolean).join('\n')} onClick={() => open('tab')}>
      <TabIcon size={15} /><span className="focus-workface-row__identity"><strong>{name}</strong>{display ? <small>{display}</small> : null}</span>
      {row.issue ? <span className="focus-workface-row__issue" role="img" aria-label={row.issue} title={row.issue}><WarningIcon size={13} /></span> : null}
    </button>
    <div className="focus-workface-row__regions" aria-label="Regions">
      {regions.map(({ kind, regionId, path }, index) => <button type="button" className="focus-workface-row__region" key={regionId}
        data-focus-workface-kind={kind} aria-label={`Open ${regionLabels[index]} region in ${name}`} title={path ?? regionLabels[index]}
        onClick={() => open('region', regionId)}>{regionLabels[index]}</button>)}
    </div>
  </li>
})

export function FocusWorkfaces({ catalog, workspaces, content, filter, currentReference, onOpen, scrollTop, directoryIssue, onLaunch }: {
  catalog: AgentMuxSpaceCatalog; workspaces: readonly WorkspaceRecord[]; content: FocusProjectContent
  filter: FocusWorkfaceFilter; currentReference: WorkbenchProjectionSelection | null; onOpen: FocusWorkfaceOpen
  scrollTop: RefObject<number>; directoryIssue: string | null
  onLaunch: ComponentProps<typeof FocusProjectLauncherButton>['onOpen']
}) {
  const { projects, unconfirmed } = useMemo(() => focusWorkfaceDirectory(catalog, workspaces, content), [catalog, workspaces, content])
  const placements = useMemo(() => {
    const counts = new Map<string, number>()
    for (const project of projects) for (const row of project.rows) {
      const id = row.occurrence.tabId
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  }, [projects])
  const view = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (view.current) view.current.scrollTop = scrollTop.current }, [scrollTop])
  const query = filter.query.trim().toLocaleLowerCase()
  const matchesKind = (row: FocusWorkface) => !filter.kinds.length || row.regions.some(region => filter.kinds.includes(region.kind))
  const selectedKey = currentReference && focusWorkfaceKey(currentReference)
  return <div ref={view} className="focus-workfaces" aria-label="Project workfaces"
    onScroll={event => { scrollTop.current = event.currentTarget.scrollTop }}>
    {directoryIssue ? <p role="status" className="focus-workfaces__notice">{directoryIssue}</p> : null}
    <div className="focus-workfaces__projects">
      {projects.map(project => <section className="focus-workface-project" key={project.key} data-focus-workface-project={project.key}
        data-empty-project={project.registeredProject && !project.rows.length && !filter.kinds.length && (!query || project.name.toLocaleLowerCase().includes(query)) ? true : undefined}>
        <header className="focus-workface-project__heading">
          <FolderIcon size={15} /><strong title={project.name}>{project.name}</strong>
          {project.spaceIds.length ? <FocusProjectLauncherButton project={{ spaceIds: project.spaceIds, name: project.name }} onOpen={onLaunch} /> : null}
        </header>
        <ul className="focus-workface-project__rows">{project.rows.filter(matchesKind).map(row => {
          const key = focusWorkfaceKey(row.occurrence)
          return <FocusWorkfaceRow key={key} row={row} query={query} projectName={project.name} current={selectedKey === key}
            repeated={(placements.get(row.occurrence.tabId) ?? 0) > 1} onOpen={onOpen} />
        })}</ul>
      </section>)}
    </div>
    <p className="focus-workfaces__empty" role="status">{filter.query || filter.kinds.length ? 'No workfaces match these filters.' : 'No confirmed Tab workfaces yet.'}</p>
    {!directoryIssue && unconfirmed ? <p role="status" className="focus-workfaces__notice"><WarningIcon size={13} />{unconfirmed} unconfirmed workface locations</p> : null}
  </div>
}
