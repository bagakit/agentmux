import * as Menu from './DropdownMenu'
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, pointerWithin, useDndContext, useDroppable, useSensor, useSensors, type PointerSensorProps, type CollisionDetection, type DragEndEvent, type DragStartEvent, type KeyboardCoordinateGetter, type Modifier } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { getEventCoordinates, getOwnerDocument, CSS } from '@dnd-kit/utilities'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { TextInput } from '@agentmux/client-ui/input'
import type { AgentMuxSurveyOrganization } from '@agentmux/core/control'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { createPortal } from 'react-dom'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { surveyRowKeys, type SurveyContentDrag, type SurveyPageDrop, type SurveyTabDrop, type SurveyContentReference, type SurveyCompositionDropTarget } from '../lib/survey-composition-drag'
import type { SurveyListOrganizationModel } from '../hooks/useSurveyListOrganization'
import { surveyCount, useSurveySelection } from '../lib/survey-selection'
import { moveSurveyListItem } from '../lib/survey-list'
import { moveSurveyRecents, surveyPageOrderKey, surveyZoneOrderKey as itemKey, surveyGroupOrderKey as groupKey } from '../lib/survey-recents'
import { reorderSurveyPages, type SurveyPageOrderDrop } from '../lib/survey-page-order'
import type { AgentMuxSurveyPageReference } from '@agentmux/core/control'

const DragIcon = semanticIconComponent('action.drag')
const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const MoreIcon = semanticIconComponent('action.more')
const EditIcon = semanticIconComponent('action.edit')
const RemoveIcon = semanticIconComponent('action.remove')
const ConfirmIcon = semanticIconComponent('action.confirm')
const CancelIcon = semanticIconComponent('action.cancel')
type RecentList = {
  order: readonly string[]
  pages: readonly AgentMuxSurveyPageReference[]
  render(mixed: (pages: ReadonlyMap<string, ReactNode>) => ReactNode): ReactNode
  commit(order: string[]): void
  contentRow(): string | null
}
const ungroupedKey = 'survey-ungrouped'
const independentKey = JSON.stringify(['independent-research'])
const listSortingAxis: Modifier = ({ active, transform }) => active?.data.current?.kind === 'item' || active?.data.current?.kind === 'group' || active?.data.current?.kind === 'page-order'
  ? { ...transform, x: 0 } : transform

type Target = { kind: 'item'; zoneId: string; groupId: string | null; index: number } | { kind: 'group'; groupId: string } | { kind: 'ungrouped' }
type Composition = { start(reference: SurveyContentReference): string | null; canDrop(target: SurveyCompositionDropTarget): boolean; drop(target: SurveyCompositionDropTarget | null): void }
type DropData = Target | SurveyTabDrop | SurveyPageDrop | SurveyPageOrderDrop | { kind: 'composition-target'; target: SurveyCompositionDropTarget }
// A list gap belongs to the two adjacent rows. Never infer an insertion from
// external space or a pointer outside the sidebar.
function betweenRows(args: Parameters<CollisionDetection>[0], peers: readonly string[], from: string) {
  const pointer = args.pointerCoordinates
  if (!pointer) return null
  for (let i = 1; i < peers.length; i++) {
    const previous = peers[i - 1]!, next = peers[i]!
    const upper = args.droppableRects.get(previous), lower = args.droppableRects.get(next)
    if (!upper || !lower || pointer.y < upper.bottom || pointer.y > lower.top || lower.top - upper.bottom > 16 ||
      pointer.x < Math.max(upper.left, lower.left) || pointer.x > Math.min(upper.right, lower.right)) continue
    if (previous === from || next === from) return []
    return [{ id: previous, data: { insertionEdge: 'after' } }]
  }
  return null
}

const contentTarget = (data: DropData | undefined): SurveyCompositionDropTarget | null => data?.kind === 'item' ? { kind: 'research', zoneId: data.zoneId }
  : data?.kind === 'tab-order' ? data : data?.kind === 'page-target' ? data.reference : data?.kind === 'composition-target' ? data.target : null

/** A container is a destination only across containers; ordering uses an exact row. */
function acceptsContainer(from: Target | undefined, groupId: string | null): boolean {
  return from?.kind === 'item' ? from.groupId !== groupId
    : from?.kind === 'group' && groupId !== null && from.groupId !== groupId
}

// PointerSensor uses the first move past the distance threshold only for activation.
// Forward that same point so a one-move drag can highlight and drop on an adjacent row.
class SurveyPointerSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    const document = getOwnerDocument(props.event.target)
    const pointerId = (props.event as PointerEvent).pointerId
    let point: { x: number; y: number } | undefined
    const remember = (event: PointerEvent) => {
      if (event.pointerId === pointerId) point = { x: event.clientX, y: event.clientY }
    }
    const stop = () => document.removeEventListener('pointermove', remember, true)
    document.addEventListener('pointermove', remember, true)
    super({ ...props,
      onAbort(id) { stop(); props.onAbort(id) },
      onStart(origin) {
        stop()
        props.onStart(origin)
        if (point) props.onMove(point)
      }
    })
  }
}

const rowSelector = 'button[data-survey-content-key], .survey-list-group-toggle'
const listPointerOptions = { activationConstraint: { distance: 5 } }

