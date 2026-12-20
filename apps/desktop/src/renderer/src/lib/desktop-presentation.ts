import type { FocusAgentTarget } from './focus-agent-navigation'
import type { NoteResource } from '@agentmux/core/notebook-catalog'
import { noteProvenanceResourceKey } from '@agentmux/core/note-provenance'
import { workbenchDocuments, workbenchDocumentIdentity, originalWorkbenchHost, workbenchDocumentVisible, isWorkbenchSurfaceDetached, workbenchSurfaceDocument, type WorkbenchSurface } from './workbench-window-registry'
import type { AgentMuxDesktopFocusTarget, AgentMuxDesktopFloating, AgentMuxDesktopInput, AgentMuxDesktopObservation,
  AgentMuxDesktopOverlays, AgentMuxDesktopPresentation, AgentMuxDesktopSelection, AgentMuxDesktopSpaceSelection } from '@agentmux/core'
import type { WorkbenchTab } from './workbench-tabs'
import { workbenchRegionProjectionSlotId } from './workbench-projection'
import { surveyPageOwner } from './survey-page-references'

export type DesktopAppPresentationOwner = {
  loading: boolean
  overlays: { settings: boolean; quickSwitcher: boolean }
  settings?: { sectionIds: readonly string[]; open(sectionId: string, hostId?: string): void; close(): void; read(): { sectionId: string; visible: boolean; hostId?: string | null } | null }
  survey?: { select(target: Extract<AgentMuxDesktopFocusTarget, { kind: 'survey' }>): void }
  focusWorkface?: { reveal(expected: AgentMuxDesktopSpaceSelection, intent: 'selection' | 'surface-return'): boolean }
  /** The existing Space content slot may cover its retained main workface. */
  contentExpanded?: boolean
  floating: { state: 'closed' | 'preview' | 'pinned'; topicId: string | null; tabId: string | null; regionId?: string | null } | null
}
// The original App supplies its committed local facts. This is one reader, not a second router,
// overlay store, floating state, or View registry. Reading never mounts or initializes an owner.
let appReader: (() => DesktopAppPresentationOwner) | null = null
const commitListeners = new Set<() => void>()
export function installDesktopPresentationOwner(read: () => DesktopAppPresentationOwner): () => void {
  appReader = read
  return () => { if (appReader === read) appReader = null }
}
export function desktopPresentationCommitted(): void {
  for (const listener of commitListeners) listener()
}

/** Explicit navigation contributes presentation intent to the original App, never to an observer. */
export function requestDesktopFocusWorkfaceReveal(expected: AgentMuxDesktopSpaceSelection, intent: 'selection' | 'surface-return' = 'selection'): boolean {
  return appReader?.()?.focusWorkface?.reveal(expected, intent) ?? false
}

/** Overlay control comes from the App owner; it does not require a DOM presentation probe. */
export function readDesktopOverlays(): AgentMuxDesktopOverlays {
  const owner = typeof document === 'undefined' ? null : appReader?.() ?? null
  if (!owner) return unknownOverlays()
  const page = owner.settings?.read()
  return { provenance: 'observed', ...owner.overlays, ...(owner.settings ? { settingsPage: {
    sectionIds: [...owner.settings.sectionIds], sectionId: page?.sectionId ?? null, visible: page?.visible ?? false,
    ...(page?.hostId === undefined ? {} : { hostId: page.hostId })
  } } : {}) }
}

/** Delegate only to the original App router; catalog IDs never come from titles or DOM prose. */
export function requestDesktopSettingsNavigation(sectionId: string | null, hostId?: string): 'requested' | 'unknown-section' | 'unavailable' {
  const settings = appReader?.()?.settings
  if (!settings) return 'unavailable'
  if (sectionId === null) { settings.close(); return 'requested' }
  if (!settings.sectionIds.includes(sectionId)) return 'unknown-section'
  settings.open(sectionId, hostId)
  return 'requested'
}

/** The App's original Survey navigator owns its occurrence preference and saved selection. */
export function requestDesktopSurveyNavigation(target: Extract<AgentMuxDesktopFocusTarget, { kind: 'survey' }>): void {
  const survey = appReader?.()?.survey
  if (!survey) throw new Error('The original Survey navigator is unavailable. Existing pages, references and input are kept.')
  survey.select(target)
}

