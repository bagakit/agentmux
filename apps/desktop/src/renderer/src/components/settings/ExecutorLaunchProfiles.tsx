import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentMuxHostExecutorDescriptor } from '@agentmux/core/executor-contract'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { ComposerTextarea, Switch, TextInput } from '@agentmux/client-ui/input'
import type { HostConfig } from '../../../../shared/contracts'
import { hostExecutorInventoryMatches } from '../../lib/executors'
import { useAppStore } from '../../store'
import { SelectionField, type SelectionOption } from '../SelectionField'
import type { ProfileDraft, ProfileFieldError, RotationDraft } from './executor-profile-draft'
import './executor-launch-profiles.css'

const Refresh = semanticIconComponent('action.refresh')
const Add = semanticIconComponent('action.create-profile')
const Earlier = semanticIconComponent('action.move-up')
const Later = semanticIconComponent('action.move-down')
const Remove = semanticIconComponent('action.remove')
const Expand = semanticIconComponent('navigation.disclosure')
const Collapse = semanticIconComponent('navigation.down')
const strategies = [
  { value: 'round-robin', icon: <SemanticIcon name="object.executor-round-robin" size={16} />,
    label: 'Round robin', description: 'Take turns in list order.' },
  { value: 'least-active', icon: <SemanticIcon name="object.executor-least-active" size={16} />,
    label: 'Fewest active sessions', description: 'Prefer the lightest load. Rotate on ties.' },
  { value: 'priority', icon: <SemanticIcon name="object.executor-priority" size={16} />,
    label: 'In order', description: 'Start at the top of the list each time.' }
] satisfies (SelectionOption & { value: RotationDraft['strategy'] })[]

function newProfile(label: string): ProfileDraft {
  return { id: mintObjectId(), label, command: '', args: undefined, env: '' }
}

function overrides(profile: ProfileDraft) {
  return [profile.command.trim() && 'Executable', profile.args !== undefined && 'Arguments',
    profile.env.trim() && 'Environment'].filter(Boolean).join(' · ') || 'Use base'
}

function order(index: number) {
  return <span className="launch-profiles__index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
}

type Summary = NonNullable<AgentMuxHostExecutorDescriptor['rotation']>
type SnapshotTarget = { host: HostConfig; providerId: string; executorId: string }

function SelectionHistory({ snapshot }: { snapshot: Summary }) {
  const { last, profiles } = snapshot
  if (!last) return null
  const names = new Map(profiles.map(item => [item.id, item.label]))
  return <p>Last selection · {last.attempted.map(id => names.get(id) ?? 'Previous profile').join(' → ')}</p>
}

function ProfileLoad({ snapshot, index }: { snapshot: Summary; index: number }) {
  const profile = snapshot.profiles[index]!
  if (profile.active === undefined && profile.id !== snapshot.nextId) return null
  return <span className="launch-profiles__load">
    {profile.id === snapshot.nextId && <span className="launch-profiles__next">Next</span>}
    {profile.active !== undefined && <span>{profile.active} active</span>}
  </span>
}

function ProfilesHeading() {
  return <strong className="launch-profiles__caption"><SemanticIcon name="object.executor-profiles" size={16} />Launch profiles</strong>
}

function FallbackNote({ enabled }: { enabled: boolean }) {
  return <div className="launch-profiles__notes">
    {enabled && <p>Try the next profile if the executable is missing before launch. Invalid keys, rate limits and process exits never trigger a resend.</p>}
    <p className="launch-profiles__caption"><SemanticIcon name="status.executor-profile-bound" size={14} />Existing sessions keep their profile.</p>
  </div>
}

function ProfileLegend({ snapshot }: { snapshot: Summary }) {
  if (!snapshot.profiles.some(item => item.active !== undefined)) return null
  return <p>Active includes starting sessions and all retained bindings. Next is an estimate.</p>
}