/** One sensor routes list sorting and content drops to their respective original owners. */
export function SurveyItemList({ recent, selectionScope, groupActions, groupPageCount, onExpandSelection, onSelectContentKey, onDeriveKey, footer, model, titles, renderItem, visible, selectedZoneId, selectionKey, sidebarCollapsed, onCancelSelection, leading, trailing, pinnedZoneIds = [], pinnedPages, todayPages, composition, pageOrder }: {
  recent?: RecentList | undefined
  selectionScope?: string | undefined
  pageOrder?: { references: readonly AgentMuxSurveyPageReference[]; commit(next: readonly AgentMuxSurveyPageReference[], expected: readonly AgentMuxSurveyPageReference[]): void }
  footer?(selectedZoneIds: string[]): ReactNode
  onExpandSelection?(): void
  onSelectContentKey?(key: string, event: React.KeyboardEvent): void
  onDeriveKey?(key: 'd' | 't', selectedZoneIds: string[]): boolean
  groupPageCount?(zoneIds: readonly string[]): number | undefined
  groupActions?(zoneIds: string[], clear: () => void): ReactNode
  onCancelSelection?: (() => void) | undefined
  leading?: ReactNode
  trailing?: ReactNode
  pinnedZoneIds?: readonly string[]
  pinnedPages?: ReactNode
  todayPages?: ReactNode
  composition?: Composition | undefined
  model: SurveyListOrganizationModel
  titles: ReadonlyMap<string, string>
  renderItem(zoneId: string, dragHandle: ReactNode, compositionEnabled: boolean): ReactNode
  visible: boolean
  selectedZoneId?: string | undefined
  selectionKey: string | null
  sidebarCollapsed: boolean
}) {
  // Counts, selection and drop targets describe the rows in this view.
  // Edits below still use the complete original organization.
  const pinnedSet = new Set(pinnedZoneIds)
  const visibleMember = (id: string) => titles.has(id) && !pinnedSet.has(id)
  const ungrouped = model.effective.ungrouped.filter(visibleMember)
  const groups = model.effective.groups.map(group => ({ ...group, zoneIds: group.zoneIds.filter(visibleMember) }))
  const recentDrag = useRef<{ from: string; order: readonly string[]; visible: string[] } | null>(null)
  const available = new Set([...(recent?.pages.map(surveyPageOrderKey) ?? []), ...ungrouped.map(itemKey), ...groups.map(group => groupKey(group.groupId))])
  const peers = useShallow((order: readonly string[]) => order.filter(key => available.has(key)))(recent?.order ?? [])
  if (recent && groups.length > 1) {
    const positions = new Map(peers.map((key, i) => [key, i]))
    groups.sort((a, b) => positions.get(groupKey(a.groupId))! - positions.get(groupKey(b.groupId))!)
  }
  const [groupSelection = [], setGroupSelection] = useSurveySelection<string>(selectionScope)
  const groupAnchor = useMemo<{ current: string | null }>(() => ({ current: null }), [selectionScope])
  const picked = new Set(groupSelection)
  const pickedGroups = groups.filter(group => picked.has(group.groupId))
  const clearGroups = () => { setGroupSelection(undefined); groupAnchor.current = null }
  function selectGroup(id: string, event: React.MouseEvent | React.KeyboardEvent) {
    const additive = event.metaKey || event.ctrlKey
    const from = groups.findIndex(group => group.groupId === groupAnchor.current)
    if (event.shiftKey && from >= 0) {
      const to = groups.findIndex(group => group.groupId === id)
      const range = groups.slice(Math.min(from, to), Math.max(from, to) + 1).map(group => group.groupId)
      setGroupSelection(additive ? [...new Set([...groupSelection, ...range])] : range)
    } else {
      groupAnchor.current = id
      if (!additive && !event.shiftKey) return false
      setGroupSelection(picked.has(id) ? groupSelection.filter(member => member !== id) : [...groupSelection, id])
    }
    if (sidebarCollapsed) onExpandSelection?.()
    onCancelSelection?.()
    return true
  }
  useEffect(() => { if (onCancelSelection && groupSelection.length) clearGroups() }, [selectionScope, Boolean(onCancelSelection), groupSelection.length])
  const keyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
    const contentDrag = args.context.active?.data.current?.kind === 'content'
    const groupDrag = args.context.active?.data.current?.kind === 'group'
    const pageDrag = args.context.active?.data.current?.kind === 'page-order'
    if (contentDrag) {
      const direction = event.code, current = args.context.collisionRect
      if (!current || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(direction)) return
      event.preventDefault()
      const candidates = args.context.droppableContainers.getEnabled().flatMap(container => {
        const target = contentTarget(container.data.current as DropData | undefined)
        const rect = args.context.droppableRects.get(container.id)
        if (!rect || !target || !composition?.canDrop(target)) return []
        const valid = direction === 'ArrowDown' ? rect.top > current.top : direction === 'ArrowUp' ? rect.top < current.top
          : direction === 'ArrowRight' ? rect.left > current.left : rect.left < current.left
        return valid ? [rect] : []
      })
      candidates.sort((a, b) => Math.hypot(a.left - current.left, a.top - current.top) - Math.hypot(b.left - current.left, b.top - current.top))
      const target = candidates[0]
      return target ? { x: target.left + (target.width - current.width) / 2, y: target.top + (target.height - current.height) / 2 } : undefined
    }
    const rects = new Map([...args.context.droppableRects].filter(([id]) => {
      const data = args.context.droppableContainers.get(id)?.data.current as DropData | undefined
      if (!data || data.kind === 'composition-target' || data.kind === 'page-target' || data.kind === 'tab-order') return false
      if (recentDrag.current) return available.has(String(id))
      if (pageDrag) return data.kind === 'page-order'
      if (data.kind === 'page-order') return false
      if (groupDrag) return data.kind === 'group'
      if (data.kind === 'item') return true
      if (data.kind === 'ungrouped') return ungrouped.length === 0
      const group = groups.find(group => group.groupId === data.groupId)
      return group?.collapsed || !group?.zoneIds.length
    }))
    return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableRects: rects } })
  }
  // Sensor identity fans out to every draggable. Keyboard moves still read
  // the current committed membership and drop constraints, including mid-drag.
  const coordinates = useRef(keyboardCoordinates)
  useLayoutEffect(() => { coordinates.current = keyboardCoordinates })
  const keyboardOptions = useMemo(() => ({
    coordinateGetter: ((event, args) => coordinates.current(event, args)) satisfies KeyboardCoordinateGetter
  }), [])
  const sensors = useSensors(useSensor(SurveyPointerSensor, listPointerOptions), useSensor(KeyboardSensor, keyboardOptions))
  const held = useRef<{ expected: AgentMuxSurveyOrganization; editable: AgentMuxSurveyOrganization; groupIds: Set<string> } | null>(null)
  const pageBaseline = useRef<{ expected: readonly AgentMuxSurveyPageReference[]; visible: readonly AgentMuxSurveyPageReference[] } | null>(null)
  const ownerDocument = useWorkbenchDocument()
  const listNode = useRef<HTMLDivElement>(null)
  const selectedGroup = selectedZoneId ? groups.find(group => group.zoneIds.includes(selectedZoneId)) : undefined
  // Only navigation moves the sidebar. A loading/title update must not pull
  // someone back to the selection or move focus away from the original page.
  useLayoutEffect(() => {
    const list = listNode.current, view = list?.ownerDocument.defaultView
    if (!visible || !selectionKey || !list || !view) return
    const frame = view.requestAnimationFrame(() => {
      const row = list.querySelector<HTMLElement>('.survey-item-row[data-selected="true"]')
      const heading = row?.closest('.survey-list-group[data-collapsed="true"]')?.querySelector<HTMLElement>('.survey-list-group-toggle')
      const tab = !sidebarCollapsed && row?.querySelector<HTMLElement>('.survey-tab-column[aria-current="true"]')
      const target = heading || tab || row
      if (!target) return
      const rect = target.getBoundingClientRect(), bounds = list.getBoundingClientRect()
      if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top
      else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom
    })
    return () => view.cancelAnimationFrame(frame)
  }, [visible, selectionKey, sidebarCollapsed, selectedGroup?.groupId, selectedGroup?.collapsed])
  const pointerCapture = useRef<{ node: Element; pointerId: number } | null>(null)
  const contentLabel = useRef<string | null>(null)
  const contentPresentation = useRef<SurveyContentDrag['presentation']>(undefined)
  const previewBounds = useRef<DOMRect | null>(null)
  const [dragging, setDragging] = useState(false)
  const releasePointer = () => {
    const capture = pointerCapture.current
    pointerCapture.current = null
    if (capture?.node.hasPointerCapture?.(capture.pointerId)) capture.node.releasePointerCapture(capture.pointerId)
  }
  useEffect(() => releasePointer, [])
  useEffect(() => {
    if (!visible) { releasePointer(); held.current = null; setDragging(false); composition?.drop(null) }
  }, [visible])
  function start(event: DragStartEvent) {
    const page = event.active.data.current as SurveyPageOrderDrop | undefined
    pageBaseline.current = !recent && page?.kind === 'page-order' && pageOrder ? { expected: [...pageOrder.references], visible: [...page.order] } : null
    if (event.active.data.current?.kind === 'content') { held.current = null; contentPresentation.current = (event.active.data.current as SurveyContentDrag).presentation; contentLabel.current = composition?.start((event.active.data.current as SurveyContentDrag).reference) ?? null }
    else {
      contentLabel.current = null
      const drag = event.active.data.current
      const groupIds = drag?.kind === 'group' && picked.has(drag.groupId) ? picked : new Set<string>()
      held.current = { expected: model.stored, editable: model.editable, groupIds }
    }
    const from = event.active.data.current?.kind === 'content' ? recent?.contentRow() : String(event.active.id)
    recentDrag.current = recent && from && available.has(from) ? { from, order: recent.order, visible: peers } : null
    const node = listNode.current
    const bounds = node?.getBoundingClientRect()
    previewBounds.current = bounds?.width ? bounds : null
    // Preview images and nested buttons can unmount during this same gesture.
    if (event.activatorEvent.type === 'pointerdown' && node?.isConnected && node.setPointerCapture) {
      const { pointerId } = event.activatorEvent as PointerEvent
      node.setPointerCapture(pointerId)
      pointerCapture.current = { node, pointerId }
    }
    setDragging(true)
  }
  function end({ active, over, collisions }: DragEndEvent) {
    const baseline = held.current; held.current = null; setDragging(false)
    releasePointer()
    const originalPages = pageBaseline.current; pageBaseline.current = null
    const drag = recentDrag.current; recentDrag.current = null
    const edge = collisions?.[0]?.data?.insertionEdge
    if (drag && (active.data.current?.kind !== 'content' || edge)) {
      if (active.data.current?.kind === 'content') composition?.drop(null)
      if (!recent || !over || recent.order !== drag.order || peers.length !== drag.visible.length || peers.some((key, i) => key !== drag.visible[i])) return
      const to = String(over.id), moving = baseline?.groupIds.size ? new Set([...baseline.groupIds].map(groupKey)) : new Set([drag.from])
      if (!available.has(to) || moving.has(to)) return
      const after = edge ? edge === 'after' : peers.indexOf(drag.from) < peers.indexOf(to)
      recent.commit(moveSurveyRecents(recent.order, peers, moving, to, after))
      return
    }
    if (active.data.current?.kind === 'page-order') {
      const from = active.data.current as SurveyPageOrderDrop, to = over?.data.current as SurveyPageOrderDrop | undefined
      if (!originalPages || to?.kind !== 'page-order' || !pageOrder) return
      const next = reorderSurveyPages(originalPages.expected, originalPages.visible, from.reference, to.reference)
      if (next !== originalPages.expected) pageOrder.commit(next, originalPages.expected)
      return
    }
    if (active.data.current?.kind === 'content') {
      composition?.drop(contentTarget(over?.data.current as DropData | undefined))
      return
    }
    if (!baseline || !over || active.id === over.id) return
    const from = active.data.current as Target, to = over.data.current as Target
    if (from.kind === 'group') {
      if (to.kind !== 'group') return
      const groups = baseline.editable.groups
      const moving = baseline.groupIds.size ? baseline.groupIds : new Set([from.groupId])
      if (moving.has(to.groupId)) return
      const remaining = groups.filter(group => !moving.has(group.groupId))
      const destination = remaining.findIndex(group => group.groupId === to.groupId)
      if (destination < 0) return
      const after = groups.findIndex(group => group.groupId === from.groupId) < groups.findIndex(group => group.groupId === to.groupId)
      remaining.splice(destination + Number(after), 0, ...groups.filter(group => moving.has(group.groupId)))
      if (remaining.every((group, i) => groups[i] === group)) return
      void model.commit({ ...baseline.editable, groups: remaining }, baseline.expected)
    } else if (from.kind === 'item') {
      const target = to.kind === 'ungrouped' ? null : to.groupId
      // The surrounding container also covers the picked-up row and its gaps; it is not an end insertion.
      if (to.kind !== 'item' && !acceptsContainer(from, target)) return
      const members = target === null ? baseline.editable.ungrouped : baseline.editable.groups.find(group => group.groupId === target)?.zoneIds
      if (!members) return
      if (to.kind === 'item' && from.groupId === target) {
        const reordered = arrayMove(members, members.indexOf(from.zoneId), members.indexOf(to.zoneId))
        const next = target === null ? { ...baseline.editable, ungrouped: reordered }
          : { ...baseline.editable, groups: baseline.editable.groups.map(group => group.groupId === target ? { ...group, zoneIds: reordered } : group) }
        void model.commit(next, baseline.expected)
        return
      }
      const without = members.filter(id => id !== from.zoneId)
      const overIndex = to.kind === 'item' ? without.indexOf(to.zoneId) : -1
      const after = to.kind === 'item' && active.rect.current.translated && active.rect.current.translated.top > over.rect.top + over.rect.height / 2
      const index = overIndex < 0 ? without.length : overIndex + (after ? 1 : 0)
      void model.commit(moveSurveyListItem(baseline.editable, from.zoneId, target, index), baseline.expected)
    }
  }
  const rows = (members: string[], groupId: string | null, enabled = visible) => <SortableContext items={members.map(itemKey)} strategy={verticalListSortingStrategy}>
    {members.map((zoneId, index) => <SortableItem index={index} key={zoneId} zoneId={zoneId} groupId={groupId} title={titles.get(zoneId)!} visible={enabled} render={renderItem} />)}
  </SortableContext>
  const groupRow = (group: typeof groups[number]) => <SurveyListGroup key={groupKey(group.groupId)} group={group} pages={groupPageCount?.(group.zoneIds)} model={model} visible={visible} composition={composition} selected={group === selectedGroup} picked={picked.has(group.groupId)} onSelectGroup={selectGroup}>
    {rows(group.zoneIds, group.groupId, visible && !group.collapsed)}
  </SurveyListGroup>
  const mixedRows = (pages: ReadonlyMap<string, ReactNode>) => {
    const entries = new Map(pages)
    ungrouped.forEach((zoneId, index) => entries.set(itemKey(zoneId), <SortableItem index={index} key={itemKey(zoneId)} zoneId={zoneId}
      groupId={null} title={titles.get(zoneId)!} visible={visible} render={renderItem} />))
    groups.forEach(group => entries.set(groupKey(group.groupId), groupRow(group)))
    return <SortableContext items={peers} strategy={verticalListSortingStrategy}>
      {peers.map(key => entries.get(key))}
    </SortableContext>
  }
  const selectedZones = onCancelSelection ? [] : pickedGroups.flatMap(group => group.zoneIds)
  // A compact research shows its title button only during selection. If Escape
  // removes that button, keep keyboard navigation in the same research.
  const cancelRow = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const row = cancelRow.current
    cancelRow.current = null
    if (visible && row?.isConnected && row.dataset.headerless === 'true' && row.ownerDocument.activeElement === row.ownerDocument.body)
      row.querySelector<HTMLButtonElement>('.survey-tab-column')?.focus()
  }, [visible, Boolean(onCancelSelection)])
  function listKey(event: React.KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    const list = event.currentTarget
    if (!visible || dragging || event.defaultPrevented || isImeOwnedKeyboardEvent(event) || !list.contains(target)) return
    if (event.key === 'Escape') {
      if ((!onCancelSelection && !pickedGroups.length) ||
        !target.closest('[data-survey-content-key], .survey-composition-checkbox, .survey-list-group-toggle, .survey-drag-handle, .survey-composition-toolbar')) return
      if (pickedGroups.length) clearGroups()
      else {
        cancelRow.current = target.closest('.survey-item-row')
        onCancelSelection?.()
      }
    } else {
      if (event.altKey || target !== list.ownerDocument.activeElement || !target.matches(rowSelector) || target.closest('[hidden],[inert]')) return
      const modified = event.metaKey || event.ctrlKey || event.shiftKey
      if (event.key === 'Enter' && modified) {
        if (!event.repeat) {
          const groupId = target.closest<HTMLElement>('[data-survey-group-header]')?.dataset.surveyGroupHeader
          if (groupId) selectGroup(groupId, event)
          else if (target.dataset.surveyContentKey) onSelectContentKey?.(target.dataset.surveyContentKey, event)
        }
      } else if (modified) return
      else if (event.key === 'd' || event.key === 't') {
        if (event.repeat || !onDeriveKey?.(event.key, selectedZones)) return
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        // Read current order only on a navigation gesture. No location or page is activated.
        const rows = [...list.querySelectorAll<HTMLElement>(rowSelector)].filter(row =>
          !row.closest('[hidden],[inert]') && !(sidebarCollapsed && row.closest('.survey-item-tabs')))
        const index = rows.indexOf(target)
        if (index < 0) return
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + (event.key === 'ArrowUp' ? -1 : 1)
        rows[next]?.focus()
      } else return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  return <><div ref={listNode} className="survey-page-list" data-dragging={dragging || undefined} onKeyDown={listKey}>
    <DndContext sensors={sensors} modifiers={[listSortingAxis]} onDragStart={start} onDragEnd={end} onDragCancel={() => { releasePointer(); recentDrag.current = null; held.current = null; setDragging(false); composition?.drop(null) }}
      accessibility={{ screenReaderInstructions: { draggable: 'Press Space to pick up. Use arrow keys to choose a destination. Press Space to drop, or Escape to cancel.' },
        announcements: {
          onDragStart: ({ active }) => active.data.current?.kind === 'content' ? `Picked up ${contentLabel.current ?? 'original content'}. Choose a research, a list group, or Make independent research.` : 'Picked up for reordering.',
          onDragOver: ({ active, over }) => {
            if (active.data.current?.kind !== 'content') return over ? 'Reorder at this position.' : 'No insertion target.'
            const target = contentTarget(over?.data.current as DropData | undefined)
            return !target ? 'No target. Content stays in place.' : target.kind === 'independent' ? 'Make independent research.'
              : target.kind === 'list-group' ? 'Move to this Survey list group.' : target.kind === 'tab-order' ? 'Reorder Tab in this research.' : target.kind === 'page' ? 'Combine into a new research.' : 'Move into this research.'
          },
          onDragEnd: ({ active, over }) => active.data.current?.kind === 'content' ? over ? 'Drop requested. Check the research or choose its exact destination.' : 'Canceled. Content stays in place.' : 'Reordering gesture ended.',
          onDragCancel: () => 'Canceled. Content stays in place.'
        } }}
      collisionDetection={args => {
        const content = args.active.data.current?.kind === 'content'
        const groupsOnly = args.active.data.current?.kind === 'group'
        const pagesOnly = args.active.data.current?.kind === 'page-order'
        // Only a whole top-level row can be inserted at an edge. Selected batches and
        // individual inner Tabs retain their exact composition targets.
        const drag = recentDrag.current
        if (drag && (!content || args.pointerCoordinates)) {
          const candidates = { ...args, droppableContainers: args.droppableContainers.filter(container => available.has(String(container.id))) }
          const hits = pointerWithin(candidates)
          if (!hits.length && args.pointerCoordinates) {
            const gap = betweenRows(args, peers, drag.from)
            if (gap) return gap
          }
          if (!content) return args.pointerCoordinates ? hits : closestCenter(candidates)
          const hit = hits[0], rect = hit && args.droppableRects.get(hit.id)
          if (hit && rect && hit.id !== drag.from) {
            const y = args.pointerCoordinates!.y, margin = Math.min(12, rect.height * 0.22)
            const insertionEdge = y < rect.top + margin ? 'before' : y > rect.bottom - margin ? 'after' : null
            if (insertionEdge) return [{ ...hit, data: { ...hit.data!, insertionEdge } }]
          }
        }
        const droppableContainers = args.droppableContainers.filter(container => {
          const data = container.data.current
          if (content) { const target = contentTarget(data as DropData | undefined); return Boolean(target && composition?.canDrop(target)) }
          if (pagesOnly) return data?.kind === 'page-order'
          if (data?.kind === 'page-order' || data?.kind === 'page-target' || data?.kind === 'tab-order' || data?.kind === 'composition-target') return false
          return groupsOnly ? data?.kind === 'group' : !args.pointerCoordinates || container.id !== args.active.id
        })
        const candidates = { ...args, droppableContainers }
        const pointer = pointerWithin(candidates)
        if (content) {
          const initial = args.active.rect.current.initial
          if (!args.pointerCoordinates && initial && args.collisionRect.left === initial.left && args.collisionRect.top === initial.top) return []
          return pointer.length ? pointer : args.pointerCoordinates ? [] : closestCenter(candidates)
        }
        const items = pointer.filter(hit => droppableContainers.find(container => container.id === hit.id)?.data.current?.kind === 'item')
        return items.length ? items : pointer.length ? pointer : args.pointerCoordinates ? [] : closestCenter(candidates)
      }}>
      {leading}
      {pickedGroups.length > 0 && !onCancelSelection && !sidebarCollapsed ? <div className="survey-composition-toolbar">
        <span role="status">{pickedGroups.length} {pickedGroups.length === 1 ? 'group' : 'groups'} selected</span>
        {groupActions?.(selectedZones, clearGroups)}
        <button type="button" aria-label="Cancel group selection" onClick={clearGroups}>Cancel</button>
      </div> : null}
      {pinnedZoneIds.length || pinnedPages ? <div className="survey-pinned-items" role="group" aria-label="Pinned Survey items">
        <span className="survey-pinned-heading">Pinned</span>
        <SortableContext items={pinnedZoneIds.map(itemKey)} strategy={verticalListSortingStrategy}>
          {pinnedZoneIds.filter(id => titles.has(id)).map((zoneId, index) => <SortableItem key={zoneId} zoneId={zoneId} index={index}
            groupId={model.effective.groups.find(group => group.zoneIds.includes(zoneId))?.groupId ?? null}
            title={titles.get(zoneId)!} visible={visible} render={(id, _handle, enabled) => renderItem(id, null, enabled)} />)}
        </SortableContext>
        {pinnedPages}
      </div> : null}
      {recent ? <>
        {recent.render(mixedRows)}
        {groups.length > 0 && dragging && <Ungrouped hasRows={false} hasGroups composition={composition} visible={visible}>{null}</Ungrouped>}
      </> : <>
        {todayPages}
        <Ungrouped hasRows={ungrouped.length > 0} hasGroups={groups.length > 0} composition={composition} visible={visible}>{rows(ungrouped, null)}</Ungrouped>
        <SortableContext items={groups.map(group => groupKey(group.groupId))} strategy={verticalListSortingStrategy}>
          {groups.map(groupRow)}
        </SortableContext>
        {trailing}
      </>}
      <IndependentDestination composition={composition} visible={visible} />
      {dragging && contentLabel.current ? createPortal(<SurveyDragOverlay label={contentLabel.current}
        presentation={contentPresentation.current} bounds={previewBounds.current} viewportHeight={ownerDocument.defaultView?.innerHeight ?? 0} />, ownerDocument.body) : null}
    </DndContext>
  </div>{footer?.(selectedZones)}</>
}

function Ungrouped({ children, hasRows, hasGroups, composition, visible }: { children: ReactNode; hasRows: boolean; hasGroups: boolean; composition?: Composition | undefined; visible: boolean }) {
  const { active } = useDndContext()
  const { setNodeRef, isOver } = useDroppable({ id: ungroupedKey, data: { kind: 'ungrouped' } satisfies Target })
  return <div ref={setNodeRef} className="survey-list-ungrouped" data-survey-list-group="ungrouped" data-drop-over={isOver && acceptsContainer(active?.data.current as Target | undefined, null) || undefined}>
    {hasGroups && (hasRows || active) ? <CompositionDestination target={{ kind: 'list-group', groupId: null }} composition={composition} visible={visible}><span className="survey-list-label">Ungrouped</span></CompositionDestination> : null}{children}
  </div>
}

function SortableItem({ zoneId, groupId, title, visible, render, index }: { index: number; zoneId: string; groupId: string | null; title: string; visible: boolean; render(id: string, handle: ReactNode, compositionEnabled: boolean): ReactNode }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging, isOver, activeIndex, overIndex } = useSortable({ id: itemKey(zoneId), data: { kind: 'item', zoneId, groupId, index } satisfies Target, disabled: !visible })
  const { active, over, collisions } = useDndContext()
  const insertion = isOver && collisions?.[0]?.data?.insertionEdge
  const content = !insertion && active?.data.current?.kind === 'content'
  const from = active?.data.current as Target | undefined
  const crossing = from?.kind === 'item' && from.groupId !== groupId && over?.id === itemKey(zoneId)
  const edge = insertion || (crossing
    ? active?.rect.current.translated && active.rect.current.translated.top > over.rect.top + over.rect.height / 2 ? 'after' : 'before'
    : isOver && activeIndex >= 0 && activeIndex !== overIndex ? activeIndex < overIndex ? 'after' : 'before' : undefined)
  return <div ref={setNodeRef} data-sort-edge={edge} data-compose-over={content && isOver || undefined} className="survey-list-item" data-dragging={isDragging || undefined} style={{ transform: CSS.Translate.toString(transform), transition }}>
    {render(zoneId, <button type="button" className="survey-drag-handle" {...attributes} {...listeners} aria-label={`Move survey item: ${title}`} title="Drag to reorder"><DragIcon size={12} /></button>, visible)}
    {content && isOver ? <span className="survey-compose-cue" aria-hidden="true">Move into research</span> : null}
  </div>
}

