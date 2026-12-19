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
import { ConfirmationDialog } from '../ConfirmationDialog'
import * as Menu from '../DropdownMenu'
import type { ProfileDraft, ProfileFieldError, RemovedProfile, RotationDraft } from './executor-profile-draft'
import './executor-launch-profiles.css'

const Refresh = semanticIconComponent('action.refresh')
const Add = semanticIconComponent('action.create-profile')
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
  const fields = [profile.command.trim() && 'executable', profile.args !== undefined && 'arguments',
    profile.env.trim() && 'environment'].filter(Boolean)
  return fields.length ? `Overrides ${fields.join(' · ')}` : 'Uses base settings'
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

function ProfileNotes({ fallback, snapshot }: { fallback: boolean; snapshot?: Summary | undefined }) {
  return <div className="launch-profiles__notes">
    <p className="launch-profiles__caption"><SemanticIcon name="status.executor-profile-bound" size={14} />Existing sessions keep their profile.</p>
    <details>
      <summary>How selection works</summary>
      <p>New sessions use enabled profiles only. Paused profiles keep their settings.</p>
      {fallback && <p>Fallback tries another profile only if the executable is missing or isn’t a file before launch. Invalid keys, rate limits and process exits never trigger a resend.</p>}
      {snapshot?.profiles.some(item => item.active !== undefined) && <p>Active counts include starting sessions and all retained bindings.</p>}
      {snapshot?.nextId && <p>Next is an estimate.</p>}
      {snapshot?.last && <p>Last selection shows the profiles tried, even if the session didn’t start.</p>}
    </details>
  </div>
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
    <p>Read-only view. Private settings stay on the Host.</p>
    <ol>{rotation.profiles.map((profile, index) => <li key={profile.id}>
      <div className="launch-profiles__row" data-paused={profile.disabled}>
        {order(index)}<strong>{profile.label}</strong><ProfileLoad snapshot={rotation} index={index} /><span>{profile.disabled ? 'Paused' : 'Enabled'}</span>
      </div>
    </li>)}</ol>
    <SelectionHistory snapshot={rotation} />
    <ProfileNotes fallback={rotation.fallback} snapshot={rotation} />
  </section>
}

function profileName(profile: ProfileDraft, index: number) {
  return profile.label.trim() || `Profile ${index + 1}`
}

