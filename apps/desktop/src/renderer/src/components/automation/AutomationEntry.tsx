import { useRef, useState } from 'react'
import { RovingToolbarItem } from '@agentmux/client-ui/components/RovingToolbar'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { OriginalContinuousProgressControl } from '../../../../shared/continuous-progress'
import { useAppStore } from '../../store'
import { agentScheduleTarget } from '../../lib/schedule-draft'
import type { ContinuousProgressSession } from '../ContinuousProgressControl'

const AutomationIcon = semanticIconComponent('object.automation')
const ScheduleIcon = semanticIconComponent('object.schedule')
const LoadingIcon = semanticIconComponent('status.loading')
type OpenWindow = { Window: typeof import('./AutomationWindow').default; draft: string | undefined }

export type OriginalAutomationSource = {
  scope: string
  original: OriginalContinuousProgressControl | undefined
  onRefresh?: (() => void) | undefined
}

export function renderScheduleCopy(session: ContinuousProgressSession, readMessage: () => string | undefined, disabled = false) {
  return <AutomationEntry key={JSON.stringify(agentScheduleTarget(session))} session={session} readMessage={readMessage} disabled={disabled} />
}

/** A launcher owns only the opener. No hidden Session, Timer or Host query per header. */
type EntryProps = { disabled?: boolean } & (
  | { session: ContinuousProgressSession; name?: string; readMessage?: () => string | undefined; source?: never }
  | { source: OriginalAutomationSource; name: string; session?: never; readMessage?: never }
  | { session?: never; source?: never; name?: never; readMessage?: never }
)

export function AutomationEntry({ session, source, name, readMessage, disabled }: EntryProps) {
  const [view, setView] = useState<'opening' | OpenWindow>()
  const trigger = useRef<HTMLButtonElement>(null)
  const opening = view === 'opening'
  const dialog = opening ? undefined : view
  const AutomationWindow = dialog?.Window

  async function open() {
    if (view) return
    const draft = readMessage?.()
    if (readMessage && draft === undefined) return
    setView('opening')
    try {
      const { default: Window } = await import('./AutomationWindow')
      setView({ Window, draft })
    } catch (cause) {
      setView(undefined)
      if (trigger.current) useAppStore.getState().reportError(new Error('Could not load Automation. Your draft is kept. Open Automation again to retry.', { cause }))
    }
  }

  const title = readMessage ? 'Schedule a copy of this message' : session || source
    ? 'Automation for ' + (name || session?.label) : 'Automation — upcoming checks, schedules and activity'
  const Icon = readMessage ? ScheduleIcon : AutomationIcon
  const icon = opening ? <LoadingIcon size={14} animation="spin" aria-hidden /> : <Icon size={14} aria-hidden />
  const entry = readMessage ? 'composer-delivery-action' : 'agent-automation-entry'
  const props = {
    ref: trigger, 'aria-label': title, 'aria-haspopup': 'dialog', 'aria-expanded': Boolean(dialog),
    'aria-busy': opening, 'aria-description': opening ? 'Opening Automation…' : undefined, onClick: open
  } as const
  return <>
    {!session && !source ? <RovingToolbarItem asChild>
      <IconButton {...props} className="window-status-bar__utility-button">{icon}</IconButton>
    </RovingToolbarItem> : <button type="button" {...props} className={entry} disabled={disabled}
      title={disabled ? 'Finish or cancel the selected reference or image before scheduling.' : readMessage ? 'Schedule a copy of this message. Choose a time and keep your draft.' : title}>
      {icon}
    </button>}
    {AutomationWindow && <AutomationWindow session={session} source={source} name={name} draft={dialog.draft}
      opener={trigger.current} onClose={() => setView(undefined)} />}
  </>
}
