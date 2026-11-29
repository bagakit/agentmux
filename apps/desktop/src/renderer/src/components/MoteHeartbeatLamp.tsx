import { useEffect, useRef, useState } from 'react'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { useMoteHeartbeatReading, subscribeMoteHeartbeatInspection } from '../lib/mote-heartbeat-reading'
import { moteHeartbeatReadingPresentation } from '../lib/mote-heartbeat-presentation'
import { MoteQuickModeDialog } from './MoteQuickMode'
import { MoteHeartbeatGlyph } from './MoteHeartbeatGlyph'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { openMoteMaterial } from '../lib/mote-materials-actions'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import type { MotePresenceReading } from '@agentmux/core/mote-preferences'

type OriginalHeartbeat = { ownerHostId: string; schedule: ContinuousProgressLoop }
type LampDialog = { key: string } & (
  { kind: 'settings' | 'care' } |
  { kind: 'notice'; original: OriginalHeartbeat | undefined } |
  { kind: 'check'; original: OriginalHeartbeat | undefined; initial: MotePresenceReading | null }
)

/** The Mote's automatic-care arrangement, separate from its avatar and Agent status. */
export function MoteHeartbeatLamp({ scope, visible, onOpenPath }: { scope: MoteWorkfaceScope; visible: boolean; onOpenPath?: ((path: string) => Promise<unknown>) | undefined }) {
  const reading = useMoteHeartbeatReading(scope, visible), document = useWorkbenchDocument()
  const state = moteHeartbeatReadingPresentation(reading.saved, reading.unavailable)
  const [dialog, setDialog] = useState<LampDialog | null>(null)
  const invoker = useRef<HTMLElement | null>(null), button = useRef<HTMLButtonElement | null>(null)
  const needsCheck = state.state === 'attention' || state.state === 'unknown'
  const firstRead = Boolean(reading.target && !reading.saved && !reading.issue)
  const label = firstRead ? '读取巡查状态' : state.label
  const key = JSON.stringify(reading.target)
  const shown = dialog?.key === key && visible ? dialog : null
  const original = shown?.kind === 'notice' || shown?.kind === 'check' ? shown.original : undefined
  useEffect(() => {
    if (!visible) return
    return subscribeMoteHeartbeatInspection(intent => {
      if (JSON.stringify(intent.target) !== key) return false
      invoker.current = document.activeElement as HTMLElement
      setDialog({ kind: 'notice', key, original: intent.original ? { ownerHostId: intent.target.expectedResource.hostId, schedule: intent.original } : undefined })
      return true
    })
  }, [key, visible, document])
  const close = () => { setDialog(null); if (shown?.kind !== 'check') reading.refresh() }
  return <>
    <button ref={button} type="button" className="mote-heartbeat-lamp" data-mote-care={state.state} title={firstRead ? label : state.detail}
      aria-label={needsCheck ? `${scope.topic.title} · ${label}` : `${scope.topic.title} · ${label}. Review heartbeat`} aria-haspopup="dialog" aria-expanded={Boolean(shown)}
      onClick={event => {
        invoker.current = event.currentTarget
        const initial = reading.saved?.maintenance ?? null
        setDialog(needsCheck ? { kind: 'check', key, initial,
          original: initial?.schedule && reading.target ? { ownerHostId: reading.target.expectedResource.hostId, schedule: initial.schedule } : undefined }
          : { kind: 'settings', key })
      }}>
      <span className="mote-heartbeat-lamp__signal" aria-hidden="true"><MoteHeartbeatGlyph key={visible ? key : ''} state={state.state} deliveryCue={reading.deliveryCue} /></span>
      {needsCheck && !firstRead ? <span className="mote-heartbeat-lamp__label">{label}</span> : null}
    </button>
    {shown ? <MoteQuickModeDialog key={JSON.stringify([shown.kind, original?.schedule.loopId, original?.schedule.pause?.episodeId, original?.schedule.pendingCompletion?.operationId])}
      scope={scope} onOpenPath={onOpenPath ?? (path => openMoteMaterial(scope, path))} focusHeartbeat onClose={close}
      originalHeartbeat={original} view={shown.kind === 'care' ? 'care' : undefined}
      heartbeatCheck={shown.kind === 'check' ? { initial: shown.initial, openSettings: () => setDialog({ kind: 'care', key }) } : undefined}
      returnFocus={() => invoker.current?.isConnected ? invoker.current : button.current} /> : null}
  </>
}
