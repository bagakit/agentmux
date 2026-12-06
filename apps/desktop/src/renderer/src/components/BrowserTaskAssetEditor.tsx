import { BrowserTaskExtractEditor } from './BrowserTaskExtractEditor'
import type { BrowserTaskRunCompletion } from '@agentmux/core/control'
import { outcomeStatus, recordedTaskCompletion } from '../lib/browser-task-completion'
import { browserTaskStepParameterKeys, renameBrowserTaskParameter } from '../../../shared/browser-task-assets'
import { BrowserTaskFileDialogEditor, newBrowserTaskParameter } from './BrowserTaskFileDialogEditor'
import { mintObjectId } from '@agentmux/core/object-id'
import { TextInput } from '@agentmux/client-ui/input'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { BrowserDemonstrationDraft } from '../../../shared/browser-demonstration'
import type { BrowserDemonstrationSuggestion } from '../../../shared/browser-demonstration-semantics'
import type { BrowserTaskAsset, BrowserTaskAssetRun, BrowserTaskContent, BrowserTaskBatchRun } from '../../../shared/browser-task-assets'
import type { BrowserOutcomeEvaluation } from '@agentmux/browser/model'
import { BrowserDemonstrationSuggestion as DemonstrationSuggestion } from './BrowserDemonstrationSuggestion'
import { browserTaskSegment } from '../../../shared/browser-task-path'
import { BrowserTaskDragEditor } from './BrowserTaskDragEditor'
import { BrowserTaskGestureEditor, isBrowserTaskGesture } from './BrowserTaskGestureEditor'
import { BrowserTaskBranchEditor } from './BrowserTaskBranchEditor'
import { BrowserTaskStepFailureEditor, browserTaskStepSummary } from './BrowserTaskStepFailure'
import { BrowserTaskBatchEditor } from './BrowserTaskBatchEditor'
import type { BrowserTaskInvocationCalls } from '@agentmux/core/control'
import { browserTaskSubflowVersion, BrowserTaskSubflowEditor, BrowserTaskSubflowFields, BrowserTaskSubflowProgress, browserTaskSubflowInputs, clearBrowserTaskSubflowValues } from './BrowserTaskSubflows'
const ThemeActionLocateIcon = semanticIconComponent('action.locate')


const ThemeActionEditDemonstrationIcon = semanticIconComponent('action.edit-demonstration')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeActionStopIcon = semanticIconComponent('action.stop')
const ThemeActionCreateCheckpointIcon = semanticIconComponent('action.create-checkpoint')
const ThemeActionCreateIcon = semanticIconComponent('action.create')
const ThemeActionRemoveIcon = semanticIconComponent('action.remove')
const ThemeActionCreateConditionIcon = semanticIconComponent('action.create-condition')
const ThemeActionSaveIcon = semanticIconComponent('action.save')
const ThemeActionStartIcon = semanticIconComponent('action.start')


type ActionEvent = MouseEvent<HTMLButtonElement>
type Props = {
  dialogTypes?: readonly import('@agentmux/core').AgentMuxBrowserDialogType[] | undefined
  asset: BrowserTaskAsset | null
  assets?: BrowserTaskAsset[]
  recording: BrowserDemonstrationDraft | null
  suggestions?: BrowserDemonstrationSuggestion[] | undefined
  run?: BrowserTaskAssetRun | null
  renderReliability?: (version: number) => ReactNode
  renderParallel?: (version: number) => ReactNode
  batch?: BrowserTaskBatchRun | null
  batchRuns?: BrowserTaskAssetRun[]
  onRunBatch?: (input: { version: number; batchId?: string; items: { id: string; parameters: Record<string, string> }[]; parameters: Record<string, string> }, event: ActionEvent) => Promise<void>
  onStopBatch?: (batchId: string, event: ActionEvent) => void
  agentHoldsPage?: boolean
  /** A one-time Client viewing intent. It is never an execution or approval fact. */
  reviewRequest?: { assetId: string; version: number }
  onReviewRequestConsumed?: () => void
  warning?: string
  busy?: boolean
  completion?: BrowserTaskRunCompletion | null
  onShowResult?: (operationId: string, trigger: HTMLButtonElement) => Promise<void>
  onImport: (event: ActionEvent) => void
  onSaveDraft: (draft: BrowserTaskContent, event: ActionEvent) => Promise<void>
  onSaveVersion: (draft: BrowserTaskContent, event: ActionEvent) => Promise<void>
  onLocateStep: (stepId: string, event: ActionEvent) => void
  onRun: (input: { version: number; parameters: Record<string, string>; calls?: BrowserTaskInvocationCalls; mode: 'run' | 'step'; runId?: string }, event: ActionEvent) => Promise<void>
  onStop: (runId: string, event: ActionEvent) => void
  onVerify?: (runId: string, event: ActionEvent) => Promise<BrowserOutcomeEvaluation>
}