function SurveyListGroup({ group, pages, model, children, visible, selected, composition, picked, onSelectGroup }: { pages: number | undefined; picked: boolean; onSelectGroup(id: string, event: React.MouseEvent): boolean; group: AgentMuxSurveyOrganization['groups'][number]; model: SurveyListOrganizationModel; children: ReactNode; visible: boolean; selected: boolean; composition?: Composition | undefined }) {
  const { active, collisions } = useDndContext()
  const { setNodeRef, attributes, listeners, transform, transition, isDragging, isOver, activeIndex, overIndex } = useSortable({ id: groupKey(group.groupId), data: { kind: 'group', groupId: group.groupId } satisfies Target, disabled: !visible })
  const [menuOpen, setMenuOpen] = useState(false)
  const menuBaseline = useRef({ expected: model.stored, editable: model.editable })
  const [edit, setEdit] = useState<{ draft: string; expected: AgentMuxSurveyOrganization; editable: AgentMuxSurveyOrganization } | null>(null)
  const [saving, setSaving] = useState(false)
  const generation = useRef(0)
  useEffect(() => () => { ++generation.current }, [])
  useEffect(() => {
    if (model.renamingGroupId !== group.groupId && edit) { ++generation.current; setEdit(null) }
    if (model.renamingGroupId === group.groupId && !edit) setEdit({ draft: group.name, expected: model.stored, editable: model.editable })
  }, [model.renamingGroupId, group.groupId, group.name, model.stored, model.editable, edit])
  useEffect(() => { if (!visible) setMenuOpen(false) }, [visible])
  const cancel = () => { ++generation.current; setEdit(null); model.setRenamingGroupId(null) }
  const current = selected && group.collapsed
  const count = pages ? surveyCount(pages, 'page') : surveyCount(group.zoneIds.length, 'item')
  const description = [surveyCount(group.zoneIds.length, 'research item'), pages && count, current && 'Contains current item'].filter(Boolean).join(' · ')
  const edge = isOver ? collisions?.[0]?.data?.insertionEdge ?? (activeIndex < 0 || activeIndex === overIndex ? undefined : activeIndex < overIndex ? 'after' : 'before') : undefined
  return <section ref={setNodeRef} data-sort-edge={edge} className="survey-list-group"  data-survey-list-group={group.groupId} data-collapsed={group.collapsed} data-selected={selected || undefined} data-dragging={isDragging || undefined} data-drop-over={!edge && isOver && acceptsContainer(active?.data.current as Target | undefined, group.groupId) || undefined} style={{ transform: CSS.Translate.toString(transform), transition }}>
    <CompositionDestination target={{ kind: 'list-group', groupId: group.groupId }} composition={composition} visible={visible && !edit} label={group.name || 'Unnamed group'}><div className="survey-list-group-heading" data-survey-group-header={group.groupId} onPointerDown={event => {
      // The name still clicks to collapse; the original sensor suppresses that click once a drag starts.
      // Explicit controls and the existing grip keep their own pointer/keyboard activators.
      const target = event.target
      if (edit || !(target instanceof Element) || !event.currentTarget.contains(target) ||
        target.closest('button:not(.survey-list-group-toggle), input, textarea, select, a, [contenteditable]')) return
      listeners?.onPointerDown?.(event)
    }}>
      <button type="button" className="survey-drag-handle" {...attributes} {...listeners} aria-label={`Move survey group: ${group.name}`} title="Drag group"><DragIcon size={12} /></button>
      {edit ? <form className="survey-group-name" onSubmit={async event => {
        event.preventDefault(); if (saving) return
        setSaving(true)
        const started = generation.current
        try {
          const report = await model.commit({ ...edit.editable, groups: edit.editable.groups.map(original => original.groupId === group.groupId ? { ...original, name: edit.draft } : original) }, edit.expected)
          if (report && report.outcome !== 'refused') {
            if (generation.current === started) cancel()
            else setEdit(current => current?.expected === edit.expected && current.editable === edit.editable
              ? { ...current, expected: report.storedOrganization, editable: report.storedOrganization } : current)
          }
        } finally { setSaving(false) }
      }}>
        <TextInput autoFocus aria-label="Survey group name" value={edit.draft} onFocus={event => event.target.select()} onChange={event => { ++generation.current; setEdit({ ...edit, draft: event.target.value }) }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancel() } }} />
        <button type="submit" aria-label="Save group name" disabled={saving}><ConfirmIcon size={12} /></button>
        <button type="button" aria-label="Cancel group rename" onClick={cancel}><CancelIcon size={12} /></button>
      </form> : <>
        <button type="button" className="survey-list-group-toggle" aria-keyshortcuts={surveyRowKeys} title={`${group.name || 'Unnamed group'} · ${description}`}
          aria-description={description} aria-current={current ? 'location' : undefined} aria-pressed={picked} aria-expanded={!group.collapsed} aria-label={`${group.collapsed ? 'Expand' : 'Collapse'} survey group: ${group.name}`} onClick={event => {
          if (onSelectGroup(group.groupId, event)) return
          void model.commit({ ...model.editable, groups: model.editable.groups.map(original => original.groupId === group.groupId ? { ...original, collapsed: !original.collapsed } : original) }, model.stored)
        }}>
          <DisclosureIcon size={12} />{picked && <span aria-hidden="true"><ConfirmIcon size={12} /></span>}
          <span className="survey-group-label"><strong>{group.name || 'Unnamed group'}</strong><span>{count}</span></span>
        </button>
        <Menu.Root modal={false} open={visible && menuOpen} onOpenChange={open => { if (open) menuBaseline.current = { expected: model.stored, editable: model.editable }; setMenuOpen(open) }}>
          <Menu.Trigger asChild><button type="button" className="survey-group-options" aria-label={`Options for survey group: ${group.name}`}><MoreIcon size={14} /></button></Menu.Trigger>
          <Menu.Portal><Menu.Content className="tab-context-menu survey-item-menu" align="start" sideOffset={4} collisionPadding={8}>
            <Menu.Label className="survey-topic-menu__label">{group.name}</Menu.Label>
            <Menu.Item className="tab-context-menu__item" onSelect={() => { ++generation.current; setEdit({ draft: group.name, ...menuBaseline.current }); model.setRenamingGroupId(group.groupId) }}><EditIcon size={14} /><span>Rename group</span></Menu.Item>
            <Menu.Item className="tab-context-menu__item" onSelect={() => {
              const { editable, expected } = menuBaseline.current
              const members = editable.groups.find(original => original.groupId === group.groupId)?.zoneIds ?? []
              void model.commit({ ungrouped: [...editable.ungrouped, ...members], groups: editable.groups.filter(original => original.groupId !== group.groupId) }, expected)
            }}><RemoveIcon size={14} /><span>Ungroup all items</span></Menu.Item>
          </Menu.Content></Menu.Portal>
        </Menu.Root>
      </>}
    </div>
    {group.zoneIds.length === 0 && !group.collapsed ? <div className="survey-list-group-items">{children}<span className="survey-list-empty">Drop items here</span></div> : null}
    </CompositionDestination>
    {group.zoneIds.length > 0 ? <div className="survey-list-group-items" hidden={group.collapsed} inert={group.collapsed}>{children}</div> : null}
  </section>
}

