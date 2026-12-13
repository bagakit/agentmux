import { demandAgentReferenceLabel, type DemandAgentReference } from '@agentmux/demand/relations'
import { mintObjectId } from '@agentmux/core/object-id'
import { ComposerTextarea, Switch, TextInput } from '@agentmux/client-ui/input'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ContinuousProgressLoop } from '@agentmux/core'
import { goalLoopSummary, heldGoalInput, type GoalLoopSummary } from '@agentmux/core/continuous-progress-scheduler'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { DEFAULT_GOAL_LOOP, isGoalLoopDefaults, type GoalLoopDefaults } from '@agentmux/host/goals-preferences'
import { goalConclusion } from '@agentmux/demand/goals'
import { goalSupervisorHostWitnesses } from '@agentmux/demand/relations'
import { Button } from '@agentmux/client-ui/components/Button'
import type { DemandRecord } from '../lib/global-demand-board'
import { agentSessionPresentationIndex, createFirstPromptSelector } from '../lib/session-presentation'
import { agentDisplayName } from '../lib/workbench-tabs'
import { goalAgentPresentation } from '../lib/goal-agent-selection'
import { AgentAvatar } from './AgentAvatar'
import { GoalLoopIcon } from './GoalLoopPresentation'
import { useAppStore } from '../store'

function loopVersion(summary: GoalLoopSummary | undefined): string | undefined {
  return summary ? JSON.stringify([summary.loopId, summary.revision, summary.state]) : undefined
}