export function desktopElementVisible(element: HTMLElement | null): boolean {
  if (!element?.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  const style = element.ownerDocument.defaultView!.getComputedStyle(element)
  const rect = element.getBoundingClientRect()
  // Native text carriers may have no painted area while participating in the visible layout.
  const laidOutText = Boolean((element as HTMLElement & { editContext?: unknown }).editContext) && element.getClientRects().length > 0
  return style.display !== 'none' && style.visibility !== 'hidden' && (rect.width > 0 && rect.height > 0 || laidOutText)
}
/** Only an original mounted selected card can confirm the requested Agent. No title or MRU is read. */
export function readFocusAgentPresentation(target: FocusAgentTarget | null): AgentMuxDesktopObservation['focus']['agent'] {
  if (!target) return null
  const pending = { hostId: target.hostId, agentSessionId: target.agentSessionId, presentationSessionId: null, state: 'unconfirmed' as const }
  if (typeof document === 'undefined') return pending
  const matches = [...document.querySelectorAll<HTMLElement>('[data-focus-agent-selected="true"]')].filter(slot =>
    slot.dataset.focusAgentHost === target.hostId && slot.dataset.focusAgentSession === target.agentSessionId)
  if (matches.length !== 1) return pending
  const slot = matches[0]!, rect = slot.getBoundingClientRect()
  let top = 0, left = 0, right = document.documentElement.clientWidth, bottom = document.documentElement.clientHeight
  // The selected card can sit in a retained reader, a lane scrollport or a narrow
  // Focus workface. Intersect the original clipping owners; its own box is not a viewport.
  for (let parent = slot.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent), clip = parent.getBoundingClientRect()
    if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
    if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
  }
  const visible = desktopElementVisible(slot) && slot.dataset.focusCardBody === 'mounted' &&
    right > left && bottom > top && rect.bottom > top && rect.top < bottom && rect.right > left && rect.left < right &&
    !appReader?.().overlays.settings && !appReader?.().overlays.quickSwitcher
  return { hostId: target.hostId, agentSessionId: target.agentSessionId,
    presentationSessionId: slot.dataset.focusPresentationSession ?? null, state: visible ? 'visible' : 'hidden' }
}
function visibleEmptyZone(main: HTMLElement | null, zoneId: string): HTMLElement | null {
  if (!main) return null
  let match: HTMLElement | null = null
  for (const zone of main.querySelectorAll<HTMLElement>('[data-desktop-zone-id]')) {
    if (zone.dataset.desktopZoneId !== zoneId || !desktopElementVisible(zone)) continue
    if (match) return null
    match = zone
  }
  return match
}

function matchesPrimaryRegion(region: HTMLElement, tab: WorkbenchTab, reference: {
  displayWorkspaceId: string; groupId: string; tabId: string; regionId: string
}): boolean {
  const native = region.closest<HTMLElement>('.retained-workbench-region')
  if (native) return native.dataset.workbenchRegionReference === workbenchRegionProjectionSlotId('primary', reference)
  const primary = region.closest<HTMLElement>('[data-workbench-primary-tab-id]')
  return primary?.dataset.workbenchPrimaryTabId === tab.id && Object.keys(tab.regions).some(regionId =>
    primary.dataset.workbenchPrimaryReference === workbenchRegionProjectionSlotId('primary', { ...reference, regionId }))
}

/** Read the original View's committed occurrence, independently of secondary DOM order. */
function primaryRegion(selection: AgentMuxDesktopSelection['space'], tabs: Readonly<Record<string, WorkbenchTab>>): HTMLElement | null {
  if (!selection?.tabId || !selection.regionId || !selection.groupId) return null
  const tab = tabs[selection.tabId]
  if (!tab || !Object.hasOwn(tab.regions, selection.regionId)) return null
  const reference = { displayWorkspaceId: selection.workspaceId, groupId: selection.groupId,
    tabId: selection.tabId, regionId: selection.regionId }
  const selectedRegionId = selection.regionId
  const matches = [...new Set([document, ...workbenchDocuments()])].flatMap(doc => Array.from(doc.querySelectorAll<HTMLElement>(`[data-workbench-region-id="${CSS.escape(selectedRegionId)}"]`)))
    .filter(region => matchesPrimaryRegion(region, tab, reference))
  return matches.length === 1 ? matches[0]! : null
}

