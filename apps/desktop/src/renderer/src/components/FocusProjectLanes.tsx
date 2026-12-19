import { Button } from '@agentmux/client-ui/components/Button'
import { HostBadge } from './HostBadge'
import { FocusLaneHeadingMenu } from './FocusLaneHeadingMenu'
import { hostIdentityProjection } from '../lib/region-execution-host'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { shallow } from 'zustand/shallow'
import { memo, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref, type ComponentProps, type SyntheticEvent, type CSSProperties } from 'react'
import type { TopicCategory } from '@agentmux/core/control'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { focusProjectKey, focusLaneProjectKey, type FocusRetainedProject } from '../lib/focus-project-lanes'
import { createFocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { ProjectIcon } from './ProjectIcon'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { useAppStore } from '../store'
import { FocusProjectLauncherButton } from './FocusProjectLauncher'
import { usePathDisplay } from '../hooks/usePathDisplay'
import type { FocusLaneOrigin } from '../lib/focus-lane-origin'
import { FocusSavedTaskRow } from './FocusSavedTaskRow'
import { focusCollectionTopicCount, focusProjectFrames, focusScanOrderKey, focusScanPreferenceKey, focusScanProjectSpaceIds, type FocusScanLane, type FocusTopicHeading } from '../lib/focus-collection-lanes'
import { projectOverviewIconTarget, type SpaceIconOverrides, type SpaceIconTarget } from '../lib/space-object-appearance'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { TopicCategoryDialog } from './TopicCategoryDialog'
import { SpaceIconPicker } from './SpaceIconPicker'
import { FocusGroupHeader } from './FocusGroupHeader'
import { FocusProjectPreferences, type FocusDiscussionSlot } from './FocusProjectPreferences'
import { FocusProjectActions } from './FocusProjectActions'
import { focusZoneContainerKey, focusZonePresentation } from '../../../shared/focus-zone-presentation'
import { focusProjectPreference, focusProjectTint, moveFocusProject, type FocusProjectPreference } from '../../../shared/focus-project-preferences'
import { saveFocusPreferences } from '../lib/focus-preferences'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { WorkspaceRowContextMenu } from './WorkspaceRowContextMenu'
import { folderSpaceIconTarget } from '../lib/space-object-appearance'

const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeObjectBranchIcon = semanticIconComponent('object.branch')
const CollectionIcon = semanticIconComponent('object.folder')
const ThemeObjectHistoryIcon = semanticIconComponent('object.history')
const EMPTY_PROJECT_HISTORY: readonly FocusRetainedProject[] = []
type ProjectChange = { kind: 'move'; key: string; target: string; after: boolean } | { kind: 'visibility'; key: string; collapsed: boolean }
function applyProjectChange(original: readonly FocusProjectPreference[], change: ProjectChange) {
  if (change.kind === 'move') {
    if (![change.key, change.target].every(key => original.some(item => item.key === key && item.pinned))) throw Error('A pinned group changed. Review the current settings before retrying this move.')
    return moveFocusProject(original, change.key, change.target, change.after)
  }
  const current = focusProjectPreference(change.key, original)
  return original.some(item => item.key === change.key) ? original.map(item => item.key === change.key ? { ...item, collapsed: change.collapsed } : item)
    : [...original, { ...current, collapsed: change.collapsed }]
}

function collectionCountLabel(lane: FocusScanLane) {
  const topics = focusCollectionTopicCount(lane), agents = lane.contextRefs.length
  return `${topics} ${topics === 1 ? 'Topic' : 'Topics'} · ${agents} ${agents === 1 ? 'Agent' : 'Agents'}`
}

function FocusCollectionHeadingIcon({ lane, icons, resourceMenus }: { lane: FocusScanLane; icons: SpaceIconOverrides; resourceMenus: boolean }) {
  // Static examples never consume real saved assets, even when their IDs collide.
  const category = resourceMenus && lane.collection?.confirmed && lane.collection.categories.length === 1 ? lane.collection.categories[0] : undefined
  const target = category ? projectOverviewIconTarget(category) : null
  const manual = target ? icons[target.key] ?? null : null
  if (!target || manual === null) return <CollectionIcon size={14} aria-hidden="true" />
  // A saved preset needs no asset lookup. Never probe automatic appearance for a heading.
  const selectedImage = typeof manual === 'object' && (manual.kind === 'image' || manual.kind === 'series')
  return <SpaceObjectIcon kind="category" name={target.name} manualIcon={manual} imageTarget={selectedImage ? target.imageTarget : undefined} />
}


export function FocusProjectLanes({ lanes, pinnedFirst = true, selectedProjectKey, currentLaneId, revealRequestId, onSelect, renderLane, rowsRef, rowsOverlay, boardHistory = EMPTY_PROJECT_HISTORY, revealHistory = false, onRead, visible = true, origins, leading, resourceMenus = false, quietLanes, protectedLanes, forceExpanded = false, revealedLaneIds, renderDiscussion, onLaunch, onOpenDelivery }: {
  quietLanes?: ReadonlySet<string>; protectedLanes?: ReadonlySet<string>; forceExpanded?: boolean; revealedLaneIds?: ReadonlySet<string>
  /** Only a real resource consumer opts in; Settings examples remain static. */
  resourceMenus?: boolean
  pinnedFirst?: boolean
  renderDiscussion?(lane: FocusScanLane, state: FocusDiscussionSlot): ReactNode
  onLaunch?: import('react').ComponentProps<typeof FocusProjectLauncherButton>['onOpen']
  onOpenDelivery?: ComponentProps<typeof FocusGroupHeader>['onOpenDelivery']
  leading?: ReactNode
  origins?: ReadonlyMap<string, FocusLaneOrigin>
  visible?: boolean
  rowsRef?: Ref<HTMLDivElement>
  rowsOverlay?: ReactNode
  lanes: readonly FocusScanLane[]; selectedProjectKey: string
  currentLaneId?: string | null | undefined
  revealRequestId?: string | undefined
  onSelect(projectKey: string): void; renderLane(lane: FocusScanLane, heading: ReactNode, compact?: boolean): ReactNode
  boardHistory?: readonly FocusRetainedProject[]
  revealHistory?: boolean
  onRead?(at: number): void
}) {
  const displayPath = usePathDisplay()
  const icons = useAppStore(state => state.spaceObjectIcons)
  const hosts = useAppStore(state => state.config?.hosts)
  function groupHost(lane: FocusScanLane) {
    const id = lane.sourceDeviceId === undefined ? lane.hostId : lane.sourceDeviceId
    return hostIdentityProjection(id, hosts?.find(host => host.id === id))
  }
  const workspaces = useAppStore(state => state.config?.workspaces)
  const preferences = useAppStore(state => state.config?.focus?.projects)
  const zonePreferences = useAppStore(state => state.config?.focus?.zonePresentations)
  const authoredTopicPresentation = useAppStore(state => state.config?.focus?.topicPresentation)
  const dragged = useRef<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ key: string; after: boolean } | null>(null)
  const [orderFailure, setOrderFailure] = useState<{ message: string; change: ProjectChange; original: readonly FocusProjectPreference[] } | null>(null)
  const savingPreferences = useRef(false)
  const [preferencePending, setPreferencePending] = useState(false)
  async function saveProjectChange(change: ProjectChange, original: readonly FocusProjectPreference[]) {
    if (savingPreferences.current) return
    savingPreferences.current = true
    setPreferencePending(true)
    try { const next = applyProjectChange(original, change); await saveFocusPreferences({ projects: next }, { projects: original }); setOrderFailure(null) }
    catch (cause) { setOrderFailure({ message: presentError(cause), change, original }) }
    finally { savingPreferences.current = false; setPreferencePending(false) }
  }
  function movePin(key: string, direction: -1 | 1) {
    const original = preferences ?? [], pins = original.filter(item => item.pinned), index = pins.findIndex(item => item.key === key)
    const neighbor = pins[index + direction]
    if (!neighbor) return
    void saveProjectChange({ kind: 'move', key, target: neighbor.key, after: direction > 0 }, original)
  }
  const pinHandle = (key: string, name: string, subject: 'project' | 'group') => !pinnedFirst
    ? <span className="focus-project-pin-source" role="img" aria-label={`Pinned · ${name}`} title="Pinned · Turn on Pinned first to reorder">
        <SemanticIcon name="action.pin" size={12} />
      </span>
    : <button type="button" className="focus-project-pin-handle" draggable={!preferencePending} disabled={preferencePending} aria-busy={preferencePending || undefined} aria-label={`Reorder pinned ${subject} · ${name}`} title={preferencePending ? 'Saving group order…' : 'Drag to reorder · Alt + ↑ / ↓'}
    onDragStart={event => { dragged.current = key; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', key) }} onDragEnd={() => { dragged.current = null; setDropTarget(null) }}
    onKeyDown={event => { if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); movePin(key, event.key === 'ArrowUp' ? -1 : 1) } }}><SemanticIcon name="action.pin" size={12} /></button>
  const ownerDocument = useWorkbenchDocument()
  // This one editor host survives Collection reparenting after metadata changes.
  const [categoryTarget, setCategoryTarget] = useState<TopicCategory | null>(null)
  const [iconTarget, setIconTarget] = useState<SpaceIconTarget | null>(null)
  const invoker = useRef<HTMLElement | null>(null)
  const captureInvoker = () => {
    const Element = ownerDocument.defaultView?.HTMLElement, active = ownerDocument.activeElement
    invoker.current = Element && active instanceof Element ? active : null
  }
  const changeIcon = (target: SpaceIconTarget) => { captureInvoker(); setIconTarget(target) }
  const renameCategory = (target: TopicCategory) => { captureInvoker(); setCategoryTarget(target) }
  const zoneActions = useRef({ onSelect, changeIcon, renameCategory })
  const previousHeadings = useRef(new Map<string, { facts: ReturnType<typeof zoneFacts>; heading: FocusTopicHeading }>())
  const headings: typeof previousHeadings.current = new Map()
  useLayoutEffect(() => {
    previousHeadings.current = headings
    zoneActions.current = { onSelect, changeIcon, renameCategory }
  })
  // Only project the menu target and displayed facts. Agent membership and ranks
  // change on status updates and must neither invalidate nor be retained by tags.
  function zoneFacts(zone: FocusScanLane) {
    const origin = origins?.get(zone.id)
    const projectKey = focusLaneProjectKey(zone)
    return { id: zone.id, name: zone.name, path: zone.path, hostId: zone.hostId, workspaceId: zone.workspaceId,
      projectWorkspaceId: zone.projectWorkspaceId, ...(zone.objectKind ? { objectKind: zone.objectKind } : {}), resourceMenus,
      projectKey, current: zone.id === currentLaneId, selected: selectedProjectKey === projectKey,
      label: zone.labels.slice(1).join(' / ') || 'Root', summary: zone.summary,
      title: [zone.name, displayPath(zone.path, zone.hostId), zone.summary, origin?.label, ...(origin?.locations ?? []), ...(origin?.addresses ?? [])].filter(Boolean).join('\n'),
      unknown: origin?.kind === 'unknown', locationUnconfirmed: zone.locationUnconfirmed, recovery: zone.recovery }
  }
  function zoneHeading(lane: FocusScanLane) {
    const facts = zoneFacts(lane)
    const previous = previousHeadings.current.get(lane.id)
    const entry = previous && shallow(previous.facts, facts) ? previous : { facts, heading: renderZoneHeading(facts) }
    headings.set(lane.id, entry)
    return entry.heading
  }
  function renderZoneHeading(zone: ReturnType<typeof zoneFacts>): FocusTopicHeading {
    const control = <FocusLaneHeadingMenu enabled={zone.resourceMenus} lane={zone} onRename={target => zoneActions.current.renameCategory(target)} onChangeIcon={target => zoneActions.current.changeIcon(target)}>
      <button type="button" className="focus-project-lanes__axis focus-zone-heading__axis" data-focus-project-scope-control
        aria-current={zone.current ? 'location' : undefined} aria-pressed={zone.selected}
        title={zone.title} onClick={() => zoneActions.current.onSelect(zone.projectKey)}>
        <ThemeObjectBranchIcon size={11} /><span className="focus-project-lanes__label"><strong>{zone.label}</strong></span>
      </button>
    </FocusLaneHeadingMenu>
    const notice = zone.unknown || zone.locationUnconfirmed || zone.recovery !== null
      ? <span className="focus-zone-notice" data-focus-zone-notice={zone.id} key={zone.id} title={zone.name}>
        <span className="focus-zone-notice__name">{zone.label} · </span>
        {zone.unknown ? <span className="focus-project-lanes__source">Source unknown</span> : null}
        {zone.locationUnconfirmed ? <span className="focus-project-lanes__recovery">Location unconfirmed</span> : null}
        {zone.recovery ? <span className="focus-project-lanes__recovery">{zone.recovery === 'removed' ? 'Worktree removed' : 'Workspace unregistered'}</span> : null}
      </span> : undefined
    return { id: zone.id, name: zone.label, kind: 'worktree', summary: zone.summary, notice,
      content: <span className="focus-zone-heading" data-focus-zone-id={zone.id} key={zone.id}>{control}{notice}
        {zone.summary ? <span className="focus-project-lanes__summary" title={zone.summary}>{zone.summary}</span> : null}</span>,
      tagContent: <span className="focus-zone-heading" data-focus-zone-id={zone.id} key={zone.id}>{control}</span> }
  }
  const returnFocus = () => invoker.current?.isConnected ? invoker.current : null
  const descriptionId = useId()
  const [collapsed, setCollapsed] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const initialQuiet = useRef(new Map<string, boolean>())
  const currentCollectionId = lanes.find(lane => lane.collection?.topics.some(topic => topic.id === currentLaneId))?.id
  useEffect(() => {
    if (!revealRequestId || !currentCollectionId) return
    setCollapsed(current => { if (current.get(currentCollectionId) === false) return current; return new Map(current).set(currentCollectionId, false) })
  }, [revealRequestId, currentCollectionId])
  function toggleCollection(id: string, compact: boolean) {
    setCollapsed(current => new Map(current).set(id, !compact))
  }
  function toggleProject(key: string, compact: boolean) {
    void saveProjectChange({ kind: 'visibility', key, collapsed: !compact }, preferences ?? [])
  }
  const frames = focusProjectFrames(lanes)
  const projects = new Set(frames.map(frame => frame.project ? frame.key : frame.folderKey))
  const historyByProject = new Map(boardHistory.map(project => [project.key, project]))
  const compactLanes = new Map<string, boolean>()
  for (const lane of lanes) {
    const preference = focusProjectPreference(focusScanPreferenceKey(lane) ?? '', resourceMenus ? preferences ?? [] : [])
    const current = currentLaneId === lane.id || Boolean(lane.collection?.topics.some(topic => topic.id === currentLaneId))
    if (!initialQuiet.current.has(lane.id) && !forceExpanded) initialQuiet.current.set(lane.id, Boolean(quietLanes?.has(lane.id)))
    if (initialQuiet.current.get(lane.id) && (preference.pinned || current || protectedLanes?.has(lane.id)
      || revealedLaneIds?.has(lane.id) || quietLanes && !quietLanes.has(lane.id))) initialQuiet.current.set(lane.id, false)
    const automaticallyCompact = Boolean(initialQuiet.current.get(lane.id)) && !preference.pinned && !current && !protectedLanes?.has(lane.id)
    compactLanes.set(lane.id, !forceExpanded && !revealedLaneIds?.has(lane.id) && (lane.collection ? collapsed.get(lane.id) ?? automaticallyCompact : preference.collapsed ?? automaticallyCompact))
  }
  function renderFrame(frame: typeof frames[number], parentCollapsed?: boolean): ReactNode {
    const nested = parentCollapsed !== undefined, folder = frame.folderKey
    const first = frame.lanes[0]!, key = focusLaneProjectKey(first), preferenceKey = focusScanPreferenceKey(first)
    const history = frame.project ? historyByProject.get(key) : folder ? historyByProject.get(folder) : undefined
    const preference = focusProjectPreference(preferenceKey ?? '', resourceMenus ? preferences ?? [] : [])
    const resource = frame.project ? workspaces?.find(workspace => workspace.hostId === first.hostId && workspace.id === first.projectId) : undefined
    const name = resource?.name ?? first.labels[0] ?? first.name
    const revealed = frame.lanes.some(lane => revealedLaneIds?.has(lane.id)) ||
      !!frame.topics?.lanes.some(lane => revealedLaneIds?.has(lane.id))
    // A quiet checkout must not hide active or pinned Topics. An explicit project fold still applies.
    const compact = !revealed && frame.lanes.every(lane => compactLanes.get(lane.id)) &&
      (!frame.topics || preference.collapsed === true || frame.topics.lanes.every(lane => compactLanes.get(lane.id)))
    const currentProject = frame.lanes.some(lane => lane.id === currentLaneId) ||
      !!frame.topics?.lanes.some(lane => lane.collection?.topics.some(topic => topic.id === currentLaneId))
    const origin = frame.lanes.length === 1 ? origins?.get(first.id) : undefined
    const time = nested ? first.orderTime?.topics : first.orderTime
    const activityAt = time ? time.lastActivityAt : Math.max(0, ...frame.lanes.map(lane => lane.lastActivityAt ?? 0)) || null
    const title = <button type="button" className="focus-project-lanes__axis" data-focus-project-scope-control aria-current={currentProject ? 'location' : undefined} aria-pressed={selectedProjectKey === key} title={[resource ? displayPath(resource.path, resource.hostId) : name, ...(frame.lanes.length === 1 ? [first.summary, origin?.label, ...(origin?.locations ?? []), ...(origin?.addresses ?? [])] : [])].filter(Boolean).join('\n')} onClick={() => onSelect(key)}>
      {resource && resourceMenus ? <ProjectIcon workspaceId={resource.id} name={name} visible={visible} backdrop /> : <CollectionIcon size={15} />}
      <span className="focus-project-lanes__label"><strong>{name}</strong></span>
      <HostBadge context="Group Host" host={groupHost(first)} />
    </button>
    const category = first.collection?.confirmed && first.collection.categories.length === 1 ? first.collection.categories[0] : null
    const containerKey = frame.project ? focusZoneContainerKey('project', first.hostId, first.projectId)
      : category ? focusZoneContainerKey('collection', category.hostId, category.spaceId) : null
    const mode = focusZonePresentation(containerKey, frame.project ? 'project' : 'collection', resourceMenus ? zonePreferences : undefined, resourceMenus ? authoredTopicPresentation : undefined)
    const references = (field: 'contextRefs' | 'activeAgentRefs') => [...new Map(frame.lanes.flatMap(zone => zone[field]).map(ref => [JSON.stringify([ref.hostId, ref.id]), ref])).values()]
    const scanLanes: readonly FocusScanLane[] = frame.project ? [{ ...first, id: frame.key, labels: [name], name,
      zones: frame.lanes, zoneHeadings: new Map(frame.lanes.map(zone => [zone.id, zoneHeading(zone)])), zonePresentation: mode, contextRefs: references('contextRefs'), activeAgentRefs: references('activeAgentRefs'),
      summary: null, recovery: null, lastActivityAt: activityAt }] : [{ ...first, ...(resourceMenus ? { zonePresentation: mode } : {}) }]
    const layout = frame.project ? {
      containerKey, name, presentation: mode, defaultPresentation: focusZonePresentation(null, 'project', undefined)
    } : {
      containerKey, name: first.name, presentation: mode, defaultPresentation: focusZonePresentation(null, 'collection', undefined, authoredTopicPresentation),
      unavailable: 'Zone layout needs one confirmed project. Original members and their work surfaces remain available.'
    }
    const groupPreferences = resourceMenus && <FocusProjectPreferences active={visible} projectKey={preferenceKey} layout={layout}
      subject={nested || first.collection && !category ? 'Group' : 'Project'} name={nested ? `Topics in ${name}` : name} actions={resource ? <FocusProjectActions project={resource} /> : undefined}
      discussion={renderDiscussion ? state => renderDiscussion(scanLanes[0]!, state) : undefined} />
    // The combined position may come from the other, currently hidden section.
    // Only the section that owns a saved pin may expose its drag handle.
    const pinReason = resourceMenus && !nested && !preference.pinned && first.orderPinKey
      ? (frame.project ? 'Pinned via Topics' : 'Pinned via project') : undefined
    const inheritedPin = pinReason && <span className="focus-project-pin-source" role="img" aria-label={pinReason} title={pinReason}>
      <SemanticIcon name="action.pin" size={12} />
    </span>
    const projectIdentity = frame.project && <>
        {resourceMenus ? <button type="button" className="focus-project-disclosure" aria-label={`${compact ? 'Expand' : 'Collapse'} project · ${name}`} aria-expanded={!compact} disabled={preferencePending || forceExpanded || revealed} title={forceExpanded || revealed ? 'Expanded for this search or exact reveal' : compact ? 'Expand project' : 'Collapse project'} onClick={() => toggleProject(key, compact)}><ThemeNavigationDisclosureIcon size={11} /></button> : null}
        {resourceMenus && preference.pinned ? pinHandle(key, name, 'project') : inheritedPin}
        {resource && resourceMenus ? <WorkspaceRowContextMenu workspaceId={resource.id} path={displayPath(resource.path, resource.hostId)} branch={resource.branch ?? null} isLocal={Boolean(hosts?.some(host => host.id === resource.hostId && host.kind === 'local'))} onChangeIcon={() => changeIcon(folderSpaceIconTarget({ hostId: resource.hostId, repoPath: resource.repoPath ?? resource.path, name: resource.name }))}>{title}</WorkspaceRowContextMenu> : title}
      </>
    const projectNotice = frame.project && <>
        {frame.lanes.length === 1 ? <>{origin?.kind === 'unknown' ? <FocusProjectOrigin origin={origin} /> : null}
          {first.summary ? <span className="focus-project-lanes__summary" title={first.summary}>{first.summary}</span> : null}
          {first.recovery ? <span className="focus-project-lanes__recovery">{first.recovery === 'removed' ? 'Worktree removed' : 'Workspace unregistered'}</span> : null}</> : null}
      </>
    const drop = preferenceKey && dropTarget?.key === preferenceKey ? dropTarget.after ? 'after' : 'before' : undefined
    const section = <div key={frame.key} data-focus-order-key={folder ? undefined : focusScanOrderKey(first)} className={preferenceKey ? 'focus-project-frame' : undefined} data-project-group-key={frame.project ? key : undefined}
      hidden={parentCollapsed} data-focus-project-topics={nested ? '' : undefined}
      data-focus-current={frame.project && currentProject || undefined} data-focus-zone-presentation={resourceMenus || frame.project ? mode : undefined} data-focus-container-key={containerKey ?? undefined}
      data-pinned={preference.pinned || Boolean(pinReason) || undefined} data-focus-project-color={preferenceKey ? preference.color : undefined}
      data-project-drop-target={drop}
      style={preferenceKey ? { '--focus-project-color': focusProjectTint(preference.color) } as CSSProperties : undefined}
      onDragOver={event => { if (nested) event.stopPropagation(); if (preferenceKey && preference.pinned && dragged.current && dragged.current !== preferenceKey) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; const box = event.currentTarget.getBoundingClientRect(); setDropTarget({ key: preferenceKey, after: event.clientY > box.top + box.height / 2 }) } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null) }}
      onDrop={event => { if (nested) event.stopPropagation(); if (!preferenceKey) return; event.preventDefault(); const from = dragged.current; dragged.current = null; setDropTarget(null); const box = event.currentTarget.getBoundingClientRect(); if (from && preference.pinned) void saveProjectChange({ kind: 'move', key: from, target: preferenceKey, after: event.clientY > box.top + box.height / 2 }, preferences ?? []) }}>

      {scanLanes.map(lane => {
        const key = focusLaneProjectKey(lane)
        const current = frame.project ? currentProject : currentLaneId === lane.id || Boolean(lane.collection?.topics.some(topic => topic.id === currentLaneId))
        return <FocusLaneArticle name={lane.name} summary={lane.summary} visible={visible} className={`focus-project-lanes__row${!lane.collection && selectedProjectKey === key ? ' is-selected' : ''}`} data-focus-source={lane.collection ? 'collection' : origin?.kind} data-focus-collection={lane.collection ? lane.id : undefined} data-collapsed={compact || undefined} data-focus-current={current || undefined} data-project-id={lane.collection ? undefined : lane.projectId} data-project-key={lane.collection ? undefined : key} data-lane-id={lane.id} data-recovery={lane.recovery ?? undefined} key={lane.id}
          data-pinned={preference.pinned || undefined} data-focus-project-color={preference.color} data-project-drop-target={dropTarget?.key === key ? dropTarget.after ? 'after' : 'before' : undefined}
          >
          <div className="focus-project-lanes__track">{renderLane(lane,
          <FocusGroupHeader project={frame.project} active={visible} compact={compact} name={frame.project ? name : lane.name}
            activityAt={activityAt} interactionAt={time?.interactionAt} delivery={time?.delivery} onOpenDelivery={onOpenDelivery} includesTopics={!nested && !!first.orderTime?.topics}
            note={preference.note} collectionCount={lane.collection ? collectionCountLabel(lane) : undefined}
            identity={frame.project ? projectIdentity : lane.collection ? <>
              {resourceMenus && preference.pinned && preferenceKey ? pinHandle(preferenceKey, lane.name, category && !nested ? 'project' : 'group') : inheritedPin}

              <FocusLaneHeadingMenu enabled={resourceMenus} lane={nested ? { ...lane, topicSection: true } : lane} collapsed={compact} onToggleCollection={() => toggleCollection(lane.id, compact)} onRename={renameCategory} onChangeIcon={changeIcon}><button type="button" className="focus-project-lanes__axis focus-project-lanes__collection" aria-expanded={!compact}
                aria-current={lane.collection.topics.some(topic => topic.id === currentLaneId) ? 'location' : undefined}
                aria-label={`${nested ? `Topics in ${name}` : lane.name} · ${collectionCountLabel(lane)}`}
                title={`${lane.name} · ${collectionCountLabel(lane)}`} onClick={() => toggleCollection(lane.id, compact)}>
                <ThemeNavigationDisclosureIcon size={11} aria-hidden="true" /><FocusCollectionHeadingIcon lane={lane} icons={icons} resourceMenus={resourceMenus} />
                <span className="focus-project-lanes__label"><strong>{nested ? 'Topics' : lane.name}</strong></span>
                <HostBadge context="Group Host" host={groupHost(lane)} />
              </button></FocusLaneHeadingMenu>
            </> : <><FocusProjectOrigin origin={origin} />
            <FocusLaneHeadingMenu enabled={resourceMenus} lane={lane} onRename={renameCategory} onChangeIcon={changeIcon}><button type="button" className="focus-project-lanes__axis" data-focus-project-scope-control aria-describedby={lane.summary ? descriptionId + lane.id : undefined} aria-current={currentLaneId === lane.id ? 'location' : undefined} aria-pressed={selectedProjectKey === focusLaneProjectKey(lane)} title={[`${lane.name} · ${lane.activeAgentRefs.length} live`, groupHost(lane).label, displayPath(lane.path, lane.hostId)].filter(Boolean).join('\n')} onClick={() => onSelect(focusLaneProjectKey(lane))}>
              {lane.objectKind === 'topic' || lane.objectKind === 'mote'
                ? <><SpaceObjectIcon kind={lane.objectKind} name={lane.labels.at(-1)!} topicGlyph manualIcon={lane.objectIconKey ? icons[lane.objectIconKey] ?? null : null} avatarWorkspaceId={lane.workspaceId} avatarTopicId={lane.topicId ?? undefined} avatarObjectKey={lane.objectIconKey} /><span className="focus-project-lanes__label"><strong>{lane.labels.at(-1)}</strong></span></>
                : <>{lane.labels.map((label, index) => <span className="focus-project-lanes__label" key={index}><ThemeObjectBranchIcon size={11} /><strong>{label}</strong></span>)}</>}
              <HostBadge context="Group Host" host={groupHost(lane)} />
            </button></FocusLaneHeadingMenu>
            {lane.summary ? <span id={descriptionId + lane.id} className="focus-project-lanes__summary">{lane.summary}</span> : null}</>}
            notice={frame.project ? projectNotice : <>
              {lane.collection && lane.summary ? <span className="focus-project-lanes__recovery focus-project-lanes__collection-notice" role="status" title={lane.summary}>Details unconfirmed</span> : null}
              {lane.collection?.pending ? <span className="focus-project-lanes__recovery focus-project-lanes__collection-notice" role="status" title="Project membership changed. Finish editing or leave the current card to update its grouping.">Update pending</span> : null}
              {lane.locationUnconfirmed && lane.projectId !== 'unconfirmed-project' ? <span className="focus-project-lanes__recovery">Location unconfirmed</span> : null}
              {lane.recovery ? <span className="focus-project-lanes__recovery">{lane.recovery === 'removed' ? 'Worktree removed' : 'Workspace unregistered'}</span> : null}
            </>}
            actions={<>
              {onLaunch && !nested && (frame.project || lane.collection) ? <FocusProjectLauncherButton
                project={{ spaceIds: focusScanProjectSpaceIds(lane), name }} onOpen={onLaunch} /> : null}
              {frame.project || lane.collection ? groupPreferences : null}
            </>} />
          , compact)}</div>
        </FocusLaneArticle>
      })}
      {frame.topics ? renderFrame(frame.topics, compact) : null}
      {history && frame.project ? <FocusProjectObservation key="history" project={history} projectName={name} revealHistory={revealHistory}
        onRead={onRead} /> : null}
    </div>
    if (!folder) return section
    return <div key={folder} data-focus-order-key={focusScanOrderKey(first)} data-project-drop-target={drop}>
      {section}
      {history ? <FocusProjectObservation key="history" project={history} recent onRead={onRead} /> : null}
    </div>
  }
  return <section className="focus-project-lanes" aria-label="Focus context scan">
    {preferencePending ? <div className="focus-project-order-status" role="status">Saving group preferences…</div> : null}
    {orderFailure ? <div className="focus-project-order-error" role="status">{orderFailure.message}<Button type="button" onClick={() => void saveProjectChange(orderFailure.change, orderFailure.original)}>Retry {orderFailure.change.kind === 'move' ? 'group order' : 'project visibility'}</Button>
      <Button type="button" onClick={() => {
        const current = useAppStore.getState().config?.focus?.projects ?? []
        void saveProjectChange(orderFailure.change, current)
      }}>Retry using current settings</Button></div> : null}
    <div className="focus-project-lanes__rows" ref={rowsRef}>
      {rowsOverlay}
      {leading}
      {/* History-only projects keep the same keyed frame and history child as live projects. */}
      {[...frames.map(frame => renderFrame(frame)), ...boardHistory.filter(project => !projects.has(project.key)).map(project =>
        <div className="focus-project-lanes__row" data-project-id={project.projectId} data-project-key={project.key} data-observed-project="true" key={project.key}>
          <FocusProjectObservation key="history" project={project} recent onRead={onRead} />
        </div>)]}
    </div>
    {!leading && lanes.length === 0 && boardHistory.length === 0 ? <p className="focus-project-lanes__empty">No matching contexts</p> : null}
    {categoryTarget ? <TopicCategoryDialog target={categoryTarget} onClose={() => setCategoryTarget(null)} returnFocus={returnFocus} /> : null}
    {iconTarget ? <SpaceIconPicker target={iconTarget} onClose={() => setIconTarget(null)} returnFocus={returnFocus} /> : null}
  </section>
}