/** Read only the saved, matching local Host inventory, never infer allocation from a draft. */
function useProfileSnapshot(target: SnapshotTarget | undefined, draft: RotationDraft | undefined) {
  const host = target?.host
  const inventory = useAppStore(state => host && state.hostExecutorInventories[host.id])
  const discover = useAppStore(state => state.discoverHostExecutors)
  useEffect(() => {
    if (host) void discover(host.id)
  }, [host?.id, target?.executorId, target?.providerId, discover])
  const observed = hostExecutorInventoryMatches(inventory, host) ? inventory : undefined
  const source = observed?.state === 'ready' && target && observed.result?.routeHostId === host?.id
    ? observed.result?.executors.find(item => item.executorId === target.executorId &&
      item.providerId === target.providerId && item.source === 'configured')?.rotation : undefined
  const snapshot = source && draft && source.strategy === draft.strategy && source.fallback === draft.fallback &&
    source.profiles.length === draft.profiles.length && source.profiles.every((profile, i) => {
      const entry = draft.profiles[i]!
      return entry.id === profile.id && entry.label === profile.label && entry.disabled === profile.disabled
    }) ? source : undefined
  return { snapshot, reading: observed?.state === 'checking', refresh: () => host && discover(host.id) }
}

export function HostLaunchProfiles({ rotation }: { rotation: Summary }) {
  return <section className="launch-profiles" aria-label="Host launch profiles">
    <div className="launch-profiles__header"><ProfilesHeading />
      <span>{strategies.find(option => option.value === rotation.strategy)?.label} · Fallback {rotation.fallback ? 'on' : 'off'}</span>
    </div>
    <ol>{rotation.profiles.map((profile, index) => <li key={profile.id}>
      <div className="launch-profiles__row" data-paused={profile.disabled}>
        {order(index)}<strong>{profile.label}</strong><ProfileLoad snapshot={rotation} index={index} /><span>{profile.disabled ? 'Paused' : 'Enabled'}</span>
      </div>
    </li>)}</ol>
    <SelectionHistory snapshot={rotation} />
    <ProfileLegend snapshot={rotation} />
    <FallbackNote enabled={rotation.fallback} />
  </section>
}

