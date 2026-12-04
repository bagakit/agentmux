import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from 'react'
import { useStoreApi } from '@xyflow/react'
import { useWorkbenchDocument } from './workbench-document'
import { COLLABORATION_DISTANT_FACE_START } from './collaboration-map-lod'
import { PointerRestGateContext } from './pointer-rest-gate'

/** One paint scale per map. React Flow owns the live transform and visibility.
 * Hold the same world geometry for dots and clipped paths during a distant
 * gesture. Re-sample on a large change and before any compact identity appears.
 * Reading scales publish at most once per frame. Rest always uses the exact zoom. */
export function createCollaborationZoom() {
  let painted = 1
  const listeners = new Set<() => void>()
  return {
    read: () => painted,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    paint(zoom: number) {
      // A wheel round trip leaves floating-point noise in the camera matrix.
      if (Math.abs(painted - zoom) < 1e-12) return
      painted = zoom
      for (const listener of listeners) listener()
    }
  }
}

export const CollaborationZoom = createContext(createCollaborationZoom())

export function useCollaborationZoom() {
  const scale = useContext(CollaborationZoom)
  return useSyncExternalStore(scale.subscribe, scale.read)
}

export function usePublishCollaborationZoom() {
  const store = useStoreApi(), scale = useContext(CollaborationZoom), gate = useContext(PointerRestGateContext)
  const view = useWorkbenchDocument().defaultView!
  useLayoutEffect(() => {
    let frame: number | undefined
    const flush = () => {
      frame = undefined
      const zoom = store.getState().transform[2], previous = scale.read()
      if (gate.moving() && Math.max(zoom, previous) < COLLABORATION_DISTANT_FACE_START
        && zoom < previous * 2 && previous < zoom * 2) return
      scale.paint(zoom)
    }
    const follow = () => {
      if (!gate.moving()) {
        if (frame !== undefined) view.cancelAnimationFrame(frame)
        flush()
      } else if (frame === undefined && store.getState().transform[2] !== scale.read()) {
        frame = view.requestAnimationFrame(flush)
      }
    }
    follow()
    const stop = store.subscribe(follow), release = gate.subscribe(follow)
    return () => {
      stop(); release()
      if (frame !== undefined) view.cancelAnimationFrame(frame)
    }
  }, [store, scale, gate, view])
}