/** A renderer or receipt can qualify only the same committed original Region. */
export function desktopSpacePrimaryRegionMatches(region: HTMLElement | null, selection: AgentMuxDesktopSelection['space'],
  tabs: Readonly<Record<string, WorkbenchTab>>): boolean {
  if (!region || !selection?.tabId || !selection.groupId || !selection.regionId ||
    region.dataset.workbenchRegionId !== selection.regionId) return false
  const tab = tabs[selection.tabId]
  return Boolean(tab?.regions[selection.regionId] && matchesPrimaryRegion(region, tab,
    { displayWorkspaceId: selection.workspaceId, groupId: selection.groupId, tabId: selection.tabId, regionId: selection.regionId }))
}
function browserModulePending(region: HTMLElement | null): boolean {
  return Boolean(region?.hasAttribute('data-workbench-region-id') && region.querySelector('[data-browser-module-pending]'))
}
const unknownInput = (): AgentMuxDesktopInput => ({ provenance: 'unknown', scope: 'unknown', ownerKind: null,
  tabId: null, regionId: null, sessionId: null, connected: null, visible: null, inert: null })
const unknownOverlays = (): AgentMuxDesktopOverlays => ({ provenance: 'unknown', settings: null, quickSwitcher: null })
export type DesktopInputCapture = { element: HTMLElement | null; fact: AgentMuxDesktopInput }

export type DesktopComposerInputOwner = { tabId: string; regionId: string; sessionId: string }
const composerInputOwners = new WeakMap<HTMLElement, DesktopComposerInputOwner>()

/** The selected Source's ref commits on the actual shared Composer, outside its original Region. */
export function registerDesktopComposerInput(surface: HTMLElement, owner: DesktopComposerInputOwner): () => void {
  composerInputOwners.set(surface, owner)
  return () => {
    if (composerInputOwners.get(surface) === owner) composerInputOwners.delete(surface)
  }
}

/** One actual activeElement and its exact projection; no value, draft, selection text or bytes. */
export function captureDesktopInput(tabs: Readonly<Record<string, WorkbenchTab>>): DesktopInputCapture {
  if (typeof document === 'undefined') return { element: null, fact: unknownInput() }
  const focused = [...new Set([document, ...workbenchDocuments()])].filter(doc => doc.hasFocus())
  if (focused.length !== 1) return { element: null, fact: unknownInput() }
  const inputDocument = focused[0]!, identity = workbenchDocumentIdentity(inputDocument)
  const windowFact = identity ? { windowId: identity.windowId, documentGeneration: identity.documentGeneration } : {}
  const element = inputDocument.activeElement?.nodeType === 1 ? inputDocument.activeElement as HTMLElement : null
  const acceptsText = element && (element.isContentEditable || element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' ||
    Boolean((element as HTMLElement & { editContext?: unknown }).editContext))
  if (!element || element === inputDocument.body || !acceptsText) return { element: null, fact: { ...unknownInput(), provenance: 'observed', scope: 'none', ...windowFact } }
  const floating = Boolean(element.closest('[data-pmo-teams-topic-floating]'))
  const overlay = Boolean(element.closest('[role="dialog"], .settings-page')) && !floating
  const ownerKind = element.closest('.xterm') ? 'terminal' : element.closest('.composer__editor') ? 'composer'
    : element.closest('.monaco-editor') ? 'editor' : overlay ? 'dialog' : 'other'
  const composer = ownerKind === 'composer' ? element.closest<HTMLElement>('.composer') : null
  const owner = composer ? composerInputOwners.get(composer) : undefined
  const bound = owner && tabs[owner.tabId]?.regions[owner.regionId]
  const matchedOwner = owner && bound?.kind === 'agent' && bound.sessionId === owner.sessionId ? owner : null
  const regionId = owner ? matchedOwner?.regionId ?? null
    : element.closest<HTMLElement>('[data-workbench-region-id]')?.dataset.workbenchRegionId ?? null
  const tabId = owner ? matchedOwner?.tabId ?? null : element.closest<HTMLElement>('[data-workbench-tab-id]')?.dataset.workbenchTabId ??
    (regionId ? Object.values(tabs).find(tab => Object.hasOwn(tab.regions, regionId))?.id : null) ?? null
  const surface = tabId && regionId ? tabs[tabId]?.regions[regionId] : undefined
  return { element, fact: { provenance: 'observed', scope: floating ? 'floating' : overlay ? 'overlay' : identity && inputDocument !== document ? 'window' : 'main', ...windowFact,
    ownerKind, tabId, regionId, sessionId: surface?.kind === 'agent' || surface?.kind === 'terminal' ? surface.sessionId : null,
    connected: element.isConnected, visible: desktopElementVisible(element), inert: Boolean(element.closest('[inert]')) } }
}

