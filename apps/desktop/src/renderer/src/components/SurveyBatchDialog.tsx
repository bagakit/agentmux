import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { useAppStore } from '../store'
import { batchPages, browserActions, browserPrompt, checkPage, closeRows, closeSteps, pageLink, pageName, readBrowserPage, sourceName,
  type BatchPage, type BrowserMaterial } from '../lib/survey-batch'
import { agentFor } from '../lib/material-derive'
import { handoffAgentTask } from '../lib/agent-task-handoff'
import type { ExistingAgentTarget } from '../lib/session-presentation'
import type { CloseStep } from '../hooks/useWorkbenchTabsClose'
import { surveyCompositionDestinations } from '../lib/survey-composition-destinations'
import type { SurveyCompositionSource } from '../lib/survey-tab-composition'
import { ExistingAgentField } from './ExistingAgentField'
import { SelectionField } from './SelectionField'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/survey-derive.css'

export type SurveyBatch = { kind: 'close' | 'bookmark' | 'derive' | 'detach'; sources: SurveyCompositionSource[] }
type Props = {
  batch: SurveyBatch; visible: boolean; catalog: AgentMuxSpaceCatalog | null
  dismiss(): void; notice(text: string): void; report(text: string): void
  complete(source: SurveyCompositionSource): void; close(steps: CloseStep[]): void; review(requestId: string): void
}

export function SurveyBatchDialog(props: Props) {
  const { visible, batch, dismiss } = props
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return <Dialog.Root open={visible} onOpenChange={open => { if (!open) dismiss() }}>
    <DocumentOverlayPortal component={Dialog.Portal}><Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface survey-batch-dialog" ref={setContainer}>
        {batch.kind === 'derive' ? <Derive {...props} container={container} /> : <Review {...props} container={container} />}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}

function Review({ batch: { kind, sources }, catalog, container, complete, close, review, dismiss, report }: Props & { container: HTMLElement | null }) {
  const detach = kind === 'detach', bookmark = kind === 'bookmark'
  const [plan] = useState(() => detach ? { kind: 'detach' as const, rows: sources.map(source => ({
    source, subject: sourceName(source), choices: surveyCompositionDestinations(useAppStore.getState(), catalog, [source], { kind: 'new-research', zoneId: mintObjectId() })
  })) } : { kind: 'close' as const, rows: closeRows(sources, catalog, bookmark) })
  const { rows } = plan
  const [choices, setChoices] = useState(() => rows.map(row => row.choices.length === 1 ? row.choices[0]!.value : ''))
  const submitted = useRef(false)
  const ready = rows.some(row => row.choices.length) && rows.every((row, i) => !row.choices.length || choices[i])
  const title = detach ? 'Move out of research' : bookmark ? 'Bookmark and close pages' : 'Close selected content'
  async function submit() {
    if (submitted.current || !ready) return
    submitted.current = true
    dismiss()
    if (plan.kind === 'close') {
      close(closeSteps(plan.rows, choices, bookmark, complete, report))
      return
    }
    for (const [index, row] of plan.rows.entries()) {
      const destination = row.choices.find(item => item.value === choices[index])
      if (!destination) { report(row.subject + ' · Original position unavailable.'); continue }
      const result = await useAppStore.getState().composeSurveyTabs({ requestId: mintObjectId(), sources: [row.source], target: destination.target, surveyGroupId: null })
      if (result.outcome === 'moved') complete(row.source)
      else if (result.outcome === 'unknown' || result.outcome === 'partial') { review(result.requestId); return }
      else report(row.subject + ' · ' + (result.issue || 'Move refused. Review this selection.'))
    }
  }
  return <>
    <Dialog.Title className="confirmation-dialog__title">{title}</Dialog.Title>
    <Dialog.Description className="confirmation-dialog__description">
      {detach ? 'Each selected item becomes independent research. Other panels stay in place.'
        : bookmark ? 'Save each page as a .webloc in its original workspace. Only bookmarked pages close. Other panels stay open.'
          : 'Whole Tabs include every panel. Selected pages close individually. Review any drafts and last Agent views separately.'}
    </Dialog.Description>
    <ol className="survey-batch-list">{rows.map((row, index) => <li key={index}>
      <strong>{row.subject}</strong>
      {'item' in row && row.item ? <span>{pageLink(row.item)}</span> : null}
      {row.choices.length > 1 ? <SelectionField label={'Location for ' + row.subject} menuContainer={container} value={choices[index]!}
        triggerLabel={choices[index] ? undefined : 'Choose location…'} options={row.choices}
        onValueChange={value => setChoices(current => current.map((old, i) => i === index ? value : old))} />
        : <span>{row.choices[0]?.label ?? 'Location unavailable · kept in place'}</span>}
    </li>)}</ol>
    <footer className="confirmation-dialog__actions"><Button type="button" onClick={dismiss}>Cancel</Button>
      <Button type="button" variant="secondary" disabled={!ready} onClick={() => void submit().catch(cause => report(presentError(cause)))}>
        {detach ? 'Move out' : bookmark ? 'Bookmark and close' : 'Close selected'}
      </Button></footer>
  </>
}