/** Inspect held Topic text without growing or repacking the original lane. */
function FocusLaneArticle({ name, summary, visible, children, ...props }: ComponentProps<'article'> & { name: string; summary: string | null; visible: boolean }) {
  const tooltip = useWorkbenchNameTooltip(name, summary ?? '', !visible || !summary, { placement: 'top-start', pointerPassThrough: true })
  const inspect = (event: SyntheticEvent<HTMLElement>) => {
    const heading = event.currentTarget.querySelector<HTMLElement>('.focus-project-lanes__heading')
    const target = event.target as Element
    if (!event.currentTarget.contains(target)) return
    // The Agent's own preview takes priority over its lane's background text.
    if (target !== event.currentTarget && (!heading?.contains(target) ||
      target.closest('button:not(.focus-project-lanes__axis)'))) { tooltip.hide(); return }
    tooltip.showFor(heading ?? event.currentTarget)
  }
  return <article {...props} onMouseOver={inspect} onMouseLeave={tooltip.hide}
    onFocus={inspect} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) tooltip.hide()
    }}>{children}{tooltip.content}</article>
}

function FocusProjectOrigin({ origin }: { origin: FocusLaneOrigin | undefined }) {
  if (!origin || origin.kind === 'project') return null
  return <span className="focus-project-lanes__source" title={[origin.label, ...(origin.addresses.length ? origin.addresses : origin.locations)].join('\n')}>
    {origin.label}{origin.locations.length ? <span> · {origin.locations.join(' / ')}</span> : null}
  </span>
}