function observeFloating(owner: DesktopAppPresentationOwner | null, tabs: Readonly<Record<string, WorkbenchTab>>): AgentMuxDesktopFloating {
  if (!owner?.floating) return { provenance: 'unknown', state: 'unknown', topicId: null, tabId: null, regionId: null, sessionId: null, presentation: 'unknown' }
  const { state, topicId, tabId } = owner.floating
  const tab = tabId ? tabs[tabId] : undefined
  const regionId = owner.floating.regionId ?? null
  const surface = regionId ? tab?.regions[regionId] : undefined
  const panel = document.querySelector<HTMLElement>('[data-pmo-teams-topic-floating]')
  const region = regionId ? Array.from(panel?.querySelectorAll<HTMLElement>(`[data-workbench-region-id=${CSS.escape(regionId)}]`) ?? []).find(element => {
    const slot = element.closest<HTMLElement>('[data-workbench-tab-id], [data-workbench-primary-tab-id]')
    return (slot?.dataset.workbenchTabId ?? slot?.dataset.workbenchPrimaryTabId) === tabId && desktopElementVisible(element)
  }) ?? null : null
  return { provenance: 'observed', state, topicId, tabId, regionId,
    sessionId: surface?.kind === 'agent' || surface?.kind === 'terminal' ? surface.sessionId : null,
    presentation: state === 'closed' ? 'hidden' : !tab || !surface ? 'unknown'
      : desktopElementVisible(panel) && Boolean(region && panel?.contains(region) && desktopElementVisible(region)) ? 'visible' : 'pending' }
}

/** Freeze the original document. A return or restart during a request cannot confirm its replacement. */
export function desktopSurfaceWindow(surface: WorkbenchSurface | undefined) {
  if (!surface || !isWorkbenchSurfaceDetached(surface)) return null
  const doc = workbenchSurfaceDocument(surface)
  return { surface, doc, identity: workbenchDocumentIdentity(doc) }
}
function mountedSurfaceContent(main: HTMLElement | null, surface: AgentMuxDesktopSelection['surface'],
  focusView: AgentMuxDesktopSelection['focusView']) {
  if (!main) return null
  if (surface === 'focus') {
    const selector = `[data-desktop-focus-view="${focusView}"]`
    const views = [...(main.matches(selector) ? [main] : []), ...main.querySelectorAll<HTMLElement>(selector)]
      .filter(element => desktopElementVisible(element) && !element.closest('[data-pmo-teams-topic-floating]'))
    return views.length === 1 ? views[0]! : null
  }
  const selector = surface === 'human-context' ? '[data-human-context-view]'
    : surface === 'goals' ? '[data-desktop-goals-view]'
    : surface === 'survey' || surface === 'recall' ? `[data-knowledge-surface="${surface}"]` : null
  return selector && !main.matches(selector) ? main.querySelector<HTMLElement>(selector) : main
}

/** A selected module can still be covered, detached or showing only its loading notice. */
export function desktopMainSurfaceVisible(surface: AgentMuxDesktopSelection['surface'], focusView: AgentMuxDesktopSelection['focusView']) {
  const main = document.querySelector<HTMLElement>(`[data-desktop-surface="${surface}"]`)
  return desktopElementVisible(main) && desktopElementVisible(mountedSurfaceContent(main, surface, focusView))
}

