import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { agentInformationPreview } from '../lib/agent-information-preview'
import { sameSpatialValue } from '../lib/spatial-merge'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { useAppStore } from '../store'
import { isolateDerivedBackground } from './DerivedActionPage'

// The transient slot belongs to this Focus workface in this window. Region actions use SessionPane.
const stages = new WeakMap<HTMLElement, { dismiss(): void; restoreBackground(): void }>()

export function FocusWorkspaceStage({ children, trigger, sessionId, onNavigateAway }: {
  children: ReactNode; trigger: HTMLElement | null; sessionId?: string; onNavigateAway(): void
}) {
  const doc = useWorkbenchDocument()
  const [host, setHost] = useState<HTMLElement | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onNavigateAway)
  dismiss.current = onNavigateAway
  useLayoutEffect(() => {
    const focus = trigger?.closest<HTMLElement>('.global-focus-surface') ?? (trigger?.ownerDocument ?? doc).querySelector<HTMLElement>('.global-focus-surface')
    setHost(focus?.querySelector<HTMLElement>('.global-session-workspace') ?? focus ?? null)
  }, [trigger, doc])
  useLayoutEffect(() => {
    if (!host || !stage.current) return
    const previous = stages.get(host)
    previous?.dismiss()
    const restoreBackground = previous?.restoreBackground ?? (host.classList.contains('global-session-workspace') ? isolateDerivedBackground(stage.current) : () => {})
    const owner = { dismiss: () => dismiss.current(), restoreBackground }
    stages.set(host, owner)
    if (sessionId) useAppStore.getState().focusExecutionSession(sessionId, undefined, { navigate: false })
    const resumePreview = agentInformationPreview.suspendTransient(host.ownerDocument)
    const unsubscribe = useAppStore.subscribe((next, before) => {
      if (next.mainSurface !== before.mainSurface || next.focusView !== before.focusView ||
        next.agentFocus.execution.sessionId !== before.agentFocus.execution.sessionId || next.agentFocus.pmo.sessionId !== before.agentFocus.pmo.sessionId ||
        next.focusAgentReveal?.requestId !== before.focusAgentReveal?.requestId ||
        next.regionDerivedActionRequest && next.regionDerivedActionRequest !== before.regionDerivedActionRequest ||
        !sameSpatialValue(next.workbenchSpaceSelection, before.workbenchSpaceSelection)) owner.dismiss()
    })
    return () => {
      unsubscribe()
      resumePreview()
      if (stages.get(host) === owner) {
        stages.delete(host)
        restoreBackground()
      }
    }
  }, [host, sessionId])
  return host ? createPortal(<div ref={stage} className="focus-workspace-stage" data-host={host.classList.contains('global-session-workspace') ? 'workspace' : 'focus'}>{children}</div>, host) : null
}
