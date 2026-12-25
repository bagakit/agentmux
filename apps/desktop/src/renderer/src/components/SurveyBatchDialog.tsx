import { useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { useAppStore } from '../store'
import { closeRows, closeSteps, pageLink, sourceName } from '../lib/survey-batch'
import type { CloseStep } from '../hooks/useWorkbenchTabsClose'
import { surveyCompositionDestinations } from '../lib/survey-composition-destinations'
import type { SurveyCompositionSource } from '../lib/survey-tab-composition'
import { SelectionField } from './SelectionField'
import { DocumentOverlayPortal } from './WindowOverlayHost'

export type SurveyBatch = { kind: 'close' | 'bookmark' | 'detach'; sources: SurveyCompositionSource[] }
type Props = {
  batch: SurveyBatch; visible: boolean; catalog: AgentMuxSpaceCatalog | null
  dismiss(): void; report(text: string): void
  complete(source: SurveyCompositionSource): void; close(steps: CloseStep[]): void; review(requestId: string): void
}

export function SurveyBatchDialog(props: Props) {
  const { visible, dismiss } = props
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return <Dialog.Root open={visible} onOpenChange={open => { if (!open) dismiss() }}>
    <DocumentOverlayPortal component={Dialog.Portal}><Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="confirmation-dialog dialog-surface survey-batch-dialog" ref={setContainer}>
        <Review {...props} container={container} />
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
