import { useDndContext, useDroppable } from '@dnd-kit/core'
import { SurveyCompositionCheckbox } from './SurveyCompositionCheckbox'
import type { SurveyCompositionSelectionControl, SurveyContentDrag, SurveyTabDrop } from '../lib/survey-composition-drag'
import { surveyContentKey, useSurveyContentDrag } from '../lib/survey-composition-drag'
import { workReferenceHostId } from '../lib/agent-work-mode'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { documentKey, titleWorkbenchSurface, workbenchSurfaces, type WorkbenchTab, fileDocumentKey } from '../lib/workbench-tabs'
import { surveyPageTitle } from '../lib/survey-page-labels'
import { surveyBrowserControl } from '../lib/survey-workface'
import { workbenchTabDisplayName } from '../lib/workbench-tab-presentation'
import { useWorkbenchTabNameMetadata, useWorkbenchTabRecord, useWorkbenchTabSessions } from '../lib/workbench-session-subscriptions'
import { useNoteFileName } from '../lib/note-source-name'
import { tabMarkAgentFactsFor, workbenchTabMarks, workbenchSurfaceMark } from '../lib/workbench-tab-marks'
import { WorkbenchTabMarks } from './WorkbenchTabMarks'
import { useAppStore } from '../store'
import { parseNoteFile } from '../lib/note-knowledge'
import { SurveyTabPreview } from './SurveyTabPreview'
import { ResolvedAgentAvatar } from './AgentAvatar'

const BrowserIcon = semanticIconComponent('object.browser')
const NoteIcon = semanticIconComponent('object.note')
const FileIcon = semanticIconComponent('file.text')
const CloseIcon = semanticIconComponent('action.close')

