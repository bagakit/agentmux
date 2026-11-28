import { useEffect, useMemo, useState, type RefObject, type ReactNode } from 'react'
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
export function ConversationReadingRuler({ feedEl, sessionId, readingEnabled, rulerRecords, placed,
  visibleShells, rulerWindow, onWindow, atCurrentTail = false, selectedRecordId, selectRulerRecord, hasMore, pending, activity, describeSpeaker, tools }: {
  feedEl: HTMLDivElement | null
  sessionId: string
  readingEnabled: boolean
  rulerRecords: readonly RulerRecord[]
  placed: readonly { key: string; from: number; to: number }[]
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
  const ruler = useMemo(() => conversationRulerWindow(rulerRecords, rulerWindow, atCurrentTail ? undefined : visible), [rulerRecords, rulerWindow, visible, atCurrentTail])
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
  // Retain confirmed DOM visibility through observation handoff, never message bodies.
  // Register committed shells once. Disclosure registers only added descendants, never a scroll-frame scan.
  useEffect(() => {
    if (!readingEnabled || !feedEl) return
    const expected = new Map<string, string[]>()
    const outline = new Map<string, Map<string, string>>()
    const recordIds = new Set(rulerRecords.map(record => record.id))
    const segmentsByIndex = new Map<number, string>()
    for (const segment of placed) for (let index = segment.from; index <= segment.to; index++) segmentsByIndex.set(index, segment.key)
    for (const record of rulerRecords) {
      const target = record.target
      if (target.kind === 'outline') {
        const members = outline.get(target.groupId) ?? new Map<string, string>()
        if (record.sourceKey) members.set(record.sourceKey, record.id)
        outline.set(target.groupId, members)
        continue
      }
      const key = target.kind === 'native' ? JSON.stringify([target.source, target.recordId]) : segmentsByIndex.get(target.index)
      if (key) { const ids = expected.get(key) ?? []; ids.push(record.id); expected.set(key, ids) }
    }
    const mapping = new Map<Element, readonly string[]>()
    const previous = visibleShells.current
    const onscreen = previous?.feed === feedEl && previous.sessionId === sessionId ? previous.shells : new Set<Element>()
    visibleShells.current = { feed: feedEl, sessionId, shells: onscreen }
    let active = true
    const recompute = (): void => {
      if (!active) return
      const next = new Set([...onscreen].flatMap(el => mapping.get(el) ?? []))
      setVisible(current => current.size === next.size && [...current].every(id => next.has(id)) ? current : next)
    }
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
        for (const entry of entries) entry.isIntersecting ? onscreen.add(entry.target) : onscreen.delete(entry.target)
        recompute()
      }, { root: feedEl, rootMargin: `-${height}px 0px 0px 0px`, threshold: 0 })
      observer = current
      for (const node of mapping.keys()) observer.observe(node)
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
    function unregister(node: Element): void {
      observer?.unobserve(node)
      mapping.delete(node)
      onscreen.delete(node)
    }
    function register(node: HTMLElement): void {
      const id = node.dataset.nativeRecordId ?? node.dataset.nativeStepId
      const source = node.closest<HTMLElement>('[data-native-source]')?.dataset.nativeSource
      const key = id && source ? JSON.stringify([source, id]) : node.dataset.segmentKey
      // Only a folded header represents the group's records. Expanded steps keep their own visibility.
      const group = node.matches('.wf-head[aria-expanded="false"]') ? node.closest<HTMLElement>('[data-conversation-process-members]') : null
      const groupId = outline.size && node.closest<HTMLElement>('[data-conversation-process-group]')?.dataset.conversationProcessGroup
      const children = groupId ? outline.get(groupId) : undefined
      const step = node.dataset.deferredProcessId && node.dataset.messageSourceKey ? children?.get(node.dataset.messageSourceKey) : undefined
      const records = group
        ? (JSON.parse(group.dataset.conversationProcessMembers!) as ConversationProcessMember[]).flatMap(member => recordIds.has(member.id) ? [member.id] : [])
        : step ? [step] : key ? expected.get(key) : undefined
      if (group && children) records?.push(...children.values())
      if (!records?.length) { unregister(node); return }
      mapping.set(node, records)
      observer?.observe(node)
    }
    const selector = '[data-native-record-id], [data-native-step-id], [data-segment-key], [data-conversation-process-members] .wf-head'
      + (outline.size ? ', [data-deferred-process-id]' : '')
    feedEl.querySelectorAll<HTMLElement>(selector).forEach(register)
    for (const node of onscreen) if (!mapping.has(node) || !node.isConnected) onscreen.delete(node)
    recompute()
    const mutations = new MutationObserver(entries => {
      if (!active) return
      for (const entry of entries) {
        if (entry.type === 'attributes' && entry.target instanceof HTMLElement && entry.target.matches('[data-conversation-process-members] .wf-head')) register(entry.target)
        for (const added of entry.addedNodes) if (added instanceof HTMLElement) {
          if (added.matches(selector)) register(added)
          added.querySelectorAll<HTMLElement>(selector).forEach(register)
        }
        for (const removed of entry.removedNodes) if (removed instanceof HTMLElement) {
          if (removed.matches(selector)) unregister(removed)
          removed.querySelectorAll(selector).forEach(unregister)
        }
      }
      recompute()
    })
    mutations.observe(feedEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] })
    return () => {
      active = false
      mutations.disconnect(); resize?.disconnect(); observer?.disconnect()
      feedEl.style.removeProperty('--activity-ruler-height')
    }
  }, [rulerRecords, placed, feedEl, sessionId, readingEnabled])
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
