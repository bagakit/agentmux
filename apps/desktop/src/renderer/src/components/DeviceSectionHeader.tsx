import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useRef, useState, type ComponentProps } from 'react'
import { deviceHomeFailureDetail } from '../lib/device-home-feedback'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { SpaceSectionHeader } from './SpaceSectionHeader'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')

type Props = ComponentProps<typeof SpaceSectionHeader> & { openHome(): Promise<void> }

export function DeviceSectionHeader({ openHome, ...props }: Props) {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  async function open() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setFailure(undefined)
    try { await openHome() }
    catch (error) { setFailure(error ?? new Error('Home unavailable')) }
    finally { pending.current = false; setBusy(false) }
  }
  return <>
    <SpaceSectionHeader {...props} {...(props.filtering || !props.count ? { countLabel: null } : {})}
      onOpen={open} openLabel={'Open ' + props.label + ' home'} opening={busy}
      labelSuffix={<><span className="space-device-home-mark" aria-hidden="true">~</span>
        {busy ? <span className="space-device-home-progress" role="status" aria-label={'Opening ' + props.label + ' home'}>
          <ThemeStatusLoadingIcon size={10} animation="spin" /></span> : null}</>} />
    {failure ? <DeviceHomeFailure label={props.label} error={failure} onRetry={open} /> : null}
  </>
}

function DeviceHomeFailure({ label, error, onRetry }: { label: string; error: unknown; onRetry(): void }) {
  const hint = useWorkbenchNameTooltip(`Home on ${label}`, deviceHomeFailureDetail(error), false, { pointerPassThrough: true })
  return <div className="space-device-home-status" role="status">
    <button type="button" className="space-device-home-reason" aria-label={`Home unavailable on ${label}: details`} {...hint.props}>Home unavailable</button>
    <button type="button" className="space-device-home-retry" aria-label={`Retry opening ${label} home`} onClick={onRetry}>Retry</button>
    {hint.content}
  </div>
}