function ProfileActions({ index, rotation, name, owner, registering, edit, move, remove }: {
  index: number
  rotation: RotationDraft
  name: string
  owner: string
  registering: boolean
  edit(): void
  move(offset: -1 | 1): void
  remove(): void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [requested, setRequested] = useState<RotationDraft>()
  const handoff = useRef(false)
  const count = rotation.profiles.length
  const label = `Profile actions for ${name} · ${index + 1}`
  const confirming = requested !== undefined && requested === rotation
  const effect = confirming && count === 1 ? 'New sessions will use the base settings only.'
    : confirming && rotation.profiles.every((item, i) => i === index || item.disabled)
      ? 'All remaining profiles are paused. Enable one before starting new sessions.'
      : 'New sessions will skip this profile.'
  return <>
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button type="button" ref={trigger} aria-label={label} title="Edit, reorder or remove profile"
          className="icon-button launch-profiles__actions"><SemanticIcon name="action.more" size={16} /></button>
      </Menu.Trigger>
      <Menu.Portal><div className="window-overlay-host__entry" data-overlay-layer="popover">
        <Menu.Content className="tab-context-menu" aria-label={label} align="end" sideOffset={4} collisionPadding={8}
          onCloseAutoFocus={event => {
            // Radix restores focus after unmount. A fast second action may
            // already own focus in another row or in its open menu.
            const active = trigger.current?.ownerDocument.activeElement
            if (handoff.current || (active?.isConnected && active !== active.ownerDocument.body &&
              !(event.target as Node).contains(active))) event.preventDefault()
            handoff.current = false
          }}>
          <Menu.Item className="tab-context-menu__item" onSelect={() => { handoff.current = true; edit() }}><SemanticIcon name="action.edit" size={14} />Edit profile</Menu.Item>
          <Menu.Item className="tab-context-menu__item" disabled={index === 0} onSelect={() => move(-1)}>
            <SemanticIcon name="action.move-up" size={14} />Move up
          </Menu.Item>
          <Menu.Item className="tab-context-menu__item" disabled={index === count - 1} onSelect={() => move(1)}>
            <SemanticIcon name="action.move-down" size={14} />Move down
          </Menu.Item>
          <Menu.Separator className="tab-context-menu__separator" />
          <Menu.Item className="tab-context-menu__item launch-profiles__remove" onSelect={() => { handoff.current = true; setRequested(rotation) }}>
            <SemanticIcon name="action.remove" size={14} />Remove profile…
          </Menu.Item>
        </Menu.Content>
      </div></Menu.Portal>
    </Menu.Root>
    {confirming && <ConfirmationDialog open title={count === 1 ? 'Remove the last profile?' : 'Remove this profile?'}
      subject={`${owner} / ${String(index + 1).padStart(2, '0')} · ${name}`}
      description={`The executor stays. ${effect} ${registering ? 'Changes apply on registration.' : 'Changes apply on save.'} Existing sessions keep their profile.`}
      confirmLabel="Remove profile" returnFocusRef={trigger} onCancel={() => setRequested(undefined)}
      onConfirm={remove} />}
  </>
}

/** The parent holds all authored text. Only the expanded profile mounts its overrides. */
export function ExecutorLaunchProfiles({ active, value, onChange, problem, target, owner, registering = false, removed = [] }: {
  active: boolean
  owner: string
  registering?: boolean
  removed?: RemovedProfile[] | undefined
  value: RotationDraft | undefined
  onChange(value: RotationDraft | undefined, removals?: RemovedProfile[]): void
  problem?: ProfileFieldError | undefined
  target?: SnapshotTarget | undefined
}) {
  const { snapshot, reading, refresh } = useProfileSnapshot(target, value)
  const [expanded, setExpanded] = useState<string>()
  const [focus, setFocus] = useState<'label' | 'args' | 'env' | 'undo' | 'row'>()
  const editor = useRef<HTMLDivElement>(null)
  const undo = useRef<HTMLButtonElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const profiles = value?.profiles ?? []
  const latest = removed.at(-1)
  const enabled = profiles.filter(item => !item.disabled).length
  useLayoutEffect(() => {
    if (problem) { setExpanded(problem.id); setFocus(problem.field) }
  }, [problem])
  useLayoutEffect(() => {
    if (!focus) return
    const field = focus === 'undo' ? undo.current : focus === 'row' ? selected.current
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
  }

  function remove(profile: ProfileDraft) {
    if (!value) return
    const index = profiles.findIndex(item => item.id === profile.id)
    if (index < 0) return
    const next = profiles.filter(item => item.id !== profile.id)
    onChange(next.length ? { ...value, profiles: next } : undefined,
      [...removed, { profile, index, strategy: value.strategy, fallback: value.fallback }])
    if (expanded === profile.id) setExpanded(undefined)
    setFocus('undo')
  }

  function restore() {
    if (!latest || profiles.some(item => item.id === latest.profile.id)) return
    const { profile, index, strategy, fallback } = latest
    const next = profiles.slice()
    next.splice(index, 0, profile)
    onChange({ ...(value ?? { strategy, fallback }), profiles: next }, removed.slice(0, -1))
    setExpanded(profile.id)
    setFocus('row')
  }

  return <section className="launch-profiles" aria-label="Launch profiles">
    <div className="launch-profiles__header">
      <ProfilesHeading />
      <span>{value ? `${enabled} of ${profiles.length} enabled` : 'Base only'}</span>
      <Button type="button" onClick={addProfile}><Add size={13} />Add profile</Button>
    </div>
    {latest && <div className="launch-profiles__removed" role="status">
      <span>Removed “{profileName(latest.profile, latest.index)}”{removed.length > 1 && ` · ${removed.length} removed`}</span>
      <Button type="button" ref={undo} onClick={restore}><SemanticIcon name="action.undo" size={14} />Undo</Button>
    </div>}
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
        const name = profileName(profile, index)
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
            {active && <ProfileActions index={index} rotation={value} name={name} owner={owner} registering={registering}
              edit={() => { setExpanded(id); setFocus('label') }}
              move={offset => move(index, offset)} remove={() => remove(profile)} />}
          </div>
          {open ? <div className="launch-profiles__editor" ref={editor}>
            <label data-profile-field="label"><span>Profile name</span>
              <TextInput aria-label="Profile name" value={label} onChange={event => replace({ ...profile, label: event.target.value })} />
            </label>
            <label><span>Executable</span>
              <TextInput aria-label="Profile executable" value={command} placeholder="Use base executable"
                onChange={event => replace({ ...profile, command: event.target.value })} />
            </label>
            <div className="launch-profiles__args">
              <label data-profile-field="args"><span>Arguments <small>{args === undefined ? 'Inherits base' : args.trim() ? 'Replaces all' : 'No arguments'}</small></span>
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
            <p>Profile names are public. Use a private wrapper for credentials and avoid pasting keys here.</p>
          </div> : null}
        </li>
      })}</ol>
      {target && <div className="launch-profiles__snapshot">
        <p>{target.host.label} · {reading ? 'Checking…' : snapshot ? 'Last check' : 'Allocation unknown'}</p>
        {snapshot && <SelectionHistory snapshot={snapshot} />}
        <button type="button" className="icon-button" aria-label="Refresh profile activity" disabled={reading} onClick={() => void refresh()}>
          <Refresh size={13} /></button>
      </div>}
      {!enabled ? <p role="status" className="launch-profiles__warning">All profiles are paused. Enable one to start new sessions.</p> : null}
      <ProfileNotes fallback={value.fallback} snapshot={snapshot} />
    </> : <p>New sessions use the settings below. Add a profile to keep them as Base and customize a second option.</p>}
  </section>
}
