import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AgentInputSubmit } from '@agentmux/core/agent-input-submit'
import { AgentComposer, type AgentComposerProps } from './AgentComposer.js'

type Target = { ownerKey: string; sourceKey: string; generation: number }
type Lease = Target & { publisher: object }
type ComposerActions = Omit<AgentComposerProps, 'value' | 'onChange'>
export type SubmitFrozenComposerInput = (input: Pick<AgentInputSubmit, 'operationId' | 'prompt' | 'focusTask'>, onAdmitted: () => void) => boolean
type Source = { lease: Lease; props: ComposerActions; submitFrozen?: SubmitFrozenComposerInput | undefined }
export type ComposerConnection = {
  claim(ownerKey: string, sourceKey: string, publisher: object): Lease | null
  publish(lease: Lease, props: ComposerActions, submitFrozen?: SubmitFrozenComposerInput): void
  release(lease: Lease): void
  onRelease(listener: () => void): () => void
}
const DispatchContext = createContext<ComposerConnection | null>(null)
/** A retained React owner may receive its exact presentation Host through its existing portal bridge. */
export function useComposerConnection(): ComposerConnection | null { return useContext(DispatchContext) }
const SurfaceContext = createContext<{ ownerKey: string; props: AgentComposerProps; active: boolean } | null>(null)

/** One presentation slot. Draft storage, target qualification and delivery stay with its callers. */
export function ComposerHost({ ownerKey, sourceKey, value, onChange, active, unbound, consumeSelectedSubmit, children }: {
  ownerKey: string; sourceKey: string; value: string; onChange(value: string): void; active: boolean
  unbound: ComposerActions
  /** Consume the current published command synchronously while its selection is valid. */
  consumeSelectedSubmit?: ((submit: SubmitFrozenComposerInput) => void) | undefined
  children: ReactNode
}) {
  const target = useRef<Target>({ ownerKey, sourceKey, generation: 0 })
  const activeSurface = useRef(active)
  activeSurface.current = active
  if (target.current.ownerKey !== ownerKey || target.current.sourceKey !== sourceKey)
    target.current = { ownerKey, sourceKey, generation: target.current.generation + 1 }
  const current = useRef<{ lease: Lease; publication?: Source } | null>(null)
  const waiting = useRef(new Set<() => void>())
  const [source, setSource] = useState<Source | null>(null)
  // Sources never subscribe to draft values or to another Source's publications.
  const dispatcher = useMemo<ComposerConnection>(() => ({
    claim(owner, key, publisher) {
      const expected = target.current
      if (owner !== expected.ownerKey || key !== expected.sourceKey) return null
      const previous = current.current?.lease
      if (previous?.generation === expected.generation && previous.publisher !== publisher) return null
      const lease = { ...expected, publisher }
      current.current = { lease }
      return lease
    },
    publish(lease, props, submitFrozen) {
      const claim = current.current
      if (claim?.lease !== lease || lease.generation !== target.current.generation) return
      const publication = { lease, props, submitFrozen }
      claim.publication = publication
      setSource(publication)
    },
    release(lease) {
      if (current.current?.lease !== lease) return
      current.current = null
      setSource(previous => previous?.lease === lease ? null : previous)
      for (const retry of waiting.current) retry()
    },
    onRelease(listener) {
      waiting.current.add(listener)
      return () => { waiting.current.delete(listener) }
    }
  }), [])
  useEffect(() => {
    // A new publication can withdraw readiness while the previous one is still rendered.
    if (activeSurface.current && source?.submitFrozen && current.current?.publication === source &&
        source.lease.generation === target.current.generation) consumeSelectedSubmit?.(source.submitFrozen)
  }, [active, source, consumeSelectedSubmit])
  const selected = source && source.lease === current.current?.lease && source.lease.generation === target.current.generation ? source.props : unbound
  return <DispatchContext.Provider value={dispatcher}>
    <SurfaceContext.Provider value={{ ownerKey, props: { ...selected, value, onChange }, active }}>{children}</SurfaceContext.Provider>
  </DispatchContext.Provider>
}

/** A Source publishes actions to its Host without consuming the Host's pending work. */
export function ComposerSource({ ownerKey, sourceKey, enabled = true, connection, submitFrozen, ...props }: ComposerActions & {
  ownerKey: string; sourceKey: string; enabled?: boolean; connection?: ComposerConnection | null | undefined
  submitFrozen?: SubmitFrozenComposerInput | undefined
}) {
  const inherited = useContext(DispatchContext), dispatcher = connection ?? inherited, publisher = useRef({}), lease = useRef<Lease | null>(null)
  const latest = useRef({ props, submitFrozen })
  latest.current = { props, submitFrozen }
  useLayoutEffect(() => {
    if (!dispatcher || !enabled || props.active === false) return
    lease.current = dispatcher.claim(ownerKey, sourceKey, publisher.current)
    const stopWaiting = lease.current ? undefined : dispatcher.onRelease(() => {
      const claimed = dispatcher.claim(ownerKey, sourceKey, publisher.current)
      if (!claimed) return
      lease.current = claimed
      stopWaiting?.()
      dispatcher.publish(claimed, latest.current.props, latest.current.submitFrozen)
    })
    return () => {
      stopWaiting?.()
      const claimed = lease.current
      lease.current = null
      if (claimed) dispatcher.release(claimed)
    }
  }, [dispatcher, ownerKey, sourceKey, enabled, props.active])
  useLayoutEffect(() => { if (dispatcher && lease.current) dispatcher.publish(lease.current, props, submitFrozen) })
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