export function readDesktopPresentation(selection: AgentMuxDesktopSelection, tabs: Readonly<Record<string, WorkbenchTab>>,
  independent?: ReturnType<typeof desktopSurfaceWindow>):
  Pick<AgentMuxDesktopObservation, 'presentation' | 'floating' | 'overlays' | 'input'> {
  const owner = typeof document === 'undefined' ? null : appReader?.() ?? null
  const overlays = readDesktopOverlays()
  const blockers: AgentMuxDesktopPresentation['blockers'] = []
  if (overlays.settings) blockers.push('settings')
  if (overlays.quickSwitcher) blockers.push('quick-switcher')
  const surface = independent?.surface ?? selection.surface
  const survey = surface === 'survey' ? selection.survey : null
  const pageOwner = survey && 'kind' in survey ? surveyPageOwner(tabs, survey) : undefined
  const { tabId = null, regionId = null } = surface === 'space' ? selection.space ?? {}
    : survey ? 'kind' in survey ? survey.presentation ?? { tabId: pageOwner?.tab.id ?? null, regionId: survey.regionId } : survey.active ?? {} : {}
  const windowTarget = owner && surface === 'space' && regionId ? primaryRegion(selection.space, tabs) : null
  const windowIdentity = windowTarget && windowTarget.ownerDocument !== document ? workbenchDocumentIdentity(windowTarget.ownerDocument) : null
  if (windowIdentity || independent) blockers.length = 0
  const currentWindow = independent?.identity && workbenchDocumentIdentity(independent.doc) === independent.identity && workbenchSurfaceDocument(independent.surface) === independent.doc
  const base = { tabId, regionId, blockers, ...(independent && currentWindow ? { surface: independent.surface, ...independent.identity } : {}) }
  let presentation: AgentMuxDesktopPresentation = { ...base, provenance: 'unknown', state: 'unknown' }
  if (owner) {
    if (owner.loading) presentation = { ...base, provenance: 'observed', state: 'pending' }
    else if (windowIdentity && desktopElementVisible(windowTarget)) presentation = { ...base, ...windowIdentity, provenance: 'observed', state: browserModulePending(windowTarget) ? 'pending' : 'window' }
    else if (blockers.length || surface === 'space' && owner.contentExpanded) presentation = { ...base, provenance: 'observed', state: 'covered' }
    else {
      const main = independent ? currentWindow && workbenchDocumentVisible(independent.doc)
        ? originalWorkbenchHost({ kind: 'surface', surface: independent.surface })?.host.querySelector<HTMLElement>(`[data-knowledge-surface="${independent.surface}"]`) ?? null : null
        : document.querySelector<HTMLElement>(`[data-desktop-surface="${surface}"]`)
      const mountedSurface = mountedSurfaceContent(main, surface, selection.focusView)
      const surveyRegions = survey && regionId && tabId ? Array.from(mountedSurface?.querySelectorAll<HTMLElement>('[data-workbench-region-id]') ?? []).filter(region =>
        region.dataset.workbenchRegionId === regionId && desktopElementVisible(region) &&
        (region.closest<HTMLElement>('[data-workbench-primary-tab-id]')?.dataset.workbenchPrimaryTabId ??
          region.closest<HTMLElement>('[data-workbench-tab-id]')?.dataset.workbenchTabId) === tabId) : []
      const target = survey && regionId ? surveyRegions.length === 1 ? surveyRegions[0]! : null : surface !== 'space' ? mountedSurface : regionId ? primaryRegion(selection.space, tabs)
        : selection.space?.zoneId ? visibleEmptyZone(main, selection.space.zoneId) : selection.space ? null : main
      const borrowed = surface === 'space' && target?.closest('[data-pmo-teams-topic-floating]')
      const exactGoal = surface !== 'goals' || !selection.goalId ||
        Boolean(mountedSurface?.querySelector(`[data-goal-detail-id="${CSS.escape(selection.goalId)}"]`))
      presentation = { ...base, provenance: 'observed', state: browserModulePending(target) ? 'pending' : borrowed && desktopElementVisible(target) ? 'floating'
        : desktopElementVisible(main) && desktopElementVisible(target) && Boolean(target && main?.contains(target)) && exactGoal ? independent ? 'window' : 'main-visible' : 'pending' }
    }
  }
  return { presentation, floating: observeFloating(owner, tabs), overlays, input: captureDesktopInput(tabs).fact }
}

