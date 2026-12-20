import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { useAppStore } from '../store'
import { batchPages, browserActions, browserPrompt, checkPage, closeRows, closeSteps, pageLink, readBrowserMaterial, sourceName,
  type BatchPage, type BrowserMaterial } from '../lib/survey-batch'
import { handoffAgentTask } from '../lib/agent-task-handoff'
import type { ExistingAgentTarget } from '../lib/session-presentation'
import type { CloseStep } from '../hooks/useWorkbenchTabsClose'
import { surveyCompositionDestinations } from '../lib/survey-composition-destinations'
import type { SurveyCompositionSource } from '../lib/survey-tab-composition'
import { ExistingAgentField } from './ExistingAgentField'
import { SelectionField } from './SelectionField'
import { DocumentOverlayPortal } from './WindowOverlayHost'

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

function Derive({ batch, container, dismiss, notice, report }: Props & { container: HTMLElement | null }) {
  const [pages] = useState<BatchPage[]>(() => batchPages(batch.sources))
  const [actions] = useState(() => browserActions(pages.length))
  const [id, setId] = useState(actions[0]?.id ?? '')
  const action = actions.find(entry => entry.id === id)
  const [target, setTarget] = useState<ExistingAgentTarget | null>(null)
  const [preview, setPreview] = useState<{ material: BrowserMaterial[]; issues: string[] } | null>(null)
  const [issue, setIssue] = useState(''), submitted = useRef(false)
  const excerpts = action?.inputConditions?.scope !== 'references'
  useEffect(() => {
    if (!action) return
    let current = true
    void readBrowserMaterial(pages, excerpts).then(result => { if (current) setPreview(result) })
    return () => { current = false }
  }, [action, pages, excerpts])
  function send() {
    if (submitted.current || !target || !action || preview?.material.length !== pages.length) return
    try {
      pages.forEach(checkPage)
      if (!browserActions(pages.length).some(entry => JSON.stringify(entry) === JSON.stringify(action)))
        throw new Error('This action changed. Reopen Derive to review the new instructions.')
      submitted.current = true
      const result = handoffAgentTask(target, { prompt: browserPrompt(action, preview.material) }, failure => report(failure.detail), [], action.allowedExecutorIds)
      if (result.state !== 'queued') { submitted.current = false; setIssue(result.detail || 'Could not queue the request.'); return }
      notice(action.label + ' queued for the selected Agent.')
      dismiss()
    } catch (cause) { setIssue(presentError(cause)) }
  }
  return <>
    <Dialog.Title className="confirmation-dialog__title">Derive from Browser pages</Dialog.Title>
    <Dialog.Description className="confirmation-dialog__description">{pages.length} {pages.length === 1 ? 'page' : 'pages'} · Only Browser actions matching this selection are shown.</Dialog.Description>
    {action ? <>
      <SelectionField label="Derive action" menuContainer={container} value={id} options={actions.map(entry => ({ value: entry.id, label: entry.label }))}
        onValueChange={value => { if (value !== id) { setId(value); setPreview(null); setIssue(''); setTarget(null) } }} />
      <p className="confirmation-dialog__description">{action.instruction}</p>
      <ExistingAgentField sources={[]} language="en" busy={false} target={target} onSelect={setTarget} container={container} allowedExecutorIds={action.allowedExecutorIds} />
      <p className="confirmation-dialog__subject">{excerpts ? 'Links and page excerpts' : 'Links only'}</p>
      {preview ? <ol className="survey-batch-list">{preview.material.map(item => <li key={item.index}>
        <strong>{item.title}</strong><span>{item.url}</span>{item.excerpt ? <p>{item.excerpt}</p> : null}
      </li>)}</ol> : <p role="status">Reading pages…</p>}
      {preview?.issues.map((text, index) => <p className="surface-inline-error" role="alert" key={index}>{text}</p>)}
    </> : <p role="status">Enable Browser pages for a matching action in Settings.</p>}
    {issue ? <p className="surface-inline-error" role="alert">{issue}</p> : null}
    <footer className="confirmation-dialog__actions"><Button type="button" onClick={dismiss}>Cancel</Button>
      <Button type="button" variant="secondary" disabled={!target || !action || preview?.material.length !== pages.length} onClick={send}>Send to Agent</Button></footer>
  </>
}
