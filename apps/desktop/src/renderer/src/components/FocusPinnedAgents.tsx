import { useRef, type ComponentProps, type RefObject } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusAgentPinLabel, setFocusAgentPinMode, type FocusLanePinEntry, type FocusAgentPinGroup } from '../lib/focus-agent-pins'
import type { FocusContext } from '../lib/focus-context'
import { FocusContextCards } from './FocusContextCards'
import { FocusGroupLabel } from './FocusContextState'
import { FocusAgentPinMark, focusAgentPinLabels } from './FocusAgentPinMark'

const Unpin = semanticIconComponent('action.unpin')
const Pin = semanticIconComponent('action.pin')
const Unavailable = semanticIconComponent('status.warning')

export function FocusPinnedAgents({ group, name, entries, onOpen, searchRef, cards }: {
  group: FocusAgentPinGroup; name: string; entries: readonly FocusLanePinEntry[]
  onOpen(context: FocusContext): void; searchRef: RefObject<HTMLInputElement | null>
  cards: Omit<ComponentProps<typeof FocusContextCards>, 'contexts'>
}) {
  const region = useRef<HTMLElement>(null)
  function restoreAfterRemoval(origin: HTMLElement) {
    const document = origin.ownerDocument
    const heading = region.current?.closest('.focus-project-lanes__track')?.querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')
    document.defaultView?.requestAnimationFrame(() => {
      if (origin.isConnected || document.activeElement !== document.body) return
      const target = region.current?.querySelector<HTMLButtonElement>('button.focus-context, .focus-agent-pin__remove') ?? heading ?? searchRef.current
      target?.focus({ preventScroll: true })
    })
  }
  function renderPin({ key, mode, context }: FocusLanePinEntry) {
    const label = context?.name ?? focusAgentPinLabel(key)
    const button = <IconButton type="button" className="focus-agent-pin__remove" aria-label={`Unpin ${label} from ${name}`} aria-description={focusAgentPinLabels[mode]} title={`${focusAgentPinLabels[mode]} · Unpin from group`}
      onClick={event => {
        const origin = event.currentTarget
        if (origin.ownerDocument.activeElement === origin) restoreAfterRemoval(origin)
        setFocusAgentPinMode(group, key, null)
      }}>
      <FocusAgentPinMark mode={mode} /><Unpin size={14} aria-hidden="true" />
    </IconButton>
    return context ? button : <div key={key} className="focus-agent-pin__unavailable" data-focus-agent-pin={key} data-pin-mode={mode}>
      <Unavailable size={14} aria-hidden="true" /><span title={label}>{label}</span><small>Unavailable</small>{button}
    </div>
  }
  return <section ref={region} className="focus-agent-pins" aria-label={`Pinned Agents · ${name}`} data-focus-pin-group={group.scope}>
    <h3 className="focus-context-group__header"><FocusGroupLabel icon={Pin} label="Pinned" count={entries.length} /></h3>
    <FocusContextCards {...cards} pinGroup={group} contexts={entries.flatMap(entry => entry.context ?? [])}
      pinPlacement={{ entries, renderPin, onOpen, onUnpin: restoreAfterRemoval }} />
  </section>
}
