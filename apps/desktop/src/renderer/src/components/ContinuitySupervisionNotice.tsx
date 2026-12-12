import { createContext, useContext, useState, type ComponentProps, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { SessionSnapshot } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { useWorkfaceField } from '../lib/use-observed-app-store'
import { continuityControlKey, continuityControlRequests } from '../lib/continuity-control-intent'
import { continuitySupervisionPresentation } from '../lib/continuity-supervision'
import { useServiceNotices, type ServiceNoticeItem } from '../lib/use-service-notices'
import { ServiceNoticeDisclosure, type ServiceNoticeSection } from './ServiceNoticeDisclosure'
import { ServiceWindowNotice } from './ServiceWindowNotice'

type Agent = Extract<SessionSnapshot, { kind: 'agent' }>
type Section = { scope: string; item: ServiceNoticeItem; title: string; actions?: ReactNode; details: ReactNode }
const SessionNotices = createContext<readonly Section[]>([])
type DisclosureProps = ComponentProps<typeof ServiceNoticeDisclosure>

/** Only the active terminal or conversation owns the trigger. Retained readers stay independent. */
export function SessionStatusDisclosure({ active, ...props }: DisclosureProps & { active: boolean }) {
  const sections = useContext(SessionNotices)
  if (!active || !sections.length) return <ServiceNoticeDisclosure {...props} />
  return <WithReceipts sections={sections} bound={[]} disclosure={props} />
}

/** Subscribe only for present sources. Never acknowledge a terminal notice against a recovery scope. */
function WithReceipts({ sections, bound, disclosure }: {
  sections: readonly Section[]; bound: ServiceNoticeSection[]; disclosure: DisclosureProps
}) {
  const section = sections[bound.length]!
  const inbox = useServiceNotices(section.scope, [section.item])
  const next = [...bound, { ...section, inbox }]
  if (next.length < sections.length) return <WithReceipts sections={sections} bound={next} disclosure={disclosure} />
  const recovery = sections.find(source => source.item.id === 'continuity-supervision')
  return <ServiceNoticeDisclosure {...disclosure} sections={next} detailsTitle="Session notices"
    compact={!recovery || sections.length + disclosure.notices.length > 1}
    attributes={{ 'data-continuity-supervision': recovery?.item.occurrence }}
    className={recovery ? `continuity-supervision ${disclosure.className ?? ''}` : disclosure.className ?? ''} />
}

/** Recovery controls stay mounted when the reader changes. Only their presentation travels. */
export function ContinuitySupervisionNotice({ session, readOnly = false, frontend, children }: {
  session: Agent | null
  readOnly?: boolean
  frontend?: Section | undefined
  children?: ReactNode
}) {
  const recovery = useRecoverySection(session, readOnly)
  const sections = [recovery, frontend].filter(section => section !== undefined)
  return <SessionNotices.Provider value={sections}>
    {children ?? <SessionStatusDisclosure active compact scope="recovery" notices={[]} className="session-status-float">{null}</SessionStatusDisclosure>}
  </SessionNotices.Provider>
}

function useRecoverySection(session: Agent | null, readOnly: boolean): Section | undefined {
  const key = session ? continuityControlKey(session.hostId, session.id) : ''
  const original = useWorkfaceField('continuityControlIntents', intents => intents[key], Boolean(session))
  const source = JSON.stringify([key, session?.control.run.runId])
  const initial = () => ({ source, budget: '3', busy: {} as Record<string, boolean>, feedback: '' })
  const [state, setState] = useState(initial)
  if (state.source !== source) setState(initial())
  if (!session || state.source !== source) return
  const { budget, busy, feedback } = state
  const projection = continuitySupervisionPresentation(session)
  if (!projection && !original && !feedback) return
  const pending = continuityControlRequests(original, session.hostId, session.id)
  const sessionId = session.id, hostId = session.hostId
  const update = (patch: Partial<typeof state>) => setState(current => current.source === source ? { ...current, ...patch } : current)
  const setBusy = (action: string, value: boolean) => setState(current => current.source === source
    ? { ...current, busy: { ...current.busy, [action]: value } } : current)
  const root = projection?.root, supervision = projection?.supervision
  const unresolved = pending.some(item => !item.intent?.rejection)
  const title = unresolved ? 'Original recovery control is unconfirmed' : projection?.title ?? 'Recovery control result'
  const issue = pending.map(item => item.issue ?? item.intent?.issue).filter(Boolean).join(' ')
  const notice = { kind: 'indeterminate' as const, notice: {
    step: title,
    mode: [projection?.processDetail, projection?.detail, issue, feedback].filter(Boolean).join(' '),
    restore: unresolved ? 'Check the same original control. Its identifier and body are retained; no new action or input is inferred.'
      : 'Re-read the original Session to refresh its facts. Continuation adds recovery attempts; cancellation only removes future automatic attempts and never stops an admitted Run.'
  } }
  async function perform(action: 'continue' | 'cancel' | 'reconcile' | 'read', operationId?: string) {
    const busyKey = operationId ?? action
    setBusy(busyKey, true); update({ feedback: '' })
    try {
      const state = useAppStore.getState()
      if (action === 'read') { await state.refreshSession(sessionId); return }
      const result = action === 'reconcile' ? await state.reconcileSessionContinuityControl(hostId, sessionId, operationId!)
        : await state.controlSessionContinuity(sessionId, root!.operationId, action, action === 'continue' ? Number(budget) : undefined)
      update({ feedback: `${action === 'reconcile' ? 'Earlier' : 'Original'} ${result.receipt.request.action} request receipt confirmed; ${result.state === 'retired' ? 'the Session is retired and no Run was reopened.' : 'current recovery status is shown above.'}` })
    } catch (error) { update({ feedback: error instanceof Error ? error.message : String(error) }) }
    finally { setBusy(busyKey, false) }
  }
  const validBudget = /^\d+$/.test(budget) && Number.isSafeInteger(Number(budget)) && Number(budget) > 0
  return {
    scope: JSON.stringify(['continuity-supervision', hostId, sessionId]), title,
    item: { id: 'continuity-supervision', occurrence: root?.operationId ?? pending[0]?.operationId ?? key,
        cause: JSON.stringify([supervision?.phase, supervision?.activeAttemptOperationId, supervision?.attemptCount, supervision?.attemptLimit, supervision?.nextAttemptAt, original, feedback]), notice },
    actions: readOnly ? undefined : <div className="continuity-supervision__actions" aria-busy={Object.values(busy).some(Boolean)}>
        {pending.map(item => <Button key={item.operationId} type="button" data-continuity-control={item.operationId}
          disabled={!item.intent} onClick={() => void perform('reconcile', item.operationId)}>Check original {item.intent?.request.action ?? ''} control</Button>)}
        {projection?.canContinue && !pending.some(item => !item.intent || !item.intent.rejection && item.intent.request.action === 'continue' && item.intent.request.intentOperationId === root?.operationId) ? <label>Additional attempts <input aria-label="Additional recovery attempts" inputMode="numeric" value={budget} aria-invalid={!validBudget} onChange={event => update({ budget: event.target.value })} />
          <Button type="button" disabled={!validBudget} onClick={() => void perform('continue')}>Continue recovery</Button></label> : null}
        {projection?.canCancel ? <Button type="button" onClick={() => void perform('cancel')}>Cancel automatic recovery</Button> : null}
        <Button type="button" onClick={() => void perform('read')}>Re-read original</Button>
      </div>,
    details: <>
      <ServiceWindowNotice notice={notice} />
      {projection ? <div className="continuity-supervision__record">
        <p>{projection.failure}</p><p>{projection.childInput}</p>
        {projection.waitingForInitialAttempt
          ? projection.attempt.nextActionAt === undefined ? null : <p>Next recovery check: {new Date(projection.attempt.nextActionAt).toLocaleString()}.</p>
          : supervision?.nextAttemptAt === undefined ? null : <p>Next automatic attempt: {new Date(supervision.nextAttemptAt).toLocaleString()}.</p>}
        {supervision?.observationError ? <p>Observation unconfirmed: {supervision.observationError.code} · {supervision.observationError.message}</p> : null}
        <details><summary>Recovery record</summary><dl><dt>Original recovery</dt><dd>{root!.operationId}</dd><dt>Current attempt</dt><dd>{projection.attempt.operationId}</dd>
          <dt>Current Run</dt><dd>{session.control.run.runId}</dd><dt>Recovery reason</dt><dd>{projection.waitingForInitialAttempt ? `${projection.attempt.reason} · ` : ''}{supervision!.reason}</dd></dl></details>
        <p>{projection.originalInput}</p><p>{projection.initialInput}</p>
        {root!.previousInput ? <details><summary>Original earlier input outcome</summary><pre>{JSON.stringify(root!.previousInput, null, 2)}</pre></details> : null}
        {root!.recoveryDelivery ? <details><summary>Initial recovery delivery</summary><pre>{JSON.stringify(root!.recoveryDelivery, null, 2)}</pre></details> : null}
        {root!.recoveryInputs ? <details><summary>Initial reminder and continuation</summary><pre>{root!.recoveryInputs.reminder}{'\n\n'}{root!.recoveryInputs.continuation}</pre></details> : null}
      </div> : null}
      {pending.map(item => item.intent ? <dl key={item.operationId} className="continuity-supervision__record"><dt>Original control</dt><dd>{item.intent.request.operationId}</dd><dt>Action</dt><dd>{item.intent.request.action}</dd>{item.intent.rejection ? <><dt>Original request refused</dt><dd>{item.intent.rejection.code} · {item.intent.rejection.message}</dd></> : null}
        <dt>Original target Run</dt><dd>{item.intent.request.expectedRun.runId}</dd></dl> : null)}
    </>
  }
}
