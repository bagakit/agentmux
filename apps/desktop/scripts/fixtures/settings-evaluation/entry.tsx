import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { SettingsPanel } from '@desktop/renderer/src/components/SettingsPanel'
import { DesktopClientUiProvider } from '@desktop/renderer/src/components/DesktopClientUiProvider'
import { DocumentationNavigation } from '@desktop/renderer/src/components/documentation/DocumentationNavigation'
import { useAppStore } from '@desktop/renderer/src/store'
import { api } from '@desktop/renderer/src/lib/api'
import { settingsModules } from '@desktop/renderer/src/components/settings/settings-modules'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import '@desktop/renderer/src/styles/index.css'
import { settingsElementVisible } from './visibility'

const config = await api.config.get()
useAppStore.setState({ config, loading: false })
mountThemeRuntime(window, { ...config.appearance, appAppearance: 'dark' })
const root = createRoot(document.getElementById('root')!)
const errors: string[] = []
window.addEventListener('error', event => errors.push(String(event.error ?? event.message)))
window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)))
class CaptureBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: Error) { errors.push(error.message) }
  render() { return this.state.failed ? <p data-capture-failed>Settings render failed.</p> : this.props.children }
}

function show(section: string) {
  errors.length = 0
  flushSync(() => root.render(<CaptureBoundary key={section}>
    <DocumentationNavigation.Provider value={{ open() {} } as never}>
      <DesktopClientUiProvider><SettingsPanel initialSection={section as never} onClose={() => {}} /></DesktopClientUiProvider>
    </DocumentationNavigation.Provider>
  </CaptureBoundary>))
}

function measure(section: string) {
  if (errors.length || document.querySelector('[data-capture-failed]')) throw new Error(errors.join('\n') || 'The Settings editor failed to render.')
  const pane = section === 'overview' ? document.querySelector<HTMLElement>('[data-settings-overview]') : [...document.querySelectorAll<HTMLElement>('[data-settings-pane]')].find(element => element.dataset.settingsPane === section && !element.hidden)
  if (!pane) throw new Error(`The real SettingsPanel did not mount ${section}.`)
  pane.scrollTop = 0
  const visible = settingsElementVisible
  const rect = pane.getBoundingClientRect()
  const controlBounds = (element: HTMLElement) => (element.matches('input[type=radio],input[type=checkbox]') ? element.closest('label') ?? element : element).getBoundingClientRect()
  const control = [...pane.querySelectorAll<HTMLElement>('input:not([type=hidden]), select, textarea, button, [role=switch], [role=radio], [contenteditable=true]')]
    .filter(element => visible(element) && !element.matches(':disabled, [aria-disabled=true]'))
    .sort((left, right) => controlBounds(left).top - controlBounds(right).top)[0]
  const introductions = [...pane.querySelectorAll<HTMLElement>('.settings-concept-intro, .mote-origin')].filter(visible)
    .filter(element => !element.parentElement?.closest('.settings-concept-intro, .mote-origin'))
    .map(element => ({ className: element.className, height: Math.round(element.getBoundingClientRect().height) }))
  const excluded = 'code, pre, textarea, [contenteditable=true], [aria-hidden=true]'
  const diagnostics = '[role=alert], .settings-inline-error, [data-diagnostics], .settings-diagnostics, .settings-resource-error'
  const cjk: { text: string; count: number }[] = [], jargon: { text: string; terms: string[] }[] = []
  const bodyFontSizes = new Set<number>(), smallBody: { text: string; size: number; minimum: number }[] = []
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!, text = node.textContent?.trim() ?? ''
    if (!text || !visible(parent) || parent.closest(excluded)) continue
    const chars = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)
    if (chars) cjk.push({ text: text.slice(0, 240), count: chars.length })
    if (!parent.closest(diagnostics)) {
      const terms = text.match(/\b(?:owner|Core|Runtime|retained|unconfirmed)\b/g)
      if (terms) jargon.push({ text: text.slice(0, 240), terms })
    }
  }
  const bodyToken = Number.parseFloat(getComputedStyle(pane).getPropertyValue('--fs-body'))
  if (!Number.isFinite(bodyToken)) throw new Error('The real body font token could not be measured.')
  const paragraphs = [...pane.querySelectorAll<HTMLElement>('p, h3, h4, h5, dd, li')].filter(element => visible(element) && !element.closest(excluded + ', ' + diagnostics))
  for (const element of paragraphs) {
    const text = element.innerText.trim(), size = Number.parseFloat(getComputedStyle(element).fontSize)
    if (!text || !Number.isFinite(size)) continue
    bodyFontSizes.add(Math.round(size * 10) / 10)
    if (!element.matches('h3,h4,h5') && text.length >= 40 && size + .1 < bodyToken) smallBody.push({ text: text.slice(0, 240), size, minimum: bodyToken })
  }
  return {
    textLength: pane.innerText.trim().length, clientHeight: pane.clientHeight, scrollHeight: pane.scrollHeight,
    firstControl: control ? { top: Math.round(controlBounds(control).top - rect.top), name: control.getAttribute('aria-label') || control.textContent?.trim().slice(0, 100) || control.id || control.tagName.toLowerCase() } : null,
    introductions, introductionHeight: introductions.reduce((sum, intro) => sum + intro.height, 0),
    bodyFontSizes: [...bodyFontSizes].sort((a, b) => a - b), bodyToken, smallBody, cjk, jargon,
    saveBars: [...pane.querySelectorAll<HTMLElement>('[data-settings-save-bar]')].filter(visible).map(element => ({
      text: element.innerText.trim(), blocked: element.hasAttribute('data-settings-save-blocked'),
      hasAlert: Boolean(element.querySelector('[role=alert]')), disabled: Boolean(element.querySelector('button:disabled'))
    })),
    overflowX: document.documentElement.scrollWidth > window.innerWidth || pane.scrollWidth > pane.clientWidth + 1
  }
}

