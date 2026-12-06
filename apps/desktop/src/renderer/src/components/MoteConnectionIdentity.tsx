import { Button } from '@agentmux/client-ui/components/Button'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import { mintObjectId } from '@agentmux/core/object-id'
import { useWorkbenchDocument } from '../lib/workbench-document'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { useContext, useEffect, useId, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { moteConnectionBaseline, parseMotePreferencesReadResult, parseMotePreferencesSaveResult, sameMotePreferencesTarget,
  type MoteConnectionPreferencesReadResult, type MoteConnectionPreferencesSaveParams,
  type MoteConnectionPreferencesSaveResult, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { ConnectionApplication, ConnectionRecord, ConnectionSetupEnrollmentSource } from '@agentmux/core/connections'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import { api } from '../lib/api'
import { clearMoteConnectionSaveIntent, retainMoteConnectionSaveIntent, useAppStore } from '../store'
import { connectionIdentityObservation, connectionNeedsInitialSetup, moteConnectionChoice, moteConnectionTarget } from '../lib/mote-connection-default'
import { SelectionField } from './SelectionField'
import { MoteBotSetup } from './MoteBotSetup'
import { SettingsNavigation } from './SettingsNavigation'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const BotIcon = semanticIconComponent('object.conversation')
const CloseIcon = semanticIconComponent('action.close')
const ForwardIcon = semanticIconComponent('navigation.forward')

type Snapshot = { hostingTarget: ConnectionHostingTarget; saved: MoteConnectionPreferencesReadResult; connections: ConnectionRecord[]; connectionIssue: string | null }
const choiceKey = (ref: { connectionId: string; application: ConnectionApplication }) => JSON.stringify([ref.connectionId, ref.application.domain, ref.application.appId, ref.application.issuer ?? null])
const sameHosting = (a: ConnectionHostingTarget | undefined, b: ConnectionHostingTarget) => a?.hostId === b.hostId && a.runtimeId === b.runtimeId
async function read(target: MotePreferencesTarget, owner?: ConnectionHostingTarget | null): Promise<Snapshot> {
  if (owner === null) throw new Error('The original bot hosting owner is unconfirmed. The Mote choice and requests are kept.')
  const hostingTarget = owner ? structuredClone(owner) : await api.connections.hostingTarget()
  const input = { kind: 'connection' as const, target }
  const [value, apps] = await Promise.allSettled([api.motePreferences.read(input, hostingTarget), api.connections.call('connection.ls', {}, hostingTarget)])
  if (value.status === 'rejected') throw value.reason
  return { hostingTarget, saved: parseMotePreferencesReadResult(value.value, input), connections: apps.status === 'fulfilled' ? apps.value.connections : [],
    connectionIssue: apps.status === 'fulfilled' ? null : presentError(apps.reason) }
}

/** A view of the original MOTE.md preference, never another identity registry. */
export function MoteConnectionIdentity({ scope, active, hostingTarget }: { scope: MoteWorkfaceScope; active: boolean; hostingTarget?: ConnectionHostingTarget | null }) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const target = moteConnectionTarget(scope, bindings), identity = JSON.stringify([target, hostingTarget])
  const [reading, setReading] = useState<{ identity: string; value: Snapshot } | null>(null), [readingIssue, setReadingIssue] = useState<{ identity: string; value: string } | null>(null)
  const [editing, setEditing] = useState<{ identity: string; hostingTarget: ConnectionHostingTarget | null | undefined } | null>(null)
  const snapshot = reading?.identity === identity ? reading.value : null, issue = readingIssue?.identity === identity ? readingIssue.value : ''
  const lifetime = useRef<object>({}), invoker = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const token = {}; lifetime.current = token
    if (!active || !target) return
    void read(target, hostingTarget).then(value => { if (lifetime.current === token) { setReading({ identity, value }); setReadingIssue(null) } })
      .catch(error => { if (lifetime.current === token) setReadingIssue({ identity, value: presentError(error) }) })
    return () => { lifetime.current = {} }
  }, [active, identity])
  const ref = snapshot?.saved.values?.connection
  const choice = ref && snapshot && !snapshot.connectionIssue ? moteConnectionChoice(ref, snapshot.connections) : null
  function accept(value: Snapshot) {
    // A later child read or writer acknowledgement supersedes the opening read.
    lifetime.current = {}; setReading({ identity, value }); setReadingIssue(null)
  }
  return <section className="mote-connection" aria-label="Mote bot" data-mote-connection={scope.topic.id}>
    <button ref={invoker} type="button" className="mote-connection__row" onClick={() => setEditing({ identity, hostingTarget: hostingTarget === undefined ? snapshot?.hostingTarget : hostingTarget })}>
      <BotIcon size={14} /><span>Default bot for new groups</span><strong>{choice?.record?.config.label ?? (ref ? 'Saved bot' : snapshot?.saved.status === 'ready' ? 'Choose a bot' : snapshot || issue ? 'Not confirmed' : 'View bots')}</strong><ForwardIcon size={12} />
    </button>
    {issue || snapshot?.saved.issue || snapshot?.connectionIssue || choice?.issue ? <p role="status" className="mote-details__hint">{issue || snapshot?.saved.issue || snapshot?.connectionIssue || choice?.issue}</p> : null}
    {active && editing?.identity === identity ? <MoteConnectionDialog key={identity} hostingTarget={editing.hostingTarget} target={target} topicId={scope.topic.id} moteName={scope.topic.title} onClose={() => setEditing(null)}
      onRead={accept} returnFocus={() => invoker.current?.isConnected ? invoker.current : null} /> : null}
  </section>
}