/** Only the visible original Note editor in the selected Recall Region can confirm a link. */
export function readRecallLinkPresentation(target: NonNullable<AgentMuxDesktopPresentation['recall']>, resource: NoteResource,
  selection: { active?: { regionId: string } | null } | null | undefined): AgentMuxDesktopPresentation['recall'] | null {
  if (typeof document === 'undefined' || !selection?.active) return null
  const doc = workbenchSurfaceDocument('recall')
  const pages = [...doc.querySelectorAll<HTMLElement>('[data-knowledge-surface="recall"] [data-recall-note-id]')]
  const resourceKey = noteProvenanceResourceKey(resource)
  const matches = pages.filter(element => element.dataset.recallNoteId === target.noteId &&
    element.dataset.recallResource === resourceKey &&
    element.closest<HTMLElement>('[data-workbench-region-id]')?.dataset.workbenchRegionId === selection.active!.regionId &&
    desktopElementVisible(element))
  if (matches.length !== 1) return null
  const page = matches[0]!
  if (target.blockId !== undefined && page.dataset.recallRevealedBlock !== target.blockId) return null
  return { libraryId: target.libraryId, noteId: target.noteId, ...(target.blockId === undefined ? {} : { blockId: target.blockId }) }
}

/** Presentation confirmation only; object/role qualification stays with the original Mote owners. */
export function readMoteGroupPresentation(groupId: string): AgentMuxDesktopPresentation['moteGroup'] | null {
  if (typeof document === 'undefined' || appReader?.().overlays.settings || appReader?.().overlays.quickSwitcher) return null
  const panel = document.querySelector<HTMLElement>('[data-pmo-teams-topic-floating]:popover-open')
  const group = panel?.querySelector<HTMLElement>('[data-mote-group-id]')
  return group?.dataset.moteGroupId === groupId && desktopElementVisible(group) ? { groupId } : null
}

export function readMoteLinkPresentation(target: { spaceId: string; eventId?: string }): AgentMuxDesktopPresentation['mote'] | null {
  if (typeof document === 'undefined') return null
  const frames = [...document.querySelectorAll<HTMLElement>('[data-mote-space-id]')].filter(frame =>
    frame.dataset.moteSpaceId === target.spaceId && desktopElementVisible(frame))
  if (frames.length !== 1) return null
  const frame = frames[0]!, spaceId = frame.dataset.moteSpaceId!
  if (target.eventId === undefined) return frame.dataset.motePage === 'discussion' ? { spaceId, page: 'discussion', eventId: null } : null
  if (frame.dataset.motePage !== 'threads') return null
  const thread = [...frame.querySelectorAll<HTMLElement>('[data-mote-work-thread]')]
    .find(thread => thread.dataset.moteWorkThread === target.eventId && desktopElementVisible(thread))
  return thread ? { spaceId, page: 'threads', eventId: thread.dataset.moteWorkThread! } : null
}


/** Observe only the original mounted reading section intersecting its actual clipping owners. */
export function readGoalReadingPresentation(target: { goalId: string; runtimeId?: string; namespace?: string; section?: 'plan'; nodeId?: string }): AgentMuxDesktopPresentation['goal'] | null {
  if (typeof document === 'undefined' || appReader?.().overlays.settings || appReader?.().overlays.quickSwitcher) return null
  const readingSection = target.nodeId === undefined ? target.section : 'plan'
  const matches = [...document.querySelectorAll<HTMLElement>('[data-goal-reading-section]')].filter(element =>
    element.dataset.goalReadingId === target.goalId && (target.runtimeId === undefined || element.dataset.goalReadingRuntime === target.runtimeId && element.dataset.goalReadingNamespace === target.namespace) &&
    (readingSection === undefined || element.dataset.goalReadingSection === readingSection) && desktopElementVisible(element))
  const intersects = (element: HTMLElement) => {
    if (!desktopElementVisible(element)) return false
    const rect = element.getBoundingClientRect()
    let top = 0, left = 0, right = document.documentElement.clientWidth, bottom = document.documentElement.clientHeight
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent), clip = parent.getBoundingClientRect()
      if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
      if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
    }
    return right > left && bottom > top && rect.bottom > top && rect.top < bottom && rect.right > left && rect.left < right
  }
  const visible = matches.filter(element => intersects(element) && (element.dataset.goalReadingSection !== 'plan' ||
    [...element.querySelectorAll<HTMLElement>('[data-goal-plan-node], [data-goal-plan-origin]')].some(node =>
      (target.nodeId === undefined || node.dataset.goalPlanNode === target.nodeId && node.querySelector('[aria-expanded="true"]') !== null) && intersects(node))))
  const element = visible[0], section = element?.dataset.goalReadingSection
  if (!element || !['overview', 'plan', 'activity'].includes(section ?? '') || visible.some(other => other.dataset.goalReadingId !== element.dataset.goalReadingId || other.dataset.goalReadingRuntime !== element.dataset.goalReadingRuntime || other.dataset.goalReadingNamespace !== element.dataset.goalReadingNamespace)) return null
  return { goalId: target.goalId, runtimeId: element.dataset.goalReadingRuntime || null, namespace: element.dataset.goalReadingNamespace || null, ...(target.nodeId === undefined ? {} : { nodeId: target.nodeId }), section: section as 'overview' | 'plan' | 'activity' }
}

