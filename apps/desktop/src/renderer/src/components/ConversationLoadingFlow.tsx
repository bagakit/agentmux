import { useEffect, useRef, useState } from 'react'
import { paintConversationLoadingFlow } from '../lib/conversation-loading-flow'

export function ConversationLoadingFlow({ visible }: { visible: boolean }) {
  const [entered, setEntered] = useState(false)
  const surface = useRef<HTMLDivElement>(null)
  const clock = useRef({ seconds: 0 })
  useEffect(() => {
    const container = surface.current, host = container?.ownerDocument.defaultView
    if (!container || !host || !entered || !visible) return
    const reduceMotion = host.matchMedia('(prefers-reduced-motion: reduce)')
    let release: (() => void) | undefined
    const update = () => {
      release?.()
      release = undefined
      if (reduceMotion.matches) return
      const canvas = container.ownerDocument.createElement('canvas')
      canvas.width = canvas.height = 1
      container.append(canvas)
      const stop = paintConversationLoadingFlow(canvas, clock.current)
      if (!stop) { canvas.remove(); return }
      release = () => { stop(); canvas.remove() }
    }
    update()
    reduceMotion.addEventListener('change', update)
    return () => { reduceMotion.removeEventListener('change', update); release?.() }
  }, [entered, visible])
  return <div ref={surface} className="full-page-loading__light activity-feed__reading-light" aria-hidden="true"
    style={{ animationPlayState: visible ? undefined : 'paused' }}
    onAnimationStart={event => { if (event.target === event.currentTarget) setEntered(true) }} />
}