/** A list heading is a different destination from the research cards beneath it. */
function CompositionDestination({ target, composition, visible, children, label }: {
  target: SurveyCompositionDropTarget; composition?: Composition | undefined; visible: boolean; children: ReactNode; label?: string
}) {
  const { active } = useDndContext()
  const enabled = visible && active?.data.current?.kind === 'content' && Boolean(composition?.canDrop(target))
  const { setNodeRef, isOver } = useDroppable({ id: target.kind === 'list-group' ? JSON.stringify(['survey-list-group', target.groupId]) : independentKey,
    data: { kind: 'composition-target', target } satisfies DropData, disabled: !enabled })
  return <div ref={setNodeRef} className="survey-composition-destination" data-compose-over={enabled && isOver || undefined}
    data-survey-list-target={target.kind === 'list-group' ? target.groupId ?? 'ungrouped' : undefined}
    data-survey-list-target-kind={target.kind === 'list-group' ? target.groupId === null ? 'ungrouped' : 'group' : undefined}
    data-survey-independent-target={target.kind === 'independent' || undefined}>
    {children}{enabled && isOver && target.kind === 'list-group' ? <span className="survey-composition-group-cue">Move to {label ?? 'Ungrouped'}</span> : null}
  </div>
}

function IndependentDestination({ composition, visible }: { composition?: Composition | undefined; visible: boolean }) {
  const { active } = useDndContext()
  if (!visible || active?.data.current?.kind !== 'content' || !composition?.canDrop({ kind: 'independent' })) return null
  return <CompositionDestination target={{ kind: 'independent' }} composition={composition} visible={visible}>
    <span className="survey-independent-target">Make independent research</span>
  </CompositionDestination>
}

