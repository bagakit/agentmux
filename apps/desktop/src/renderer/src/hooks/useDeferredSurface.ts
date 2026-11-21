import { useEffect, useState, type ComponentType } from 'react'
import type { RendererSurfaceModule } from '@agentmux/core/control'
import { rendererPerformance } from '../lib/renderer-performance'

type SurfaceModule<Props> =
  | { status: 'loaded'; Component: ComponentType<Props> }
  | { status: 'failed'; error: unknown; retry(): void }

/** Import on first use. Business state and view lifetime belong to the caller. */
export function useDeferredSurface<Props>(kind: RendererSurfaceModule, requested: boolean, load: () => Promise<ComponentType<Props>>) {
  const [entry, setEntry] = useState<SurfaceModule<Props>>()
  useEffect(() => {
    if (!requested || entry) return
    const finish = rendererPerformance.beginSurfaceModule(kind)
    let current = true
    void load().then(Component => {
      if (!current) return
      current = false
      finish('loaded')
      setEntry({ status: 'loaded', Component })
    }, error => {
      if (!current) return
      current = false
      finish('failed')
      const failure: SurfaceModule<Props> = { status: 'failed', error,
        retry: () => setEntry(entry => entry === failure ? undefined : entry) }
      setEntry(failure)
    })
    return () => {
      if (!current) return
      current = false
      finish('abandoned')
    }
  }, [kind, requested, load, entry])
  return entry
}
