import { lazy, Suspense, useRef, useState } from 'react'
import { RovingToolbarItem } from '@agentmux/client-ui/components/RovingToolbar'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ContinuousProgressSession } from '../ContinuousProgressControl'

const AutomationIcon = semanticIconComponent('object.automation')
const ScheduleIcon = semanticIconComponent('object.schedule')
const AutomationWindow = lazy(() => import('./AutomationWindow'))

/** A launcher owns only the opener. No hidden Session, Timer or Host query per header. */
export function AutomationEntry({ session, name, readMessage }: {
  session?: ContinuousProgressSession
  name?: string
  readMessage?: () => string | undefined
}) {
  const [open, setOpen] = useState(false)
  const [draft, copy] = useState<string>()
  const trigger = useRef<HTMLButtonElement>(null)
  const title = readMessage ? 'Schedule a copy of this message' : session
    ? 'Automation for ' + (name || session.label) : 'Automation — upcoming checks, schedules and activity'
  const Icon = readMessage ? ScheduleIcon : AutomationIcon
  const entry = readMessage ? 'composer-delivery-action' : 'agent-automation-entry'
  return <>
    {!session ? <RovingToolbarItem asChild>
      <IconButton ref={trigger} aria-label={title} className="window-status-bar__utility-button"
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <AutomationIcon size={14} aria-hidden />
      </IconButton>
    </RovingToolbarItem> : <button type="button" ref={trigger} aria-label={title}
      title={readMessage ? 'Schedule a copy of this message. Choose a time and keep your draft.' : title} aria-haspopup="dialog" aria-expanded={open}
      className={entry} onClick={() => {
        if (readMessage) {
          const text = readMessage()
          if (text === undefined) return
          copy(text)
        }
        setOpen(true)
      }}>
      <Icon size={14} aria-hidden />
      {!readMessage && <span>Automation</span>}
    </button>}
    {open && <Suspense fallback={<span role="status">Opening Automation…</span>}>
      <AutomationWindow session={session} name={name} draft={draft} opener={trigger.current} onClose={() => { setOpen(false); copy(undefined) }} />
    </Suspense>}
  </>
}
