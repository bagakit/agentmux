import { createContext, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { FocusTopicPresentation } from '../../../shared/focus-preferences'
import type { FocusZonePresentation } from '../../../shared/focus-zone-presentation'
import { saveFocusPreferences } from '../lib/focus-preferences'
import { useAppStore } from '../store'
import * as Menu from './DropdownMenu'
import '../styles/focus-zone-layout.css'

// Pending saves and recovery actions stay below their original group header.
export const FocusLayoutStatusTarget = createContext<RefObject<HTMLDivElement | null> | null>(null)

type LayoutIntent = { key: string; presentation: FocusTopicPresentation | null; expected: readonly FocusZonePresentation[] }
export type FocusZoneLayout = {
  containerKey: string | null
  name: string
  presentation: FocusTopicPresentation
  defaultPresentation: FocusTopicPresentation
  unavailable?: string | undefined
}
const modes = {
  sections: { label: 'Sections', icon: 'object.list' },
  cards: { label: 'Tags', icon: 'layout.columns-2' }
} as const

/** Keep one request and its retry intent alive across both menus and width changes. */
export function useFocusZoneLayout(layout: FocusZoneLayout | undefined, active: boolean) {
  const containerKey = layout?.containerKey ?? null
  const [attempt, setAttempt] = useState<{ intent: LayoutIntent; token: number; pending: boolean; error?: string } | null>(null)
  const flight = useRef<{ key: string; token: number } | null>(null), generation = useRef(0), live = useRef(true), scope = useRef(containerKey)
  if (scope.current !== containerKey) { scope.current = containerKey; ++generation.current }
  useEffect(() => { live.current = true; return () => { live.current = false; ++generation.current } }, [])
  const current = attempt?.intent.key === containerKey && attempt.token === generation.current ? attempt : null
  async function submit(intent: LayoutIntent) {
    if (flight.current?.key === intent.key || scope.current !== intent.key) return
    const token = ++generation.current
    flight.current = { key: intent.key, token }
    setAttempt({ intent, token, pending: true })
    const next = intent.expected.filter(item => item.key !== intent.key)
    if (intent.presentation !== null) next.push({ key: intent.key, presentation: intent.presentation })
    try {
      await saveFocusPreferences({ zonePresentations: next }, { zonePresentations: intent.expected })
      if (live.current && scope.current === intent.key && generation.current === token) setAttempt(null)
    } catch (cause) {
      if (live.current && scope.current === intent.key && generation.current === token) setAttempt({ intent, token, pending: false, error: presentError(cause) })
    } finally { if (flight.current?.token === token) flight.current = null }
  }
  function choose(value: FocusTopicPresentation | null) {
    if (containerKey) void submit({ key: containerKey, presentation: value, expected: useAppStore.getState().config?.focus?.zonePresentations ?? [] })
  }
  const statusTarget = useContext(FocusLayoutStatusTarget)
  const status = current ? <span className="focus-zone-layout__status" role="status">{current.pending ? 'Saving layout…' : <>{current.error} <span>Requested: {current.intent.presentation === null ? 'Default' : modes[current.intent.presentation].label}.</span>
        <button type="button" onClick={() => void submit(current.intent)}>Retry layout</button>
        <button type="button" onClick={() => setAttempt({ ...current, error: 'Current saved layout reviewed. Retry to apply your requested choice.', intent: { ...current.intent, expected: useAppStore.getState().config?.focus?.zonePresentations ?? [] } })}>Review current layout</button></>}</span> : null
  if (!layout) return null
  if (!containerKey) {
    const reason = layout.unavailable ?? 'Zone layout needs one confirmed container.'
    return {
      trigger: <span className="focus-zone-layout__unavailable" role="status" title={reason} aria-label={reason}>
        <SemanticIcon name="status.unknown" size={13} /><span>Layout unconfirmed</span>
      </span>,
      choices: <p className="focus-project-preferences__notice">{reason}</p>
    }
  }
  const controls = { layout, pending: !!current?.pending, choose }
  return {
    trigger: <FocusZoneLayoutToggle key={containerKey} {...controls} active={active} />,
    choices: <LayoutChoices {...controls} />,
    status: status && statusTarget?.current ? createPortal(status, statusTarget.current) : status
  }
}

type LayoutControls = { layout: FocusZoneLayout; pending: boolean; choose(value: FocusTopicPresentation | null): void }

function FocusZoneLayoutToggle({ active, ...controls }: LayoutControls & { active: boolean }) {
  const { layout, pending } = controls
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!active) setOpen(false) }, [active])
  const mode = modes[layout.presentation]
  const label = `Zone layout · ${mode.label} · ${layout.name}`
  return <Menu.Root modal={false} open={active && open} onOpenChange={setOpen}>
    <Menu.Trigger asChild><button type="button" className={`icon-button focus-zone-layout__trigger${open ? ' is-menu-open' : ''}`}
      data-focus-zone-layout="" data-focus-container-key={layout.containerKey} title={label} aria-label={label} aria-busy={pending || undefined}>
      <SemanticIcon name={mode.icon} size={13} />
    </button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="tab-context-menu" align="end" sideOffset={4} collisionPadding={8}
      aria-label={`Zone layout · ${layout.name}`} onCloseAutoFocus={event => {
        // Radix restores focus after unmount. A newer preferences editor may have already taken it.
        const doc = (event.target as HTMLElement).ownerDocument
        if (!active || doc.activeElement && doc.activeElement !== doc.body) event.preventDefault()
      }}>
      <LayoutChoices {...controls} menu />
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}

function LayoutChoices({ layout, pending, choose, menu }: LayoutControls & { menu?: boolean }) {
  const { name, containerKey, presentation, defaultPresentation } = layout
  const inherited = useAppStore(state => !state.config?.focus?.zonePresentations?.some(item => item.key === containerKey))
  const reset = { 'aria-label': `Default Zone layout · ${name}`, title: `Use default · ${modes[defaultPresentation].label}`, disabled: pending }
  const resetIcon = <SemanticIcon name="action.reset-options" size={13} />
  const options = (['sections', 'cards'] as const).map(mode => {
    const { label, icon } = modes[mode]
    const props = { 'data-focus-zone-presentation': mode, 'aria-label': `${label} · ${name}`, disabled: pending }
    return menu
      ? <Menu.RadioItem key={mode} value={mode} {...props} className="tab-context-menu__item" onSelect={() => choose(mode)}>
          <SemanticIcon name={icon} size={13} /><span>{label}</span><Menu.ItemIndicator><SemanticIcon name="status.selected" size={12} /></Menu.ItemIndicator>
        </Menu.RadioItem>
      : <button type="button" key={mode} {...props} aria-pressed={presentation === mode} onClick={() => choose(mode)}>{label}</button>
  })
  if (menu) return <>
    <Menu.RadioGroup value={presentation}>{options}</Menu.RadioGroup>
    <Menu.Item className="tab-context-menu__item" {...reset} onSelect={() => choose(null)}>
      {resetIcon}<span>Default · {modes[defaultPresentation].label}</span>
    </Menu.Item>
  </>
  return <div className="focus-zone-layout__choices" role="group" aria-label={`Zone layout · ${name}`} aria-busy={pending || undefined}>
    <span>Layout</span>{options}
    <button type="button" {...reset} aria-pressed={inherited} onClick={() => choose(null)}>{resetIcon}</button>
  </div>
}
