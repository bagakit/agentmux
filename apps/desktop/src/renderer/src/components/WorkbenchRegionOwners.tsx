import { createContext, Fragment, startTransition, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { WorkbenchDocumentContext } from '../lib/workbench-document'
import { WorkbenchPresentationContext, WorkbenchBrowserTargetsContext } from '../lib/workbench-presentation'
import { WorkbenchProjectionContext } from '../lib/workbench-projection'
import { MoteWorkfaceContext } from '../lib/mote-workface'
import { MoteDialogueViewContext } from '../lib/mote-dialogue-view'

type Entry = { content: ReactNode; listeners: Set<() => void> }
type Register = (regionId: string, entry: Entry) => () => void
const RegionOwners = createContext<{ register: Register; has(regionId: string): boolean } | null>(null)

/** A Region moving into an unseen Tab still owns its previously displayed content. */
export function useRetainedRegionLookup() {
  return useContext(RegionOwners)?.has
}

function RegionContent({ entry }: { entry: Entry }) {
  const subscribe = useCallback((listener: () => void) => { entry.listeners.add(listener); return () => { entry.listeners.delete(listener) } }, [entry])
  const snapshot = useCallback(() => entry.content, [entry])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** Window-local React ownership only. Moving a durable Region changes its slots and props, never its content tree. */
export function WorkbenchRegionOwners({ children }: { children: ReactNode }) {
  const firstBatch = useRef<Map<string, Entry> | null | undefined>(undefined)
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry>>(() => new Map())
  const register = useCallback<Register>((regionId, entry) => {
    const pending = firstBatch.current
    if (pending !== null) {
      const staged = pending ?? new Map<string, Entry>()
      staged.set(regionId, entry)
      // Publish the first actual layout batch once, including the rest of the
      // registrations and cleanups from this commit. React owns the sealed map.
      if (!pending) {
        firstBatch.current = staged
        queueMicrotask(() => {
          if (staged.size === 0) { firstBatch.current = undefined; return }
          firstBatch.current = null
          startTransition(() => setEntries(staged))
        })
      }
    } else {
      // Once presented, a Tab move must replace its exact entry in the same
      // commit as the old branch leaves so the Region keeps its React tree.
      setEntries(current => current.get(regionId) === entry ? current : new Map(current).set(regionId, entry))
    }
    return () => {
      const pending = firstBatch.current
      if (pending) {
        if (pending.get(regionId) === entry) pending.delete(regionId)
        return
      }
      setEntries(current => {
        if (current.get(regionId) !== entry) return current
        const next = new Map(current)
        next.delete(regionId)
        return next
      })
    }
  }, [])
  // Consult the previous commit during a move, without subscribing every Tab to each registration.
  const committed = useRef(entries)
  useLayoutEffect(() => { committed.current = entries }, [entries])
  const owners = useMemo(() => ({ register, has: (id: string) => committed.current.has(id) }), [register])
  return <RegionOwners.Provider value={owners}>{children}
    {[...entries].map(([regionId, entry]) => <Fragment key={regionId}><RegionContent entry={entry} /></Fragment>)}
  </RegionOwners.Provider>
}

/** Carry the original presentation contexts across the window's stable Region owner. No topology or resource copy is stored. */
export function WorkbenchRegionOwner({ regionId, children }: { regionId: string; children: ReactNode }) {
  const register = useContext(RegionOwners)?.register, document = useContext(WorkbenchDocumentContext)
  const presentation = useContext(WorkbenchPresentationContext), targets = useContext(WorkbenchBrowserTargetsContext)
  const projection = useContext(WorkbenchProjectionContext), mote = useContext(MoteWorkfaceContext)
  const dialogue = useContext(MoteDialogueViewContext)
  const [entry] = useState<Entry>(() => ({ content: null, listeners: new Set() }))
  const content = useMemo(() => <WorkbenchDocumentContext.Provider value={document}>
    <WorkbenchPresentationContext.Provider value={presentation}><WorkbenchBrowserTargetsContext.Provider value={targets}>
      <WorkbenchProjectionContext.Provider value={projection}><MoteWorkfaceContext.Provider value={mote}>
        <MoteDialogueViewContext.Provider value={dialogue}>{children}</MoteDialogueViewContext.Provider>
      </MoteWorkfaceContext.Provider></WorkbenchProjectionContext.Provider>
    </WorkbenchBrowserTargetsContext.Provider></WorkbenchPresentationContext.Provider>
  </WorkbenchDocumentContext.Provider>, [document, presentation, targets, projection, mote, dialogue, children])
  useLayoutEffect(() => register?.(regionId, entry), [register, regionId, entry])
  useLayoutEffect(() => { entry.content = content; for (const listener of entry.listeners) listener() }, [entry, content])
  // Standalone workbench clients can own their one tree directly; App supplies the window-wide owner.
  return register ? null : children
}
