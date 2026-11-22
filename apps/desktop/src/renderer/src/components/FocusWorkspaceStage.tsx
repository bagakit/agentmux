import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useAppStore } from '../store'
import { sameSpatialValue } from '../lib/spatial-merge'
import { createPortal } from 'react-dom'
import { agentInformationPreview } from '../lib/agent-information-preview'

/**
 * A derived action for a Focus card without one confirmed Region opens over the Focus workspace
 * side, the way it opens over its own Region elsewhere: no dialog and no page scrim. The workspace
 * aside is preferred; when it is closed the action covers that same side of the Focus surface.
 */
export function FocusWorkspaceStage({ children, trigger, onNavigateAway }: { children: ReactNode; trigger: HTMLElement | null; onNavigateAway(): void }) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const dismiss = useRef(onNavigateAway)
  dismiss.current = onNavigateAway
  useLayoutEffect(() => useAppStore.subscribe((next, previous) => {
    if (next.mainSurface !== previous.mainSurface || next.focusView !== previous.focusView ||
      next.agentFocus.execution.sessionId !== previous.agentFocus.execution.sessionId || next.agentFocus.pmo.sessionId !== previous.agentFocus.pmo.sessionId ||
      next.focusAgentReveal?.requestId !== previous.focusAgentReveal?.requestId ||
      !sameSpatialValue(next.workbenchSpaceSelection, previous.workbenchSpaceSelection)) dismiss.current()
  }), [])
  useLayoutEffect(() => {
    const focus = trigger?.closest<HTMLElement>('.global-focus-surface') ?? (trigger?.ownerDocument ?? document).querySelector<HTMLElement>('.global-focus-surface')
    setHost(focus?.querySelector<HTMLElement>('.global-session-workspace') ?? focus ?? null)
  }, [trigger])
  useLayoutEffect(() => host ? agentInformationPreview.suspendTransient(host.ownerDocument) : undefined, [host])
  return host ? createPortal(<div className="focus-workspace-stage" data-host={host.classList.contains('global-session-workspace') ? 'workspace' : 'focus'}>{children}</div>, host) : null
}
