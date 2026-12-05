import { Notice } from '@agentmux/client-ui/components/Notice'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { agentDeriveDefinition, agentDeriveRoutes } from '@agentmux/core/agent-derived-actions'
import type { AgentLearningOperation, AgentLearningSource, AgentLearningTarget } from '@agentmux/core/agent-learning'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../lib/api'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { executorsForHost } from '../lib/executors'
import { retainAgentLearningReviewDraft, useAppStore } from '../store'
import { useLearningOperation } from '../lib/use-learning-operation'
import { learningReviewKey, type AgentLearningReviewDraft } from '../lib/agent-learning-review-draft'
import { homeZoneId } from '../../../shared/space-addresses'
import { desktopBindingsFromSpatial } from '../lib/desktop-spatial-state'
import { DerivedActionOrigin, DerivedActionPage, isolateDerivedBackground, originalDerivedRegionTrigger, restoreDerivedFocus } from './DerivedActionPage'
import { AgentExecutorPicker } from './AgentExecutorPicker'
import { SelectionField } from './SelectionField'

type LearningDestination = { value: string; label: string; description: string; target: AgentLearningTarget; directoryPath?: string; unconfirmed?: boolean }
const liveConfirmations = new Set<string>()
async function learningCandidateDigest(content: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('')
}