/** The parent holds all authored text. Only the expanded profile mounts its overrides. */
export function ExecutorLaunchProfiles({ value, onChange, problem, target }: {
  value: RotationDraft | undefined
  onChange(value: RotationDraft | undefined): void
  problem?: ProfileFieldError | undefined
  target?: SnapshotTarget | undefined
}) {
  const { snapshot, reading, refresh } = useProfileSnapshot(target, value)
  const [expanded, setExpanded] = useState<string>()
  const [focus, setFocus] = useState<'label' | 'args' | 'env' | 'add' | 'row'>()
  const editor = useRef<HTMLDivElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const profiles = value?.profiles ?? []
  const enabled = profiles.filter(item => !item.disabled).length
  useLayoutEffect(() => {
    if (problem) { setExpanded(problem.id); setFocus(problem.field) }
  }, [problem])
  useLayoutEffect(() => {
    if (!focus) return
    const field = focus === 'add' ? add.current : focus === 'row' ? selected.current
      : editor.current?.querySelector<HTMLInputElement>(`[data-profile-field="${focus}"] :is(input, textarea)`)
    field?.focus()
    if (focus === 'label' && field && 'select' in field) field.select()
    setFocus(undefined)
  }, [focus, expanded])

  function addProfile() {
    const current = value ?? { strategy: 'round-robin', fallback: true, profiles: [newProfile('Base')] }
    const names = new Set(current.profiles.map(({ label }) => label.trim()))
    let n = names.size + 1
    while (names.has(`Profile ${n}`)) n++
    const profile = newProfile(`Profile ${n}`)
    onChange({ ...current, profiles: [...current.profiles, profile] })
    setExpanded(profile.id)
    setFocus('label')
  }

  function replace(profile: ProfileDraft) {
    if (value) onChange({ ...value, profiles: profiles.map(item => item.id === profile.id ? profile : item) })
  }

  function move(index: number, offset: 1 | -1) {
    if (!value) return
    const next = profiles.slice()
    next.splice(index + offset, 0, ...next.splice(index, 1))
    onChange({ ...value, profiles: next })
    setFocus('row')
  }

  function remove(index: number) {
    if (!value) return
    const next = profiles.filter((_, i) => i !== index)
    onChange(next.length ? { ...value, profiles: next } : undefined)
    setExpanded(undefined)
    setFocus('add')
  }

  return <section className="launch-profiles" aria-label="Launch profiles">
    <div className="launch-profiles__header">
      <ProfilesHeading />
      <span>{value ? `${enabled} of ${profiles.length} enabled` : 'Base only'}</span>
      <Button ref={add} onClick={addProfile}><Add size={13} />Add profile</Button>
    </div>
    {value ? <>
      <div className="launch-profiles__controls">
        <label><span>New sessions</span>
          <SelectionField label="New session strategy" options={strategies} value={value.strategy} searchable={false}
            onValueChange={strategy => onChange({ ...value, strategy: strategy as RotationDraft['strategy'] })} />
        </label>
        <label><span className="launch-profiles__caption"><SemanticIcon name="object.executor-fallback" size={14} />Automatic fallback</span>
          <Switch checked={value.fallback} onChange={event => onChange({ ...value, fallback: event.target.checked })} />
        </label>
      </div>
      <ol>{profiles.map((profile, index) => {
        const { id, label, disabled, command, args, env } = profile
        const open = expanded === id
        const name = label.trim() || `Profile ${index + 1}`
        const { disabled: _disabled, ...enabledProfile } = profile
        return <li key={id} data-profile-id={id}>
          <div className="launch-profiles__row" data-paused={disabled} data-expanded={open}>
            <button type="button" className="launch-profiles__toggle" aria-label={`Edit ${name}`} aria-expanded={open}
              ref={open ? selected : undefined} onClick={() => setExpanded(open ? undefined : id)}>
              {open ? <Collapse size={12} /> : <Expand size={12} />}
              {order(index)}<strong>{name}</strong><span>{overrides(profile)}</span>
            </button>
            {snapshot && <ProfileLoad snapshot={snapshot} index={index} />}
            <label><span>{disabled ? 'Paused' : 'Enabled'}</span>
              <Switch checked={!disabled} aria-label={`${disabled ? 'Enable' : 'Pause'} ${name}`}
                onChange={event => replace(event.target.checked ? enabledProfile : { ...profile, disabled: true })} />
            </label>
          </div>
          {open ? <div className="launch-profiles__editor" ref={editor}>
            <div className="launch-profiles__name">
              <label data-profile-field="label"><span>Profile name</span>
                <TextInput aria-label="Profile name" value={label} onChange={event => replace({ ...profile, label: event.target.value })} />
              </label>
              <button type="button" className="icon-button" aria-label="Move profile up" title="Move up" disabled={index === 0}
                onClick={() => move(index, -1)}><Earlier size={14} /></button>
              <button type="button" className="icon-button" aria-label="Move profile down" title="Move down" disabled={index === profiles.length - 1}
                onClick={() => move(index, 1)}><Later size={14} /></button>
              <button type="button" className="icon-button" aria-label="Remove profile" title={profiles.length === 1 ? 'Remove last profile and use base only' : 'Remove profile'}
                onClick={() => remove(index)}><Remove size={14} /></button>
            </div>
            <label><span>Executable</span>
              <TextInput aria-label="Profile executable" value={command} placeholder="Use base executable"
                onChange={event => replace({ ...profile, command: event.target.value })} />
            </label>
            <div className="launch-profiles__args">
              <label data-profile-field="args"><span>Arguments <small>Replace all or inherit</small></span>
                <ComposerTextarea aria-label="Profile arguments" value={args ?? ''} placeholder={args === undefined ? 'Use base arguments' : 'No arguments'}
                  rows={2} onValueChange={args => replace({ ...profile, args })} />
              </label>
              <label><Switch aria-label="Replace base arguments" checked={args !== undefined}
                onChange={event => replace({ ...profile, args: event.target.checked ? '' : undefined })} />Replace base arguments</label>
            </div>
            <label data-profile-field="env"><span>Environment <small>JSON overrides</small></span>
              <ComposerTextarea aria-label="Profile environment" value={env} rows={2} placeholder={'{"PROFILE": "work"}'}
                onValueChange={env => replace({ ...profile, env })} />
            </label>
            <p>Use a private wrapper or a profile name for credentials. Avoid pasting keys here.</p>
          </div> : null}
        </li>
      })}</ol>
      {target && <div className="launch-profiles__snapshot">
        <p>{target.host.label} · {reading ? 'Checking…' : snapshot ? 'Last check' : 'Allocation unknown'}</p>
        {snapshot && <SelectionHistory snapshot={snapshot} />}
        <button type="button" className="icon-button" aria-label="Refresh profile activity" disabled={reading} onClick={() => void refresh()}>
          <Refresh size={13} /></button>
      </div>}
      {snapshot && <ProfileLegend snapshot={snapshot} />}
      {!enabled ? <p role="status" className="launch-profiles__warning">All profiles are paused. Enable one to start new sessions.</p> : null}
      <FallbackNote enabled={value.fallback} />
    </> : null}
  </section>
}
