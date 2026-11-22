import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ExecutorChoice } from '../lib/executors'
import { executorDetectionLabel } from '../lib/executor-detection'
import { AgentAvatar } from './AgentAvatar'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { SettingsNavigation } from './SettingsNavigation'
import { LiquidSelectionSurface } from './LiquidSelectionSurface'
import { SelectionField } from './SelectionField'
import type { SelectionFieldProps } from '@agentmux/client-ui/components/SelectionField'

const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')


type ExecutorPickerProps = {
  executors: readonly Pick<ExecutorChoice, 'id' | 'label' | 'providerId' | 'detection' | 'source'>[]
  selected: string | null
  onConfigure?: (() => void) | undefined
  onSelect(id: string): void
  active?: boolean
  disabled?: boolean
  /** Moves this Executor to the front; selection remains controlled by the caller. */
  preferred?: string | undefined
} & ({ presentation?: 'catalog' } | ({
  presentation: 'field'; id?: string; label: string; unsetLabel?: string
} & Pick<SelectionFieldProps, 'appearance' | 'placeholder' | 'menuBoundary' | 'describedBy'>))

/** Host-scoped Executor identities. Catalog starts a choice; field configures one without launching. */
export function AgentExecutorPicker(props: ExecutorPickerProps) {
  const { executors, selected, onSelect, active = true, disabled = false, preferred } = props
  const settings = useContext(SettingsNavigation)
  const [showUnavailable, setShowUnavailable] = useState(false)
  const [showDefaults, setShowDefaults] = useState(false)
  const catalogRef = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState({ before: false, after: false })
  useLayoutEffect(() => {
    const catalog = catalogRef.current
    if (!active || !catalog) return
    const measure = () => {
      const before = catalog.scrollTop > 1
      const after = catalog.scrollTop + catalog.clientHeight < catalog.scrollHeight - 1
      setScroll(current => current.before === before && current.after === after ? current : { before, after })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(catalog)
    for (const child of catalog.children) observer.observe(child)
    catalog.addEventListener('scroll', measure, { passive: true })
    return () => { observer.disconnect(); catalog.removeEventListener('scroll', measure) }
  }, [active, executors, showUnavailable, showDefaults, props.presentation])
  if (props.presentation === 'field') {
    const choices = preferred ? [...executors].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred)) : executors
    const { id, label, unsetLabel, appearance, placeholder, menuBoundary, describedBy } = props
    return <SelectionField id={id} label={label} describedBy={describedBy} value={selected ?? (unsetLabel ? '' : null)}
      {...(placeholder !== undefined ? { placeholder } : {})}
      {...(menuBoundary !== undefined ? { menuBoundary } : {})}
      {...(appearance === 'identity' ? { appearance, searchPlaceholder: 'Find an Executor…', emptyMessage: 'No matching Executors.' } : {})}
      disabled={disabled} onValueChange={onSelect} options={[
        ...(unsetLabel ? [{ value: '', label: unsetLabel }] : []),
        ...(selected && !executors.some(executor => executor.id === selected)
          ? [{ value: selected, label: selected, description: 'Configuration unavailable', disabled: true }] : []),
        ...choices.map(executor => ({ value: executor.id, label: executor.label,
          description: `${agentProviderLabel(executor.providerId)} · ${executorDetectionLabel(executor.detection)}`,
          icon: <AgentAvatar executorId={executor.id} label={executor.label} providerId={executor.providerId} size={18} /> })),
      ]} />
  }
  // Only an authoritative missing command excludes a configured Agent.
  const available = executors.filter(item => item.detection?.state !== 'missing')
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred) || Number(b.detection?.state === 'ready') - Number(a.detection?.state === 'ready'))
  const unavailable = executors.filter(item => item.detection?.state === 'missing')
  const otherTypes = available.filter(item => item.source === 'provider-default' && item.detection?.state !== 'ready' && item.id !== selected)
  const visible = available.filter(item => !otherTypes.includes(item) || showDefaults)
  return <div className="agent-catalog-wrapper">
    <div ref={catalogRef} className="agent-catalog" aria-label="Agent executors"
      data-overflow-before={scroll.before} data-overflow-after={scroll.after}>
    <div className="agent-picks" data-source-catalog={executors.some(item => item.source !== undefined) || undefined}>
      <LiquidSelectionSurface selected={selected} active={active} targetAttribute="data-executor-id" />
      {visible.map(executor => <button type="button" key={executor.id} data-executor-id={executor.id}
        aria-pressed={executor.id === selected} disabled={disabled}
        className={`agent-pick ${executor.id === selected ? 'agent-pick--selected' : ''}`}
        title={`${agentProviderLabel(executor.providerId)} · ${executorDetectionLabel(executor.detection)}`}
        onClick={() => onSelect(executor.id)}>
        <span inert aria-hidden="true"><AgentAvatar executorId={executor.id} label={executor.label} providerId={executor.providerId} size={16} /></span>
        <strong>{executor.label}</strong>
        {executor.id === preferred ? <span className="agent-pick__default" role="img" aria-label="Default Agent for this action" title="Default Agent for this action" /> : null}
        {executor.detection?.state !== 'ready' ? <span className="agent-pick__unconfirmed" data-state={executor.detection?.state ?? 'idle'} aria-label={executorDetectionLabel(executor.detection)}>
          {executor.detection?.state === 'checking' ? <ThemeStatusLoadingIcon size={10} animation={active ? 'spin' : undefined} />
            : executor.detection?.state === 'error' ? <ThemeStatusWarningIcon size={10} /> : <ThemeStatusUnknownIcon size={10} />}
        </span> : null}
        {executor.id === selected ? <ThemeStatusSelectedIcon size={12} className="agent-pick__check" /> : null}
      </button>)}
      {otherTypes.length ? <button type="button" className="launcher-other-agents" aria-expanded={showDefaults}
        onClick={() => setShowDefaults(value => !value)}>
        {showDefaults ? 'Hide other Agent types' : `Other Agent types · ${otherTypes.length}`}<ThemeNavigationDownIcon size={12} />
      </button> : null}
      {!visible.length && otherTypes.length ? <div className="agent-catalog__empty">No configured Agent selected. Choose an Agent type above; its availability has not been confirmed.</div> : null}
      {unavailable.length ? <button type="button" className="launcher-other-agents" aria-expanded={showUnavailable}
        onClick={() => setShowUnavailable(value => !value)}>
        {showUnavailable ? 'Hide unavailable' : `Unavailable · ${unavailable.length}`}<ThemeNavigationDownIcon size={12} />
      </button> : null}
      {!executors.length ? <div className="agent-catalog__empty">No Agent is configured.
        {settings || props.onConfigure ? <Button type="button" onClick={() => props.onConfigure ? props.onConfigure() : settings?.open('agents')}>Configure an Agent</Button> : ' Add one in Settings to launch here.'}
      </div> : !available.length ? <div className="agent-catalog__empty">Configured executables are unavailable on this host. Check their configuration and unavailable details, then refresh.</div> : null}
    </div>
    {showUnavailable ? <div className="launcher-unavailable-agents">{unavailable.map(executor => <span key={executor.id} title={executor.detection?.detail}>
      <span inert aria-hidden="true"><AgentAvatar executorId={executor.id} label={executor.label} providerId={executor.providerId} size={14} /></span>
      <strong>{executor.label}</strong><small>{executorDetectionLabel(executor.detection)}</small>
    </span>)}</div> : null}
    </div>
  </div>
}