type Preview = { state: 'waiting' | 'reading' }
  | { state: 'ready'; material: Omit<BrowserMaterial, 'index'> }
  | { state: 'failed'; issue: string }
  | { state: 'excluded' }
type PreviewRow = { page: BatchPage } & Preview

const previewLabels = { waiting: 'Waiting', reading: 'Reading…', ready: 'Ready', failed: 'Failed', excluded: 'Excluded' }
const PagePreview = memo(function PagePreview({ row, number, change }: {
  row: PreviewRow; number: number | undefined; change(page: BatchPage, preview: Preview): void
}) {
  const title = pageName(row.page)
  const retry = row.state === 'excluded' ? 'Include again' : 'Retry'
  return <li value={number} className={row.state === 'excluded' ? 'survey-derive-excluded' : undefined}>
    <div className="survey-derive-row"><strong>{title}</strong><span>{previewLabels[row.state]}</span></div>
    <span>{pageLink(row.page)}</span>
    {row.state === 'ready' && row.material.excerpt ? <p>{row.material.excerpt}</p> : null}
    {row.state === 'failed' ? <p className="survey-derive-issue">{row.issue}</p> : null}
    {row.state === 'failed' || row.state === 'excluded' ? <div className="survey-derive-recovery">
      <Button aria-label={retry + ' ' + title} onClick={() => change(row.page, { state: 'waiting' })}>{retry}</Button>
      {row.state === 'failed' ? <Button aria-label={'Exclude ' + title}
        onClick={() => change(row.page, { state: 'excluded' })}>Exclude</Button> : null}
    </div> : null}
  </li>
})

