import { useEffect, useEffectEvent, useMemo, useState, type RefObject, type ReactNode } from 'react'
import { Ruler } from './ConversationRuler'
import { ConversationRulerControls } from './ConversationRulerControls'
import { ConversationAxis, type DescribeSpeaker } from './ConversationAxis'
import { conversationRulerWindow, type RulerRecord, type RulerWindow } from '../lib/conversation-ruler'
import { rulerBand } from '../lib/activity-ruler'
import { useConversationKeyframes } from '../lib/use-conversation-keyframes'
import type { projectAgentActivityHistory } from '@agentmux/core/timeline'
import type { ConversationProcessMember } from '@agentmux/client-ui/components/ConversationRecordSequence'

export type ConversationVisibleShells = { feed: HTMLDivElement; sessionId: string; shells: Set<Element> }
const measuredHeaderSizes = new WeakMap<HTMLElement, number>()

/** Visibility updates belong to the ruler, not to the message rendering owner. */
export function ConversationReadingRuler({ feedEl, sessionId, readingEnabled, rulerRecords, capturedKeys,
  visibleShells, rulerWindow, onWindow, atCurrentTail = false, selectedRecordId, selectRulerRecord, hasMore, pending, activity, describeSpeaker, tools }: {
  feedEl: HTMLDivElement | null
  sessionId: string
  readingEnabled: boolean
  rulerRecords: readonly RulerRecord[]
  capturedKeys: readonly string[]
  visibleShells: RefObject<ConversationVisibleShells | null>
  rulerWindow: RulerWindow
  atCurrentTail?: boolean
  onWindow: (window: RulerWindow) => void
  selectedRecordId: string | null
  selectRulerRecord: (record: RulerRecord) => void
  hasMore: boolean | undefined
  pending: boolean
  activity: ReturnType<typeof projectAgentActivityHistory>['segments']
  describeSpeaker: DescribeSpeaker | undefined
  tools: ReactNode
}) {
  const [visible, setVisible] = useState<Set<string>>(new Set())
  const keyframes = useConversationKeyframes(feedEl, sessionId, readingEnabled, rulerRecords)
  const ruler = useMemo(() => conversationRulerWindow(rulerRecords, rulerWindow, visible, atCurrentTail), [rulerRecords, rulerWindow, visible, atCurrentTail])
  const rulerSelectedIndex = ruler.items.findIndex(record => record.id === selectedRecordId)
  const scale = ruler.scale
  const visibleRange = useMemo(() => {
    const from = ruler.items.findIndex(record => visible.has(record.id))
    if (from < 0) return null
    let to = ruler.items.length - 1
    while (to > from && !visible.has(ruler.items[to]!.id)) to--
    return { from, to }
  }, [ruler.items, visible])
  const band = rulerBand(scale, visibleRange)
  const bindings = useMemo(() => {
    const expected = new Map<string, string[]>()
    const outline = new Map<string, Map<string, string>>()
    const recordIds = new Set<string>()
    for (const record of rulerRecords) {
      recordIds.add(record.id)
      const target = record.target
      if (target.kind === 'outline') {
        const members = outline.get(target.groupId) ?? new Map<string, string>()
        if (record.sourceKey) members.set(record.sourceKey, record.id)
        outline.set(target.groupId, members)
        continue
      }
      const key = target.kind === 'native' ? JSON.stringify([target.source, target.recordId]) : capturedKeys[target.index]
      if (key) { const ids = expected.get(key) ?? []; ids.push(record.id); expected.set(key, ids) }
    }
    return { expected, outline, recordIds }
  }, [rulerRecords, capturedKeys])
  // The viewport owns shells. Only visible shells need resolving against the current reading frame.
  const recompute = useEffectEvent(() => {
    const observed = visibleShells.current
    if (!readingEnabled || observed?.feed !== feedEl || observed.sessionId !== sessionId) return
    const { expected, outline, recordIds } = bindings
    const next = new Set<string>()
    for (const shell of observed.shells) {
      const node = shell as HTMLElement
      const groupId = outline.size && node.closest<HTMLElement>('[data-conversation-process-group]')?.dataset.conversationProcessGroup
      const children = groupId ? outline.get(groupId) : undefined
      if (node.matches('.wf-head')) {
        const group = node.closest<HTMLElement>('[data-conversation-process-members]')
        const members = JSON.parse(group?.dataset.conversationProcessMembers ?? '[]') as ConversationProcessMember[]
        for (const member of members) if (recordIds.has(member.id)) next.add(member.id)
        children?.forEach(id => next.add(id))
        continue
      }
      const step = node.dataset.deferredProcessId && node.dataset.messageSourceKey ? children?.get(node.dataset.messageSourceKey) : undefined
      if (step) { next.add(step); continue }
      const id = node.dataset.nativeRecordId ?? node.dataset.nativeStepId
      const source = id && node.closest<HTMLElement>('[data-native-source]')?.dataset.nativeSource
      const key = id && source ? JSON.stringify([source, id]) : node.dataset.segmentKey
      if (key) expected.get(key)?.forEach(id => next.add(id))
    }
    setVisible(current => current.size === next.size && [...current].every(id => next.has(id)) ? current : next)
  })
  const owner = feedEl?.ownerDocument
  useEffect(() => {
    if (!readingEnabled || !feedEl) return
    const registered = new Set<Element>()
    const previous = visibleShells.current
    const onscreen = previous?.feed === feedEl && previous.sessionId === sessionId ? previous.shells : new Set<Element>()
    visibleShells.current = { feed: feedEl, sessionId, shells: onscreen }
    let active = true
    const ruler = feedEl.querySelector<HTMLElement>('.activity-ruler')
    let headerHeight = -1
    let observer: IntersectionObserver | undefined
    const observeViewport = (blockSize: number): void => {
      const height = Math.ceil(blockSize)
      if (!active || height === headerHeight) return
      headerHeight = height
      feedEl.style.setProperty('--activity-ruler-height', `${height}px`)
      observer?.disconnect()
      const current = new IntersectionObserver(entries => {
        if (!active || observer !== current) return
        for (const entry of entries) {
          if (entry.isIntersecting && registered.has(entry.target)) onscreen.add(entry.target)
          else onscreen.delete(entry.target)
        }
        recompute()
      }, { root: feedEl, rootMargin: `-${height}px 0px 0px 0px`, threshold: 0 })
      observer = current
      for (const node of registered) observer.observe(node)
    }
    const resize = ruler ? new ResizeObserver(([entry]) => {
      if (!active || entry?.target !== ruler) return
      const { blockSize } = entry.borderBoxSize[0]!
      measuredHeaderSizes.set(ruler, blockSize)
      observeViewport(blockSize)
    }) : undefined
    if (resize && ruler) resize.observe(ruler, { box: 'border-box' })
    const previousSize = ruler && measuredHeaderSizes.get(ruler)
    if (typeof previousSize === 'number') observeViewport(previousSize)
    // A closed disclosure may not deliver a size, even though its conversation is visible.
    else if (!ruler || ruler.closest('details:not([open])')) observeViewport(0)
    const selector = '[data-native-record-id], [data-native-step-id], [data-segment-key], [data-deferred-process-id], .wf-head'
    const sync = (node: Element): void => {
      // Only a folded header with loaded members represents the group.
      const head = node.matches('.wf-head')
      const group = head && node.getAttribute('aria-expanded') === 'false'
        && node.closest('[data-conversation-process-members]:not([data-conversation-process-members="[]"])')
      if (feedEl.contains(node) && (!head || group)) {
        if (registered.has(node)) return
        registered.add(node)
        observer?.observe(node)
      } else if (registered.delete(node)) {
        observer?.unobserve(node)
        onscreen.delete(node)
      }
    }
    feedEl.querySelectorAll(selector).forEach(sync)
    for (const node of onscreen) if (!registered.has(node)) onscreen.delete(node)
    const mutations = new MutationObserver(entries => {
      if (!active) return
      const before = onscreen.size
      let membersChanged = false
      for (const entry of entries) {
        if (entry.type === 'attributes') {
          const target = entry.target as Element
          if (entry.attributeName === 'data-conversation-process-members') {
            membersChanged = true
            target.querySelectorAll('.wf-head').forEach(sync)
          } else if (target.matches('.wf-head')) sync(target)
        }
        for (const node of [...entry.removedNodes, ...entry.addedNodes]) if (node.nodeType === 1) {
          const element = node as Element
          if (element.matches(selector)) sync(element)
          element.querySelectorAll(selector).forEach(sync)
        }
      }
      if (membersChanged || before !== onscreen.size) recompute()
    })
    mutations.observe(feedEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded', 'data-conversation-process-members'] })
    return () => {
      active = false
      mutations.disconnect(); resize?.disconnect(); observer?.disconnect()
      feedEl.style.removeProperty('--activity-ruler-height')
    }
  }, [feedEl, owner, sessionId, readingEnabled])
  useEffect(() => { recompute() }, [feedEl, owner, sessionId, readingEnabled, bindings])
  return <Ruler visible={readingEnabled}
        items={ruler.items}
        scale={scale}
        selectedIndex={rulerSelectedIndex < 0 ? null : rulerSelectedIndex}
        band={band}
        visibleRange={visibleRange}
        {...(hasMore === undefined ? {} : { reading: { hasMore } })}
        pending={pending}
        recentFraction={ruler.recentFraction}
        activity={activity}
        controls={close => <><ConversationRulerControls window={rulerWindow} onWindow={onWindow}
          untimed={ruler.untimed} onSelect={selectRulerRecord} describe={describeSpeaker ?? (() => ({ name: 'Recorded input' }))}
          onOpen={() => { close() }} />{tools}</>}
        onSelect={index => selectRulerRecord(ruler.items[index]!)}
        axes={({ width, onPeek, onPeekEnd }) =>
          describeSpeaker ? (
            <ConversationAxis items={ruler.items} belongs={() => true} width={width}
              keyframes={keyframes}
              label="Participants" size={16} describe={describeSpeaker}
              conversationSessionId={sessionId} recentFraction={ruler.recentFraction}
              selectedIndex={rulerSelectedIndex < 0 ? null : rulerSelectedIndex}
              onSelect={index => selectRulerRecord(ruler.items[index]!)} onPeek={onPeek} onPeekEnd={onPeekEnd} />
          ) : null
        }
      />
}