const FocusProjectObservation = memo(function FocusProjectObservation({ project, projectName, recent = false, onRead, showCards = true, revealHistory = false }: {
  project: FocusRetainedProject; recent?: boolean; onRead: ((at: number) => void) | undefined
  projectName?: string
  revealHistory?: boolean
  showCards?: boolean
}) {
  const withinProject = projectName !== undefined
  const [expanded, setExpanded] = useState(false)
  const showHistory = withinProject ? expanded || revealHistory : showCards
  const historyId = useId()
  const hosts = useAppStore(state => state.config?.hosts)
  const zone = useAppStore(state => state.focusTimelineRuler.timeZone)
  const time = useMemo(() => createFocusTimeFormatters(zone), [zone])
  const displayPath = usePathDisplay()
  const activity = project.lastActivityAt !== null && project.lastActivityAt > (project.lastFocusedAt ?? 0)
  const at = activity ? project.lastActivityAt : project.lastFocusedAt
  const status = project.state === 'retired' ? 'Closed source' : project.state === 'active' ? 'Stored source · No current Context' : 'Current status unknown'
  // A current frame can briefly show only its saved visits. Keep a visit in
  // use open when the current facts return to that same frame.
  const keepRecentHistoryOpen = !withinProject && recent ? () => setExpanded(true) : undefined
  return <div className="focus-retained-projects__project" data-project-history={withinProject ? project.key : undefined}>
    {withinProject ? <button type="button" className="focus-retained-projects__toggle focus-project-history__toggle" aria-label={`History in ${projectName} · ${project.observations.length} saved`}
      aria-expanded={showHistory} aria-controls={historyId} onClick={() => setExpanded(!showHistory)} disabled={revealHistory}>
      <ThemeNavigationDisclosureIcon size={12} aria-hidden="true" /><ThemeObjectHistoryIcon size={13} aria-hidden="true" />
      <span>History</span><span className="focus-retained-projects__count">{project.observations.length}</span>
    </button> : null}
    <div id={historyId} className={withinProject ? 'focus-project-history__content' : undefined} hidden={withinProject && !showHistory} onFocusCapture={keepRecentHistoryOpen} onPointerDownCapture={keepRecentHistoryOpen}>
    {!withinProject || showHistory ? <button type="button" className={`focus-retained-projects__row${withinProject ? ' focus-project-history__read' : ''}`}
      data-retained-project={withinProject || recent ? undefined : project.key} data-recent-project={recent ? project.key : undefined}
    aria-label={`View ${project.name} focus history`} disabled={at === null}
    title={[project.name, status, 'Observed project · Focus visits and task activity are separate', displayPath(project.identity.workspacePath, project.hostId), project.identity.branch, project.identity.topicId, at === null ? 'Focus time not recorded' : time.detailed(at)].filter(Boolean).join('\n')}
    onPointerDownCapture={event => {
      if (event.button !== 0) return
      event.stopPropagation(); event.preventDefault()
    }} onClick={() => { if (at !== null) onRead?.(at) }}>
    <span className="focus-retained-projects__identity">{withinProject ? <span>View in timeline</span> : <>
      {recent ? <ThemeObjectHistoryIcon size={13} aria-hidden="true" /> : null}<strong>{project.name}</strong>{project.identity.source ? <span className="focus-retained-projects__source" title={`Original Runtime: ${project.identity.source.runtimeId ?? 'unconfirmed'}`}>Original source</span> : <HostBadge context="Group Host" host={hostIdentityProjection(project.hostId, hosts?.find(host => host.id === project.hostId))} />}
    </>}</span>
    <span className="focus-retained-projects__date">{activity ? 'Last active' : 'Last focused'} {at === null ? '· Time unknown' : <time dateTime={new Date(at).toISOString()}>{time.dateClock(at)}</time>}</span>
    </button> : null}
    {showHistory ? <section aria-label={`Saved tasks in ${projectName ?? project.name}`}>
        {!withinProject ? <header className="focus-context-group__header" title={status}><strong>Saved</strong><span className="focus-context-group__count">{project.observations.length}</span></header> : null}
        <div className="focus-saved-tasks" role="list">{project.observations.map(entry =>
          <FocusSavedTaskRow key={JSON.stringify([entry.identity!.hostId, entry.sessionId])} entry={entry} time={time} displayPath={displayPath} onRead={onRead} />
        )}</div>
    </section> : null}
    </div>
  </div>
})

/** A lightweight view of the original focus observations, not another lane or
 * Session directory. Unknown spatial/control facts remain absent. */
export function FocusRetainedProjects({ projects, total, onRead }: {
  projects: readonly FocusRetainedProject[]; total: number; onRead(at: number): void
}) {
  const [expanded, setExpanded] = useState(false)
  if (!total) return null
  return <section className="focus-retained-projects" aria-label="Retained project observations">
    <button type="button" className="focus-retained-projects__toggle" aria-label="Retained projects" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <ThemeNavigationDisclosureIcon size={12} aria-hidden="true" /><ThemeObjectHistoryIcon size={13} aria-hidden="true" /><span>Past projects</span>
      <span className="focus-retained-projects__count">{projects.length === total ? total : `${projects.length} of ${total}`}</span>
    </button>
    <div className="focus-retained-projects__rows" hidden={!expanded}>
      {projects.map(project => <FocusProjectObservation key={project.key} project={project} onRead={onRead} showCards={expanded} />)}
      {projects.length === 0 ? <p className="focus-project-lanes__empty">No matching historical projects</p> : null}
    </div>
  </section>
}