/** This workface reads the Host's operation; it never decides approval from Agent prose. */
export function SessionLearningSurface({ source, label, sourceExecutorId, sourceProviderId, active, onClose, returnTrigger, returnRegion }: {
  sourceExecutorId?: string | undefined; sourceProviderId?: ComponentProps<typeof DerivedActionOrigin>['providerId']
  source: AgentLearningSource; label: string; active: boolean; onClose(): void; returnTrigger?: HTMLElement | null
  returnRegion?: { sessionId: string; regionId: string } | undefined
}) {
  const config = useAppStore(state => state.config)
  const detections = useAppStore(state => state.executorDetections)
  const inventory = useAppStore(state => state.hostExecutorInventories[source.hostId])
  const executors = useMemo(() => executorsForHost(config, source.hostId, detections, inventory), [config, detections, inventory, source.hostId])
  const key = learningReviewKey(source)
  const review = useAppStore(state => state.agentLearningReviewDrafts[key])
  const confirmationPending = Boolean(review?.confirmation)
  const executorId = review?.executorId ?? null
  const pendingId = review?.operationId ?? null
  const targetKey = review?.target ? JSON.stringify(review.target) : ''
  const destinations = useMemo(() => {
    const kinds = new Set<AgentLearningTarget['kind']>()
    for (const route of agentDeriveRoutes(agentDeriveDefinition('pass-on-experience'), 1)) {
      if (route.trigger !== 'review-experience') continue
      if (route.target === 'experience-mote') kinds.add('mote')
      if (route.target === 'topic') kinds.add('topic')
    }
    const names = [...kinds].map(kind => kind === 'mote' ? 'Mote' : 'Topic')
    return { kinds, label: names.length ? 'Choose a ' + names.join(' or ') : 'No learning destinations' }
  }, [])
  const [operation, publishOperation] = useLearningOperation(key)
  const [operations, setOperations] = useState<AgentLearningOperation[]>([])
  const draft = review?.draft?.content ?? operation?.candidate?.content ?? ''
  const [targets, setTargets] = useState<LearningDestination[]>(() => {
    const target = review?.target
    return target ? [{ value: JSON.stringify(target), label: `Original ${target.kind === 'mote' ? 'Mote' : 'Topic'}`,
      description: `Saved selection · details unconfirmed · ${target.expectedResource.hostId} · ${target.expectedResource.workspacePath} · ${target.topicId}`, target }] : []
  })
  const destinationDescriptionId = useId()
  const targetChoices = useMemo(() => {
    const labelCounts = new Map<string, number>(), directoryCounts = new Map<string, number>()
    for (const { label, directoryPath } of targets) {
      if (directoryPath === undefined) continue
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
      const key = JSON.stringify([label, directoryPath])
      directoryCounts.set(key, (directoryCounts.get(key) ?? 0) + 1)
    }
    return targets.map(choice => {
      const { label, directoryPath, target, unconfirmed } = choice
      const showDirectory = directoryPath !== undefined && (unconfirmed || (labelCounts.get(label) ?? 0) > 1)
      if (!showDirectory && !unconfirmed) return choice
      const sameDirectory = showDirectory && (directoryCounts.get(JSON.stringify([label, directoryPath])) ?? 0) > 1
      return { ...choice, disabled: Boolean(unconfirmed),
        description: [choice.description, showDirectory ? directoryPath : undefined, sameDirectory ? target.topicId : undefined,
          unconfirmed ? 'Current details unconfirmed' : undefined].filter(Boolean).join(' · ') }
    })
  }, [targets])
  const [issue, setIssue] = useState<{ message: string; action: 'read' | 'confirm' } | null>(null)
  const [topicIssue, setTopicIssue] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [readingTopics, setReadingTopics] = useState(false)
  const admitted = useRef(false), surface = useRef<HTMLElement>(null), navigating = useRef(false)
  const catalogueRead = useRef(0)
  const latestOperation = useRef(operation)
  latestOperation.current = operation
  const activeRef = useRef(active)
  activeRef.current = active
  const dirty = draft !== (operation?.candidate?.content ?? '')
  const conflict = !!operation?.candidate && !!review?.draft && review.draft.expectedRevision !== operation.revision && dirty
  function currentReview() { return useAppStore.getState().agentLearningReviewDrafts[key] }
  function retain(patch: Partial<AgentLearningReviewDraft>, flush = false) {
    return retainAgentLearningReviewDraft({ operationId: null, executorId: null, target: null, draft: null, extraction: null, source, ...currentReview(), ...patch }, flush)
  }
  function keep(patch: Partial<AgentLearningReviewDraft>) { void retain(patch).catch(error => setIssue({ message: presentError(error), action: 'read' })) }
  function settleConfirmation(attemptId: string) {
    if (currentReview()?.confirmation?.attemptId !== attemptId) return false
    keep({ confirmation: null })
    return true
  }
  function chooseConfirmation(patch: Pick<Partial<AgentLearningReviewDraft>, 'target' | 'executorId'>) {
    if (!currentReview()?.confirmation) keep(patch)
  }
  function accept(value: AgentLearningOperation, submitted?: { revision: number; content: string }) {
    if (value.source.hostId !== source.hostId || value.source.agentSessionId !== source.agentSessionId) throw new Error('This operation belongs to another original source. The current draft and work are kept.')
    const latest = currentReview()
    if (latest?.operationId && latest.operationId !== value.operationId) return
    publishOperation(value)
    const edit = latest?.draft
    const patch: Partial<AgentLearningReviewDraft> = { operationId: value.operationId }
    if (edit && edit.expectedRevision <= value.revision && edit.content === value.candidate?.content) patch.draft = null
    else if (edit && submitted && edit.expectedRevision === submitted.revision && value.revision === submitted.revision + 1 && value.candidate?.content === submitted.content)
      patch.draft = { ...edit, expectedRevision: value.revision }
    if (latest?.operationId !== value.operationId || patch.draft !== undefined) keep(patch)
  }
  async function run<T>(action: () => Promise<T>, origin: 'read' | 'confirm' = 'read') {
    if (admitted.current) return
    admitted.current = true; setBusy(true); setIssue(current => origin === 'confirm' || current?.action !== 'confirm' ? null : current)
    try { return await action() } catch (error) { setIssue({ message: presentError(error), action: origin }) }
    finally { admitted.current = false; setBusy(false) }
  }
  async function inspectOriginal(id: string, current: () => boolean) {
    const pending = currentReview()?.confirmation
    const stillSending = pending && liveConfirmations.has(pending.attemptId)
    const { operation: original } = await api.agentLearning.call('agent.learning.inspect', { hostId: source.hostId, operationId: id })
    if (!current()) return
    const checking = pending && (!stillSending || original?.approved) ? pending : null
    if (checking && (!original || original.operationId !== id || original.ownerRuntimeId !== checking.ownerRuntimeId ||
      original.revision < checking.expectedRevision || original.revision === checking.expectedRevision &&
      (!original.candidate || await learningCandidateDigest(original.candidate.content) !== checking.candidateDigest))) {
      throw new Error('The original confirmation could not be verified. Check the same operation again.')
    }
    if (!current() || !original) return
    const retained = currentReview()?.draft
    accept(original)
    if (checking && settleConfirmation(checking.attemptId) && !original.approved) setIssue(previous => ({
      message: [previous?.message, 'The original Host confirms this operation has no approval. Review the current candidate and choose whether to confirm.'].filter(Boolean).join(' '),
      action: 'confirm'
    }))
    if (original.approved) setIssue(previous => previous?.action === 'confirm' ? null : previous)
    if (retained && retained.expectedRevision !== original.revision) setIssue({ message: 'The original candidate changed. Your edits are kept here; save will check their original revision before changing it.', action: 'read' })
    return original
  }
  function inspectOriginalRequest() {
    const id = currentReview()?.operationId
    if (!id) return refresh()
    const request = catalogueRead.current
    return run(() => inspectOriginal(id, () => catalogueRead.current === request))
  }
  async function readCatalogue(current: () => boolean) {
    let id = currentReview()?.operationId ?? operation?.operationId
    if (!id) {
      const rows: AgentLearningOperation[] = []
      let cursor: string | undefined
      do {
        const page = await api.agentLearning.call('agent.learning.ls', { hostId: source.hostId, agentSessionId: source.agentSessionId, ...(cursor ? { cursor } : {}) })
        rows.push(...page.operations); cursor = page.nextCursor ?? undefined
      } while (cursor && current())
      if (!current()) return
      setOperations(rows)
      id = currentReview()?.operationId ?? (rows.length === 1 ? rows[0]!.operationId : undefined)
    }
    let approvedTarget = operation?.approved?.target
    if (id) {
      try {
        const original = await inspectOriginal(id, current)
        if (original) approvedTarget = original.approved?.target
      } catch (error) {
        if (current()) setIssue({ message: presentError(error), action: 'read' })
      }
      if (!current()) return
    }
    const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: mintObjectId(), operation: 'space.ls', target: {} })
    if (!current()) return
    if (result.operation !== 'space.ls') throw new Error('The original destination catalogue is unavailable.')
    const motes: LearningDestination[] = []
    for (const space of result.catalog.spaces) {
      if (space.kind !== 'mote' || space.hostId !== source.hostId || !space.topicId) continue
      const home = result.catalog.zones.find(zone => zone.zoneId === homeZoneId(space.spaceId) && zone.kind === 'home' && zone.hostId === space.hostId && result.catalog.bindings.some(binding => binding.spaceId === space.spaceId && binding.zoneId === zone.zoneId))
      const workspace = config?.workspaces.find(item => item.id === home?.workspaceId && item.hostId === space.hostId)
      if (!home || !workspace) continue
      const target: AgentLearningTarget = { kind: space.kind, topicId: space.topicId, spaceId: space.spaceId, zoneId: home.zoneId,
        expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
      motes.push({ value: JSON.stringify(target), label: space.name ?? space.topicId, description: `Mote · ${space.hostId} · ${space.directoryPath ?? space.spaceId}`, target })
    }
    return { catalog: result.catalog, motes, approvedTarget }
  }
  async function refresh() {
    if (admitted.current) return
    const request = ++catalogueRead.current
    const current = () => catalogueRead.current === request
    setReadingTopics(false)
    setTopicIssue(null)
    try {
      const catalogue = await run(() => readCatalogue(current))
      if (!catalogue || !current()) return
      const { catalog, motes, approvedTarget } = catalogue
      // Keep confirmed Motes visible while the independent Topic sources are being read.
      setTargets(previous => [...motes, ...previous.filter(item => item.target.kind === 'topic')])
      setReadingTopics(true)
      const [topicRead, spatialRead] = await Promise.allSettled([api.topics.call('topic.ls', {}), api.spatial.read()])
      if (!current()) return
      const topics = topicRead.status === 'fulfilled' ? topicRead.value : undefined
      const spatial = spatialRead.status === 'fulfilled' ? spatialRead.value : null
      const bindings = spatial ? desktopBindingsFromSpatial(spatial.graph, config) : {}
      const values = [...motes]
      for (const topic of topics?.topics ?? []) {
        if (topic.hostId !== source.hostId || topic.readError) continue
        const home = catalog.zones.find(zone => zone.zoneId === topic.zoneId && zone.kind === 'home' && zone.hostId === topic.hostId)
        const workspace = config?.workspaces.find(item => item.id === home?.workspaceId && item.hostId === topic.hostId)
        const binding = bindings[topic.zoneId]
        if (!home || !workspace || !binding || binding.contentKind !== 'topic' || binding.topicId !== topic.topicId || binding.workspaceId !== workspace.id) continue
        const target: AgentLearningTarget = { kind: 'topic', topicId: topic.topicId, spaceId: binding.spaceId, zoneId: home.zoneId,
          expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
        const categories = topic.categorySpaceIds.map(id => catalog.spaces.find(space => space.spaceId === id)?.name).filter(Boolean)
        values.push({ value: JSON.stringify(target), label: topic.title, description: `Topic · ${topic.hostId}${categories.length ? ' · ' + categories.join(', ') : ''}`,
          directoryPath: topic.directoryPath, target })
      }
      const unavailable = topics?.unavailable ?? []
      const incomplete = !topics || !spatial || unavailable.some(item => item.source === undefined)
      const unavailableTopics = new Set(unavailable.map(item => item.source))
      const observedTopics = new Set(values.map(item => item.target.topicId))
      const originalKeys = new Set([currentReview()?.target, latestOperation.current?.approved?.target ?? approvedTarget].filter(Boolean).map(target => JSON.stringify(target)))
      setTargets(previous => [...values, ...previous.filter(item => item.target.kind === 'topic' && originalKeys.has(item.value) &&
        !observedTopics.has(item.target.topicId) && (incomplete || unavailableTopics.has(item.target.topicId)))
        .map(item => ({ ...item, unconfirmed: true }))])
      const messages = unavailable.map(item => item.message)
      if (topicRead.status === 'rejected') messages.push(presentError(topicRead.reason))
      if (spatialRead.status === 'rejected') messages.push(presentError(spatialRead.reason))
      else if (!spatial) messages.push('The original Topic locations could not be read. Check the original request again.')
      setTopicIssue(messages.join('\n') || null)
    } finally {
      if (current()) setReadingTopics(false)
    }
  }
  useLayoutEffect(() => () => { catalogueRead.current += 1 }, [key])
  useEffect(() => {
    if (!active) return
    let disposed = false
    // Start after the effect is installed, including the StrictMode setup/cleanup cycle.
    queueMicrotask(() => { if (!disposed) void refresh() })
    return () => { disposed = true }
  }, [active, key])
  useLayoutEffect(() => {
    if (!active || !surface.current) return
    const node = surface.current
    const restoreBackground = isolateDerivedBackground(node)
    node.querySelector<HTMLButtonElement>('[data-takeover-close]')?.focus({ preventScroll: true })
    navigating.current = false
    return () => {
      restoreBackground()
      if (activeRef.current && !navigating.current) {
        const original = returnTrigger?.isConnected ? returnTrigger : returnRegion && originalDerivedRegionTrigger(node, returnRegion.sessionId, returnRegion.regionId)
        restoreDerivedFocus(node, original)
      }
    }
  }, [active])
  // New choices follow the definition. The original review and approval keep their exact destination.
  const choices = useMemo(() => targetChoices.filter(item => item.value === targetKey ||
    !item.unconfirmed && destinations.kinds.has(item.target.kind)), [targetChoices, targetKey, destinations])
  const selectedChoice = targetChoices.find(item => item.value === targetKey)
  const selectedTarget = selectedChoice?.target
  const approved = operation?.approved?.target
  const approvedChoice = approved ? targetChoices.find(item => item.value === JSON.stringify(approved)) : undefined
  function viewAgent(agentSessionId: string) {
    const state = useAppStore.getState()
    const matches = (agentSessionPresentationIndex(state.sessions).get(agentSessionId) ?? []).filter(
      session => session.control.hostId === source.hostId && session.control.agentSessionId === agentSessionId)
    navigating.current = true
    if (matches.length === 1) {
      const presentationId = matches[0]!.id
      if (!state.selectSession(presentationId, undefined, { keepSurface: state.mainSurface === 'agents' }) && useAppStore.getState().sessionLocationRequest?.sessionId !== presentationId) {
        navigating.current = false
        return
      }
    } else state.revealFocusAgent({ hostId: source.hostId, agentSessionId })
    onClose()
  }
  async function continueOriginal(step: 'extraction' | 'learning') {
    if (!operation) return
    await run(async () => accept((await api.agentLearning.call('agent.learning.continue', { hostId: source.hostId, operationId: operation.operationId, step })).operation))
  }
  async function extract() {
    if (!executorId || operation || currentReview()?.confirmation) return
    const latest = currentReview()
    const original = latest?.extraction ?? { operationId: latest?.operationId ?? mintObjectId(), executorId }
    await run(async () => {
      await retain({ operationId: original.operationId, extraction: original }, true)
      accept((await api.agentLearning.call('agent.learning.prepare', { operationId: original.operationId, source, executorId: original.executorId })).operation)
    })
  }
  async function save(mergeCurrent = false) {
    if (!operation || !draft.trim() || currentReview()?.confirmation) return
    const submittedDraft = draft, expectedRevision = mergeCurrent ? operation.revision : review?.draft?.expectedRevision ?? operation.revision
    if (mergeCurrent) keep({ draft: { expectedRevision, content: submittedDraft } })
    await run(async () => accept((await api.agentLearning.call('agent.learning.revise', { hostId: source.hostId, operationId: operation.operationId, expectedRevision, content: submittedDraft })).operation, { revision: expectedRevision, content: submittedDraft }))
  }
  async function confirm() {
    if (!operation?.candidate || operation.approved || dirty || !executorId || !selectedTarget || currentReview()?.confirmation) return
    await run(async () => {
      const candidateDigest = await learningCandidateDigest(operation.candidate!.content)
      if (currentReview()?.confirmation || latestOperation.current?.approved) return
      const confirmationId = mintObjectId()
      const confirmation = { attemptId: confirmationId, ownerRuntimeId: operation.ownerRuntimeId, expectedRevision: operation.revision, candidateDigest }
      liveConfirmations.add(confirmationId)
      try {
        try {
          await retain({ operationId: operation.operationId, executorId, target: selectedTarget, confirmation }, true)
        } catch (error) {
          // The local save failed before invoking Main. This attempt did not send.
          settleConfirmation(confirmationId)
          throw error
        }
        const { operation: receipt } = await api.agentLearning.confirm({ hostId: source.hostId, operationId: operation.operationId,
          ownerRuntimeId: operation.ownerRuntimeId, candidateDigest, expectedRevision: operation.revision, target: selectedTarget, executorId, confirmationId })
        if (receipt.operationId !== operation.operationId || receipt.ownerRuntimeId !== operation.ownerRuntimeId || !receipt.approved)
          throw new Error('The original approval receipt is unconfirmed. Check the same operation.')
        accept(receipt)
        settleConfirmation(confirmationId)
      } finally { liveConfirmations.delete(confirmationId) }
    }, 'confirm')
  }
  const currentIssue = operation?.approved && issue?.action === 'confirm' ? null : issue
  const destinationIssue = !currentIssue && !confirmationPending && Boolean(topicIssue)
  const presentedIssue = currentIssue ?? (confirmationPending
    ? { message: 'The original confirmation result is unconfirmed. Inspect the same operation before sending again.', action: 'confirm' as const }
    : topicIssue ? { message: topicIssue, action: 'read' as const } : null)
  const confirmationControl = confirmationPending && Boolean(operation?.candidate && !operation.approved)
  const issueNotice = presentedIssue ? <Notice className="session-takeover__issue" role="status" tone="unknown" heading="Original result needs attention"><p>{presentedIssue.message}</p>
    <p>The original work and request are kept.</p>{!confirmationControl ? <div className="session-learning__actions"><Button type="button" disabled={busy}
      onClick={confirmationPending ? () => void inspectOriginalRequest() : () => void refresh()}>{destinationIssue ? 'Refresh destinations' : 'Inspect original request'}</Button></div> : null}</Notice> : null
  return <DerivedActionPage surfaceRef={surface} className="session-learning" active={active} aria-label="Review Agent experience" aria-busy={busy}
    data-derived-action="pass-on-experience" closeLabel="Close experience review" onClose={onClose}
    origin={<DerivedActionOrigin label={label} executorId={sourceExecutorId} providerId={sourceProviderId} destination={<span>{approvedChoice?.label ?? (operation?.candidate ? 'Learning destination' : 'Extraction Agent')}</span>} />}
    heading={<><h2>Pass on experience</h2><p>{operation?.approved ? 'Review the confirmed handoff.' : operation?.candidate ? 'Review the proposal and choose who learns from it.'
      : operation ? 'Follow the extraction and check for a proposal.' : 'Choose an Executor to start a new Agent that reads this work.'}</p></>}>
    <div className="session-takeover__body">
      {!confirmationControl ? issueNotice : null}
      {!operation ? confirmationPending ? null : <>
        {operations.length > 1 ? <SelectionField label="Original extraction" value="" onValueChange={id => { const row = operations.find(item => item.operationId === id); if (row) accept(row) }} options={[
          { value: '', label: 'Choose an existing extraction' }, ...operations.map(row => ({ value: row.operationId, label: row.operationId, description: row.candidate ? 'Candidate ready for review' : 'Extraction in progress' }))]} /> : null}
        <AgentExecutorPicker presentation="field" label="Extraction Executor" unsetLabel="Choose an Executor" executors={executors} selected={executorId} onSelect={id => keep({ executorId: id || null })} disabled={busy || pendingId !== null} />
        <Button className="session-learning__extract" type="button" disabled={busy || !executorId} onClick={() => void extract()}>{pendingId ? 'Continue original extraction' : 'Extract experience'}</Button>
        {pendingId ? <p>The original request is retained. Check it or explicitly continue this same request; no new identity will be created.</p> : null}
      </> : <>
        {approved ? <div className="session-learning__status" role="status"><strong>Reviewed candidate confirmed</strong><span>{approvedChoice
          ? `${approvedChoice.label} · ${approvedChoice.description}`
          : `${approved.kind === 'mote' ? 'Mote' : 'Topic'} · ${approved.expectedResource.hostId} · ${approved.expectedResource.workspacePath} · ${approved.topicId}`}</span>
          <p>{operation.learner?.state === 'created' && operation.learner.context === 'confirmed' ? 'The learning task was delivered. Review its result and saved content to confirm knowledge changes.' : 'Learning delivery is unconfirmed. Use Check original to inspect this same request.'}</p>
          {operation.learner ? <div className="session-learning__actions"><Button type="button" onClick={() => viewAgent(operation.learner!.agentSessionId)}>View learning Agent</Button>
            {['prepared', 'unknown', 'not-applied'].includes(operation.learner.state) ? <Button type="button" disabled={busy} onClick={() => void continueOriginal('learning')}>Continue original delivery</Button> : null}</div> : null}
        </div> : <div className="session-learning__status" role="status"><strong>{operation.candidate ? (operation.candidate.author === 'proposer' ? 'Proposed by the extraction Agent' : 'Proposal edited during review') : operation.proposer.state === 'created' ? 'Extraction task created' : 'Extraction delivery is unconfirmed'}</strong>
          <div className="session-learning__actions"><Button type="button" onClick={() => viewAgent(operation.proposer.agentSessionId)}>View extraction Agent</Button>
            {['prepared', 'unknown', 'not-applied'].includes(operation.proposer.state) ? <Button type="button" disabled={busy} onClick={() => void continueOriginal('extraction')}>Continue original extraction</Button> : null}</div></div>}
        {operation.candidate ? <>
          {!operation.approved || dirty ? <label className="session-learning__draft">{operation.approved ? 'Later edit retained · outside the confirmed candidate' : `Experience proposal · revision ${operation.revision}`}<textarea aria-label="Experience candidate" value={draft} readOnly={!!operation.approved} onChange={event => { const content = event.target.value; keep({ draft: { expectedRevision: review?.draft?.expectedRevision ?? operation.revision, content } }) }} spellCheck={false} /></label> : null}
          {operation.approved ? <details className="session-learning__candidate"><summary>Read the exact confirmed candidate · revision {operation.approved.candidateRevision}</summary><pre className="session-learning__confirmed">{operation.candidate.content}</pre>
            <Button type="button" onClick={() => viewAgent(operation.proposer.agentSessionId)}>View extraction Agent</Button></details> : null}
          {!operation.approved ? <>{conflict ? <div className="session-learning__conflict"><p>The saved candidate changed. Compare it below and merge the changes you want into your retained draft above.</p>
            <details open><summary>Current saved candidate · revision {operation.revision}</summary><pre className="session-learning__confirmed">{operation.candidate.content}</pre></details>
            <Button type="button" disabled={busy || confirmationPending || !draft.trim()} onClick={() => void save(true)}>Save merged draft against revision {operation.revision}</Button></div> : null}
            <div className="session-learning__actions"><Button type="button" disabled={busy || confirmationPending || conflict || !dirty || !draft.trim()} onClick={() => void save()}>Save draft</Button>
              <span>{confirmationPending ? 'Later edits stay here while you check the original request.' : dirty ? 'Save your edits before confirmation.' : 'Review the sources, conditions and uncertainty.'}</span></div>
            <div className="session-learning__field"><span aria-hidden="true">Learning destination</span>
              <SelectionField label="Learning destination" value={targetKey} onValueChange={key => chooseConfirmation({ target: choices.find(item => item.value === key)?.target ?? null })} disabled={busy || confirmationPending}
                options={[{ value: '', label: destinations.label }, ...choices]} />
              {selectedChoice ? <p id={destinationDescriptionId} className="session-learning__destination">{selectedChoice.description}</p> : null}</div>
            <div className="session-learning__field"><span aria-hidden="true">Learning Executor</span>
              <AgentExecutorPicker presentation="field" label="Learning Executor" unsetLabel="Choose an Executor" executors={executors} selected={executorId} onSelect={id => chooseConfirmation({ executorId: id || null })} disabled={busy || confirmationPending} /></div>
            <div className="session-learning__confirmation"><Button type="button" aria-label={confirmationPending ? undefined : 'Confirm & send for learning'} aria-describedby={selectedChoice ? destinationDescriptionId : undefined} disabled={busy || !confirmationPending && (dirty || !executorId || !selectedTarget)}
              onClick={confirmationPending ? () => void inspectOriginalRequest() : () => void confirm()}>{confirmationPending ? 'Inspect original request' : 'Confirm & send for learning'}</Button>
              {confirmationPending ? issueNotice : null}</div>
          </> : null}
        </> : null}
        {[...operation.issues, ...operation.unavailable].map((item, index) => <p className="session-learning__issue" key={index}>{item.step}: {item.message}</p>)}
        <details className="session-learning__details"><summary>Original operation details</summary>
          <dl><dt>Source</dt><dd>{source.hostId} · {source.agentSessionId}</dd>
            <dt>Operation</dt><dd>{operation.operationId}</dd>
            <dt>Extraction</dt><dd>{operation.proposer.agentSessionId} · {operation.proposer.state} · Context {operation.proposer.context}</dd>
            {operation.learner ? <><dt>Learning</dt><dd>{operation.learner.agentSessionId} · {operation.learner.state} · Context {operation.learner.context}</dd></> : null}
            {operation.approved || selectedTarget ? <><dt>Destination</dt><dd>{(operation.approved?.target ?? selectedTarget)!.topicId}<br />{(operation.approved?.target ?? selectedTarget)!.zoneId}</dd></> : null}
          </dl>
        </details>
      </>}
      <footer className="session-takeover__footer"><span>{busy ? 'Reading the original operation…' : readingTopics ? 'Reading Topics…' : 'Your original Agent and work stay here.'}</span>{!confirmationPending ? <Button type="button" disabled={busy} onClick={() => void refresh()}>Check original</Button> : null}</footer>
    </div>
  </DerivedActionPage>
}
