import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AgentComposer, type AgentComposerProps } from './AgentComposer.js'

type Target = { ownerKey: string; sourceKey: string; generation: number }
type Lease = Target & { publisher: object }
type ComposerActions = Omit<AgentComposerProps, 'value' | 'onChange'>
type Source = { lease: Lease; props: ComposerActions }
export type ComposerConnection = {
  claim(ownerKey: string, sourceKey: string, publisher: object): Lease | null
  publish(lease: Lease, props: ComposerActions): void
  release(lease: Lease): void
  isSelected(lease: Lease): boolean
}
const DispatchContext = createContext<ComposerConnection | null>(null)
/** A retained React owner may receive its exact presentation Host through its existing portal bridge. */
export function useComposerConnection(): ComposerConnection | null { return useContext(DispatchContext) }
const SurfaceContext = createContext<{ ownerKey: string; props: AgentComposerProps; active: boolean } | null>(null)

/** One presentation slot. Draft storage, target qualification and delivery stay with its callers. */
export function ComposerHost({ ownerKey, sourceKey, value, onChange, active, unbound, children }: {
  ownerKey: string; sourceKey: string; value: string; onChange(value: string): void; active: boolean
  unbound: ComposerActions; children: ReactNode
}) {
  const target = useRef<Target>({ ownerKey, sourceKey, generation: 0 })
  const activeSurface = useRef(active)
  activeSurface.current = active
  if (target.current.ownerKey !== ownerKey || target.current.sourceKey !== sourceKey)
    target.current = { ownerKey, sourceKey, generation: target.current.generation + 1 }
  const current = useRef<Lease | null>(null)
  const [source, setSource] = useState<Source | null>(null)
  // Sources never subscribe to draft values or to another Source's publications.
  const dispatcher = useMemo<ComposerConnection>(() => {
    const owns = (lease: Lease) => current.current === lease && lease.generation === target.current.generation
    return {
      claim(owner, key, publisher) {
        const expected = target.current
        if (owner !== expected.ownerKey || key !== expected.sourceKey) return null
        if (current.current?.generation === expected.generation && current.current.publisher !== publisher) return null
        const lease = { ...expected, publisher }; current.current = lease
        return lease
      },
      publish(lease, props) {
        if (!owns(lease)) return
        setSource(previous => owns(lease) ? { lease, props } : previous)
      },
      release(lease) {
        if (current.current !== lease) return
        current.current = null
        setSource(previous => previous?.lease === lease ? null : previous)
      },
      isSelected: lease => activeSurface.current && owns(lease)
    }
  }, [])
  const selected = source?.lease === current.current && source.lease.generation === target.current.generation ? source.props : unbound
  return <DispatchContext.Provider value={dispatcher}>
    <SurfaceContext.Provider value={{ ownerKey, props: { ...selected, value, onChange }, active }}>{children}</SurfaceContext.Provider>
  </DispatchContext.Provider>
}

/** A parked or superseded Source cannot run its owner's selected-source callback. */
export function ComposerSource({ ownerKey, sourceKey, enabled = true, connection, onSelected, ...props }: ComposerActions & {
  ownerKey: string; sourceKey: string; enabled?: boolean; connection?: ComposerConnection | null | undefined
  onSelected?: (() => void) | undefined
}) {
  const inherited = useContext(DispatchContext), dispatcher = connection ?? inherited, publisher = useRef({}), lease = useRef<Lease | null>(null)
  useLayoutEffect(() => {
    if (!dispatcher || !enabled || props.active === false) return
    const original = dispatcher.claim(ownerKey, sourceKey, publisher.current); lease.current = original
    return () => { if (original) dispatcher.release(original); if (lease.current === original) lease.current = null }
  }, [dispatcher, ownerKey, sourceKey, enabled, props.active])
  useLayoutEffect(() => { if (dispatcher && lease.current) dispatcher.publish(lease.current, props) })
  useEffect(() => {
    const selected = lease.current
    if (onSelected && selected && dispatcher?.isSelected(selected)) onSelected()
  }, [dispatcher, ownerKey, sourceKey, enabled, props.active, onSelected])
  return null
}

/** Its AgentComposer and editor have one stable position throughout every body/source transition. */
export function ComposerSurface({ className }: { className?: string }) {
  const surface = useContext(SurfaceContext)
  if (!surface) throw new Error('ComposerSurface requires its original ComposerHost.')
  return <div className={className} hidden={!surface.active} inert={!surface.active}>
    <AgentComposer key={surface.ownerKey} {...surface.props} active={surface.active} />
  </div>
}
