import { useState } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { configureKeyframes, useKeyframeStatus } from '../lib/timeline-keyframes'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/focus-timeline-ruler.css'

const Capture = semanticIconComponent('action.capture')
const Close = semanticIconComponent('action.close')

export function TimelineKeyframeSettings() {
  const [open, setOpen] = useState(false)
  const { enabled, count, issue } = useKeyframeStatus()
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild><IconButton type="button" data-focus-window-control data-keyframe-control={enabled ? 'on' : 'off'}
      aria-label="Automatic keyframes" title={issue || (enabled ? 'Automatic keyframes on · ' + count + ' saved locally' : 'Automatic keyframes off')}>
      <Capture size={14} /></IconButton></Dialog.Trigger>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="dialog-surface focus-ruler-settings timeline-keyframes" onPointerDownCapture={e => e.stopPropagation()}>
        <header><Dialog.Title>Automatic keyframes</Dialog.Title>
          <Dialog.Close asChild><IconButton aria-label="Close keyframe settings"><Close size={14} /></IconButton></Dialog.Close>
        </header>
        <Dialog.Description>Save snapshots of the focused local Agent terminal while working and visible Goal reports. They can include sensitive text.</Dialog.Description>
        <div className="timeline-keyframes__summary" data-enabled={enabled}>
          <Capture size={18} /><div><strong>{enabled ? 'On' : 'Off'} · Focus &amp; Goals</strong>
          <span>{count} of 96 frames · This device · 24 hours</span></div>
        </div>
        <p>Only the foreground window is sampled. Turning this off also clears automatic previews. Original attachments stay in place.</p>
        {issue && <p role="status">{issue}</p>}
        <footer>
          <Dialog.Close asChild><Button type="button">Cancel</Button></Dialog.Close>
          <Button type="button" onClick={() => { configureKeyframes(!enabled && !issue); setOpen(false) }}>{issue ? 'Retry clearing' : enabled ? 'Turn off and clear' : 'Enable keyframes'}</Button>
        </footer>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