/** The same Tab naming owner as the workbench, scoped to this Tab's Sessions. */
export function SurveyTabColumn({ tab, hint, zoneId, order, selected, onSelect, onClose, unconfirmedBrowserRegionIds, compositionEnabled = false, selection, active = true }: { tab: WorkbenchTab; hint?: string | undefined; zoneId: string; order: readonly string[]; selected: boolean; onSelect(event: React.MouseEvent): void; onClose(title: string): void; unconfirmedBrowserRegionIds?: ReadonlySet<string> | undefined; compositionEnabled?: boolean; selection?: SurveyCompositionSelectionControl | undefined; active?: boolean }) {
  const reference = { kind: 'tab' as const, tabId: tab.id }
  const { active: dragActive } = useDndContext()
  const source = (dragActive?.data.current as SurveyContentDrag | undefined)?.reference
  const sourceIndex = source?.kind === 'tab' && source.tabId !== tab.id ? order.indexOf(source.tabId) : -1
  const target: SurveyTabDrop = { kind: 'tab-order', zoneId, tabId: tab.id }
  const { setNodeRef, isOver } = useDroppable({ id: JSON.stringify(['survey-tab-order', zoneId, tab.id]),
    data: target, disabled: !compositionEnabled || !active || sourceIndex < 0 })
  const edge = isOver && sourceIndex >= 0 ? sourceIndex < order.indexOf(tab.id) ? 'after' : 'before' : undefined
  const sessions = useWorkbenchTabSessions(tab)
  const metadata = useWorkbenchTabNameMetadata(tab)
  const names = useWorkbenchTabRecord('agentNames', tab)
  const timelines = useWorkbenchTabRecord('timelines', tab)
  const config = useAppStore(state => state.config)
  const surface = titleWorkbenchSurface(tab)
  const document = useAppStore(state => surface.kind === 'file' ? state.documents[fileDocumentKey(surface)] : undefined)
  const noteName = useNoteFileName(surface.kind === 'file' ? surface.workspaceId : undefined, surface.kind === 'file' ? surface.path : undefined)
  const name = workbenchTabDisplayName(tab, sessions, names, timelines, metadata, noteName)
  // A Browser fallback can be the whole URL. Keep user/Agent names and use the
  // ordinary Survey label policy when the page itself supplied the title.
  const pageTitle = surface.kind === 'browser' && !tab.name && (name === surface.url || name === surface.title?.trim())
    ? surveyPageTitle(surface) : name
  const title = hint ? `${pageTitle} · ${hint}` : pageTitle
  const agentFacts = tabMarkAgentFactsFor(sessions, config?.executors, config?.appearance.agentAvatars, config ? workReferenceHostId(config.hosts) : null)
  const marks = workbenchTabMarks(tab, agentFacts)
  const placeholders = new Map(workbenchSurfaces(tab).map(region => {
    const mark = workbenchSurfaceMark(region, agentFacts(region))
    return [region.regionId, mark.kind === 'agent'
      ? <ResolvedAgentAvatar label={mark.providerId} providerId={mark.providerId} executorId={mark.executorId} appearance={mark.appearance} state={mark.status.state} size={16} />
      : <WorkbenchTabMarks marks={[mark]} />]
  }))
  const Icon = surface.kind === 'file' ? document && parseNoteFile(document).status === 'valid' ? NoteIcon : FileIcon : BrowserIcon
  const drag = useSurveyContentDrag(reference, compositionEnabled, { title: hint ? `${hint} · ${pageTitle}` : title, icon: <span className="survey-page-favicon"><Icon size={14} />{surface.kind === 'browser' && surface.faviconDataUrl ? <img src={surface.faviconDataUrl} alt="" /> : null}</span> })
  const customPrimary = surface.kind === 'browser' || surface.kind === 'file'
  const primaryMarks = marks.filter(mark => mark.regionId === surface.regionId)
  const unknown = workbenchSurfaces(tab).some(region => region.kind === 'browser' && surveyBrowserControl(region, Boolean(unconfirmedBrowserRegionIds?.has(region.regionId))) === 'unknown')
  const status = unknown ? 'Page status unconfirmed · open this Tab to check' : undefined
  const revealTitle = (button: HTMLButtonElement) => {
    const label = button.querySelector<HTMLElement>('.survey-tab-label'), text = label?.firstElementChild as HTMLElement | null
    if (!label || !text) return
    const travel = Math.max(0, text.scrollWidth - label.clientWidth)
    label.style.setProperty('--survey-title-travel', `${-travel}px`)
    label.style.setProperty('--survey-title-duration', `${Math.max(1, travel / 28)}s`)
  }
  return <div ref={setNodeRef} className="survey-tab-cell" data-tab-order-edge={edge} data-selectable={Boolean(selection) || undefined} data-content-dragging={drag.isDragging || undefined}>{selection ? <SurveyCompositionCheckbox selection={selection} label={`Select complete Tab: ${title}`} /> : null}<button ref={drag.setNodeRef} {...drag.attributes} {...drag.listeners} data-survey-content-key={surveyContentKey(reference)} type="button" className="survey-tab-column" data-survey-tab-id={tab.id} aria-label={`Show survey tab: ${title}`}
    aria-current={selected ? 'true' : undefined} aria-description={status} title={status ? `${title}\n${status}` : title} onClick={onSelect}
    onPointerEnter={event => revealTitle(event.currentTarget)} onFocus={event => revealTitle(event.currentTarget)}>
    <SurveyTabPreview tab={tab} active={active} placeholders={placeholders}>
    <span className="survey-tab-column__marks" aria-hidden="true">
      {customPrimary ? <span className="survey-page-favicon"><Icon size={16} />{surface.kind === 'browser' && surface.faviconDataUrl
        ? <img key={surface.faviconDataUrl} src={surface.faviconDataUrl} alt="" onError={event => { event.currentTarget.hidden = true }} /> : null}</span> : null}
      {!customPrimary ? <WorkbenchTabMarks marks={primaryMarks} /> : null}
    </span>
    </SurveyTabPreview>
    <span className="survey-tab-label"><span>{pageTitle}</span></span>
    {hint && <span className="survey-tab-hint">{hint}</span>}
    {unknown ? <span className="survey-tab-status" aria-hidden="true">Unconfirmed</span> : null}
  </button><button type="button" className="survey-tab-close" aria-label={`Close survey tab: ${title}`} title={`Close ${title}`}
    onClick={() => onClose(title)}><CloseIcon size={12} /></button></div>
}
