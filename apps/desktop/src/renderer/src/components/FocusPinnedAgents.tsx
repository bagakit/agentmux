import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusAgentPinKey, focusAgentPinLabel, setFocusAgentPinned, type FocusAgentPinGroup } from '../lib/focus-agent-pins'
import type { FocusContext } from '../lib/focus-context'
import { focusAgentRenameDraft } from '../lib/focus-name-edit'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { FocusAgentNameEdit } from './FocusAgentNameEdit'
import { FocusContextMenu } from './FocusContextMenu'
import { FocusContextStateMark } from './FocusContextState'

const Pin = semanticIconComponent('action.pin')
const Unpin = semanticIconComponent('action.unpin')
const Unavailable = semanticIconComponent('status.warning')

function PinnedAgentButton({ context, group, onOpen, restoreAfterRemoval }: {
  context: FocusContext; group: FocusAgentPinGroup; onOpen(context: FocusContext): void; restoreAfterRemoval(origin: HTMLElement): void
}) {
  const active = useWorkbenchPresentationActive()
  const [menuOpen, setMenuOpen] = useState(false)
  const [rename, setRename] = useState<ReturnType<typeof focusAgentRenameDraft>>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  const restoreRenameFocus = useRef(false)
  const restoreFocus = () => anchor.current?.focus({ preventScroll: true })
  useEffect(() => { if (!active) setMenuOpen(false) }, [active])
  useEffect(() => {
    if (!active || rename || !restoreRenameFocus.current) return
    restoreRenameFocus.current = false
    anchor.current?.focus({ preventScroll: true })
  }, [active, rename])

  if (rename) return <FocusAgentNameEdit {...rename} sessionId={context.id} className="focus-context focus-context--card" onClose={restore => {
    restoreRenameFocus.current = restore
    setRename(null)
  }} />
  const description = `${context.name} · ${context.workspaceName} · ${context.stateLabel}`
  return <FocusContextMenu context={context} pinGroup={group} open={active && menuOpen} onOpenChange={setMenuOpen}
    onRename={() => setRename(focusAgentRenameDraft(context))} onRestoreFocus={restoreFocus}
    onUnpin={() => { if (anchor.current) restoreAfterRemoval(anchor.current) }}>
    <button ref={anchor} type="button" className="focus-agent-pin__open" title={description}
      aria-label={`Open ${description}`} aria-haspopup="menu" aria-keyshortcuts="Shift+F10" onClick={() => onOpen(context)}>
      <FocusContextStateMark context={context} /><strong>{context.name}</strong>
    </button>
  </FocusContextMenu>
}

export function FocusPinnedAgents({ group, name, pins, contexts, filtering, onOpen, searchRef }: {
  group: FocusAgentPinGroup; name: string; pins: readonly string[]; contexts: readonly FocusContext[]; filtering: boolean
  onOpen(context: FocusContext): void; searchRef: RefObject<HTMLInputElement | null>
}) {
  const region = useRef<HTMLElement>(null)
  const entries = useMemo(() => {
    if (!pins.length) return []
    const wanted = new Set(pins), original = new Map<string, FocusContext>()
    const ambiguous = new Set<string>()
    for (const context of contexts) {
      const key = focusAgentPinKey(context)
      if (!key || !wanted.has(key)) continue
      if (original.has(key)) ambiguous.add(key)
      else original.set(key, context)
    }
    return pins.flatMap(key => {
      const context = ambiguous.has(key) ? undefined : original.get(key)
      return context || !filtering ? [{ key, context, label: context?.name ?? focusAgentPinLabel(key) }] : []
    })
  }, [pins, contexts, filtering])
  if (!entries.length) return null
  function restoreAfterRemoval(origin: HTMLElement) {
    const document = origin.ownerDocument
    const heading = region.current?.closest('.focus-project-lanes__track')?.querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')
    document.defaultView?.requestAnimationFrame(() => {
      if (origin.isConnected || document.activeElement !== document.body) return
      const target = region.current?.querySelector<HTMLButtonElement>('button.focus-agent-pin__open') ?? heading ?? searchRef.current
      target?.focus({ preventScroll: true })
    })
  }
  return <section ref={region} className="focus-agent-pins" aria-label={`Pinned Agents · ${name}`} data-focus-pin-group={group.scope}>
    <Pin className="focus-agent-pins__mark" size={12} aria-hidden="true" />
    <ul>
      {entries.map(({ key, context, label }) => <li key={key} data-focus-agent-pin="">
        {context ? <PinnedAgentButton context={context} group={group} onOpen={onOpen} restoreAfterRemoval={restoreAfterRemoval} /> : <div className="focus-agent-pin__open" title={label}>
          <Unavailable size={13} aria-hidden="true" /><strong>{label}</strong><span>Unavailable</span>
        </div>}
        <IconButton type="button" className="focus-agent-pin__remove" aria-label={`Unpin ${label} from ${name}`} title="Unpin from group"
          onClick={event => {
            const origin = event.currentTarget
            if (origin.ownerDocument.activeElement === origin) restoreAfterRemoval(origin)
            setFocusAgentPinned(group, key, false)
          }}><Unpin size={13} aria-hidden="true" /></IconButton>
      </li>)}
    </ul>
  </section>
}