function Derive({ batch, container, dismiss, notice, report }: Props & { container: HTMLElement | null }) {
  const [rows, setRows] = useState<PreviewRow[]>(() => batchPages(batch.sources).map(page => ({ page, state: 'waiting' })))
  const count = rows.filter(row => row.state !== 'excluded').length
  const actions = useMemo(() => browserActions(count), [count])
  const [action, setAction] = useState(actions[0])
  const [target, setTarget] = useState<ExistingAgentTarget | null>(null)
  const [issue, setIssue] = useState(''), submitted = useRef(false)
  const excerpts = action && action.inputConditions?.scope !== 'references'
  const eligible = actions.some(entry => entry.id === action?.id)
  const ready = rows.filter(row => row.state === 'ready').length
  const failed = rows.filter(row => row.state === 'failed').length
  // A retry above the current read must not interrupt it or read a ready page again.
  const reading = rows.find(row => row.state === 'reading')?.page ?? rows.find(row => row.state === 'waiting')?.page
  const update = useCallback((page: BatchPage, preview: Preview) => {
    if (preview.state === 'excluded' || preview.state === 'waiting') setIssue('')
    setRows(previous => previous.map(row => row.page === page ? { page, ...preview } : row))
  }, [])
  useEffect(() => {
    if (excerpts === undefined || !reading) return
    let current = true
    update(reading, { state: 'reading' })
    void readBrowserPage(reading, excerpts).then(
      material => { if (current) update(reading, { state: 'ready', material }) },
      cause => { if (current) update(reading, { state: 'failed', issue: presentError(cause) }) }
    )
    return () => { current = false }
  }, [reading, excerpts, update])

  function chooseAction(id: string) {
    const next = actions.find(entry => entry.id === id)
    if (!next || next.id === action?.id) return
    if ((next.inputConditions?.scope !== 'references') !== excerpts)
      setRows(previous => previous.map(row => row.state === 'excluded' ? row : { page: row.page, state: 'waiting' }))
    setAction(next); setIssue(''); setTarget(null)
  }
  function send() {
    if (submitted.current || !target || !action || !eligible || ready !== count) return
    try {
      const material: BrowserMaterial[] = []
      for (const row of rows) {
        if (row.state !== 'ready') continue
        try { checkPage(row.page) }
        catch (cause) { update(row.page, { state: 'failed', issue: presentError(cause) }); continue }
        material.push({ index: material.length + 1, ...row.material })
      }
      if (material.length !== count) return
      if (!browserActions(count).some(entry => JSON.stringify(entry) === JSON.stringify(action)))
        throw new Error('This action changed. Reopen Derive to review the new instructions.')
      const recipient = agentFor(target)
      const destination = recipient.name + ' · ' + target.hostId + ' / ' + target.sessionId
      const prompt = browserPrompt(action, material)
      submitted.current = true
      const result = handoffAgentTask(target, { prompt }, failure => report(destination + ' · ' + failure.detail), [], action.allowedExecutorIds)
      if (result.state !== 'queued') {
        submitted.current = result.state === 'unconfirmed' || result.state === 'retained'
        setIssue(destination + ' · ' + (result.detail || 'Could not queue the request.'))
        return
      }
      notice(action.label + ' queued for ' + destination + ' · ' + count + (count === 1 ? ' page' : ' pages'))
      dismiss()
    } catch (cause) { setIssue(presentError(cause)) }
  }
  let citation = 0
  const { minItems = 1, maxItems } = action?.inputConditions ?? {}
  const limitIssue = !count ? 'Include a page to continue.'
    : count < minItems ? 'This action needs at least ' + minItems + ' pages. Include more pages or choose another action.'
    : maxItems && count > maxItems ? 'This action accepts at most ' + maxItems + (maxItems === 1 ? ' page.' : ' pages.') + ' Choose another action.'
    : 'This action changed. Reopen Derive to review the new instructions.'
  return <>
    <Dialog.Title className="confirmation-dialog__title">Derive from Browser pages</Dialog.Title>
    <Dialog.Description className="confirmation-dialog__description">Review the material and choose an Agent.</Dialog.Description>
    {action ? <>
      <SelectionField label="Derive action" menuContainer={container} value={action.id} missingOptionLabel={action.label}
        options={actions.map(entry => ({ value: entry.id, label: entry.label }))} onValueChange={chooseAction} />
      <p className="confirmation-dialog__description">{action.instruction}</p>
      <ExistingAgentField sources={[]} language="en" busy={false} target={target} onSelect={value => { setTarget(value); setIssue('') }}
        container={container} allowedExecutorIds={action.allowedExecutorIds} />
      <div className="confirmation-dialog__subject survey-derive-summary">
        <span>{excerpts ? 'Links and page excerpts' : 'Links only'}</span>
        <span role="status">{ready} of {count} ready{failed ? ' · ' + failed + ' failed' : ''}{rows.length > count ? ' · ' + (rows.length - count) + ' excluded' : ''}</span>
      </div>
      <ol className="survey-batch-list">{rows.map((row, index) => <PagePreview key={index} row={row}
        number={row.state === 'excluded' ? undefined : ++citation} change={update} />)}</ol>
      {!eligible ? <p className="surface-inline-error" role="alert">{limitIssue}</p> : null}
    </> : <p role="status">Enable Browser pages for a matching action in Settings.</p>}
    {issue ? <p className="surface-inline-error" role="alert">{issue}</p> : null}
    <footer className="confirmation-dialog__actions"><Button type="button" onClick={dismiss}>Cancel</Button>
      <Button type="button" variant="secondary" disabled={!target || !eligible || ready !== count || submitted.current} onClick={send}>Send to Agent</Button></footer>
  </>
}