/** A thin original Goal caller, shared by Goal details and the Mote current-work surface. */
export function GoalContinuationControl({ demand, onRefresh, onChooseSupervisor, active = true }: {
  demand: DemandRecord; onRefresh?: () => void; onChooseSupervisor?: () => void; active?: boolean
}) {
  const execute = useAppStore(state => state.executeControl)
  const defaults = useAppStore(state => state.config?.goals?.loop) ?? DEFAULT_GOAL_LOOP
  const [loops, setLoops] = useState<ContinuousProgressLoop[]>([])
  const [draft, setDraft] = useState<{ value: GoalLoopDefaults; revision?: number | undefined }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [inspectionIssue, setInspectionIssue] = useState<string>()
  const [observedGoal, setObservedGoal] = useState<string>()
  const occurrence = useMemo(() => ({ goalId: demand.id }), [demand.id])
  const scope = useRef(occurrence); scope.current = occurrence
  const version = loopVersion(demand.goalLoop), goalUrl = demand.address?.goalUrl
  const source = useMemo(() => ({ occurrence, version, goalUrl, addressIssue: demand.addressIssue, execute }),
    [occurrence, version, goalUrl, demand.addressIssue, execute])
  const latestSource = useRef(source); latestSource.current = source
  const inspection = useRef<{ source: typeof source; pending: boolean; confirmed: boolean } | undefined>(undefined)
  const flight = useRef<object | undefined>(undefined)
  const mutation = useRef<{ goalId: string; loopId: string; action: 'pause' | 'resume' | 'stop' | 'check' | 'update'; expectedRevision: number; operationId: string; definition?: GoalLoopDefaults } | undefined>(undefined)
  const attempt = useRef<{ goalId: string; sessionId: string; continuation: NonNullable<import('@agentmux/core/control').AgentMuxControlDemandStartRequest['continuation']>; operationId: string } | undefined>(undefined)
  async function inspect(goalId = demand.id, owner = scope.current) {
    const reading = { source: latestSource.current, pending: true, confirmed: false }
    inspection.current = reading
    const current = () => scope.current === owner && latestSource.current === reading.source && inspection.current === reading
    try {
      const result = await execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(), operation: 'demand.show', demandId: goalId })
      if (!current() || result.operation !== 'demand.show') return
      const { version, goalUrl, addressIssue } = reading.source, observed = result.demand
      if (observed && (observed.id !== goalId || goalUrl && observed.address?.goalUrl !== goalUrl) ||
          result.goalContinuations.some(loop => loop.taskSource?.kind !== 'goal' || loop.taskSource.goalId !== goalId)) {
        throw new Error('Could not match the progress record to this goal. Refresh status to check again.')
      }
      reading.confirmed = Boolean(version && !addressIssue && observed?.id === goalId && !observed.addressIssue &&
        (!goalUrl || observed.address?.goalUrl === goalUrl) && loopVersion(observed.goalLoop) === version &&
        result.goalContinuations.some(loop => loopVersion(goalLoopSummary(loop)) === version))
      setLoops(result.goalContinuations); setObservedGoal(goalId); setInspectionIssue(undefined)
    } catch (failure) {
      if (current()) setInspectionIssue(failure instanceof Error ? failure.message : String(failure))
      throw failure
    } finally { reading.pending = false }
  }
  useEffect(() => {
    setLoops([]); setObservedGoal(undefined); setError(undefined); setInspectionIssue(undefined); setBusy(false); setDraft(undefined)
    attempt.current = undefined; mutation.current = undefined; flight.current = undefined
  }, [demand.id])
  useEffect(() => {
    if (!active) return
    const reading = inspection.current
    if (reading?.source === source && (reading.pending || reading.confirmed)) return
    void inspect(demand.id, occurrence).catch(() => {})
  }, [active, source])
  async function run(action?: () => Promise<unknown>) {
    if (flight.current) return
    const goalId = demand.id, owner = occurrence, token = {}
    flight.current = token
    setBusy(true)
    try {
      if (action) await action()
      if (scope.current === owner) {
        setError(undefined)
        await inspect(goalId, owner)
        if (scope.current === owner) onRefresh?.()
      }
    }
    catch (failure) {
      if (scope.current === owner && action) {
        setError(failure instanceof Error ? failure.message : String(failure))
        await inspect(goalId, owner).catch(() => {})
      }
    } finally { if (flight.current === token) { flight.current = undefined; if (scope.current === owner) setBusy(false) } }
  }
  function start(retry = false) {
    if (flight.current || mutation.current) return
    const alignment = demand.alignment
    if (!retry) {
      if (supervisorId && typeof supervisorId !== 'string') { setError('Ongoing progress is not available for this Source-qualified Supervisor. Its relation and existing Agent remain retained; finite Start has its own explicit action.'); return }
      if (attempt.current || alignment?.confirmedAt == null || !supervisorId || !assigneeSessionIds.includes(supervisorId)) return
      attempt.current = { goalId: demand.id, sessionId: supervisorId, continuation: { alignmentRevision: alignment.revision, ...draft?.value }, operationId: mintObjectId() }
    }
    const saved = attempt.current
    if (!saved || saved.goalId !== demand.id) return
    const owner = occurrence
    void run(async () => {
      const result = await execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: saved.operationId, operation: 'demand.start', demandId: saved.goalId, sessionId: saved.sessionId, continuation: saved.continuation })
      if (scope.current === owner && result.operation === 'demand.start' && result.continuation && attempt.current === saved) { attempt.current = undefined; setDraft(undefined) }
    })
  }
  function checkSavedStart(loop: ContinuousProgressLoop) {
    if (flight.current || mutation.current || loop.taskSource?.kind !== 'goal' || loop.taskSource.goalId !== demand.id ||
        !loop.creationOperationId || loop.initialDelivery?.operationId !== loop.creationOperationId || loop.initialDelivery.state === 'confirmed') return
    void run(() => execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(),
      operation: 'demand.show', demandId: demand.id, dispatchOperationId: loop.creationOperationId! }))
  }
  function mutate(loop: ContinuousProgressLoop, action: 'pause' | 'resume' | 'stop' | 'check' | 'update', retry = false) {
    if (flight.current) return
    if (!retry) {
      if (mutation.current || !Number.isSafeInteger(loop.revision) || !loop.revision || loop.revision < 1) return
      if (action === 'update' && (draft?.revision !== loop.revision || !isGoalLoopDefaults(draft?.value))) return
      mutation.current = { goalId: demand.id, loopId: loop.loopId, action, expectedRevision: loop.revision, operationId: mintObjectId(),
        ...(action === 'update' && draft ? { definition: draft.value } : {}) }
    }
    const saved = mutation.current
    if (!saved || saved.goalId !== demand.id || saved.loopId !== loop.loopId || saved.action !== action) return
    const owner = occurrence
    void run(async () => {
      const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: saved.operationId, operation: 'demand.continuation-action', demandId: saved.goalId, loopId: saved.loopId, expectedRevision: saved.expectedRevision } as const
      if (saved.action === 'update' && saved.definition) await execute({ ...base, action: 'update', definition: saved.definition })
      else if (saved.action !== 'update') await execute({ ...base, action: saved.action })
      if (scope.current === owner && mutation.current === saved) { mutation.current = undefined; if (saved.action === 'update') setDraft(undefined) }
    })
  }
  const currentLoops = observedGoal === demand.id ? loops : []
  const running = currentLoops.filter(value => value.status !== 'stopped')
  const loop = running[0]
  const supervisorId = demand.supervisorSessionId ?? null
  const supervisorHosts = goalSupervisorHostWitnesses(demand)
  const supervisorHost = supervisorHosts.length === 1 ? supervisorHosts[0] : undefined
  const assigneeSessionIds = demand.assigneeSessionIds ?? []
  const ended = goalConclusion(demand).closed
  const eligible = !ended && demand.alignment?.confirmedAt != null && typeof supervisorId === 'string' && assigneeSessionIds.includes(supervisorId)
  const sourcePaused = loop?.status === 'paused' && loop.pause?.reason === 'source-changed'
  const enabled = Boolean(loop && loop.pause?.reason !== 'manual')
  const basis: GoalLoopDefaults = loop ? { intervalMs: loop.intervalMs, instruction: loop.goalInstruction ?? '' } : defaults
  const value = draft?.value ?? basis
  const staleDraft = Boolean(draft && loop && draft.revision !== loop.revision)
  const editable = observedGoal === demand.id && (loop !== undefined || eligible)
  function edit(patch: Partial<GoalLoopDefaults>) {
    setDraft(previous => ({ value: { ...previous?.value ?? basis, ...patch }, revision: previous ? previous.revision : loop?.revision }))
  }
  const openSupervisor = () => {
    if (onChooseSupervisor) onChooseSupervisor()
    else void run(() => execute({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(), operation: 'focus', target: { kind: 'goal', goalId: demand.id }, inputPolicy: 'preserve' }))
  }
  const stopped = currentLoops.filter(item => item.status === 'stopped')
  function progressRecord(loop: ContinuousProgressLoop) {
    const held = heldGoalInput(loop) !== undefined && !inspectionIssue && !demand.addressIssue &&
      (!version || version === loopVersion(goalLoopSummary(loop)))
    const sourceChanged = loop.status === 'paused' && loop.pause?.reason === 'source-changed'
    const changed = sourceChanged && typeof supervisorId === 'string' && loop.agentSessionId !== supervisorId
    const stateKind = loop.status === 'active' ? 'active' : loop.status === 'stopped' ? 'stopped' : loop.pause?.reason === 'manual' ? 'paused' : 'waiting'
    const stateLabel = sourceChanged ? 'Paused' : stateKind === 'active' ? 'Active' : stateKind === 'stopped' ? 'Stopped' : stateKind === 'paused' ? 'Paused' : 'Waiting'
    return <div className="goals-continuation__saved" key={loop.loopId}>
      <div className="goals-continuation__status-row">
        <span className="goals-continuation__status" data-goal-loop-pill={stateKind}><strong>{stateLabel}</strong></span>
        {loop.status === 'active' ? <small>Next check {new Date(loop.nextCheckAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small> : null}
      </div>
      <div className="goals-continuation__original-agent"><GoalContinuationAgent agentSessionId={loop.agentSessionId} hostId={loop.hostId} active={active} size={18} /></div>
      {changed ? <p>This loop keeps its original Agent. The Supervisor changed, so automatic requests are paused. You can review results without ending this loop.</p>
        : loop.status !== 'stopped' && loop.agentSessionId !== supervisorId ? <p className="goals-service">This loop keeps its original Agent. Stop it explicitly before starting with the new Supervisor.</p> : null}
      {held ? <p>Delivery is uncertain. Check whether the original Agent received the last request. This will not send it again.</p>
        : changed && loop.lastDecision && loop.initialDelivery?.state === 'confirmed' ? <details><summary>Why the loop paused</summary><p>{loop.lastDecision}</p></details>
        : loop.lastDecision || loop.initialDelivery?.state !== 'confirmed' ? <p>{loop.lastDecision ?? 'Original start receipt unconfirmed.'}</p> : null}
      {loop.status !== 'stopped' && loop.initialDelivery && loop.initialDelivery.state !== 'confirmed' ? <Button type="button" disabled={busy || Boolean(mutation.current)} onClick={() => checkSavedStart(loop)}>Check original start</Button> : null}
      <div className="goals-continuation__actions">
        {held ? <Button type="button" variant="primary" disabled={busy || Boolean(mutation.current)} onClick={() => mutate(loop, 'check')}>Check delivery</Button> : null}
        {loop.status === 'active' ? <Button type="button" disabled={busy || Boolean(mutation.current)} onClick={() => mutate(loop, 'check')}>Check now</Button> : null}
        {loop.status !== 'stopped' ? <Button type="button" disabled={busy || Boolean(mutation.current)} onClick={() => mutate(loop, 'stop')}>End Loop</Button> : null}
      </div>
    </div>
  }
  const loopSwitch = <Switch aria-label="Loop" checked={enabled} disabled={busy || observedGoal !== demand.id || Boolean(mutation.current || attempt.current)
          || (loop ? !enabled && (loop.agentSessionId !== supervisorId || loop.initialDelivery?.state !== 'confirmed') : !eligible || !isGoalLoopDefaults(value))}
          onChange={() => { if (loop) mutate(loop, enabled ? 'pause' : 'resume'); else start() }} />
  return <section className="goals-continuation" tabIndex={-1} aria-label="Goal continuous progress">
    <div className="goals-continuation__heading">
      <label className="goal-loop-mark"><GoalLoopIcon size={16} aria-hidden="true" />Loop
        {!sourcePaused && loopSwitch}
      </label>
      <Button type="button" disabled={busy} onClick={() => void run()}>Refresh status</Button>
    </div>
    {error || inspectionIssue ? <p className="goals-service" role="status">{error ?? inspectionIssue}</p> : null}
    {observedGoal !== demand.id && !error && !inspectionIssue ? <p className="goals-service">Checking the original continuation…</p> : null}
    {running.map(progressRecord)}
    {stopped.length ? <details className="goals-continuation__history">
      <summary>Previous loops ({stopped.length})</summary>
      {stopped.map(progressRecord)}
    </details> : null}
    {!loop && observedGoal === demand.id && !eligible && !ended ? <div className="goals-supervisor-identity">
      {typeof supervisorId !== 'string' ? <Button type="button" onClick={openSupervisor}>{supervisorId ? 'Read Supervisor' : 'Choose Supervisor'}</Button>
        : <p>Confirm the current Goal scope to enable Loop.</p>}
    </div> : null}
    {editable ? <details className="goals-continuation__configure"><summary>{loop ? `Every ${loop.intervalMs / 60_000} min · Loop settings` : 'Loop settings'}</summary>
      {sourcePaused ? <label className="goal-loop-mark">{loopSwitch}Allow automatic checks when the original source is available</label> : null}
      <form className="goal-loop-fields" onSubmit={event => { event.preventDefault(); if (loop) mutate(loop, 'update'); else start() }}>
        <label>Minutes between checks<TextInput aria-label="Goal continuation minutes" type="number" min="1" value={Number.isNaN(value.intervalMs) ? '' : value.intervalMs / 60_000}
          disabled={busy || Boolean(attempt.current)} onChange={event => edit({ intervalMs: event.currentTarget.valueAsNumber * 60_000 })} /></label>
        <label>Additional instruction<ComposerTextarea syntax="markdown" value={value.instruction} onValueChange={instruction => edit({ instruction })} /></label>
        {staleDraft ? <p role="status">The original Loop changed. <button type="button" onClick={() => setDraft(undefined)}>Use saved settings</button></p> : null}
        <Button type="submit" disabled={busy || Boolean(mutation.current || attempt.current) || staleDraft || !isGoalLoopDefaults(value) || Boolean(loop && !draft)}>{loop ? 'Save future checks' : 'Enable Loop'}</Button>
      </form></details> : null}
    {error && mutation.current?.goalId === demand.id ? <Button type="button" disabled={busy} onClick={() => { const saved = mutation.current, loop = currentLoops.find(item => item.loopId === saved?.loopId); if (saved && loop) mutate(loop, saved.action, true) }}>Inspect and retry original {mutation.current.action}</Button> : null}
    {error && attempt.current?.goalId === demand.id && !currentLoops.some(loop => loop.creationOperationId === attempt.current?.operationId && loop.status !== 'stopped') ? <Button type="button" disabled={busy} onClick={() => start(true)}>Inspect and retry original start</Button> : null}
  </section>
}

/** Resolve presentation metadata only; the saved canonical target and Host never change. */
function continuationAgentPresentation(state: ReturnType<typeof useAppStore.getState>, agentSessionId: string, firstPrompt: (state: ReturnType<typeof useAppStore.getState>, sessionId: string) => string | null, hostId?: string) {
  const candidates = agentSessionPresentationIndex(state.sessions).get(agentSessionId) ?? []
  const matches = candidates.filter(session => session.control.agentSessionId === agentSessionId && session.control.hostId === session.hostId && (hostId === undefined || session.control.hostId === hostId))
  const session = goalAgentPresentation(matches, agentSessionId)
  const hosts = [...new Set(matches.map(source => source.hostId))].sort().join(', ')
  return {
    name: session ? agentDisplayName({ userName: state.agentNames[session.id], firstPrompt: firstPrompt(state, session.id), fallbackLabel: session.label, providerLabel: session.providerId }) : `Session ${agentSessionId}${matches.length > 1 ? ` · Hosts ${hosts}` : hostId ? ` · Host ${hostId}` : ''}`,
    identity: `${agentSessionId}\nHost ${(hostId ?? hosts) || 'unconfirmed'}${!session && matches.length > 1 ? '\nPresentation is ambiguous' : ''}`,
    executorId: session?.executorId,
    providerId: session?.providerId,
    appearance: session ? state.config?.executors[session.executorId]?.avatar ?? state.config?.appearance.agentAvatars?.[session.executorId] : undefined
  }
}
export function GoalContinuationAgent({ agentSessionId, hostId, active, size }: { agentSessionId: DemandAgentReference; hostId?: string; active: boolean; size: number }) {
  return typeof agentSessionId === 'string' ? <LegacyGoalContinuationAgent agentSessionId={agentSessionId} {...(hostId === undefined ? {} : { hostId })} active={active} size={size} />
    : <strong title={demandAgentReferenceLabel(agentSessionId)}>{demandAgentReferenceLabel(agentSessionId)}</strong>
}
function LegacyGoalContinuationAgent({ agentSessionId, hostId, active, size }: { agentSessionId: string; hostId?: string; active: boolean; size: number }) {
  const firstPrompt = useMemo(() => {
    let id = agentSessionId, read = createFirstPromptSelector(agentSessionId)
    return (state: ReturnType<typeof useAppStore.getState>, sessionId: string) => {
      if (id !== sessionId) { id = sessionId; read = createFirstPromptSelector(sessionId) }
      return read(state)
    }
  }, [agentSessionId, hostId])
  const observed = useAppStore(useShallow(state => active ? continuationAgentPresentation(state, agentSessionId, firstPrompt, hostId) : null))
  const key = JSON.stringify([agentSessionId, hostId]), retained = useRef<{ key: string; value: ReturnType<typeof continuationAgentPresentation> } | null>(null)
  if (observed !== null) retained.current = { key, value: observed }
  if (retained.current?.key !== key) retained.current = { key, value: continuationAgentPresentation(useAppStore.getState(), agentSessionId, firstPrompt, hostId) }
  const face = retained.current.value
  return <><span inert aria-hidden="true"><AgentAvatar label={face.name} providerId={face.providerId} executorId={face.executorId} appearance={face.appearance} size={size} visible={false} /></span><strong title={face.identity}>{face.name}</strong></>
}
