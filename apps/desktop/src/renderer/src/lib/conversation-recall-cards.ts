import { createContext, useContext, useCallback, useSyncExternalStore } from 'react'
import type { ConversationItemRef, ConversationLandmarkPage } from '@agentmux/core/conversation'
import { recallCardHref, type RecallCard } from '@agentmux/core/notebook-observation'
import { conversationLandmarkRecordKey } from './conversation-landmark-intent'
import type { RecallBacklinks, RecallDestination, SavedReference } from './recall-card-navigation'

const record = (reference: ConversationItemRef, route?: string) => conversationLandmarkRecordKey(reference, route ?? reference.hostId)
const sameCard = (a: SavedReference, b: SavedReference) => a.href === b.href &&
  a.destination.page.noteId === b.destination.page.noteId && a.destination.blockId === b.destination.blockId

/** One projection per reading surface. Nothing is stored on a message or written to the Session. */
export class ConversationCards {
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly links = new Map<string, SavedReference[]>()
  private points = new Map<string, string[]>()
  private discover: (() => void) | undefined
  private observed = false

  get(key: string) { return this.links.get(key) }
  watch(key: string, changed: () => void) {
    const group = this.listeners.get(key) ?? new Set()
    group.add(changed)
    this.listeners.set(key, group)
    if (!this.observed && this.points.has(key)) this.discover?.()
    return () => {
      group.delete(changed)
      if (!group.size) this.listeners.delete(key)
    }
  }

  hasReaders() { return [...this.points.keys()].some(key => this.listeners.has(key)) }

  // A count by itself never needs the Notebook graph. Let the list share its
  // cancellable lookup only when the reader actually presents a matching record.
  connect(page: ConversationLandmarkPage, lookup: () => void) {
    const points = new Map<string, string[]>()
    for (const point of page.points) {
      const routeHostId = point.routeHostId ?? page.hostId
      const key = record(point.reference, routeHostId)
      const hrefs = points.get(key) ?? []
      hrefs.push(recallCardHref({ ...point, title: point.name, routeHostId }))
      points.set(key, hrefs)
    }
    for (const key of this.links.keys()) {
      const retained = this.links.get(key)!.filter(link => points.get(key)?.includes(link.href))
      if (retained.length !== this.links.get(key)!.length) this.put(key, retained)
    }
    this.points = points
    this.discover = () => { this.observed = true; lookup() }
    if (!this.observed && this.hasReaders()) this.discover()
    return () => { this.discover = undefined }
  }

  reset() {
    this.observed = false
    this.points.clear()
    for (const key of this.links.keys()) this.put(key, [])
  }

  private put(key: string, links: SavedReference[]) {
    if (links.length) this.links.set(key, links)
    else this.links.delete(key)
    this.listeners.get(key)?.forEach(changed => changed())
  }

  saved(card: RecallCard, destination: RecallDestination) {
    const key = record(card.reference, card.routeHostId)
    const link = { href: recallCardHref(card), destination }
    this.put(key, [link, ...(this.links.get(key) ?? []).filter(old => !sameCard(old, link))])
  }

  // Preserve writes confirmed after this particular graph request began.
  beginLookup() {
    const before = new Map(this.links)
    return (result: RecallBacklinks) => {
      for (const [key, hrefs] of this.points) {
        const linked = hrefs.flatMap(href => (result.byCard.get(href) ?? []).map(destination => ({ href, destination })))
        for (const known of this.links.get(key) ?? []) {
          if ((!result.complete || !before.get(key)?.includes(known)) && !linked.some(link => sameCard(link, known))) linked.push(known)
        }
        if (linked.length || this.links.has(key)) this.put(key, linked)
      }
    }
  }
}

export const ReadingCards = createContext<ConversationCards | null>(null)

export function useMessageCards(reference: ConversationItemRef, routeHostId: string | undefined, active: boolean) {
  const scope = useContext(ReadingCards)
  const key = record(reference, routeHostId)
  const subscribe = useCallback((changed: () => void) =>
    active && scope ? scope.watch(key, changed) : () => {}, [scope, active, key])
  const snapshot = () => active ? scope?.get(key) : undefined
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
