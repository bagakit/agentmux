import type { WorkfaceClickTiming } from '../lib/renderer-event-clock'
import { useCallback, useRef, type ComponentProps, type CSSProperties, type RefObject } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusAgentPinKeys, setFocusAgentPinMode, type FocusLanePinEntry, type FocusAgentPinGroup } from '../lib/focus-agent-pins'
import type { FocusContext } from '../lib/focus-context'
import { FocusContextCards } from './FocusContextCards'
import { FocusGroupLabel } from './FocusContextState'
import { FocusAgentPinMark, focusAgentPinLabels } from './FocusAgentPinMark'
import { FocusRenamePins } from '../lib/use-focus-renames'

const Unpin = semanticIconComponent('action.unpin')
const Pin = semanticIconComponent('action.pin')

export function FocusPinnedAgents({ group, name, entries, count, onOpen, searchRef, cards, cardWidth }: {
  group: FocusAgentPinGroup; name: string; entries: readonly FocusLanePinEntry[]; count: number
  onOpen(context: FocusContext, click?: WorkfaceClickTiming): void; searchRef: RefObject<HTMLInputElement | null>
  cards: Omit<ComponentProps<typeof FocusContextCards>, 'contexts'>
  cardWidth?: number | undefined
}) {
  const region = useRef<HTMLElement>(null)
  const restoreAfterRemoval = useCallback((origin: HTMLElement) => {
    const document = origin.ownerDocument
    const heading = region.current?.closest('.focus-project-lanes__track')?.querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')
    document.defaultView?.requestAnimationFrame(() => {
      if (origin.isConnected || document.activeElement !== document.body) return
      const target = region.current?.querySelector<HTMLButtonElement>('button.focus-context, .focus-agent-pin__remove') ?? heading ?? searchRef.current
      target?.focus({ preventScroll: true })
    })
  }, [searchRef])
  const renderPin = useCallback((mode: FocusLanePinEntry['mode'], context: FocusContext) => {
    return <IconButton type="button" className="focus-agent-pin__remove" aria-label={`Unpin ${context.name} from ${name}`} aria-description={focusAgentPinLabels[mode]} title={`${focusAgentPinLabels[mode]} · Unpin from group`}
      onClick={event => {
        const origin = event.currentTarget
        if (origin.ownerDocument.activeElement === origin) restoreAfterRemoval(origin)
        setFocusAgentPinMode(group, focusAgentPinKeys(context, group.runtimeByHost), null)
      }}>
      <FocusAgentPinMark mode={mode} /><Unpin size={14} aria-hidden="true" />
    </IconButton>
  }, [name, group, restoreAfterRemoval])
  return <section ref={region} className="focus-agent-pins" aria-label={`Pinned Agents · ${name}`} data-focus-pin-group={group.scope}
    style={cardWidth === undefined ? undefined : { '--focus-pin-card-width': `${cardWidth}px` } as CSSProperties}>
    <h3 className="focus-context-group__header"><FocusGroupLabel icon={Pin} label="Pinned" count={count} /></h3>
    <FocusRenamePins.Provider value={entries}>
      <FocusContextCards {...cards} pinGroup={group} contexts={entries.map(entry => entry.context)}
        pinPlacement={{ entries, renderPin, onOpen, onUnpin: restoreAfterRemoval }} />
    </FocusRenamePins.Provider>
  </section>
}