function MoteConnectionDialog({ hostingTarget, target, topicId, moteName, onClose, onRead, returnFocus }: {
  hostingTarget?: ConnectionHostingTarget | null | undefined; target: MotePreferencesTarget | null; topicId: string; moteName: string; onClose(): void; onRead(value: Snapshot): void; returnFocus(): HTMLElement | null
}) {
  const ownerDocument = useWorkbenchDocument(), content = useRef<HTMLDivElement>(null)
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><DocumentOverlayPortal component={Dialog.Portal}>
    <Dialog.Overlay className="dialog-scrim" />
    <Dialog.Content ref={content} className="dialog-surface mote-connection-dialog"
      onCloseAutoFocus={event => { event.preventDefault(); const active = ownerDocument.activeElement, node = returnFocus();
        if (node?.isConnected && (active === ownerDocument.body || !active?.isConnected || content.current?.contains(active))) node.focus({ preventScroll: true }) }}>
      <header className="mote-connection-dialog__header"><div><Dialog.Title>Bot for {moteName}</Dialog.Title>
        <Dialog.Description>New group chats use this bot. Existing groups keep their bot.</Dialog.Description></div>
        <Dialog.Close asChild><button type="button" className="icon-button" aria-label="Close bot choice"><CloseIcon size={16} /></button></Dialog.Close>
      </header>
      <MoteConnectionPanel hostingTarget={hostingTarget} target={target} topicId={topicId} moteName={moteName} onRead={onRead} onSaved={onClose} />
    </Dialog.Content>
  </DocumentOverlayPortal></Dialog.Root>
}

