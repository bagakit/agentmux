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


type PickerExecutor = Pick<ExecutorChoice, 'id' | 'label' | 'providerId' | 'detection' | 'source'>

type ExecutorPickerProps = {
  executors: readonly PickerExecutor[]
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

function executorOption(executor: PickerExecutor, compact: boolean) {
  const provider = agentProviderLabel(executor.providerId)
  const label = compact ? [provider !== executor.label ? provider : null,
    executor.detection ? executorDetectionLabel(executor.detection) : null].filter(Boolean).join(' · ')
    : `${provider} · ${executorDetectionLabel(executor.detection)}`
  const description = executor.source === 'provider-default' ? `Provider default · ${label}` : label
  return { value: executor.id, label: executor.label, description,
    icon: <AgentAvatar executorId={executor.id} label={executor.label} providerId={executor.providerId} size={18} /> }
}

export function ExecutorScopePicker({ executors, value, onValueChange }: {
  executors: readonly PickerExecutor[]; value: readonly string[]; onValueChange(value: string[]): void
}) {
  const available = new Set(executors.map(executor => executor.id))
  const options = [...executors.map(executor => executorOption(executor, true)), ...value.filter(id => !available.has(id)).map(id => ({
    value: id, label: id, description: 'Configuration unavailable'
  }))]
  return <SelectionField multiple label="Allowed Executors" appearance="compact" searchable value={value} options={options}
    placeholder="Choose Executors" searchPlaceholder="Find an Executor…" emptyMessage="No matching Executors."
    onValueChange={onValueChange} />
}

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
    const choices = [...executors].sort((a, b) =>
      Number(b.id === preferred) - Number(a.id === preferred) ||
      Number(a.source === 'provider-default') - Number(b.source === 'provider-default') ||
      Number(a.detection?.state === 'missing') - Number(b.detection?.state === 'missing'))
    const { id, label, unsetLabel, appearance, placeholder, menuBoundary, describedBy } = props
    return <SelectionField id={id} label={label} describedBy={describedBy} value={selected ?? (unsetLabel ? '' : null)}
      {...(placeholder !== undefined ? { placeholder } : {})}
      {...(menuBoundary !== undefined ? { menuBoundary } : {})}
      {...(appearance !== undefined ? { appearance, searchPlaceholder: 'Find an Executor…', emptyMessage: 'No matching Executors.' } : {})}
      disabled={disabled} onValueChange={onSelect} options={[
        ...(unsetLabel ? [{ value: '', label: unsetLabel }] : []),
        ...(selected && !executors.some(executor => executor.id === selected)
          ? [{ value: selected, label: selected, description: 'Configuration unavailable', disabled: true }] : []),
        ...choices.map(executor => executorOption(executor, appearance === 'compact')),
      ]} />
  }
  // Only an authoritative missing command excludes a configured Agent.
  const available = executors.filter(item => item.detection?.state !== 'missing')
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred) || Number(b.detection?.state === 'ready') - Number(a.detection?.state === 'ready'))
  const missingChoice = executors.find(item => item.id === selected && item.detection?.state === 'missing')
  const unavailable = executors.filter(item => item.detection?.state === 'missing' && item.id !== selected)
  const otherTypes = available.filter(item => item.source === 'provider-default' && item.detection?.state !== 'ready' && item.id !== selected)
  const visible = available.filter(item => !otherTypes.includes(item) || showDefaults)
  if (missingChoice) visible.unshift(missingChoice)
  return <div className="agent-catalog-wrapper">
    <div ref={catalogRef} className="agent-catalog" aria-label="Executors"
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
        {executor.id === preferred ? <span className="agent-pick__default" role="img" aria-label="Default Executor for this action" title="Default Executor for this action" /> : null}
        {executor.detection?.state !== 'ready' ? <span className="agent-pick__unconfirmed" data-state={executor.detection?.state ?? 'idle'} aria-label={executorDetectionLabel(executor.detection)}>
          {executor.detection?.state === 'checking' ? <ThemeStatusLoadingIcon size={10} animation={active ? 'spin' : undefined} />
            : executor.detection?.state === 'error' || executor.detection?.state === 'missing' || executor.detection?.state === 'base-missing' ? <ThemeStatusWarningIcon size={10} /> : <ThemeStatusUnknownIcon size={10} />}
        </span> : null}
        {executor.id === selected ? <ThemeStatusSelectedIcon size={12} className="agent-pick__check" /> : null}
      </button>)}
      {otherTypes.length ? <button type="button" className="launcher-other-agents" aria-expanded={showDefaults}
        onClick={() => setShowDefaults(value => !value)}>
        {showDefaults ? 'Hide other Executors' : `Other Executors · ${otherTypes.length}`}<ThemeNavigationDownIcon size={12} />
      </button> : null}
      {!visible.length && otherTypes.length ? <div className="agent-catalog__empty">Choose an Executor above. Availability is unconfirmed.</div> : null}
      {unavailable.length ? <button type="button" className="launcher-other-agents" aria-expanded={showUnavailable}
        onClick={() => setShowUnavailable(value => !value)}>
        {showUnavailable ? 'Hide unavailable' : `Unavailable · ${unavailable.length}`}<ThemeNavigationDownIcon size={12} />
      </button> : null}
      {!executors.length ? <div className="agent-catalog__empty">No Executor is configured.
        {settings || props.onConfigure ? <Button type="button" onClick={() => props.onConfigure ? props.onConfigure() : settings?.open('agents')}>Configure an Executor</Button> : ' Add one in Settings to launch here.'}
      </div> : !available.length && !missingChoice ? <div className="agent-catalog__empty">Configured executables are unavailable on this host. Check their configuration and unavailable details, then refresh.</div> : null}
    </div>
    {showUnavailable ? <div className="launcher-unavailable-agents">{unavailable.map(executor => <span key={executor.id} title={executor.detection?.detail}>
      <span inert aria-hidden="true"><AgentAvatar executorId={executor.id} label={executor.label} providerId={executor.providerId} size={14} /></span>
      <strong>{executor.label}</strong><small>{executorDetectionLabel(executor.detection)}</small>
    </span>)}</div> : null}
    </div>
  </div>
}