/** An editable Client asset inside existing Browser details. Values never enter its draft or versions. */
export function BrowserTaskAssetEditor({ dialogTypes, asset, assets = [], recording, suggestions, run, renderReliability, renderParallel, batch, batchRuns = [], onRunBatch, onStopBatch, agentHoldsPage, reviewRequest, onReviewRequestConsumed, warning, busy = false, completion: result, onShowResult, onImport, onSaveDraft, onSaveVersion, onLocateStep, onRun, onStop, onVerify }: Props) {
  const [draft, setDraft] = useState<BrowserTaskContent | null>(asset?.draft ?? null)
  const [versionNumber, setVersionNumber] = useState(asset?.versions.at(-1)?.version ?? 0)
  const [values, setValues] = useState<Record<string, string>>({})
  const [calls, setCalls] = useState<BrowserTaskInvocationCalls>({})
  const [error, setError] = useState<string>()
  const [evaluation, setEvaluation] = useState<BrowserOutcomeEvaluation | null>(null)
  useEffect(() => { setDraft(asset?.draft ?? null) }, [asset?.id, asset?.revision])
  useEffect(() => { setVersionNumber(asset?.versions.at(-1)?.version ?? 0) }, [asset?.id])
  useEffect(() => { setVersionNumber(current => current || asset?.versions.at(-1)?.version || 0) }, [asset?.id, asset?.revision])
  useEffect(() => { setValues({}); setError(undefined); setEvaluation(null) }, [asset?.id, run?.id])
  useEffect(() => {
    if (reviewRequest && reviewRequest.assetId === asset?.id && asset?.versions.some(item => item.version === reviewRequest.version)) {
      setVersionNumber(reviewRequest.version); setValues({})
      onReviewRequestConsumed?.()
    }
  }, [asset?.id, reviewRequest, onReviewRequestConsumed])
  const version = asset?.versions.find(item => item.version === versionNumber)
  const selectedBatch = batch?.version === versionNumber ? batch : null
  const actualRun = run && asset && run.assetId === asset.id && run.browserId === asset.browserId ? run : null
  const recordedCompletion = recordedTaskCompletion(actualRun, result)
  const runningVersion = asset?.versions.find(item => item.version === actualRun?.version)
  const checkpoint = actualRun?.pendingCheckpointId ? runningVersion?.steps.find(step => step.id === actualRun.pendingCheckpointId) : null
  const continuing = Boolean(actualRun && actualRun.version === versionNumber && (actualRun.status === 'ready' || actualRun.status === 'waiting-human'))
  const segment = version ? browserTaskSegment(version.steps, continuing && actualRun ? actualRun.nextStep : 0) : []
  const requiredKeys = new Set(segment.flatMap(browserTaskStepParameterKeys))
  const parameters = version?.parameters.filter(parameter => requiredKeys.has(parameter.key)) ?? []
  const canRun = Boolean(version && !busy && parameters.every(parameter => Boolean(values[parameter.key])))
  const availableAssets = assets.filter(item => item.browserId === asset?.browserId)
  if (asset && !availableAssets.some(item => item.id === asset.id)) availableAssets.push(asset)
  const manifestRuns: BrowserTaskAssetRun[] = []
  const pendingRuns = actualRun ? [actualRun] : []
  while (pendingRuns.length && manifestRuns.length < 33) {
    const retained = pendingRuns.shift()!
    if (manifestRuns.some(item => item.id === retained.id)) continue
    manifestRuns.push(retained)
    for (const call of retained.calls ?? []) for (const item of call.items) {
      const child = batchRuns.find(run => run.id === item.runId)
      if (child) pendingRuns.push(child)
    }
  }
  const callManifest = JSON.stringify(manifestRuns.map(item => [item.id, item.calls]))
  const calleeVersions = availableAssets.map(item => `${item.id}:${item.versions.map(version => version.version).join(',')}`).join(';')
  useEffect(() => { setCalls({}) }, [asset?.id, versionNumber])
  useEffect(() => {
    if (version) setCalls(current => browserTaskSubflowInputs(version, availableAssets, continuing ? actualRun : null, batchRuns, current))
    else setCalls({})
  }, [asset?.id, versionNumber, actualRun?.id, callManifest, calleeVersions])
  function change(next: BrowserTaskContent): void { setDraft(next); setError(undefined) }
  function useSuggestion(stepId: string): void {
    if (!draft || !asset?.sourceRecordingId || asset.sourceRecordingId !== recording?.id) return
    const suggestion = suggestions?.find(item => item.stepId === stepId && item.status === 'available')
    if (!suggestion?.title || !draft.steps.some(step => step.id === stepId)) return
    const title = suggestion.title
    change({ ...draft, steps: draft.steps.map(step => step.id === stepId ? { ...step, label: title } : step),
      parameters: draft.parameters.map(parameter => parameter.key === suggestion.parameter?.key && parameter.label === parameter.key
        ? { ...parameter, label: suggestion.parameter.label } : parameter) })
  }
  function completion(criteria: NonNullable<BrowserTaskContent['completion']>['criteria']): void {
    if (!draft) return
    const { completion: previous, ...content } = draft
    void previous
    change({ ...content, ...(criteria.length ? { completion: { criteria } } : {}) })
  }
  function conditionLabel(criterion: BrowserTaskRunCompletion['conditions'][number]['criterion']): string {
    if (criterion.kind === 'download-readable') return 'Download'
    if (criterion.kind === 'human-checkpoint') return 'Human checkpoint'
    const { stepId, key } = criterion
    const index = runningVersion?.steps.findIndex(step => step.id === stepId) ?? -1
    return `${runningVersion?.steps[index]?.label || `Step ${index + 1}`} · ${key}`
  }
  function removeStep(stepId: string): void {
    if (!draft) return
    const { completion: previous, ...content } = draft
    const criteria = previous?.criteria.filter(item => item.kind === 'human-checkpoint' ? item.checkpointId !== stepId : item.stepId !== stepId)
    change({ ...content, steps: draft.steps.filter(item => item.id !== stepId), ...(criteria?.length ? { completion: { criteria } } : {}) })
  }
  async function save(event: ActionEvent, asVersion: boolean): Promise<void> {
    if (!draft) return
    try { await (asVersion ? onSaveVersion : onSaveDraft)(draft, event); setError(undefined) }
    catch (error) { setError(error instanceof Error ? error.message : 'Task changes could not be saved. The local draft remains available.') }
  }
  async function execute(event: ActionEvent, mode: 'run' | 'step'): Promise<void> {
    if (!version) return
    try {
      await onRun({ version: version.version, parameters: { ...values }, ...(Object.keys(calls).length ? { calls } : {}), mode, ...(continuing && actualRun ? { runId: actualRun.id } : {}) }, event)
      setError(undefined)
    } catch (error) { setError(error instanceof Error ? error.message : 'Task execution could not start. Inspect the page before retrying.') }
    finally {
      setCalls(current => clearBrowserTaskSubflowValues(current))
      const secretKeys = new Set(version.parameters.filter(parameter => parameter.secret).map(parameter => parameter.key))
      setValues(current => Object.fromEntries(Object.entries(current).filter(([key]) => !secretKeys.has(key))))
    }
  }
  if (!asset) return recording || warning || error ? <section className="browser-task-asset-entry" aria-label="Editable Browser task asset">
    {recording ? <button type="button" className="browser-rsi-button browser-rsi-button--quiet"
      disabled={busy || recording.status === 'recording'} onClick={onImport}><ThemeActionEditDemonstrationIcon size={11} aria-hidden="true" />Edit demonstration</button> : null}
    {[warning, error].filter(Boolean).map((message, index) => <p key={index} className="browser-rsi-timeline__warning" role="status"><ThemeStatusWarningIcon size={12} aria-hidden="true" />{message}</p>)}
  </section> : null
  const recordedExtractions = onShowResult && runningVersion ? (actualRun?.stepExecutions ?? []).flatMap(execution => {
    const index = runningVersion.steps.findIndex(step => step.id === execution.stepId)
    const step = runningVersion.steps[index]
    return step?.kind === 'extract' ? [{ operationId: execution.operationId, label: step.label || `Extraction step ${index + 1}` }] : []
  }) : []
  return <section className="browser-rsi-replay browser-task-asset" aria-label="Editable Browser task asset" data-task-asset-id={asset.id}>
    <header className="browser-rsi-replay__header"><strong>{asset.draft.name || 'Reusable task'}</strong>
      <small>Draft</small>
    </header>
    {[warning, error].filter(Boolean).map((message, index) => <p key={index} className="browser-rsi-timeline__warning" role="status"><ThemeStatusWarningIcon size={12} aria-hidden="true" />{message}</p>)}
    {actualRun ? <div className="browser-task-asset__progress" role="status" data-run-id={actualRun.id} data-run-status={actualRun.status} data-run-version={actualRun.version}>
      <div className="browser-task-asset__run-title"><strong>{runningVersion?.name ?? 'Retained task run'}</strong><small>v{actualRun.version}</small></div>
      <span className="browser-task-asset__run-state">{actualRun.status === 'waiting-human' ? 'Waiting for human checkpoint' : actualRun.status === 'ready' ? 'Ready to continue' : actualRun.status}
        {runningVersion && actualRun.nextStep < runningVersion.steps.length ? ` · next step ${actualRun.nextStep + 1}` : ''}</span>
      {checkpoint?.label ? <strong>{checkpoint.label}</strong> : null}
      {agentHoldsPage && actualRun.status === 'waiting-human' ? <p>Choose Take control in the toolbar before confirming this checkpoint.</p> : null}
      {actualRun.warning ? <p>{actualRun.warning}</p> : null}
      {actualRun.completionWarning ? <p>{actualRun.completionWarning}</p> : null}
      <BrowserTaskSubflowProgress run={actualRun} assets={availableAssets} runs={batchRuns} />
      {actualRun.branchDecisions?.map(fact => <small key={fact.stepId} data-task-condition-result={fact.result}>{runningVersion?.steps.find(step => step.id === fact.stepId)?.label || 'Condition'} · {fact.result}{fact.result !== 'unknown' ? fact.nextStepId ? ` → ${runningVersion?.steps.find(step => step.id === fact.nextStepId)?.label || fact.nextStepId}` : ' → finished path' : ' · no path chosen'}</small>)}
      {recordedCompletion ? <div data-task-recorded-outcome={recordedCompletion.status}>
        <div className="browser-task-asset__outcome-heading"><strong>Recorded outcome</strong><span>{outcomeStatus[recordedCompletion.status]}</span></div>
        {recordedCompletion.warning ? <small>{recordedCompletion.warning}</small> : null}
        {recordedCompletion.conditions.length > 0 ? <details>
          <summary>{recordedCompletion.conditions.length} {recordedCompletion.conditions.length === 1 ? 'check' : 'checks'}</summary>
          <ul>{recordedCompletion.conditions.map((item, index) => <li key={index}><strong>{conditionLabel(item.criterion)}</strong> · {outcomeStatus[item.status]}<small>{item.reason}</small></li>)}</ul>
        </details> : null}
      </div> : null}
      {onShowResult && recordedExtractions.length > 0 ? <div className="browser-task-asset__recorded-fields">
        <strong>Recorded fields</strong>
        {recordedExtractions.map(item => <button key={item.operationId} type="button" className="browser-rsi-button browser-rsi-button--quiet" data-task-result-operation={item.operationId}
          aria-label={`View recorded fields · ${item.label}`} onClick={event => { void onShowResult(item.operationId, event.currentTarget).catch(() => setError('The original recorded result is unavailable. The page and task remain.')) }}>{item.label}<span aria-hidden="true">›</span></button>)}
      </div> : null}
      {runningVersion?.completion && !runningVersion.completion.criteria.some(item => item.kind === 'field-equals') && onVerify ? <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy}
        onClick={event => { void onVerify(actualRun.id, event).then(setEvaluation).catch(() => setError('Verification is unavailable. Existing Browser work remains; inspect its recorded facts.')) }}>Verify task evidence</button> : null}
      {evaluation && evaluation.assetRun?.runId === actualRun.id ? <div data-task-completion={evaluation.status}>
        <strong>{evaluation.status === 'passed' ? 'Satisfied' : evaluation.status === 'not-met' ? 'Not satisfied' : 'Verification unavailable'}</strong>
        {evaluation.warning ? <p>{evaluation.warning}</p> : null}
        {evaluation.conditions.map((condition, index) => <p key={index}>{condition.reason}</p>)}
      </div> : null}
      {!runningVersion ? <p>The running version is unavailable. Its progress was retained; inspect the saved task before another run.</p> : null}
      <span className="browser-task-asset__run-actions">
        {runningVersion && actualRun.version !== versionNumber && (actualRun.status === 'ready' || actualRun.status === 'waiting-human') ? <button type="button" className="browser-rsi-button browser-rsi-button--quiet"
          onClick={() => { setVersionNumber(actualRun.version); setValues({}) }}>Review and continue v{actualRun.version}</button> : null}
        {!selectedBatch && (actualRun.status === 'running' || actualRun.status === 'ready' || actualRun.status === 'waiting-human') ? <button type="button" className="browser-rsi-button browser-rsi-button--quiet" onClick={event => onStop(actualRun.id, event)}><ThemeActionStopIcon size={11} aria-hidden="true" />Stop task</button> : null}
      </span>
    </div> : null}
    {draft ? <>
      <label className="browser-task-asset__field"><span>Name</span><TextInput aria-label="Task asset name" maxLength={240} value={draft.name} onChange={event => change({ ...draft, name: event.target.value })} /></label>
      <ol className="browser-rsi-replay__steps">{draft.steps.length ? draft.steps.map((step, index) => <li key={step.id} data-task-kind={step.kind} data-task-dialog={Boolean(step.dialog) || undefined} className={!step.reviewed ? 'is-blocked' : undefined} data-task-step-id={step.id} data-task-has-path={draft.steps.some(item => item.kind === 'branch') && step.kind !== 'checkpoint' || undefined}>
        <span className="browser-rsi-replay__step-number">{index + 1}</span>
        <span><strong>{step.kind === 'checkpoint' ? step.label || 'Human checkpoint' : step.kind === 'branch' ? step.label || 'Condition' : step.label || browserTaskStepSummary(step)}</strong>
          {step.label && step.kind !== 'checkpoint' && step.kind !== 'branch' ? <small data-task-step-summary>{browserTaskStepSummary(step)}</small> : null}
          {step.kind !== 'checkpoint' ? <><TextInput aria-label={`Task step ${index + 1} title`} value={step.label ?? ''} maxLength={240}
            placeholder="Step title" onChange={event => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? { ...item, label: event.target.value } : item) })} />
            <DemonstrationSuggestion suggestion={Boolean(asset.sourceRecordingId) && asset.sourceRecordingId === recording?.id ? suggestions?.find(item => item.stepId === step.id) : undefined} />
            {Boolean(asset.sourceRecordingId) && asset.sourceRecordingId === recording?.id && suggestions?.some(item => item.stepId === step.id && item.status === 'available') ?
              <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy}
                onClick={() => useSuggestion(step.id)}>Use suggestion</button> : null}</> : null}
          {step.warning && !step.reviewed ? <small>{step.warning}</small> : null}
          <BrowserTaskFileDialogEditor dialogTypes={dialogTypes} step={step} index={index} parameters={draft.parameters} onChange={(next, parameters) => change({ ...draft, parameters, steps: draft.steps.map(item => item.id === step.id ? next : item) })} />
          {step.kind === 'drag' ? <BrowserTaskDragEditor step={step} index={index} onChange={next => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? next : item) })} /> : null}
          {isBrowserTaskGesture(step.kind) ? <BrowserTaskGestureEditor step={step} index={index} onChange={next => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? next : item) })} /> : null}
          {step.kind === 'subflow' ? <BrowserTaskSubflowEditor step={step} index={index} assets={availableAssets} onChange={next => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? next : item) })} /> : null}
          {step.kind === 'branch' ? <BrowserTaskBranchEditor step={step} laterSteps={draft.steps.slice(index + 1)} index={index} onChange={next => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? next : item) })} /> : null}
          {draft.steps.some(item => item.kind === 'branch') && step.kind !== 'checkpoint' && step.kind !== 'branch' ? <label className="browser-task-asset__field"><span>Then</span><select aria-label={`Task step ${index + 1} next path`} value={step.nextStepId === null ? 'finish' : step.nextStepId ?? 'ordered'} onChange={event => { const { nextStepId: previous, ...original } = step; void previous; change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? { ...original, ...(event.target.value === 'ordered' ? {} : { nextStepId: event.target.value === 'finish' ? null : event.target.value }) } : item) }) }}><option value="ordered">Next ordered step</option><option value="finish">Finish this path</option>{draft.steps.slice(index + 1).map((item, offset) => <option key={item.id} value={item.id}>{index + offset + 2} · {item.label || item.target?.name || item.kind}</option>)}</select></label> : null}
          {step.kind !== 'checkpoint' && step.kind !== 'branch' && step.kind !== 'subflow' ? <BrowserTaskStepFailureEditor step={step} laterSteps={draft.steps.slice(index + 1)} index={index} onChange={next => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? next : item) })} /> : null}
          {step.kind === 'extract' ? <BrowserTaskExtractEditor step={step} criteria={draft.completion?.criteria ?? []} busy={busy}
            onChange={(next, criteria) => { const { completion: previous, ...content } = draft; change({ ...content, steps: draft.steps.map(item => item.id === step.id ? next : item), ...(criteria === undefined ? previous ? { completion: previous } : {} : criteria.length ? { completion: { criteria } } : {}) }) }}
            onCriteria={completion} /> : null}
          {step.kind !== 'checkpoint' ? <label className="browser-task-asset__check"><input type="checkbox" aria-label={`Review task step ${index + 1}`} checked={step.reviewed} disabled={step.kind === 'subflow' ? !browserTaskSubflowVersion(step, availableAssets) : step.kind === 'branch' ? !step.branch || (step.branch.condition.kind === 'page-url-is' ? !step.branch.condition.url : !step.branch.condition.target.role) : step.kind !== 'navigate' && step.kind !== 'wait' && step.kind !== 'assert' && step.kind !== 'extract' && (!step.target || !step.target.role || step.target.count !== 1 || (step.kind === 'drag' || step.kind === 'swipe') && (!step.destination || !step.destination.role || step.destination.count !== 1))} onChange={event => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? { ...item, reviewed: event.target.checked } : item) })} />Reviewed</label> : <><small>Hands control to the person; never approves itself</small><TextInput aria-label={`Checkpoint ${index + 1} label`} value={step.label ?? ''} maxLength={240} onChange={event => change({ ...draft, steps: draft.steps.map(item => item.id === step.id ? { ...item, label: event.target.value } : item) })} /></>}
        </span>
        <span className="browser-task-asset__step-actions">{step.kind !== 'checkpoint' && step.kind !== 'subflow' && step.kind !== 'extract' && (step.kind !== 'branch' || step.branch?.condition.kind === 'element-present') ? <button type="button" className="browser-rsi-icon-button" aria-label={`Locate task step ${index + 1}`} title={`Locate task step ${index + 1}`} onClick={event => onLocateStep(step.id, event)} disabled={busy}><ThemeActionLocateIcon size={11} aria-hidden="true" /></button> : null}<button type="button" className="browser-rsi-icon-button" aria-label={`Insert checkpoint after task step ${index + 1}`} title={`Insert checkpoint after task step ${index + 1}`} disabled={busy || draft.steps.length >= 128} onClick={() => change({ ...draft, steps: [...draft.steps.slice(0, index + 1), { id: mintObjectId(), kind: 'checkpoint', url: step.url, label: 'Human checkpoint', reviewed: true }, ...draft.steps.slice(index + 1)] })}><ThemeActionCreateCheckpointIcon size={11} aria-hidden="true" /></button><button type="button" className="browser-rsi-icon-button" aria-label={`Delete task step ${index + 1}`} title={`Delete task step ${index + 1}`} disabled={busy} onClick={() => removeStep(step.id)}><ThemeActionRemoveIcon size={11} aria-hidden="true" /></button></span>
      </li>) : <li className="browser-rsi-timeline__empty">No steps · deleted steps stay deleted</li>}</ol>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || draft.steps.length >= 128} onClick={() => change({ ...draft, steps: [...draft.steps, { id: mintObjectId(), kind: 'extract', url: draft.url, reviewed: false,
        extraction: { fields: [{ key: 'result', type: 'string', source: { selector: '', read: 'text' } }] } }] })}>Add extraction</button>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || draft.steps.length >= 128} onClick={() => {
        const parameter = newBrowserTaskParameter(draft.parameters, 'file', 'Workspace file')
        change({ ...draft, parameters: [...draft.parameters, parameter], steps: [...draft.steps, { id: mintObjectId(), kind: 'upload', url: draft.url, parameterKeys: [parameter.key], reviewed: false }] })
      }}><ThemeActionCreateIcon size={11} aria-hidden="true" />Add upload</button>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || draft.steps.length >= 128 || !availableAssets.some(item => item.versions.length)} onClick={() => {
        const target = availableAssets.find(item => item.id !== asset.id && item.versions.length) ?? availableAssets.find(item => item.versions.length)
        const version = target?.versions[0]
        if (target && version) change({ ...draft, steps: [...draft.steps, { id: mintObjectId(), kind: 'subflow', url: draft.url, reviewed: false,
          subflow: { target: { kind: 'local', assetId: target.id, version: version.version }, iteration: 'once' } }] })
      }}><ThemeActionCreateIcon size={11} aria-hidden="true" />Add subflow</button>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || draft.steps.length >= 128} onClick={() => change({ ...draft, steps: [...draft.steps, { id: mintObjectId(), kind: 'drag', url: draft.url, reviewed: false }] })}><ThemeActionCreateIcon size={11} aria-hidden="true" />Add drag</button>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || draft.steps.length >= 128} onClick={() => change({ ...draft, steps: [...draft.steps, { id: mintObjectId(), kind: 'tap', url: draft.url, reviewed: false }] })}><ThemeActionCreateIcon size={11} aria-hidden="true" />Add touch gesture</button>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || draft.steps.length >= 128 || draft.steps.filter(step => step.kind === 'branch').length >= 16} onClick={() => change({ ...draft, steps: [{ id: mintObjectId(), kind: 'branch', url: draft.url, reviewed: false, branch: { condition: { kind: 'page-url-is', url: draft.url }, onTrue: draft.steps[0]?.id ?? null, onFalse: null } }, ...draft.steps] })}><ThemeActionCreateConditionIcon size={11} aria-hidden="true" />Add condition</button>
      <button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || draft.steps.length >= 128} onClick={() => change({ ...draft, steps: [...draft.steps, { id: mintObjectId(), kind: 'checkpoint', url: draft.url, label: 'Human checkpoint', reviewed: true }] })}><ThemeActionCreateCheckpointIcon size={11} aria-hidden="true" />Add checkpoint</button>
      <details className="browser-task-asset__parameters"><summary>Completion conditions · {draft.completion?.criteria.length ?? 0}</summary>
        <small>Saved with the version before it runs. Fields use their declared extraction; a file uses its declared click; confirmation uses the existing Continue action.</small>
        {draft.steps.filter(step => step.kind === 'click').map(step => <label key={step.id} className="browser-task-asset__field"><span>Download · {step.target?.name ?? 'Locate target'}</span>
          <TextInput aria-label={`Download path for ${step.id}`} placeholder="Workspace path" maxLength={512}
            value={draft.completion?.criteria.filter(item => item.kind === 'download-readable').find(item => item.stepId === step.id)?.path ?? ''}
            onChange={event => completion([...(draft.completion?.criteria ?? []).filter(item => item.kind !== 'download-readable'),
              ...(event.target.value ? [{ kind: 'download-readable' as const, stepId: step.id, path: event.target.value }] : [])])} /></label>)}
        {draft.steps.filter(step => step.kind === 'checkpoint').map(step => <label key={step.id} className="browser-task-asset__check">
          <input type="checkbox" aria-label={`Require checkpoint ${step.id}`} checked={Boolean(draft.completion?.criteria.some(item => item.kind === 'human-checkpoint' && item.checkpointId === step.id))}
            onChange={event => completion([...(draft.completion?.criteria ?? []).filter(item => item.kind !== 'human-checkpoint' || item.checkpointId !== step.id),
              ...(event.target.checked ? [{ kind: 'human-checkpoint' as const, checkpointId: step.id }] : [])])} />{step.label || 'Human checkpoint'}</label>)}
      </details>
      {draft.parameters.length ? <details className="browser-task-asset__parameters"><summary>Parameter definitions · {draft.parameters.length}</summary>{draft.parameters.map((parameter, index) => <div key={index} className="browser-task-asset__parameter">
        <label className="browser-task-asset__field"><span>Key</span><TextInput aria-label={`Parameter ${index + 1} key`} value={parameter.key} maxLength={64} onChange={event => change({ ...draft, parameters: draft.parameters.map((item, i) => i === index ? { ...item, key: event.target.value } : item), steps: draft.steps.map(step => renameBrowserTaskParameter(step, parameter.key, event.target.value)) })} /></label>
        <label className="browser-task-asset__field"><span>Label</span><TextInput aria-label={`Parameter ${index + 1} label`} value={parameter.label} maxLength={240} onChange={event => change({ ...draft, parameters: draft.parameters.map((item, i) => i === index ? { ...item, label: event.target.value } : item) })} /></label>
        <label className="browser-task-asset__check"><input type="checkbox" checked={parameter.secret} onChange={event => change({ ...draft, parameters: draft.parameters.map((item, i) => i === index ? { ...item, secret: event.target.checked } : item) })} />Secret · ask again</label>
      </div>)}</details> : null}
      <footer className="browser-rsi-replay__actions"><button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy} onClick={event => void save(event, false)}><ThemeActionSaveIcon size={11} aria-hidden="true" />Save draft</button><button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={busy || !draft.steps.length} onClick={event => void save(event, true)}>Save version</button></footer>
      {asset.versions.length ? <div className="browser-task-asset__version">
        <label className="browser-task-asset__field"><span>Run saved version</span><select aria-label="Task asset version" value={versionNumber} onChange={event => { setVersionNumber(Number(event.target.value)); setValues({}) }}>{asset.versions.map(item => <option key={item.version} value={item.version}>v{item.version} · {item.name}</option>)}</select></label>
        {version ? renderReliability?.(version.version) : null}
        {version ? renderParallel?.(version.version) : null}
        {version && !version.steps.some(step => step.kind === 'subflow') && onRunBatch && onStopBatch ? <BrowserTaskBatchEditor version={version} batch={batch ?? null} runs={batchRuns} busy={busy} onRun={onRunBatch} onStop={onStopBatch} /> : null}
        <details><summary>Preview v{versionNumber} · {version?.steps.length ?? 0} steps</summary><ol className="browser-rsi-replay__steps">{version?.steps.map((step, index) => <li key={step.id}><span>{index + 1}</span><span><strong>{step.label ?? browserTaskStepSummary(step)}</strong><small>{step.reviewed ? browserTaskStepParameterKeys(step).length ? `Fresh ${browserTaskStepParameterKeys(step).join(', ')}` : step.kind : 'Needs review'}</small></span></li>)}</ol></details>
        {!selectedBatch ? <>{version ? <BrowserTaskSubflowFields version={version} assets={availableAssets} run={continuing ? actualRun : null} runs={batchRuns} calls={calls} onChange={setCalls} busy={busy} /> : null}{parameters.map(parameter => <label key={parameter.key} className="browser-task-asset__field"><span>{parameter.label}</span><TextInput type={parameter.secret ? 'password' : 'text'} autoComplete="off" aria-label={`Task parameter ${parameter.label}`} maxLength={16_384} value={values[parameter.key] ?? ''} onChange={event => setValues(current => ({ ...current, [parameter.key]: event.target.value }))} /></label>)}
        <footer className="browser-rsi-replay__actions"><button type="button" className="browser-rsi-button browser-rsi-button--quiet" disabled={!canRun} onClick={event => void execute(event, 'step')}>Run next step</button><button type="button" className="browser-rsi-button browser-rsi-button--primary" disabled={!canRun} onClick={event => void execute(event, 'run')}><ThemeActionStartIcon size={11} aria-hidden="true" />{continuing ? 'Return control and continue' : 'Run version'}</button></footer></> : null}
      </div> : <p className="browser-rsi-replay__origin">Save a reviewed version before running. Editing the draft never changes an existing version.</p>}
    </> : null}
  </section>
}