/** The same original preference and operation window in Settings and the Mote dialog. */
type MoteConnectionPanelProps = { active?: boolean; hostingTarget?: ConnectionHostingTarget | null | undefined; target: MotePreferencesTarget | null; topicId: string; moteName: string; onRead(value: Snapshot): void; onSaved?(): void; createOnOpen?: boolean; suggestedConnection?: ConnectionRecord | undefined; inSettings?: boolean; onCreateIntentConsumed?: (() => void) | undefined; onManageConnection?: ((record: ConnectionRecord, hostingTarget: ConnectionHostingTarget) => void) | undefined; onContinueSetup?: ((record: ConnectionRecord, source: ConnectionSetupEnrollmentSource, hostingTarget: ConnectionHostingTarget) => void) | undefined }
export function MoteConnectionPanel(props: MoteConnectionPanelProps) {
  return <MoteConnectionPanelBody key={JSON.stringify([props.target, props.hostingTarget])} {...props} />
}
function MoteConnectionPanelBody({ active = true, hostingTarget, target, topicId, moteName, onRead, onSaved, createOnOpen = false, suggestedConnection, inSettings = false, onCreateIntentConsumed, onManageConnection, onContinueSetup }: MoteConnectionPanelProps) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null), [selection, setSelection] = useState(''), fieldId = useId()
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [issue, setIssue] = useState('')
  const [attempt, setAttempt] = useState<{ input: MoteConnectionPreferencesSaveParams; receipt: MoteConnectionPreferencesSaveResult | null } | null>(null)
  const intents = useAppStore(state => state.moteConnectionSaveIntents)
  const originalSaves = Object.values(intents).filter(item => target && sameMotePreferencesTarget(item.input.target, target))
  const retained = originalSaves.filter(item => snapshot && sameHosting(item.hostingTarget, snapshot.hostingTarget))
  const [managedOpen, setManagedOpen] = useState(createOnOpen)
  const [reviewed, setReviewed] = useState(false), [newChoice, setNewChoice] = useState(false)
  const edited = useRef(false), alive = useRef<object | null>(null), flight = useRef(false), readEpoch = useRef(0)
  const identityOptions = useRef<HTMLDetailsElement>(null)
  const choiceArea = useRef<HTMLDivElement>(null)
  const choose = () => choiceArea.current?.querySelector<HTMLElement>('button')?.focus()
  const settings = useContext(SettingsNavigation)
  useEffect(() => { const token = {}; alive.current = token; void refresh(); return () => { if (alive.current === token) { alive.current = null; readEpoch.current++ } } }, [])
  async function refresh() {
    if (!target) { setIssue('This Mote’s original home is unconfirmed. Its files and discussions are kept; reopen it after refreshing the directory.'); return }
    const token = alive.current, epoch = ++readEpoch.current
    setLoading(true)
    try {
      const value = await read(target, hostingTarget === undefined ? snapshot?.hostingTarget : hostingTarget)
      if (!token || alive.current !== token || readEpoch.current !== epoch) return
      setSnapshot(value); onRead(value)
      if (!edited.current) {
        const suggested = suggestedConnection && value.connections.find(item => choiceKey(item.config) === choiceKey(suggestedConnection.config))
        const choice = suggested?.config ?? value.saved.values?.connection
        setSelection(choice ? choiceKey(choice) : '')
      }
      if (!flight.current) setReviewed(value.saved.status === 'ready')
      setIssue(value.saved.issue ?? (value.saved.values?.connection ? '' : value.connectionIssue) ?? '')
    } catch (error) { if (alive.current === token && readEpoch.current === epoch) setIssue(presentError(error)) }
    finally { if (alive.current === token && readEpoch.current === epoch) setLoading(false) }
  }
  async function save(value = selection) {
    if (!target || !snapshot || flight.current || pending) return
    const baseline = moteConnectionBaseline(snapshot.saved), chosen = snapshot.connections.find(item => choiceKey(item.config) === value)
    if (!baseline) { setIssue('Read this Mote’s current choice before saving. Your selection is kept.'); return }
    if (value && (!chosen?.config.enabled || connectionNeedsInitialSetup(chosen))) { setIssue('Choose an enabled bot or continue its unfinished original setup in settings.'); return }
    const input: MoteConnectionPreferencesSaveParams = { kind: 'connection', target, operationId: mintObjectId(), baseline,
      values: { connection: chosen ? { connectionId: chosen.config.connectionId, application: structuredClone(chosen.config.application) } : null } }
    const token = alive.current, epoch = ++readEpoch.current
    let dispatched = false
    edited.current = true; flight.current = true; setLoading(false); setBusy(true); setIssue(''); setReviewed(false); setNewChoice(false); setAttempt({ input, receipt: null })
    try {
      const retained = await retainMoteConnectionSaveIntent({ input, hostingTarget: snapshot.hostingTarget, phase: 'not-dispatched' })
      if (!retained.clientStateWritten) throw new Error('The original save input could not be retained. No request was sent.')
      const dispatch = await retainMoteConnectionSaveIntent({ input, hostingTarget: snapshot.hostingTarget, phase: 'may-have-dispatched' })
      if (!dispatch.clientStateWritten) {
        await retainMoteConnectionSaveIntent({ input, hostingTarget: snapshot.hostingTarget, phase: 'not-dispatched' })
        throw new Error('The original dispatch input could not be retained. No request was sent.')
      }
      dispatched = true
      const result = parseMotePreferencesSaveResult(await api.motePreferences.save(input, snapshot.hostingTarget), input)
      if (result.status !== 'unconfirmed') await clearMoteConnectionSaveIntent(input.operationId)
      if (!token || alive.current !== token) return
      setAttempt({ input, receipt: result })
      if (result.status === 'saved' || result.status === 'unchanged') {
        const current = parseMotePreferencesReadResult({ kind: 'connection', target, status: 'ready',
          source: { resource: result.source!.resource, result: { status: 'read', document: result.source!.document! } }, values: result.source!.values, issue: null }, { kind: 'connection', target })
        // A later explicit read may already have observed another file revision.
        if (readEpoch.current === epoch) { onRead({ ...snapshot, saved: current }); setSnapshot({ ...snapshot, saved: current }); setSelection(value); setAttempt(null); onSaved?.() }
        else { setIssue('This choice was saved. The current choice is shown separately.'); void refresh() }
      } else setIssue(result.message ?? 'This choice was not confirmed. Your original save request is kept.')
    } catch (error) { if (alive.current === token) {
      if (!dispatched) setAttempt(null)
      setIssue((dispatched ? 'The save result is unconfirmed. Check the current choice before deciding another save. ' : '') + presentError(error))
    } }
    finally { flight.current = false; if (alive.current === token) setBusy(false) }
  }
  const pending = !!attempt && (!attempt.receipt || attempt.receipt.status === 'unconfirmed') || !newChoice && retained.some(item => item.phase === 'may-have-dispatched')
  const current = snapshot?.saved.values?.connection
  const currentChoice = current && snapshot && !snapshot.connectionIssue ? moteConnectionChoice(current, snapshot.connections) : null
  const labelCounts = new Map<string, number>()
  for (const { config } of snapshot?.connections ?? []) labelCounts.set(config.label, (labelCounts.get(config.label) ?? 0) + 1)
  function description({ config: { label, adapterId, application } }: ConnectionRecord, status: string, selected = false) {
    const duplicate = (labelCounts.get(label) ?? 0) > 1
    if (selected && !duplicate) return status
    const platform = settings?.channelPresentation(application, adapterId)?.title ?? application.domain
    return [platform, ...(duplicate ? [application.appId, application.issuer] : []), status].filter(Boolean).join(' · ')
  }
  const selectedRecord = snapshot?.connections.find(item => choiceKey(item.config) === selection)
  const observation = selectedRecord ? connectionIdentityObservation(selectedRecord) : null
  const savedBotIssue = current ? snapshot?.connectionIssue ?? currentChoice?.issue : null
  useEffect(() => { if ((pending || issue || savedBotIssue) && identityOptions.current) identityOptions.current.open = true }, [pending, issue, savedBotIssue])
  return <div className="mote-connection-panel" data-mote-identity-panel={topicId}>
        <div className="mote-connection-dialog__body">
          {current && savedBotIssue ? <p role="status" className="mote-details__issue">{savedBotIssue}</p> : null}
          {snapshot ? <div ref={choiceArea} className="mote-bot-existing">
            <label htmlFor={fieldId}>Default for new groups</label>
            <SelectionField id={fieldId} label="Mote chat bot" value={selection} menuClassName="mote-connection-dialog__choices"
              disabled={busy} onValueChange={value => { edited.current = true; setSelection(value) }}
              options={[{ value: '', label: 'No default bot' }, ...snapshot.connections.map(item => ({
                value: choiceKey(item.config), label: item.config.label,
                disabled: !item.config.enabled || connectionNeedsInitialSetup(item),
                description: description(item, connectionIdentityObservation(item).label)
              }))]} />
            {observation && selectedRecord ? <p className="mote-details__hint" data-connection-observation>{description(selectedRecord, observation.label, true)}</p> : null}
            <div className="mote-bot-actions">
              <Button type="button" variant="primary" onClick={() => void save()} disabled={busy || pending || snapshot.saved.status !== 'ready' || !selection && !current}>
                {busy ? 'Saving choice…' : selection ? 'Use this bot' : 'Remove default bot'}
              </Button>
              {currentChoice?.record && onManageConnection ? <Button type="button" onClick={() => onManageConnection(currentChoice.record!, snapshot.hostingTarget)}>{selection === choiceKey(currentChoice.record.config) ? 'Manage bot application' :
                `Manage saved bot · ${currentChoice.record.config.label} · ${currentChoice.record.config.application.domain} · ${currentChoice.record.config.application.appId}`}</Button> : null}
              {!inSettings && settings && currentChoice?.record ? <Button type="button" onClick={() => {
                const { connectionId, adapterId, application } = currentChoice.record!.config
                const channel = settings.channelPresentation(application, adapterId)
                if (!channel) { setIssue('The original connector settings are not confirmed.'); return }
                onSaved?.(); settings.openMoteConnection({ target, topicId, moteName, hostingTarget: snapshot.hostingTarget, connection: { connectionId, adapterId, application } })
              }}>Manage bot</Button> : null}
            </div>
          </div> : null}
          {!inSettings && settings && snapshot ? <SelectionField label="Connect a bot" value="" options={[
            { value: '', label: 'Connect a bot…' }, ...settings.channelEntries.map(entry => ({ value: entry.section, label: entry.title, icon: <entry.icon size={14} /> }))
          ]} onValueChange={value => {
            const entry = settings.channelEntries.find(entry => entry.section === value)
            if (entry) { onSaved?.(); settings.openMoteConnection({ target, topicId, moteName, hostingTarget: snapshot.hostingTarget, section: entry.section, connect: true }) }
          }} /> : null}
          <details open={managedOpen} onToggle={event => setManagedOpen(event.currentTarget.open)} className="mote-identity-options">
            <summary>{currentChoice?.record?.capabilities?.managedProfile ? 'Create a bot or sync its profile' : 'Create a bot from the Mote profile'}</summary>
            <MoteBotSetup active={active && managedOpen} hostingTarget={snapshot?.hostingTarget ?? hostingTarget} target={target} topicId={topicId}
              record={currentChoice?.record?.capabilities?.managedProfile ? currentChoice.record : null} hasSavedBot={!!current}
              onChoose={choose} onCurrent={() => void refresh()} createOnOpen={createOnOpen} onCreateIntentConsumed={onCreateIntentConsumed}
              onContinue={onContinueSetup ?? (settings ? (record, source, originalHost) => {
                onSaved?.()
                const { connectionId, adapterId, application } = record.config
                settings.openMoteConnection({ target, topicId, moteName, hostingTarget: originalHost, connection: { connectionId, adapterId, application }, setup: { connectionId, source } })
              } : undefined)} />
          </details>
          {loading ? <p role="status" className="mote-details__hint">Reading saved bots…</p> : null}
          {issue ? <p role="status" className="mote-details__issue">{issue}</p> : null}
          <details ref={identityOptions} className="mote-identity-options"><summary>Choice history and checks</summary>
            {observation ? <p className="mote-details__hint">{observation.detail}</p> : null}
            {pending ? <p className="mote-details__hint">The previous save is still unconfirmed. Reading the current choice does not confirm that save.</p> : null}
            <div className="mote-connection-dialog__secondary">
              <Button type="button" onClick={() => void refresh()} disabled={loading}>Check current choice</Button>
              {pending && reviewed && !busy ? <Button type="button" onClick={() => { setAttempt(null); setNewChoice(true); edited.current = true }}>Use current revision for a new choice</Button> : null}
            </div>
            {originalSaves.map(({ input, phase, hostingTarget }) => <p key={input.operationId}><code>{input.operationId}</code><br />{input.values.connection?.application.appId ?? 'Remove default bot'} · {phase === 'not-dispatched' ? 'Not sent' : 'Result unconfirmed'} · {hostingTarget ? `Bot hosting: ${hostingTarget.hostId}` : 'Original bot hosting owner unconfirmed'}</p>)}
          </details>
        </div>
  </div>
}
