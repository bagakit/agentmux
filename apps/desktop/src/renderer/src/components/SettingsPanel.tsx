import { SearchInput } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import * as DropdownMenu from './HoverDropdownMenu'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BrandIcon } from './BrandIcon'
import { normalizeSettingsNavigationRequest, type SettingsNavigationRequest } from './SettingsNavigation'
import { wasWindowOverlayDismissed } from './WindowOverlayHost'
import { useAppStore } from '../store'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { desktopElementVisible, desktopPresentationCommitted } from '../lib/desktop-presentation'
import { afterCapturePaint, publishCaptureSettings } from '../lib/capture-presentation'
import { ContextHomeProvider } from './settings/context/ContextHome'
import { GoalsPromptDraftProvider } from './settings/GoalsPromptDrafts'
import { NodePublicationObservation } from './settings/NodePublicationObservation'
import { SettingsOverviewPane } from './settings/SettingsOverviewPane'
import { LocalNodeRecoveryDot } from './settings/LocalNodeRecovery'
import { useLocalRuntimeRecovery } from '../lib/use-local-runtime-recovery'
import { SettingsObservationFrame, useSettingsObservationActive } from './settings/SettingsObservation'
import { SettingsDetailHeadingContext } from './settings/use-settings-detail-heading'
import { SettingsSearchResults } from './settings/SettingsSearchResults'
import { SettingsSidebarNavigation } from './settings/SettingsSidebarNavigation'
import { settingsDomains, type SettingsDetailHeading, type SettingsModule } from './settings/settings-catalog'
import { settingsCatalog, settingsModules, type SettingsPageId, type SettingsSectionId } from './settings/settings-modules'

const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const OverviewIcon = semanticIconComponent('object.board')


export { visibleSettingsSections, settingsNavGroups } from './settings/settings-modules'
export type { SettingsSectionId, SettingsPageId } from './settings/settings-modules'

/** A channel request whose application no settings section claims still lands on Overview, but says so. */
function unmatchedChannel(request: SettingsNavigationRequest | undefined): string | undefined {
  if (request?.section !== 'overview' || !request.channelOrigin) return undefined
  const { application, adapterId } = request.channelOrigin.connection
  return `No settings section manages ${application.domain} applications (${adapterId}) yet. Choose a section below; the original connection is unchanged.`
}

function sameNormalizedNavigationRequest(a: SettingsNavigationRequest | undefined, b: SettingsNavigationRequest | undefined): boolean {
  return a === b || Boolean(a && b && a.section === b.section && a.field === b.field && a.executorId === b.executorId
    && a.toolId === b.toolId && a.hostId === b.hostId && a.publicSectionId === b.publicSectionId && a.humanAccountId === b.humanAccountId
    && a.humanAccountFile === b.humanAccountFile && sameHumanSource(a.humanSource, b.humanSource)
    && (a.humanSources === b.humanSources || a.humanSources?.length === b.humanSources?.length
      && a.humanSources?.every((item, index) => sameHumanSource(item, b.humanSources?.[index])))
    && a.botOrigin === b.botOrigin && a.channelOrigin === b.channelOrigin && a.moteConnectionOrigin === b.moteConnectionOrigin)
}

function sameHumanSource(a: SettingsNavigationRequest['humanSource'], b: SettingsNavigationRequest['humanSource']) {
  return a === b || Boolean(a && b && a.displayName === b.displayName && a.retention === b.retention && a.source.adapterId === b.source.adapterId
    && a.source.accountId === b.source.accountId && a.source.channelId === b.source.channelId)
}