function layout() {
  const page = document.querySelector('.settings-page')!
  const pane = page.querySelector<HTMLElement>('[data-settings-search-results], [data-settings-overview], [data-settings-pane]:not([hidden])')!
  const title = page.querySelector<HTMLElement>('.settings-content__title')!
  const close = page.querySelector<HTMLElement>('.settings-content__close')!
  const t = title.getBoundingClientRect(), c = close.getBoundingClientRect()
  const heading = pane.querySelector('.cluster-machines-column-headings')
  const rows = [...pane.querySelectorAll<HTMLElement>('.cluster-machine-disclosure')]
  const cellPositions = (element: Element) => [...element.children].slice(0, 5).map(cell => cell.getBoundingClientRect().left)
  return {
    title: title.innerText, titleX: t.left, closeX: c.right,
    bodyX: pane.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(pane).paddingLeft),
    closeReachable: close.contains(document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2)),
    overlaps: t.right > c.x,
    devices: heading ? {
      columns: settingsElementVisible(heading) ? cellPositions(heading) : null,
      rows: rows.map(cellPositions),
      compactLabels: [...pane.querySelectorAll<HTMLElement>('.cluster-machine-meter__label')]
        .filter(settingsElementVisible).filter(element => getComputedStyle(element).position !== 'absolute').map(element => element.innerText)
    } : null
  }
}

async function prepareRecycledProfiles() {
  const { profiles, revision } = await api.browser.readProfiles()
  const source = profiles[0]
  if (!source) throw new Error('The preview requires an original Profile record.')
  api.browser.readProfileTrash = async () => ({ revision, sequence: revision, legacyPendingDeletes: [], entries: [{
    id: 'settings-preview-archive', revision: 'preview', archivedAt: 1_296_000 * 1_000, dataOwner: 'original-partition',
    profile: { ...source, id: 'preview-night-reading', label: 'Night reading', isDefault: false, notes: 'Saved pages and sign-ins for evening reading.' }
  }] })
}

function prepareRecoveryRetention({ longId = false, useDefault = false } = {}) {
  const owner = { runtimeId: 'fixture-runtime', ownerInstanceId: 'fixture-instance' }
  const policy = useDefault
    ? { ordinaryGenerations: 1, defaultOrdinaryGenerations: 1, configuration: 'default' as const }
    : { ordinaryGenerations: 2, defaultOrdinaryGenerations: 1, configuration: 'confirmed' as const }
  api.workbenchRecovery.inspect = async () => ({
    document: { availability: 'present', state: 'admitted', canRestore: false, issue: null, checkedAt: 365 * 86_400_000 },
    inventory: { state: 'available', owner, candidates: [], complete: true }
  })
  api.storageRetention.inspect = async () => ({ owner, policy })
  api.storageRetention.preview = async (_owner, { ordinaryGenerations }) => ({ ordinaryGenerations, policy,
    planHash: '1'.repeat(64), reclaimableBytes: 1_367_670_784, reclaimableObjectCount: 5,
    removeGenerations: [
      { generationId: '174a7348585976a8', createdAt: 29_014_680 * 1_000 },
      { generationId: '17bf651e55726d91', createdAt: 28_983_840 * 1_000 }
    ], extraRetainedGenerations: [
      { generationId: longId ? '15f1a9b587c1c2e3'.repeat(5) : '15f1a9b587c1c2e3', createdAt: 28_384_200 * 1_000,
        reasons: ['restore-operation', 'source-coverage'], sources: [{ sourceId: 'core.message-intents', latestComplete: true, memberCount: 0 }] },
      { generationId: '2gsQBt5vHe6C', createdAt: 28_113_000 * 1_000, proposed: true,
        reasons: ['member-coverage'], sources: [{ sourceId: 'provider.native', latestComplete: false, memberCount: 3 }] }
    ]
  })
  api.storageRetention.apply = async () => new Promise(() => {})
}

show('profile')
Object.assign(window, { settingsEvaluation: {
  registered: settingsModules.map(({ id, group, title, archetype }) => ({ id, group, title, archetype })), show, measure, layout, prepareRecycledProfiles, prepareRecoveryRetention,
  appearance: (mode: 'dark' | 'light') => updateThemeSelection({ ...config.appearance, appAppearance: mode })
} })
