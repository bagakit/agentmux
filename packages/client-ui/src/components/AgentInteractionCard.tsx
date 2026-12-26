import { mintObjectId } from '@agentmux/core/object-id'
import { SemanticIcon } from '../theme/icons.js'
import { useLayoutEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { agentInteractionHandedToTerminal, agentInteractionOperationReceiptMatches, agentInteractionRequestsMatch, agentPermissionDisplayInput } from '@agentmux/core/agent-interaction-state'
import type {
  AgentMuxAgentInteractionInput,
  AgentMuxInteractionRequest,
  AgentMuxInteractionResponse,
  AgentMuxInteractionOperationIntent,
  AgentMuxInteractionOperationReceipt,
  AgentMuxPermissionOption,
  AgentMuxPermissionRequest,
  AgentMuxQuestionAnswer,
  AgentMuxQuestionRequest
} from '@agentmux/core'
import { isAffirmative, permissionPlan, permissionTierClassName, questionPlan } from '../lib/agent-interaction-plan.js'
import { AgentQuestionChoices } from './AgentQuestionChoices.js'
import { presentError } from '../lib/error-presentation.js'
import { ConversationDisclosure } from './ConversationDisclosure.js'
import { canAdoptInteractionReceipt, interactionReceiptPhase } from '@agentmux/core/input-outcome'

const defaultLabels = {
  readOnly: 'Read-only · Answer in the original Session', sending: 'Sending answer…',
  completed: 'Original request completed', unknown: 'Delivery unknown · Check the original operation',
  saved: 'Answer saved · Dispatch not confirmed', awaiting: 'Answer sent · Waiting for confirmation',
  pending: 'Confirmation pending', unavailable: 'Answer unavailable · Check this Session', needed: 'Needs your answer',
  inspect: 'Check original response', details: 'Details', tool: 'Tool', terminal: 'Open terminal',
  toolDescription: 'From the tool request', originalToolParameters: 'Original parameters',
  retry: 'Choose an option to retry.', cancel: 'Cancel', question: 'Agent question',
  permission: 'Agent permission request', native: 'Agent interaction needs native confirmation'
}
const defaultRecoveryLabels = {
  elevatedAccess: 'Elevated access requested', collapsePermission: 'Collapse request', expandPermission: 'Expand request',
  reviewInTerminal: 'Review in terminal', reviewInTerminalHint: 'Return without allowing or denying. Choose a lasting rule if the Agent offers one in the terminal.',
  abstain: 'Return to CLI', abstainHint: 'Return the request to the native reviewer without allowing or denying it',
  terminalReview: 'Terminal outcome unknown', showReview: 'Review original permission request', closeReview: 'Close permission details',
  retryAnswers: 'Use “Send answers” to retry.',
  unanswered: 'Unanswered', goToQuestion: (number: number) => `Go to question ${number}`,
  receiptUnconfirmed: 'Response receipt association is unconfirmed. Check the original operation before retrying.',
  inspectionUnavailable: 'Original-operation inspection is unavailable here. Delivery remains unconfirmed.',
  writeAlongsideOptions: 'Or write an answer', writeAnswer: 'Your answer', sendAnswers: 'Send answers', decline: 'Decline'
}
const permissionScopeLabels = { once: 'This request', always: 'Always', scopeUnknown: 'Scope unknown' }
const permissionScope = {
  'allow-once': 'once', 'reject-once': 'once', 'allow-always': 'always', 'reject-always': 'always'
} as const satisfies Record<AgentMuxPermissionOption['kind'], keyof typeof permissionScopeLabels>
export type AgentInteractionLabels = { [K in keyof typeof defaultLabels]: string } & Partial<typeof defaultRecoveryLabels & typeof permissionScopeLabels> & { focusTextAnswer?: string }

/** Keep native option text intact. The protocol, never that text or a risk tier, determines scope. */
export function PermissionOptionText({ option, labels }: { option: AgentMuxPermissionOption; labels: AgentInteractionLabels }) {
  const scope = permissionScope[option.kind] ?? 'scopeUnknown'
  return <span className="agent-interaction__grant-text">
    <span><span className="agent-interaction__label">{option.label}</span> <span className="agent-interaction__scope">{labels[scope] ?? permissionScopeLabels[scope]}</span></span>
    {option.description ? <small>{option.description}</small> : null}
  </span>
}

type PermissionContentProps = { request: AgentMuxPermissionRequest; labels: AgentInteractionLabels }

/** A live Hook is released without a verdict. Other requests retain native cancellation. */
export function permissionDismissLabel(request: AgentMuxPermissionRequest, labels: AgentInteractionLabels) {
  return request.permissionHook ? labels.abstain ?? defaultRecoveryLabels.abstain : labels.cancel
}

function PermissionToolSummary({ request, labels, inline }: PermissionContentProps & { inline?: boolean }) {
  if (!request.toolDescription) return request.toolName
    ? <p className="agent-interaction__tool">{labels.tool}: {request.toolName}</p> : null
  const source = request.toolName ? `${request.toolName} · ${labels.toolDescription}` : labels.toolDescription
  if (inline && request.toolName && request.title.includes(request.toolName)) {
    return <div className="agent-interaction__tool-description" title={source}><p>{request.toolDescription}</p></div>
  }
  return <div className="agent-interaction__tool-description">
    <p className="agent-interaction__tool">{source}</p>
    <p>{request.toolDescription}</p>
  </div>
}

function OriginalPermission({ request, labels }: PermissionContentProps) {
  return <>
    <PermissionToolSummary request={request} labels={labels} />
    {request.toolInput ? <pre>{request.toolInput}</pre> : null}
  </>
}

/** Keep the exact request around the host's own controls without owning an answer or receipt. */
export function PermissionRequestContent({ request, labels, children, inline = false }: PermissionContentProps & { children: ReactNode; inline?: boolean }) {
  const display = agentPermissionDisplayInput(request)
  const parameters = Object.entries(display?.parameters ?? {})
  return <>
    <PermissionToolSummary request={request} labels={labels} inline={inline} />
    {display ? <div className="agent-interaction__command">
      <pre>{display.command}</pre>
      {display.elevated ? <strong>{labels.elevatedAccess ?? defaultRecoveryLabels.elevatedAccess}</strong> : null}
    </div> : request.toolInput ? <pre>{request.toolInput}</pre> : null}
    {parameters.length ? <dl className="agent-interaction__arguments">
      {parameters.map(([name, value]) => <div key={name}><dt>{JSON.stringify(name)}</dt><dd>{JSON.stringify(value)}</dd></div>)}
    </dl> : null}
    <div className="agent-interaction__decision">
      {display ? <details key={request.id} className="agent-interaction__parameters">
        <summary>{labels.originalToolParameters}</summary>
        <pre>{request.toolInput}</pre>
      </details> : null}
      {children}
    </div>
  </>
}

type InteractionObservation = {
  receipt: AgentMuxInteractionOperationReceipt | null
  failure: string | null
  receiptUnconfirmed: boolean
}
/** The single typed plan owns answer semantics; this card owns presentation and submission state. */
export function AgentInteractionCard({
  request,
  labels = defaultLabels,
  surfaceRef,
  foldablePermission = false,
  disabled = false,
  readOnly = false,
  responseUnavailableReason,
  responseStatus,
  permissionAnswer,
  observedResponse,
  sourceNotice,
  questionDraft,
  questionMarker,
  onOpenTerminal,
  onInspect,
  getMoteSource,
  operationIdForResponse,
  renderReceipt,
  onRespond
}: {
  surfaceRef?: Ref<HTMLElement>
  /** Inline surfaces can fold the request. Dedicated review panels own their own navigation. */
  foldablePermission?: boolean
  request: AgentMuxInteractionRequest
  /** Client-owned chrome only; native request and option text stay unchanged. */
  labels?: AgentInteractionLabels
  questionMarker?: ReactNode
  disabled?: boolean
  readOnly?: boolean
  responseUnavailableReason?: string | undefined
  /** Presentation of a caller's retained original receipt; input ownership stays unchanged. */
  responseStatus?: ReactNode
  /** Read-only answer in place of disabled permission choices. The original tool stays inspectable. */
  permissionAnswer?: ReactNode
  /** Existing host-owned original intent and its live Core observation. */
  observedResponse?: { input: AgentMuxAgentInteractionInput; receipt: AgentMuxInteractionOperationReceipt } | undefined
  sourceNotice?: ReactNode
  /** Client-owned edits qualified to the displayed original form. */
  questionDraft?: { answers: ReadonlyMap<string, AgentMuxQuestionAnswer>; onAnswer(answer: AgentMuxQuestionAnswer): void } | undefined
  /** A host with a durable answer owner selects the same operation across views. */
  operationIdForResponse?(response: AgentMuxInteractionResponse): string
  getMoteSource?(): import('@agentmux/core').AgentInputMoteSource | undefined
  renderReceipt?(receipt: AgentMuxInteractionOperationReceipt): ReactNode
  onOpenTerminal?(): void
  onInspect?(operationId: string): Promise<AgentMuxInteractionOperationReceipt | null>
  onRespond(response: AgentMuxInteractionResponse, intent: AgentMuxInteractionOperationIntent & { moteSource?: import('@agentmux/core').AgentInputMoteSource }): Promise<void | AgentMuxInteractionOperationReceipt>
}) {
  const [phase, setPhase] = useState<'idle' | 'sending' | 'awaiting'>('idle')
  const submission = useRef(false)
  const operation = useRef<(AgentMuxInteractionOperationIntent & { moteSource?: import('@agentmux/core').AgentInputMoteSource }) | null>(null)
  const [{ receipt, failure, receiptUnconfirmed }, setObservation] = useState<InteractionObservation>({ receipt: null, failure: null, receiptUnconfirmed: false })
  const requestIdentity = useRef(request)
  const currentRequest = useRef(request)
  const [questionForm, setQuestionForm] = useState(() => ({ revision: 0, answers: initialQuestionAnswers(request) }))
  const [folded, setFolded] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  useLayoutEffect(() => {
    currentRequest.current = request
    if (agentInteractionRequestsMatch(requestIdentity.current, request)) return
    requestIdentity.current = request
    setFolded(false)
    setQuestionForm(previous => ({ revision: previous.revision + 1, answers: initialQuestionAnswers(request) }))
    operation.current = null; submission.current = false
    setPhase('idle'); setObservation({ receipt: null, failure: null, receiptUnconfirmed: false }); setSelectedOption(null); setDetailsOpen(false)
  }, [request])
  const [selectedOption, setSelectedOption] = useState<string | null>(null)
  const originalResponse = useRef<AgentMuxInteractionResponse | null>(null)
  function isCurrent(original: AgentMuxInteractionOperationIntent) {
    return operation.current === original && agentInteractionRequestsMatch(currentRequest.current, original.expectedRequest)
  }
  function matches(original: AgentMuxInteractionOperationIntent, value: AgentMuxInteractionOperationReceipt) {
    const expectedRun = original.expectedRequest.evidence.run
    return expectedRun !== undefined && originalResponse.current !== null && agentInteractionOperationReceiptMatches({ ...original,
      agentSessionId: original.expectedRequest.agentSessionId, expectedRun, response: originalResponse.current }, value)
  }
  function observeReceipt(original: AgentMuxInteractionOperationIntent, value: AgentMuxInteractionOperationReceipt | null) {
    if (!isCurrent(original)) return
    const matched = value !== null && matches(original, value)
    setObservation(current => {
      if (matched) return canAdoptInteractionReceipt(current.receipt, value)
        ? { receipt: value, failure: null, receiptUnconfirmed: false } : current
      const phase = interactionReceiptPhase(current.receipt)
      return phase === 'completed' || phase === 'submitted' ? current : { ...current, receiptUnconfirmed: true }
    })
  }
  async function inspect(original: AgentMuxInteractionOperationIntent) {
    if (!onInspect) return
    try {
      observeReceipt(original, await onInspect(original.operationId))
    } catch (error) {
      if (!isCurrent(original)) return
      setObservation(current => interactionReceiptPhase(current.receipt) === 'completed' ? current : { ...current, failure: presentError(error) })
    }
  }
  const unavailable = readOnly || disabled || phase !== 'idle' || Boolean(responseUnavailableReason)
  async function respond(response: AgentMuxInteractionResponse): Promise<void> {
    if (unavailable || submission.current) return
    submission.current = true
    setPhase('sending')
    setSelectedOption(response.kind === 'permission'
      ? response.decision.outcome === 'selected' ? response.decision.optionId : null
      : response.outcome === 'answered' ? response.answers[0]?.optionId ?? null : null)
    setObservation(current => ({ ...current, failure: null }))
    let original = operation.current
    try {
      const selectedId = operationIdForResponse?.(response)
      if (!original || selectedId && selectedId !== original.operationId) {
        const moteSource = getMoteSource?.()
        original = { operationId: selectedId ?? mintObjectId(), expectedRequest: structuredClone(request), ...(moteSource ? { moteSource: structuredClone(moteSource) } : {}) }
        operation.current = original
      }
      originalResponse.current = response
      const result = await onRespond(response, original)
      if (!isCurrent(original)) return
      observeReceipt(original, result ?? null)
      setPhase('awaiting')
    } catch (error) {
      if (original ? !isCurrent(original) : currentRequest.current !== request) return
      setObservation(current => ({ ...current, failure: presentError(error) }))
      submission.current = false
      setPhase('idle')
    }
  }

  const retainedReceipt = observedResponse && agentInteractionRequestsMatch(request, observedResponse.input.expectedRequest) &&
    agentInteractionOperationReceiptMatches(observedResponse.input, observedResponse.receipt) ? observedResponse.receipt : null
  const activeReceipt = retainedReceipt ?? (receiptUnconfirmed ? null : receipt)
  const receiptPhase = interactionReceiptPhase(activeReceipt)
  const completed = activeReceipt !== null && receiptPhase === 'completed' && agentInteractionRequestsMatch(request, activeReceipt.expectedRequest)
  const awaitingReceipt = phase === 'awaiting' || retainedReceipt !== null
  const reason = responseUnavailableReason ?? (request.kind === 'question' ? request.responseUnavailableReason : undefined)
  const hasQuestionForm = request.kind === 'question' &&
    (request.canDecline || request.questions.length > 1 || request.questions.some(question => question.acceptsText))
  const retryHint = !hasQuestionForm ? labels.retry
    : originalResponse.current?.kind === 'question' && originalResponse.current.outcome === 'answered'
      ? labels.retryAnswers ?? defaultRecoveryLabels.retryAnswers : null
  const status = readOnly ? labels.readOnly
    : phase === 'sending' ? labels.sending
    : awaitingReceipt ? completed ? labels.completed
      : receiptPhase === 'unknown' ? labels.unknown
      : receiptPhase === 'saved' ? labels.saved
      : labels.awaiting
    : reason ? labels.pending
    : disabled ? labels.unavailable
    : labels.needed
  // When the host retains and locks this operation it also owns its recovery controls.
  const hostRecovering = responseStatus != null && disabled
  const needsInspection = !hostRecovering && retainedReceipt === null && phase === 'awaiting' && !completed && operation.current !== null &&
    (receiptPhase === 'unknown' || receiptPhase === 'saved')
  const requestStatus = <>
    {responseStatus ?? <div>
      <p className="agent-interaction__status" role="status" aria-live="polite">{status}</p>
      {activeReceipt && renderReceipt ? renderReceipt(activeReceipt) : null}
    </div>}
    {!hostRecovering && retainedReceipt === null && receiptUnconfirmed ? <p className="agent-interaction__error" role="status" aria-live="polite">{labels.receiptUnconfirmed ?? defaultRecoveryLabels.receiptUnconfirmed}</p> : null}
    {responseStatus == null && failure && permissionAnswer == null ? <p className="agent-interaction__error" role="status" aria-live="polite">{failure}
      {phase === 'idle' && retryHint ? <><br />{retryHint}</> : null}
    </p> : null}
    {needsInspection ? <div className="agent-interaction__actions">
      {onInspect ? <button type="button" onClick={() => void inspect(operation.current!)}>{labels.inspect}</button>
        : <p className="agent-interaction__source-notice" role="status">{labels.inspectionUnavailable ?? defaultRecoveryLabels.inspectionUnavailable}</p>}
      {onOpenTerminal && !readOnly && !reason ? <button type="button" onClick={onOpenTerminal}>{labels.terminal}</button> : null}
    </div> : null}
  </>

  const handedOff = agentInteractionHandedToTerminal(request)
  const reviewInTerminal = request.kind === 'permission' && request.permissionHook ? onOpenTerminal : undefined
  if ((reason || handedOff) && !completed) {
    // The disclosure is local to this request. A saved answer or a host-owned operation
    // always keeps its own status and recovery controls visible.
    const returned = activeReceipt?.delivery === 'hook-written' && activeReceipt.response.kind === 'permission' &&
      activeReceipt.response.decision.outcome === 'cancelled'
    const review = handedOff && responseStatus == null && !failure && (returned || phase === 'idle' && !awaitingReceipt)
    const reviewLabel = labels.terminalReview ?? defaultRecoveryLabels.terminalReview
    const toggle = detailsOpen ? labels.closeReview ?? defaultRecoveryLabels.closeReview : labels.showReview ?? defaultRecoveryLabels.showReview
    const tool = request.kind === 'permission' && request.toolName || labels.permission
    const title = request.kind === 'permission' ? request.title : request.questions[0]?.title || request.questions[0]?.prompt || labels.question
    const details = <>
      {reason ? <p>{reason}</p> : null}
      {sourceNotice ? <p>{sourceNotice}</p> : null}
      {request.kind === 'permission' ? <>
        {permissionAnswer}
        <OriginalPermission request={request} labels={labels} />
      </> : request.questions.map(question => (
        <div key={question.id}>
          {question.title ? <strong>{question.title}</strong> : null}
          <p>{question.prompt}</p>
        </div>
      ))}
    </>
    return <section ref={surfaceRef} className="agent-interaction agent-interaction--native"
      aria-label={review ? reviewLabel : labels.native} data-request-id={request.id} data-review-open={review ? detailsOpen : undefined}
      onKeyDown={event => {
        if (!review || !detailsOpen || event.key !== 'Escape' || event.defaultPrevented) return
        event.stopPropagation()
        setDetailsOpen(false)
        detailsRef.current?.focus()
      }}>
      {review ? <button type="button" ref={detailsRef} className="agent-interaction__review-toggle" title={toggle}
        aria-label={`${toggle} · ${tool}`} aria-expanded={detailsOpen} aria-controls={detailsOpen ? panelId : undefined}
        onClick={() => setDetailsOpen(!detailsOpen)}>
        <SemanticIcon name={detailsOpen ? 'action.close' : 'status.permission'} size={14} />
        {!detailsOpen ? <><span>{tool}</span><SemanticIcon name="navigation.disclosure" size={12} /></> : null}
      </button> : null}
      {!review || detailsOpen ? <>
        <div className="agent-interaction__native-heading">
          <SemanticIcon name={request.kind === 'permission' ? 'status.permission' : 'status.unknown'} size={15} />
          <div>
            <strong>{title}</strong>
            {review ? <p className="agent-interaction__status">{reviewLabel}</p> : requestStatus}
          </div>
        </div>
        {review ? <div id={panelId} className="agent-interaction__native-details">{details}</div>
          : <details className="agent-interaction__native-details">
            <summary>{labels.details}</summary>
            <div>{details}</div>
          </details>}
        {!readOnly && onOpenTerminal ? <button className="agent-interaction__native-terminal" type="button" onClick={onOpenTerminal}>{labels.terminal}</button> : null}
      </> : null}
    </section>
  }

  const heading = request.kind === 'permission' ? request.title : request.questions[0]?.title || labels.question
  function card(content: ReactNode) {
    const permission = request.kind === 'permission'
    const canFold = permission && foldablePermission && !completed && phase === 'idle' && !awaitingReceipt && !failure && responseStatus == null
    const open = completed ? detailsOpen : !canFold || !folded
    const foldLabel = open ? labels.collapsePermission ?? defaultRecoveryLabels.collapsePermission : labels.expandPermission ?? defaultRecoveryLabels.expandPermission
    return <section ref={surfaceRef} className="agent-interaction" aria-label={permission ? labels.permission : labels.question}
      data-request-id={request.id} data-completed={completed} data-permission={permission || undefined}
      data-inline-permission={permission && foldablePermission || undefined} data-folded={canFold && folded || undefined}>
      <div className="agent-interaction__summary">
        <SemanticIcon name={completed ? 'action.confirm' : request.kind === 'permission' ? 'status.permission' : 'status.unknown'} size={15} />
        <div className="agent-interaction__summary-text"><strong>{heading}</strong>{requestStatus}</div>
        {canFold ? <button ref={detailsRef} type="button" className="agent-interaction__details-toggle"
          aria-label={foldLabel} title={foldLabel} aria-controls={panelId} aria-expanded={open} onClick={() => setFolded(open)}>
          <SemanticIcon name="navigation.disclosure" size={14} />
        </button> : null}
        {completed ? <button ref={detailsRef} type="button" className="agent-interaction__details-toggle" aria-expanded={detailsOpen}
          aria-controls={panelId} onClick={() => setDetailsOpen(!detailsOpen)}>
          {labels.details}<SemanticIcon name="navigation.disclosure" size={12} />
        </button> : null}
      </div>
      <ConversationDisclosure id={panelId} open={open} triggerRef={detailsRef} className="agent-interaction__body">
        {sourceNotice ? <p className="agent-interaction__source-notice">{sourceNotice}</p> : null}
        {reason ? <p className="agent-interaction__source-notice">{reason}</p> : null}
        {content}
      </ConversationDisclosure>
    </section>
  }

  // 按 request 自己的 kind 分派，让 TS 收窄出这一支独有的展示字段（title/toolName/toolInput）；
  // 取值仍然只有一处，就是下面这个 plan。
  if (request.kind === 'permission') {
    if (unavailable && permissionAnswer != null) {
      return card(<div className="agent-interaction__answer">
        {permissionAnswer}
        {request.toolInput || request.toolName || request.toolDescription ? <details key={request.id} className="agent-interaction__parameters">
          <summary>{labels.originalToolParameters}</summary>
          <OriginalPermission request={request} labels={labels} />
        </details> : null}
      </div>)
    }
    // 分档由取值层算：两个以上肯定答复时它们升进竖排编号列，与 CLI 自己的提示列同形；
    // 否则塌回紧凑动作行。判据与「答的是什么」同住一处，不在这里重算。
    const { choices, allows, rejects, scoped, dismiss } = permissionPlan(request)
    return card(<PermissionRequestContent request={request} labels={labels} inline={foldablePermission}>
        {scoped ? (
          <div className="agent-interaction__grants">
            {allows.map(({ option, response }) => (
              <button
                key={option.id}
                aria-pressed={selectedOption === option.id}
                type="button"
                disabled={unavailable}
                className={option.kind === 'allow-once' ? 'is-primary' : undefined}
                onClick={() => void respond(response)}
              >
                <span
                  className={permissionTierClassName(option)}
                  aria-hidden="true"
                />
                <PermissionOptionText option={option} labels={labels} />
              </button>
            ))}
          </div>
        ) : null}
        <div className="agent-interaction__actions">
          {/* Releasing the native callback is a real response, separate from local folding. */}
          <button
            type="button"
            className="agent-interaction__dismiss"
            title={reviewInTerminal ? labels.reviewInTerminalHint ?? defaultRecoveryLabels.reviewInTerminalHint
              : request.permissionHook ? labels.abstainHint ?? defaultRecoveryLabels.abstainHint : undefined}
            disabled={unavailable}
            onClick={() => {
              // Navigate on the human gesture. A late receipt must never move focus.
              void respond(dismiss)
              reviewInTerminal?.()
            }}
          >
            {reviewInTerminal ? labels.reviewInTerminal ?? defaultRecoveryLabels.reviewInTerminal : permissionDismissLabel(request, labels)}
          </button>
          {/* 升列时紧凑行只剩否决；没升列时按 Core 的声明顺序画全部——顺序由取值层给，不在这里拼。 */}
          {(scoped ? rejects : choices).map(({ option, response }) => (
            <button
              key={option.id}
              aria-pressed={selectedOption === option.id}
              type="button"
              disabled={unavailable}
              className={option.kind === 'allow-once' ? 'is-primary' : undefined}
              onClick={() => void respond(response)}
            >
              {isAffirmative(option) ? <SemanticIcon name="action.confirm" size={12} /> : <SemanticIcon name="action.reject" size={12} />}
              <PermissionOptionText option={option} labels={labels} />
            </button>
          ))}
        </div>
    </PermissionRequestContent>)
  }

  if (hasQuestionForm) {
    const answers = questionDraft ? new Map([...questionForm.answers, ...questionDraft.answers]) : questionForm.answers
    return card(<NativeQuestionForm marker={questionMarker} key={questionForm.revision} request={request} disabled={unavailable}
      answers={answers} onAnswer={questionDraft?.onAnswer ?? (answer => setQuestionForm(current => ({
        ...current, answers: new Map(current.answers).set(answer.questionId, answer)
      })))}
      labels={labels} onRespond={respond} />)
  }
  const { question, choices, dismiss } = questionPlan(request)
  return card(<>
      <div className="agent-interaction__heading">
        <div>
          <span>{question.prompt}</span>
        </div>
      </div>
      <AgentQuestionChoices options={choices.map(choice => choice.option)} selectedId={selectedOption} disabled={unavailable}
        onChoose={id => { const choice = choices.find(choice => choice.option.id === id); if (choice) void respond(choice.response) }} />
      <div className="agent-interaction__actions">
        <button
          type="button"
          className="agent-interaction__dismiss"
          disabled={unavailable}
          onClick={() => void respond(dismiss)}
        >
          {labels.cancel}
        </button>
      </div>
  </>)
}

function initialQuestionAnswers(request: AgentMuxInteractionRequest): Map<string, AgentMuxQuestionAnswer> {
  const answers = new Map<string, AgentMuxQuestionAnswer>()
  if (request.kind === 'question') {
    for (const question of request.questions) {
      if (question.textInitialValue !== undefined) answers.set(question.id, { questionId: question.id, text: question.textInitialValue })
    }
  }
  return answers
}

function NativeQuestionForm({ request, disabled, labels, answers, onAnswer, onRespond, marker }: {
  marker?: ReactNode
  request: AgentMuxQuestionRequest
  disabled: boolean
  labels: AgentInteractionLabels
  answers: ReadonlyMap<string, AgentMuxQuestionAnswer>
  onAnswer(answer: AgentMuxQuestionAnswer): void
  onRespond(response: AgentMuxInteractionResponse): Promise<void>
}) {
  const formId = useId()
  const multiple = request.questions.length > 1
  const fields = request.questions.map((question, index) => {
    const answer = answers.get(question.id)
    const answered = answer?.optionId !== undefined || typeof answer?.text === 'string' &&
      (question.options.length === 0 || Boolean(answer.text.trim()))
    return { question, answer, answered, number: index + 1, id: `${formId}-${index}` }
  })
  const unanswered = fields.filter(field => !field.answered)
  const complete = unanswered.length === 0
  return <form onSubmit={event => {
    event.preventDefault()
    if (!disabled && complete) void onRespond({ kind: 'question', requestId: request.id, outcome: 'answered',
      answers: request.questions.map(question => answers.get(question.id)!) })
  }}>
    {fields.map(({ question, answer, number, id }) => (
      <fieldset className="agent-question__field" key={question.id} id={id} disabled={disabled}>
        <legend>{multiple && <span className="agent-question__number">{number}. </span>}{question.prompt}</legend>
        {question.options.length ? <AgentQuestionChoices options={question.options} selectedId={answer?.optionId ?? null}
          marker={marker}
          disabled={disabled} onChoose={optionId => onAnswer({ questionId: question.id, optionId })} /> : null}
        {question.acceptsText && <label className="agent-question__custom">
          <span>{question.options.length ? labels.writeAlongsideOptions ?? defaultRecoveryLabels.writeAlongsideOptions
            : labels.writeAnswer ?? defaultRecoveryLabels.writeAnswer}</span>
          <textarea rows={2} value={answer?.text ?? ''} placeholder={question.textPlaceholder}
            onChange={event => onAnswer({ questionId: question.id, text: event.target.value })} />
        </label>}
      </fieldset>
    ))}
    {multiple && !disabled && !complete && <div className="agent-question__unanswered">
      {labels.unanswered ?? defaultRecoveryLabels.unanswered}
      {unanswered.map(({ question, number, id }) => <button type="button" key={question.id} aria-controls={id}
        aria-label={`${(labels.goToQuestion ?? defaultRecoveryLabels.goToQuestion)(number)} · ${question.prompt}`}
        onClick={event => {
          const field = event.currentTarget.ownerDocument.getElementById(id)
          field?.querySelector<HTMLElement>('button, textarea')?.focus({ preventScroll: true })
          field?.scrollIntoView({ block: 'start', inline: 'nearest' })
        }}>{number}</button>)}
    </div>}
    <div className="agent-interaction__actions">
      {!multiple && labels.focusTextAnswer && !disabled && fields[0]?.question.acceptsText &&
        fields[0].question.options.length > 0 && <button type="button" className="agent-question__focus-text"
          onClick={event => event.currentTarget.form?.querySelector('textarea')?.focus()}>{labels.focusTextAnswer}</button>}
      <button type="button" className="agent-interaction__dismiss" disabled={disabled}
        onClick={() => void onRespond({ kind: 'question', requestId: request.id, outcome: 'cancelled' })}>{labels.cancel}</button>
      {request.canDecline && <button type="button" disabled={disabled}
        onClick={() => void onRespond({ kind: 'question', requestId: request.id, outcome: 'declined' })}>{labels.decline ?? defaultRecoveryLabels.decline}</button>}
      <button type="submit" className="is-primary" disabled={disabled || !complete}>{labels.sendAnswers ?? defaultRecoveryLabels.sendAnswers}</button>
    </div>
  </form>
}