function SettingsPanelView({ onClose, visible = true, initialSection = 'overview', executorId, toolId, navigationRequest, observationRef, inputPolicy = 'target' }: {
  onClose: () => void
  visible?: boolean
  initialSection?: SettingsPageId
  executorId?: string | undefined
  toolId?: string | undefined
  navigationRequest?: SettingsNavigationRequest | undefined
  inputPolicy?: 'preserve' | 'target' | undefined
  observationRef?: { current: { sectionId: string; visible: boolean; hostId?: string | null } | null } | undefined
}) {
  const config = useAppStore((state) => state.config)
  const computedNavigationRequest = useMemo(() => navigationRequest
    ? normalizeSettingsNavigationRequest(navigationRequest, config?.hosts ?? []) : undefined, [navigationRequest, config?.hosts])
  const normalizedCache = useRef<{ source: SettingsNavigationRequest | undefined; result: SettingsNavigationRequest | undefined } | undefined>(undefined)
  if (!normalizedCache.current || normalizedCache.current.source !== navigationRequest
    || !sameNormalizedNavigationRequest(normalizedCache.current.result, computedNavigationRequest)) {
    normalizedCache.current = { source: navigationRequest, result: computedNavigationRequest }
  }
  const normalizedNavigationRequest = normalizedCache.current.result
  const normalizedInitialSection = normalizedNavigationRequest?.section ?? initialSection
  const [active, setActive] = useState<SettingsPageId>(normalizedInitialSection)
  const [activeSubpage, setActiveSubpage] = useState<string>()
  const currentSection: SettingsModule | undefined = settingsModules.find(candidate => candidate.id === active)
  const personalSummary = active === 'overview' ? config?.profile?.displayName : undefined
  useLayoutEffect(() => {
    if (!visible) return
    const root = document.documentElement
    return afterCapturePaint(root, 'captureSettingsPending', () => publishCaptureSettings(root, currentSection, active, Boolean(personalSummary)))
  }, [visible, currentSection, active, personalSummary])
  const subpage = currentSection?.subpages?.find(item => item.field === activeSubpage)
  const [presentedDetail, setPresentedDetail] = useState<{ section: SettingsPageId; heading: SettingsDetailHeading } | null>(null)
  const reportDetail = useCallback((heading: SettingsDetailHeading | null) => {
    setPresentedDetail(current => heading ? { section: active, heading } : current?.section === active ? null : current)
  }, [active])
  const titleRef = useRef<HTMLHeadingElement>(null)
  const [query, setQuery] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const opener = useRef(typeof document === 'undefined' ? null : document.activeElement)
  const opened = useRef(false)
  const recovery = useLocalRuntimeRecovery(useSettingsObservationActive(visible), undefined, true)
  const [sectionMenuOpen, setSectionMenuOpen] = useState(false)
  const [visited, setVisited] = useState<SettingsSectionId[]>(normalizedInitialSection === 'overview' ? [] : [normalizedInitialSection])
  const page = useRef<HTMLDivElement>(null)
  const route = useMemo(() => ({}), [normalizedInitialSection, executorId, toolId, normalizedNavigationRequest])
  const searchOrigin = useRef<{ section: SettingsPageId; scrollTop: number; route: object; request: SettingsNavigationRequest | undefined } | null>(null)
  const restoreReading = useRef<number | null>(null)
  const searchResultOrigin = useRef<{ section: SettingsPageId; target: string | undefined; scrollTop: number } | null>(null)
  const restoreResultFocus = useRef(false)
  const [showResults, setShowResults] = useState(false)
  const [destination, setDestination] = useState<{ section: SettingsPageId; target?: string; route: object; request: SettingsNavigationRequest } | null>(null)
  const recoveryOrigin = useRef<SettingsNavigationRequest | null>(null)
  const laterEditorFocus = useRef<typeof destination>(null)
  const [targetIssue, setTargetIssue] = useState('')
  const searching = query.trim().length > 0
  const preserveInput = inputPolicy === 'preserve'
  const configReady = Boolean(config)
  const detail = visible && !showResults && presentedDetail?.section === active ? presentedDetail.heading : undefined
  const focusDetailTitle = detail?.focusTitle ? detail.title : undefined
  useLayoutEffect(() => {
    if (focusDetailTitle && !preserveInput && !destination?.target && (!destination || laterEditorFocus.current !== destination)) {
      titleRef.current?.focus({ preventScroll: true })
    }
  }, [focusDetailTitle, preserveInput, destination])
  const preserveInputRef = useRef(preserveInput)
  preserveInputRef.current = preserveInput
  useLayoutEffect(() => {
    if (!observationRef) return
    observationRef.current = {
      get sectionId() {
        // The Host-qualified public address keeps its stable module ID after its editor moves to Node.
        const alias = active === 'network-node' && (!destination || destination.request === normalizedNavigationRequest)
          && normalizedNavigationRequest?.publicSectionId
        const host = originalScroll(active)?.querySelector<HTMLElement>('[data-settings-host]:has([data-host-view="overview"])')
        return alias && host && !host.closest('[hidden], [inert]') ? alias : active
      },
      get visible() {
        const pane = originalScroll(active)
        return configReady && visible && !showResults && (active === 'overview'
          || Boolean(pane && !pane.querySelector('[data-settings-editor-state]')))
      },
      // Presentation only: the original Host pane supplies its actual selection,
      // independently of a requested route. This never grants resource access.
      get hostId() {
        if (active !== 'network-node') return null
        const targets = originalScroll(active)?.querySelectorAll<HTMLElement>('[data-settings-host]') ?? []
        return Array.from(targets).find(element => !element.closest('[hidden], [inert]'))?.dataset.settingsHost ?? null
      } }
    desktopPresentationCommitted()
    return () => { observationRef.current = null }
  }, [active, configReady, destination, normalizedNavigationRequest, observationRef, showResults, visible, visited])

  function originalScroll(section: SettingsPageId): HTMLElement | null {
    return section === 'overview' ? page.current?.querySelector('[data-settings-overview]') ?? null
      : Array.from(page.current?.querySelectorAll<HTMLElement>('[data-settings-pane]') ?? []).find(pane => pane.dataset.settingsPane === section) ?? null
  }

  function clearSearch(): void {
    const origin = searchOrigin.current
    if (origin?.route === route) { setActive(origin.section); restoreReading.current = origin.scrollTop }
    searchOrigin.current = null
    searchResultOrigin.current = null
    setQuery('')
    setShowResults(false)
    // Restore the selected instance without re-focusing a previous search highlight.
    if (origin) setDestination(origin.route === route && origin.request ? { section: origin.section, route, request: origin.request } : null)
    setTargetIssue('')
  }

  function updateQuery(value: string): void {
    if (!value.trim()) { clearSearch(); setQuery(value); return }
    if (!searchOrigin.current) {
      const request = destination?.request ?? (currentSection?.subpages ? { section: active, field: subpage?.field } : undefined)
      searchOrigin.current = { section: active, scrollTop: originalScroll(active)?.scrollTop ?? 0, route, request }
    }
    searchResultOrigin.current = null
    setQuery(value)
    setShowResults(true)
    setDestination(null)
    setTargetIssue('')
  }

  function chooseSection(destination: SettingsPageId | SettingsNavigationRequest, target?: string, fromSidebar = false, hostId?: string, revealTarget = false): void {
    const section = typeof destination === 'string' ? destination : destination.section
    if (section !== 'diagnostics-recovery' || fromSidebar) recoveryOrigin.current = null
    const field = target ?? (section === 'hosts' ? 'mesh-paths' : section === 'agents' ? 'executors' : undefined)
    const request = normalizeSettingsNavigationRequest(typeof destination === 'string' ? { section, field, hostId } : destination, config?.hosts ?? [])
    setActive(request.section)
    setShowResults(false)
    setTargetIssue('')
    const hasSubpages = settingsModules.some(module => module.id === request.section && Boolean((module as SettingsModule).subpages?.length))
    const hasRequest = typeof destination !== 'string' || searching || target || hostId !== undefined || hasSubpages
      || section === 'hosts' || section === 'agents' || section === 'network-node' || section === 'remote-execution'
    setDestination(hasRequest ? { section: request.section,
      ...(request.field && revealTarget ? { target: request.field } : {}), route, request } : null)
  }

  function chooseSearchResult(section: SettingsPageId, target?: string, subpage = false): void {
    const results = page.current?.querySelector<HTMLElement>('[data-settings-search-results]')
    searchResultOrigin.current = { section, target, scrollTop: results?.scrollTop ?? 0 }
    chooseSection(section, target, false, undefined, !subpage)
  }

  function returnToSearchResults(): void {
    restoreResultFocus.current = true
    setShowResults(true)
    setDestination(null)
    setTargetIssue('')
  }

  useLayoutEffect(() => {
    recoveryOrigin.current = null
    searchOrigin.current = null
    searchResultOrigin.current = null
    restoreResultFocus.current = false
    restoreReading.current = null
    setQuery('')
    setShowResults(false)
    setDestination(normalizedNavigationRequest?.field ? { section: normalizedInitialSection, target: normalizedNavigationRequest.field, route, request: normalizedNavigationRequest } : null)
    setTargetIssue('')
    setActive(normalizedInitialSection)
  }, [route, normalizedInitialSection])
  useEffect(() => {
    if (active === 'overview') return
    setVisited((current) => current.includes(active) ? current : [...current, active])
  }, [active])
  // Search and grouping have one owner; the shell only consumes their result.
  const { groups: navGroups, results: searchResults } = useMemo(() => settingsCatalog.navigation(query), [query])

  useLayoutEffect(() => {
    if (!visible || searching || restoreReading.current === null) return
    const scroll = originalScroll(active)
    if (!scroll) return
    scroll.scrollTop = restoreReading.current
    restoreReading.current = null
  }, [active, searching, visible, visited])

  useLayoutEffect(() => {
    if (!visible || !searching || !showResults || !restoreResultFocus.current) return
    restoreResultFocus.current = false
    const origin = searchResultOrigin.current
    const results = page.current?.querySelector<HTMLElement>('[data-settings-search-results]')
    if (origin && results) {
      results.scrollTop = origin.scrollTop
      const result = Array.from(results.querySelectorAll<HTMLButtonElement>('[data-settings-search-result], [data-settings-search-section]'))
        .find(button => origin.target === undefined ? button.dataset.settingsSearchSection === origin.section
          : button.dataset.settingsSearchResult === `${origin.section}:${origin.target}`)
      if (result) {
        result.focus({ preventScroll: true })
        result.scrollIntoView?.({ block: 'nearest' })
        return
      }
    }
    searchInput.current?.focus({ preventScroll: true })
  }, [searching, showResults, visible])

  useLayoutEffect(() => {
    if (preserveInput || !visible || showResults || !destination?.target || destination.route !== route || destination.section !== active) return
    const pane = originalScroll(active)
    if (!pane) return // The visited editor mounts on the following render.
    const fieldId = destination.target
    const pendingEditor = '[data-settings-editor-state]'
    let cleanupTarget: (() => void) | undefined
    let observer: MutationObserver | undefined, disposed = false
    const changedFocus = (event: FocusEvent) => {
      // Controls in the placeholder act on this same destination, including Retry.
      if (event.target instanceof Element && pane.contains(event.target) && event.target.closest(pendingEditor)) return
      laterEditorFocus.current = destination
    }
    // Editors may need data after their module loads. Only wait for a missing
    // target, never delay a field already visible in an independent section.
    const findTarget = () => Array.from(pane.querySelectorAll<HTMLElement>('[data-settings-field]'))
      .find(node => node.dataset.settingsField === fieldId && !node.closest('[hidden], [inert]'))
    const waiting = () => pane.querySelector(pendingEditor) ||
      (pane.querySelector('[data-settings-target-pending]') && !findTarget())
    const reveal = () => {
      if (waiting()) return
      observer?.disconnect()
      observer = undefined
      document.removeEventListener('focusin', changedFocus)
      if (laterEditorFocus.current === destination) return
      const target = findTarget()
      if (!target?.isConnected) {
        setTargetIssue('This setting is not shown in the current view. Your edits are kept.')
        return
      }
      setTargetIssue('')
      // Native disclosure changes presentation only; the original field and draft stay mounted.
      for (let parent: HTMLElement | null = target; parent && parent !== pane; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true
      }
      const control = target instanceof HTMLLabelElement ? target.control : null
      const focusTarget = control instanceof HTMLElement && pane.contains(control) && !control.matches(':disabled') && desktopElementVisible(control)
        ? control : target
      const temporaryTabIndex = focusTarget.tabIndex < 0 && !focusTarget.hasAttribute('tabindex')
      if (temporaryTabIndex) focusTarget.tabIndex = -1
      focusTarget.focus({ preventScroll: true })
      // Keep the setting's name and saved value visible while focusing the control.
      const scope = target.closest('[data-settings-reveal-scope]') ?? target
      pane.scrollTop += scope.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16
      target.dataset.settingsSearchHighlight = ''
      const timer = window.setTimeout(() => { delete target.dataset.settingsSearchHighlight }, 1400)
      cleanupTarget = () => {
        window.clearTimeout(timer)
        delete target.dataset.settingsSearchHighlight
        if (temporaryTabIndex) focusTarget.removeAttribute('tabindex')
      }
    }
    if (waiting()) {
      observer = new MutationObserver(reveal)
      observer.observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-settings-editor-state', 'data-settings-target-pending', 'hidden', 'inert'] })
      // The shell's initial search focus commits first; subsequent input wins over a late editor.
      queueMicrotask(() => { if (!disposed && observer) document.addEventListener('focusin', changedFocus) })
    } else reveal()
    return () => { disposed = true; observer?.disconnect(); document.removeEventListener('focusin', changedFocus); cleanupTarget?.() }
  }, [active, destination, preserveInput, route, searching, showResults, visible, visited])

  useLayoutEffect(() => {
    if (!visible || preserveInputRef.current) return
    // The first opener was captured before the search input's initial autoFocus.
    if (opened.current) opener.current = document.activeElement
    opened.current = true
    return () => {
      if (!preserveInputRef.current && opener.current instanceof HTMLElement && desktopElementVisible(opener.current)) opener.current.focus()
    }
  }, [visible])
  useLayoutEffect(() => {
    if (!visible || preserveInput) return
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused.isConnected && searchInput.current?.closest('.settings-page')?.contains(focused) && !focused.closest('[hidden], [inert]')) return
    searchInput.current?.focus()
  }, [active, preserveInput, visible])

  useEffect(() => { if (!visible) setSectionMenuOpen(false) }, [visible])

  useEffect(() => {
    if (!visible) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event) || wasWindowOverlayDismissed(event)) return
      if (query) {
        event.preventDefault()
        clearSearch()
        searchInput.current?.focus({ preventScroll: true })
        return
      }
      if (event.target instanceof HTMLSelectElement) return
      onClose()
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [onClose, query, visible])

  if (!config) return null
  const pageLinks = settingsCatalog.pageLinks.get(active)
  const library = currentSection && settingsCatalog.connectorLibrary(currentSection)
  const navigationSelection = subpage && !searching ? `${active}:${subpage.field}` : library?.id ?? active
  const openNavigation = (id: string, field?: string) => {
    chooseSection(id as SettingsPageId, field, true)
  }
  const section = searching && showResults ? { title: 'Search results', description: '' } : active === 'overview' ? { title: 'Overview', description: '' } : currentSection!
  const description = showResults ? section.description : detail ? detail.description : subpage?.description ?? section.description
  const groupTitle = showResults || !currentSection ? 'Settings' : settingsCatalog.category(currentSection)
  const wideContent = !showResults && (active === 'overview' || currentSection?.wideContent)

  const renderPane = (pane: SettingsSectionId) => {
    const module = settingsModules.find((module) => module.id === pane)! as SettingsModule
    const Pane = module.Pane
    const paneVisible = visible && active === pane && !(searching && showResults)
    const paneNavigationRequest = destination?.route === route && destination.section === pane ? destination.request
      : normalizedNavigationRequest?.section === pane ? normalizedNavigationRequest : undefined
    const origin = pane === 'diagnostics-recovery' ? recoveryOrigin.current : null
    return <div key={pane} className="settings-content__scroll" data-settings-pane={pane} hidden={!paneVisible} inert={!paneVisible}>
      {paneVisible && !searching && targetIssue ? <p className="settings-target-issue" role="status" data-settings-target-issue>{targetIssue}</p> : null}
      {paneVisible && pageLinks?.length ? <nav className="settings-page-links" aria-label="On this page">
        {pageLinks.map(link => <button type="button" key={link.id} data-settings-jump={link.id}
          onClick={() => chooseSection(pane, link.id, false, undefined, true)}>
          {link.title}<ThemeNavigationDownIcon size={12} aria-hidden="true" />
        </button>)}
      </nav> : null}
      <SettingsDetailHeadingContext.Provider value={paneVisible ? reportDetail : undefined}>
        <Pane config={config} onClose={onClose} onReturnToEdit={origin ? () => chooseSection(origin.section, origin.field, false, origin.hostId) : undefined}
          onNavigate={(section, field, hostId) => {
            if (section === 'diagnostics-recovery' && pane !== section) recoveryOrigin.current = {
              ...paneNavigationRequest, section: pane, field: field ?? paneNavigationRequest?.field,
            }
            const target = section === 'diagnostics-recovery' ? undefined : field
            const reveal = typeof section === 'string' && target !== undefined &&
              settingsModules.some(module => module.id === section && 'searchTargets' in module &&
                module.searchTargets.some(item => item.id === target))
            chooseSection(section, target, false, hostId, reveal)
          }} active={paneVisible} executorId={executorId} toolId={toolId} navigationRequest={paneNavigationRequest} preserveInput={preserveInput} onSubpageChange={paneVisible && module.subpages ? setActiveSubpage : undefined} />
      </SettingsDetailHeadingContext.Provider>
    </div>
  }

  return (
    <NodePublicationObservation hosts={config.hosts} visible={visible} section={active}>
    <SettingsObservationFrame>
    <div ref={page} className="settings-page" data-settings-page={active} hidden={!visible} inert={!visible}>
      <div className="window-drag-region" />
      <aside className="settings-sidebar">
        <header>
          <div className="settings-sidebar__identity"><BrandIcon size={22} /><strong>Settings</strong></div>
        </header>
        <SearchInput className="settings-search" ref={searchInput} aria-label="Search settings" clearLabel="Clear settings search"
          autoFocus={!preserveInput} value={query} onValueChange={updateQuery} placeholder="Search settings" />
        <DropdownMenu.Root modal={false} open={visible && sectionMenuOpen} onOpenChange={setSectionMenuOpen}>
          <DropdownMenu.Trigger asChild>
            <button type="button" className="settings-section-picker" aria-label={recovery.issue ? 'Settings section, this Mac’s Node needs attention' : 'Settings section'} disabled={!navGroups.length}><span>
              {!showResults && (subpage || currentSection?.branch) && <small className="settings-branch">{subpage ? currentSection?.title : currentSection?.branch}</small>}
              {navGroups.length ? showResults ? section.title : library?.title ?? subpage?.title ?? section.title : 'No matches'}
            </span>{recovery.issue ? <LocalNodeRecoveryDot /> : null}<ThemeNavigationDownIcon size={13} /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="settings-section-menu" align="end" sideOffset={6} collisionPadding={{ top: 34, right: 8, bottom: 40, left: 8 }} onEscapeKeyDown={(event) => event.stopPropagation()} onCloseAutoFocus={(event) => {
              // Keep focus the user has already moved to another control.
              const focused = document.activeElement
              if (focused instanceof HTMLElement && focused.isConnected && focused !== document.body
                && !focused.closest('[hidden], [inert]')
                && event.target instanceof HTMLElement && !event.target.contains(focused)) event.preventDefault()
            }}>
              <DropdownMenu.RadioGroup value={showResults ? '' : navigationSelection} onValueChange={value => {
                const [id, field] = value.split(':')
                if (id) openNavigation(id, field)
              }}>
                {!query.trim() ? <DropdownMenu.RadioItem value="overview" className="settings-section-menu__item" data-settings-target="overview"><span><DropdownMenu.ItemIndicator><ThemeStatusSelectedIcon size={13} /></DropdownMenu.ItemIndicator></span><OverviewIcon size={15} aria-hidden="true" />Overview</DropdownMenu.RadioItem> : null}
                {settingsDomains(navGroups).map(({ name, children }) => <DropdownMenu.Group key={name} className="settings-menu-domain" aria-label={name}>
                  <DropdownMenu.Label className="settings-domain-label" data-settings-domain={name}>{name}</DropdownMenu.Label>
                  {children.map(group => <Fragment key={group.id}>
                    {group.title !== name && group.title !== group.items[0]?.title &&
                      <DropdownMenu.Label className="settings-section-menu__label"><span className="settings-group-heading"><SemanticIcon name={group.icon} size={12} aria-hidden="true" />{group.title}</span></DropdownMenu.Label>}
                    {group.items.map(item => {
                      const Icon = item.icon
                      return <Fragment key={item.id}>
                        <DropdownMenu.RadioItem value={item.id} className="settings-section-menu__item" data-settings-target={item.id}>
                          <span><DropdownMenu.ItemIndicator><ThemeStatusSelectedIcon size={13} /></DropdownMenu.ItemIndicator></span><Icon size={15} animation={!showResults && (item as SettingsModule).selectionAnimation && active === item.id ? 'selection' : 'none'} aria-hidden="true" /><span>{(item as SettingsModule).branch && <small className="settings-branch">{(item as SettingsModule).branch}</small>}{item.title}</span>{item.id === 'network-node' && recovery.issue ? <LocalNodeRecoveryDot /> : null}
                        </DropdownMenu.RadioItem>
                        {!searching ? (item as SettingsModule).subpages?.map(child => <DropdownMenu.RadioItem key={child.field} value={`${item.id}:${child.field}`} className="settings-section-menu__item settings-section-menu__child" data-settings-target={`${item.id}:${child.field}`}>
                          <span><DropdownMenu.ItemIndicator><ThemeStatusSelectedIcon size={13} /></DropdownMenu.ItemIndicator></span>{child.title}
                        </DropdownMenu.RadioItem>) : null}
                      </Fragment>
                    })}
                  </Fragment>)}
                </DropdownMenu.Group>)}
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <SettingsSidebarNavigation groups={navGroups} nodeAttention={Boolean(recovery.issue)} selected={showResults ? null : navigationSelection} activeGroup={currentSection?.group}
          navigationGroup={settingsModules.find(candidate => candidate.id === normalizedInitialSection)?.group}
          searching={searching} visible={visible} navigationKey={route} onOpen={openNavigation} />
      </aside>
      <main className="settings-content" data-settings-active={showResults ? undefined : active} data-wide-content={wideContent ? '' : undefined}>
        <header className="settings-content__header" data-picker-title={!detail && !library && !showResults ? '' : undefined}>
          {detail ? <Button type="button" className="settings-content__back" aria-label={`Back to ${detail.backLabel}`} onClick={detail.onBack}>
            <ThemeNavigationBackIcon size={14} />{detail.backLabel}
          </Button> : library && !showResults ? <Button type="button" className="settings-content__back"
            data-connector-identity={currentSection?.connectorIdentity} aria-label={`Back to ${library.title}`} onClick={() => chooseSection(library.id)}>
            <ThemeNavigationBackIcon size={14} />{library.title}
          </Button> : <div className="settings-content__breadcrumb" data-connector-identity={showResults ? undefined : currentSection?.connectorIdentity}>{groupTitle}{subpage && !showResults ? ` / ${currentSection?.title}` : ''}</div>}
          <h2 ref={titleRef} className="settings-content__title" tabIndex={-1}>{detail?.title ?? (showResults ? section.title : subpage?.title ?? section.title)}</h2>
          <div className="settings-content__actions">
            <span className="settings-content__hint"><kbd>Esc</kbd><span>{query ? 'Clear search' : 'Close'}</span></span>
            <IconButton className="settings-content__close" type="button" onClick={onClose} aria-label="Close settings" title="Close settings"><ThemeActionCloseIcon size={15} /></IconButton>
          </div>
          {description ? <p className="settings-content__description">{description}</p> : null}
          {searching && !showResults && <div className="settings-search-return">
            <Button type="button" onClick={returnToSearchResults}><ThemeNavigationBackIcon size={14} />Search results</Button>
            {targetIssue ? <span role="status">{targetIssue}</span> : <span title={query}>“{query}”</span>}
          </div>}
        </header>
        {searching && showResults ? <SettingsSearchResults results={searchResults} query={query} onChoose={chooseSearchResult} /> : null}
        {active === 'overview' && !(searching && showResults) ? <SettingsOverviewPane config={config} groups={navGroups} onOpen={chooseSection} active={visible} notice={unmatchedChannel(navigationRequest)} /> : null}
        <ContextHomeProvider>
          {visited.map(pane => pane !== 'goals' && pane !== 'prompts' ? renderPane(pane) : null)}
        </ContextHomeProvider>
        <GoalsPromptDraftProvider config={config} enabled={active === 'goals' || active === 'prompts' || visited.includes('goals') || visited.includes('prompts')}>
          {visited.map(pane => pane === 'goals' || pane === 'prompts' ? renderPane(pane) : null)}
        </GoalsPromptDraftProvider>
      </main>
    </div>
    </SettingsObservationFrame>
    </NodePublicationObservation>
  )
}

export const SettingsPanel = memo(SettingsPanelView)