/** Only the visual preview moves; its origin stays fixed while the source can reflow. */
function SurveyDragOverlay({ label, presentation, bounds, viewportHeight }: {
  label: string; presentation: SurveyContentDrag['presentation']; bounds: DOMRect | null; viewportHeight: number
}) {
  const { active, activeNodeRect, droppableRects } = useDndContext()
  const origin = useRef({ id: active?.id, rect: activeNodeRect })
  if (origin.current.id !== active?.id) origin.current = { id: active?.id, rect: activeNodeRect }
  if (!origin.current.rect && activeNodeRect) origin.current.rect = activeNodeRect
  return <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }} modifiers={[({ transform, activatorEvent, over }) => {
    const initial = origin.current.rect, point = activatorEvent && getEventCoordinates(activatorEvent)
    if (!initial) return transform
    const width = bounds ? Math.min(188, bounds.width - 12) : 188
    const desiredLeft = (point ? point.x : initial.left) + transform.x + 8
    const left = bounds ? Math.max(bounds.left + 6, Math.min(desiredLeft, bounds.right - width - 6)) : desiredLeft
    const belowPointer = transform.y + (point ? point.y - initial.top + 14 : initial.height + 8)
    const previewHeight = 44, gap = 8
    const minTop = (bounds?.top ?? 0) + gap
    const maxTop = Math.max(minTop, Math.min(bounds?.bottom ?? viewportHeight, viewportHeight) - previewHeight - gap)
    const clamp = (value: number) => Math.max(minTop, Math.min(value, maxTop))
    const preferred = clamp(initial.top + belowPointer)
    const targets = [over?.rect, droppableRects.get(independentKey)].filter(rect => rect !== undefined)
    const positions = [preferred, ...targets.flatMap(rect => [clamp(rect.bottom + gap), clamp(rect.top - previewHeight - gap)])]
    // Use the nearest clear position while keeping the actual drop cues readable.
    const top = positions.filter(value => targets.every(rect => value >= rect.bottom + gap || value + previewHeight + gap <= rect.top))
      .sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))[0] ?? preferred
    const y = top - initial.top
    return { ...transform, x: left - initial.left, y }
  }]}><div className="survey-composition-preview" style={bounds ? { maxWidth: Math.min(188, bounds.width - 12) } : undefined}>
    {presentation?.icon ? <span className="survey-composition-preview__icon" aria-hidden="true">{presentation.icon}</span> : null}
    <span><strong>{presentation?.title ?? label}</strong>{presentation?.title ? <small>{label}</small> : null}</span>
  </div></DragOverlay>
}