/** Only an in-flight cold navigation listens. No steady observer, output scan or polling loop. */
export async function awaitDesktopPresentation(ready: () => boolean, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return
  await new Promise<void>(resolve => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      commitListeners.delete(check)
      document.removeEventListener('focusin', check)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const check = (): void => { if (ready()) finish() }
    const deadline = setTimeout(finish, 700)
    commitListeners.add(check)
    document.addEventListener('focusin', check)
    signal?.addEventListener('abort', finish, { once: true })
    requestAnimationFrame(() => requestAnimationFrame(check))
  })
}

export function desktopInputPreserved(before: DesktopInputCapture, after: DesktopInputCapture): boolean {
  return before.element !== null && before.element === after.element &&
    before.fact.provenance === 'observed' && after.fact.provenance === 'observed' &&
    after.fact.connected === true && after.fact.visible === true && after.fact.inert === false &&
    before.fact.windowId === after.fact.windowId && before.fact.documentGeneration === after.fact.documentGeneration &&
    before.fact.scope === after.fact.scope && before.fact.ownerKind === after.fact.ownerKind &&
    before.fact.tabId === after.fact.tabId && before.fact.regionId === after.fact.regionId && before.fact.sessionId === after.fact.sessionId
}

/** A pending public intent can be overtaken before any matching editor mounts. */
export function observeLaterDesktopInput(accept: (target: HTMLElement) => boolean, cancel: () => void): () => void {
  const documents = new Set([document, ...workbenchDocuments()])
  const original = new Map([...documents].map(doc => [doc, doc.activeElement]))
  const onFocus = (event: FocusEvent): void => {
    const element = event.target as HTMLElement | null
    if (!element?.ownerDocument || element === original.get(element.ownerDocument) ||
      element === element.ownerDocument.body || element === element.ownerDocument.documentElement || accept(element)) return
    cancel()
  }
  for (const doc of documents) {
    doc.addEventListener('focusin', onFocus, true)
    doc.addEventListener('pointerdown', cancel, true)
    doc.addEventListener('keydown', cancel, true)
  }
  return () => {
    for (const doc of documents) {
      doc.removeEventListener('focusin', onFocus, true)
      doc.removeEventListener('pointerdown', cancel, true)
      doc.removeEventListener('keydown', cancel, true)
    }
  }
}

export function desktopSpaceInputReceived(input: DesktopInputCapture, selection: AgentMuxDesktopSelection['space'],
  presentation: AgentMuxDesktopPresentation, tabs: Readonly<Record<string, WorkbenchTab>>): boolean {
  const { element, fact } = input
  if (!element || !selection?.tabId || !selection.groupId || !selection.regionId ||
    fact.tabId !== selection.tabId || fact.regionId !== selection.regionId ||
    fact.connected !== true || fact.visible !== true || fact.inert !== false) return false
  const scopeMatches = presentation.state === 'main-visible' && fact.scope === 'main' ||
    presentation.state === 'floating' && fact.scope === 'floating' && fact.ownerKind === 'terminal' ||
    presentation.state === 'window' && fact.scope === 'window' && fact.windowId === presentation.windowId &&
      fact.documentGeneration === presentation.documentGeneration
  if (!scopeMatches) return false
  const region = element.closest<HTMLElement>('[data-workbench-region-id]')
  return desktopSpacePrimaryRegionMatches(region, selection, tabs)
}
