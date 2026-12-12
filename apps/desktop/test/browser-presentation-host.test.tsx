import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { deferred } from './helpers/deferred'
import { previewMedia } from './helpers/browser-preview-media'
import { act, createElement } from 'react'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { expect, it, vi, type MockInstance } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab, type BrowserWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import type { BrowserSnapshot } from '../src/shared/contracts'
import type { WorkbenchBrowserPresentation } from '../src/renderer/src/components/BrowserPresentationStage'
import { installDesktopPresentationOwner, readDesktopPresentation } from '../src/renderer/src/lib/desktop-presentation'
import { workbenchRegionProjectionSlotId } from '../src/renderer/src/lib/workbench-projection'

async function settle() { await act(async () => { await new Promise(done => setTimeout(done, 15)) }) }

it.each(['error', 'blank', 'page'] as const)('retains the original %s Browser when a secondary destination arrives after its owner', async shape => {
  await withPane(shape, false, async ({ root, primary, host, render, browser, create }) => {
    expect(primary.querySelector('.browser-toolbar')).not.toBeNull()
    expect(host.querySelector('.browser-surface')).toBeNull()
    const otherInput = document.createElement('input'); document.body.append(otherInput); otherInput.focus()
    try {
      // The original Workbench may attach a destination after the Browser owner committed.
      await act(async () => { document.body.append(host) }); await settle()
      assertPane(host, shape)
      expect(document.activeElement).toBe(otherInput)
      const content = host.querySelector('.browser-surface')
      await render(); expect(host.querySelector('.browser-surface')).toBe(content)
      expect(useAppStore.getState().tabs['original-tab']?.regions['original-region']).toBe(browser)
      expect(create).not.toHaveBeenCalled()
      await act(async () => root.render(null)); await settle()
      expect(host.querySelector('.browser-surface')).toBeNull()
    } finally { otherInput.remove() }
  })
})

it.each(['error', 'blank', 'page'] as const)('reconfirms the exact same-id destination on the original %s Browser commit', async shape => {
  await withPane(shape, true, async ({ host, render, browser, create }) => {
    assertPane(host, shape)
    const originalContent = host.querySelector('.browser-surface')
    const address = host.querySelector<HTMLInputElement>('input')
    const caretStart = Math.min(2, address?.value.length ?? 0), caretEnd = Math.min(4, address?.value.length ?? 0)
    if (address) { address.focus(); address.setSelectionRange(caretStart, caretEnd) }
    const replacement = document.createElement('div'); replacement.id = host.id
    try {
      host.remove(); document.body.append(replacement)
      // Existing presentation identities are unchanged; a normal React commit confirms its DOM.
      await render(); await settle()
      assertPane(replacement, shape)
      expect(replacement.querySelector('.browser-surface')).toBe(originalContent)
      expect(host.querySelector('.browser-surface')).toBeNull()
      if (address) {
        expect(replacement.querySelector('input')).toBe(address)
        expect(document.activeElement).toBe(document.body) // External host removal already blurred the detached input; do not steal focus back.
        expect(address.selectionStart).toBe(caretStart); expect(address.selectionEnd).toBe(caretEnd)
      }
      expect(useAppStore.getState().tabs['original-tab']?.regions['original-region']).toBe(browser)
      expect(create).not.toHaveBeenCalled()
    } finally { replacement.remove() }
  })
})

it('keeps a connected original destination through unrelated commits and removes only its own content', async () => {
  await withPane('error', true, async ({ host, render, root }) => {
    assertPane(host, 'error'); const original = host.querySelector('.browser-surface')
    const other = document.createElement('div'); other.textContent = 'Unrelated workface'; document.body.append(other)
    try {
      await render(); await render(); expect(host.querySelector('.browser-surface')).toBe(original)
      await act(async () => root.render(null)); await settle()
      expect(host.querySelector('.browser-surface')).toBeNull(); expect(other.textContent).toBe('Unrelated workface')
    } finally { other.remove() }
  })
})

it('does not revive an unmounted Browser when its absent destination arrives later', async () => {
  await withPane('error', false, async ({ root, host }) => {
    await act(async () => root.render(null))
    await act(async () => document.body.append(host)); await settle()
    expect(host.querySelector('.browser-surface')).toBeNull()
    expect(host.childElementCount).toBe(0)
  })
})

it('moves only the exact secondary target while keeping the original content and identity', async () => {
  await withPane('error', true, async ({ host, render, presentations, browser }) => {
    const next = document.createElement('div'); next.id = 'next-exact-slot'; document.body.append(next)
    const original = host.querySelector('.browser-surface')
    try {
      const secondary = { ...presentations[1]!, stageHostId: next.id }
      await render([presentations[0]!, secondary]); await settle()
      assertPane(next, 'error'); expect(next.querySelector('.browser-surface')).toBe(original)
      expect(host.querySelector('.browser-surface')).toBeNull()
      expect(useAppStore.getState().tabs['original-tab']?.regions['original-region']).toBe(browser)
    } finally { next.remove() }
  })
})

it('keeps the public Desktop reader on its unique original primary occurrence', async () => {
  await withPane('error', true, async ({ primary, render }) => {
    const main = document.createElement('main'); main.dataset.desktopSurface = 'space'; document.body.append(main)
    const reference = { displayWorkspaceId: 'original-workspace', groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
    primary.hidden = false; primary.dataset.workbenchPrimaryTabId = reference.tabId
    primary.dataset.workbenchPrimaryReference = workbenchRegionProjectionSlotId('primary', reference)
    primary.dataset.workbenchRegionId = reference.regionId; main.append(primary)
    const release = installDesktopPresentationOwner(() => ({ loading: false, overlays: { settings: false, quickSwitcher: false }, floating: null }))
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 320))
    try {
      await render(); await settle()
      const selection: Parameters<typeof readDesktopPresentation>[0] = { surface: 'space', mainSurface: 'workbench', focusView: null, goalId: null,
        space: { spaceId: null, zoneId: null, workspaceId: reference.displayWorkspaceId, tabId: reference.tabId, groupId: reference.groupId, regionId: reference.regionId, topicId: null } }
      expect(document.querySelectorAll('[data-workbench-region-id="original-region"]')).toHaveLength(2)
      expect(readDesktopPresentation(selection, useAppStore.getState().tabs).presentation.state).toBe('main-visible')
    } finally { release(); rect.mockRestore(); document.body.append(primary); main.remove() }
  })
})

it('keeps a positive-size parked stage invisible until its exact destination exists', async () => {
  expect(__AGENTMUX_WEB_PREVIEW__).toBe(false)
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 320))
  const restore = vi.spyOn(api.browser, 'restore')
  const activate = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  const arm = vi.spyOn(api.browser, 'armPresentationCapture').mockResolvedValue({ captureId: 'original-capture', browserId: 'original-browser' })
  const ack = vi.spyOn(api.browser, 'ackPresentationCapture').mockResolvedValue(undefined)
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const { track, stream } = previewMedia('original-track'), stop = track.stop
  const getDisplayMedia = vi.fn(async () => stream)
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } })
  try {
    await withPane('page', false, async ({ host, publish, browser, presentations, create }) => {
      // A live page can be confirmed while its Survey frame is still parked.
      await publish({ presentationOwnerId: 'original-owner' })
      expect(api.browser.registerPresentation).not.toHaveBeenCalled()
      expect(api.browser.updatePresentation).not.toHaveBeenCalled()
      expect(activate).not.toHaveBeenCalled(); expect(arm).not.toHaveBeenCalled(); expect(getDisplayMedia).not.toHaveBeenCalled()
      await act(async () => document.body.append(host)); await settle()
      assertPane(host, 'page')
      expect(api.browser.registerPresentation).toHaveBeenCalledExactlyOnceWith({
        browserId: browser.browserId, presentationOwnerId: 'original-owner',
        occurrence: { ...presentations[1]!.occurrence, surface: 'survey' },
        geometry: { visible: true, bounds: { x: 0, y: 0, width: 640, height: 320 } }
      })
      expect(create).not.toHaveBeenCalled(); expect(restore).not.toHaveBeenCalled()
      expect(vi.mocked(api.browser.updatePresentation).mock.calls.some(([leaseId, geometry]) => leaseId === 'survey-original-lease' && geometry.visible)).toBe(true)
      expect(activate).toHaveBeenCalledWith('survey-original-lease', { kind: 'select', focus: 'preserve' })
      expect(activate.mock.calls.every(([leaseId]) => leaseId === 'survey-original-lease')).toBe(true)
      expect(arm).toHaveBeenCalledExactlyOnceWith('survey-original-lease'); expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      expect(ack).toHaveBeenCalledWith('original-capture', { outcome: 'ready', trackIds: ['original-track'] })
    })
    expect(stop).toHaveBeenCalledOnce()
  } finally {
    if (previousMedia) Object.defineProperty(navigator, 'mediaDevices', previousMedia)
    else Reflect.deleteProperty(navigator, 'mediaDevices')
    rect.mockRestore(); restore.mockRestore(); activate.mockRestore(); arm.mockRestore(); ack.mockRestore(); play.mockRestore()
  }
})

it('uses Survey window coverage for its live page even when the main window has the opposite width', async () => {
  const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000)
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 80, 720, 360))
  const select = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  const preview = vi.spyOn(api.browser, 'armPresentationCapture').mockRejectedValue(new Error('Preview unavailable'))
  try {
    await withPane('page', true, async ({ host, render, presentations }) => {
      const survey = presentations[1]!
      const tools = (visible: boolean) => render([presentations[0]!, { ...survey, visible, active: visible,
        target: { ...survey.target, visible, active: visible, controlsOpen: true } }])
      const geometry = () => vi.mocked(api.browser.updatePresentation).mock.calls.filter(([id]) => id === 'survey-original-lease').at(-1)?.[1]
      const stage = host.querySelector('[data-native-browser-stage]')
      expect(stage).not.toBeNull()
      expect(select).toHaveBeenCalledWith('survey-original-lease', { kind: 'select', focus: 'preserve' })
      // Wide detached Survey docks its tools alongside the page, even with a narrow main window.
      await tools(true)
      expect(geometry()).toMatchObject({ visible: true, bounds: { width: 720 } })
      width.mockReturnValue(1400)
      // Narrow Survey reports its covering panel through its own presentation visibility.
      await tools(false)
      expect(geometry()).toEqual({ visible: false })
      width.mockReturnValue(1000)
      await tools(true)
      expect(geometry()).toMatchObject({ visible: true, bounds: { width: 720 } })
      expect(host.querySelector('[data-native-browser-stage]')).toBe(stage)
      expect(api.browser.removePresentation).not.toHaveBeenCalled()
      expect(preview).toHaveBeenCalledOnce()
    })
  } finally { width.mockRestore(); rect.mockRestore(); select.mockRestore(); preview.mockRestore() }
})

it.each(['title', 'navigation'])('retries only the original failed navigation when its %s changes', async changed => {
  await withPane('error', true, async ({ host, browser, publish, create }) => {
    const acquired = deferred<BrowserSnapshot>()
    create.mockReturnValueOnce(acquired.promise)
    const reload = vi.spyOn(api.browser, 'reload').mockResolvedValue(undefined)
    try {
      const retry = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry')!
      await act(async () => retry.click())
      await publish({ error: browser.error, title: 'Updated title', navigationId: changed === 'title' ? browser.navigationId : 'later' })
      await act(async () => acquired.resolve(browser))
      if (changed === 'title') expect(reload).toHaveBeenCalledExactlyOnceWith(browser.id)
      else expect(reload).not.toHaveBeenCalled()
    } finally { reload.mockRestore() }
  })
})

it.each([null, 'Earlier document unavailable'])('does not replace or reload a recovered page when Retry returns %s late', async error => {
  await withPane('error', true, async ({ host, render, browser, publish, create }) => {
    const acquired = deferred<BrowserSnapshot>()
    create.mockReturnValueOnce(acquired.promise)
    const reload = vi.spyOn(api.browser, 'reload').mockResolvedValue(undefined)
    try {
      const retry = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry')!
      await act(async () => retry.click())
      expect(create).toHaveBeenCalledOnce()
      const prompt = { requestId: 'current', scheme: 'example-app', url: 'example-app://current' }
      await publish({ error: null, appLinkPrompt: prompt })
      await act(async () => acquired.resolve({ ...browser, error }))
      await render()
      expect(host.querySelector('.browser-app-link code')?.textContent).toBe(prompt.url)
      expect(reload).not.toHaveBeenCalled()
    } finally { reload.mockRestore() }
  })
})

it.each([
  ['new question', 'before'], ['new question', 'after'],
  ['answered question', 'before'], ['answered question', 'after']
] as const)('preserves the %s when zoom completes %s the live update', async (phase, order) => {
  const reply = deferred<BrowserSnapshot>()
  // Inject an unrelated whole-page payload at the bridge. The command must never publish it.
  const zoom = vi.spyOn(api.browser, 'zoom').mockImplementation(vi.fn().mockReturnValue(reply.promise))
  try {
    await withPane('page', true, async ({ host, render, browser, publish }) => {
      const prompt = { requestId: 'question', scheme: 'example-app', url: 'example-app://open' }
      const answered = phase === 'answered question'
      const appLinkPrompt = answered ? prompt : null
      const message = 'You chose not to open this link.'
      const offered = () => host.querySelector('.browser-app-link code')?.textContent ?? null
      await publish({ zoomFactor: 1.25, appLinkPrompt })
      expect(offered()).toBe(appLinkPrompt?.url ?? null)
      await act(async () => host.querySelector<HTMLButtonElement>('button.browser-zoom')!.click())
      expect(zoom).toHaveBeenCalledExactlyOnceWith(browser.id, 'reset')
      const complete = async () => {
        await act(async () => reply.resolve({ ...browser, zoomFactor: 0.9, appLinkPrompt, appLinkNotice: null }))
        await render()
      }
      if (order === 'before') await complete()
      await publish({ zoomFactor: 0.9, appLinkPrompt: answered ? null : prompt,
        appLinkNotice: answered ? { requestId: prompt.requestId, message } : null })
      if (order === 'after') await complete()
      expect(offered()).toBe(answered ? null : prompt.url)
      if (answered) expect(host.querySelector('.browser-app-link [role="status"]')?.textContent).toBe(message)
      expect(host.querySelector('button.browser-zoom')).toBeNull()
      expect(zoom).toHaveBeenCalledOnce()
    })
  } finally { zoom.mockRestore() }
})

it('[browser-app-link] keeps the original page interactive and scopes each answer to the exact question', async () => {
  expect(__AGENTMUX_WEB_PREVIEW__).toBe(false)
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 80, 720, 360))
  const select = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  const preview = vi.spyOn(api.browser, 'armPresentationCapture').mockRejectedValue(new Error('Preview unavailable'))
  const recovery = vi.spyOn(api.browser, 'getRecoveryPreview')
  const reload = vi.spyOn(api.browser, 'reload')
  const navigate = vi.spyOn(api.browser, 'navigate')
  const acknowledgement = deferred<void>()
  const answer = vi.spyOn(api.browser, 'answerAppLink').mockReturnValue(acknowledgement.promise)
  try {
    await withPane('page', true, async ({ host, primary, publish, browser, create }) => {
      const stage = host.querySelector('[data-native-browser-stage]')
      const address = host.querySelector<HTMLInputElement>('[aria-label="Browser address"]')!
      const choices = (parent: HTMLElement) => parent.querySelector<HTMLInputElement>('.browser-app-link input[type="checkbox"]')!
      const visibility = () => vi.mocked(api.browser.updatePresentation).mock.calls
        .filter(([id]) => id === 'survey-original-lease').map(([, geometry]) => geometry.visible)
      expect(stage).not.toBeNull()
      expect(select).toHaveBeenCalledWith('survey-original-lease', { kind: 'select', focus: 'preserve' })
      await act(async () => {
        address.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(address, 'draft address')
        address.dispatchEvent(new Event('input', { bubbles: true }))
        address.setSelectionRange(2, 6)
      })
      const first = { requestId: 'first', url: 'demo://object/verify', scheme: 'demo' }
      await publish({ appLinkPrompt: first })
      expect(document.activeElement).toBe(address)
      expect(host.querySelector('.browser-app-link code')?.textContent).toBe(first.url)
      await act(async () => choices(host).click())
      expect(choices(primary).checked).toBe(false)
      await publish({ appLinkPrompt: { ...first }, title: 'Updated title' })
      expect(choices(host).checked).toBe(true)
      // Same URI, distinct request. The previous choice must not grant a persistent preference.
      await publish({ appLinkPrompt: { ...first, requestId: 'next' } })
      expect(choices(host).checked).toBe(false)
      const open = [...host.querySelectorAll<HTMLButtonElement>('.browser-app-link button')].find(button => button.textContent === 'Open')!
      await act(async () => open.click())
      expect(answer.mock.calls).toEqual([[browser.browserId, 'next', true, false]])
      expect(open.disabled).toBe(true)
      const message = 'Could not confirm opening the demo: link. Check the destination before trying again.'
      const appLinkNotice = { requestId: 'next', message }
      await publish({ appLinkNotice })
      // An earlier IPC acknowledgement may follow the authoritative system result.
      await act(async () => acknowledgement.resolve())
      expect(useAppStore.getState().tabs['original-tab']?.regions[browser.regionId]).toMatchObject({ appLinkNotice })
      expect(host.querySelector('.browser-app-link-prompt')).toBeNull()
      expect(host.textContent).toContain(message)
      expect(primary.textContent).toContain(message)
      await act(async () => host.querySelector<HTMLButtonElement>('.browser-app-link [aria-expanded="true"]')!.click())
      expect(host.textContent).not.toContain(message)
      expect(primary.textContent).toContain(message)
      await act(async () => host.querySelector<HTMLButtonElement>('.browser-app-link [aria-expanded="false"]')!.click())
      expect(host.textContent).toContain(message)
      await act(async () => host.querySelector<HTMLButtonElement>('.browser-app-link [aria-expanded="true"]')!.click())
      await publish({ appLinkNotice: { ...appLinkNotice } })
      expect(host.textContent).not.toContain(message)
      const repeated = { requestId: 'repeated', message }
      await publish({ appLinkNotice: repeated })
      expect(host.textContent).toContain(message)
      expect(host.querySelector('[data-native-browser-stage]')).toBe(stage)
      expect(host.querySelector('[aria-label="Browser address"]')).toBe(address)
      expect(address.value).toBe('draft address')
      expect([address.selectionStart, address.selectionEnd]).toEqual([2, 6])
      expect(visibility()).toContain(true)
      expect(visibility()).not.toContain(false)
      for (const action of [create, navigate, reload, recovery, api.browser.removePresentation]) expect(action).not.toHaveBeenCalled()
      expect(answer).toHaveBeenCalledOnce()
      await publish({ certificateRequest: { requestId: 'review', url: browser.url, navigationId: browser.navigationId,
        error: 'net::ERR_CERT_AUTHORITY_INVALID', fingerprint: 'AB'.repeat(32), subject: 'Subject', issuer: 'Issuer',
        validFrom: 'Start of validity', validTo: 'End of validity', scope: 'profile-connections' }, appLinkPrompt: first })
      expect(host.querySelector('[aria-label="Server certificate decision"]')).not.toBeNull()
      expect(host.querySelector('.browser-app-link')).toBeNull()
      expect(visibility().at(-1)).toBe(false)
      await publish({})
      expect(visibility().at(-1)).toBe(true)
      await publish({ error: 'ERR_NAME_NOT_RESOLVED (-105)', appLinkNotice: repeated })
      assertPane(host, 'error')
      expect(visibility().at(-1)).toBe(false)
      expect(recovery).toHaveBeenCalledWith(browser.browserId)
    })
  } finally { for (const spy of [rect, select, preview, recovery, reload, navigate, answer]) spy.mockRestore() }
})

it('[browser-app-link] keeps an unconfirmed answer reviewable without replaying it or leaking the IPC error', async () => {
  const answer = vi.spyOn(api.browser, 'answerAppLink').mockRejectedValueOnce(new Error('Private handler details'))
  try {
    await withPane('page', true, async ({ host, publish, browser }) => {
      const actions = () => [...host.querySelectorAll<HTMLButtonElement>('.browser-app-link-prompt button')]
      const prompt = { requestId: 'compose', url: 'other+app://compose/\u202etxt', scheme: 'other+app' }
      const unreadable = 'Could not check saved app link choices. Review this request or check Settings › Browser.'
      await publish({ appLinkPrompt: prompt, appLinkNotice: { requestId: prompt.requestId, message: unreadable } })
      expect(host.textContent).toContain(unreadable)
      expect(host.textContent).toContain('Open in another app?')
      expect(host.querySelector('.browser-app-link code')?.textContent).toBe('other+app://compose/%E2%80%AEtxt')
      expect(actions().map(button => button.textContent)).toEqual(['Not now', 'Open'])
      const deny = actions()[0]!
      await act(async () => deny.click())
      expect(answer.mock.calls).toEqual([[browser.browserId, 'compose', false, false]])
      expect(host.textContent).toContain('Your answer could not be confirmed')
      expect(host.textContent).not.toContain('Private handler details')
      expect(deny.disabled).toBe(false)
      await act(async () => host.querySelector<HTMLInputElement>('.browser-app-link input')!.click())
      expect(actions().map(button => button.textContent)).toEqual(['Block', 'Allow'])
      answer.mockResolvedValue(undefined)
      await act(async () => actions()[0]!.click())
      expect(answer.mock.calls[1]).toEqual([browser.browserId, 'compose', false, true])
      const result = 'You chose not to open this other+app: link. Could not confirm saving your choice. Check Settings › Browser.'
      await publish({ appLinkNotice: { requestId: prompt.requestId, message: result } })
      expect(host.textContent).toContain(result)
      expect(host.textContent).not.toContain('Your answer could not be confirmed')
      await publish({ appLinkPrompt: { requestId: 'object', url: 'amux://object/path', scheme: 'amux' }, appLinkNotice: null })
      expect(host.textContent).toContain('Open this object in AgentMux?')
      expect(host.textContent).not.toContain(result)
      expect(actions().map(button => button.textContent)).toEqual(['Not now', 'Open'])
      await publish({ appLinkNotice: null })
      expect(host.querySelector('.browser-app-link')).toBeNull()
      expect(answer).toHaveBeenCalledTimes(2)
    })
  } finally { answer.mockRestore() }
})

it.each(['initial-missing', 'retargeted-missing'] as const)(
  '[browser-secondary-placement] keeps positive-size %s content Native-invisible until its exact frame arrives',
  async mode => {
    expect(__AGENTMUX_WEB_PREVIEW__).toBe(false)
    const phases: unknown[] = []
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 34, 640, 320))
    const activate = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
    const arm = vi.spyOn(api.browser, 'armPresentationCapture').mockResolvedValue({ captureId: 'placement-capture', browserId: 'original-browser' })
    const ack = vi.spyOn(api.browser, 'ackPresentationCapture').mockResolvedValue(undefined)
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const { track, stream } = previewMedia('placement-track')
    const getDisplayMedia = vi.fn(async () => stream)
    const priorMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } })
    const geometry = () => {
      const updates = vi.mocked(api.browser.updatePresentation).mock.calls.filter(([id]) => id === 'survey-original-lease')
      return updates.at(-1)?.[1] ?? vi.mocked(api.browser.registerPresentation).mock.calls
        .find(([request]) => request.occurrence.presentationId === 'survey-original')?.[0].geometry
    }
    const record = (phase: string) => phases.push({ phase, currentSurveyGeometry: geometry() ?? null,
      registrations: vi.mocked(api.browser.registerPresentation).mock.calls.map(([request]) => request),
      updates: vi.mocked(api.browser.updatePresentation).mock.calls.map(([leaseId, value]) => ({ leaseId, geometry: value })),
      activations: [...activate.mock.calls], captures: [...arm.mock.calls],
      displayMediaRequests: getDisplayMedia.mock.calls.length })
    let late: HTMLElement | undefined
    try {
      await withPane('page', mode === 'retargeted-missing', async ({ host, render, presentations, browser, create }) => {
        const stage = document.querySelector<HTMLElement>('[data-browser-presentation-id="survey-original"]')
        expect(stage).not.toBeNull()
        expect(stage!.isConnected).toBe(true)
        expect(stage!.getBoundingClientRect()).toMatchObject({ x: 12, y: 34, width: 640, height: 320 })
        const input = stage!.closest('.browser-surface')!.querySelector<HTMLInputElement>('[aria-label="Browser address"]')!
        expect(input).not.toBeNull()
        const originalValue = input.value
        if (mode === 'retargeted-missing') {
          await vi.waitFor(() => expect(geometry()?.visible).toBe(true))
          record('original-exact-host-visible')
          late = document.createElement('div'); late.id = 'retargeted-exact-survey-slot'
          await render([presentations[0]!, { ...presentations[1]!, stageHostId: late.id }]); await settle()
          expect(host.isConnected).toBe(true) // The old destination still exists; its prior receipt cannot qualify the new frame.
          expect(document.getElementById(late.id)).toBeNull()
        } else {
          late = host
          expect(document.getElementById(host.id)).toBeNull()
          expect(stage!.closest('.retained-workbench-parking')).not.toBeNull()
          expect(stage!.closest('[inert]')).not.toBeNull()
        }
        record('missing-exact-host-positive-geometry')
        if (mode === 'initial-missing') {
          expect(api.browser.registerPresentation).not.toHaveBeenCalled()
          expect(api.browser.updatePresentation).not.toHaveBeenCalled()
          expect(activate).not.toHaveBeenCalled(); expect(arm).not.toHaveBeenCalled(); expect(getDisplayMedia).not.toHaveBeenCalled()
        } else {
          expect(api.browser.registerPresentation).toHaveBeenCalledTimes(1)
          expect(geometry()).toEqual({ visible: false })
          expect(api.browser.removePresentation).not.toHaveBeenCalled()
        }
        await act(async () => document.body.append(late!)); await settle()
        await vi.waitFor(() => expect(geometry()?.visible).toBe(true))
        record('exact-host-arrived-visible')
        expect(late!.querySelector('[data-browser-presentation-id="survey-original"]')).toBe(stage)
        expect(late!.querySelector('[aria-label="Browser address"]')).toBe(input)
        expect(input.value).toBe(originalValue)
        expect(geometry()).toMatchObject({ visible: true, bounds: { x: 12, y: 34, width: 640, height: 320 } })
        expect(api.browser.registerPresentation).toHaveBeenCalledExactlyOnceWith({
          browserId: browser.browserId, occurrence: { ...presentations[1]!.occurrence, surface: 'survey' },
          geometry: { visible: true, bounds: { x: 12, y: 34, width: 640, height: 320 } }
        })
        expect(api.browser.removePresentation).not.toHaveBeenCalled()
        expect(activate).toHaveBeenCalledWith('survey-original-lease', { kind: 'select', focus: 'preserve' })
        expect(activate.mock.calls.every(([id]) => id === 'survey-original-lease')).toBe(true)
        expect(arm).toHaveBeenCalledExactlyOnceWith('survey-original-lease')
        expect(getDisplayMedia).toHaveBeenCalledTimes(1)
        expect(useAppStore.getState().tabs['original-tab']!.regions['original-region']).toBe(browser)
        expect(create).not.toHaveBeenCalled()
      })
    } finally {
      late?.remove()
      if (priorMedia) Object.defineProperty(navigator, 'mediaDevices', priorMedia)
      else Reflect.deleteProperty(navigator, 'mediaDevices')
      rect.mockRestore(); activate.mockRestore(); arm.mockRestore(); ack.mockRestore(); play.mockRestore()
      if (process.env.BROWSER_PLACEMENT_PAYLOADS) {
        const { appendFileSync } = await import('node:fs')
        appendFileSync(process.env.BROWSER_PLACEMENT_PAYLOADS, JSON.stringify({ mode, nativeStageBranch: true, phases,
          originalTrackStops: vi.mocked(track.stop).mock.calls.length }) + '\n')
      }
    }
  }
)

it('[browser-native-placement] keeps the exact Survey frame when the canonical Work presentation leaves', async () => {
  expect(__AGENTMUX_WEB_PREVIEW__).toBe(false)
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(220, 74, 640, 320))
  const activate = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  const arm = vi.spyOn(api.browser, 'armPresentationCapture').mockResolvedValue({ captureId: 'scope-capture', browserId: 'original-browser' })
  const ack = vi.spyOn(api.browser, 'ackPresentationCapture').mockResolvedValue(undefined)
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const { track, stream } = previewMedia('scope-track')
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn(async () => stream) } })
  try {
    await withPane('page', true, async ({ host, render, presentations, browser, create }) => {
      const pane = host.querySelector('.browser-surface')
      const input = host.querySelector<HTMLInputElement>('[aria-label="Browser address"]')!
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'https://unsubmitted.example.test/original'); input.dispatchEvent(new Event('input', { bubbles: true })) })
      input.setSelectionRange(8, 19)
      const stage = host.querySelector('[data-browser-presentation-id="survey-original"]')
      expect(stage).not.toBeNull()
      // The exact Survey occurrence/slot stays; the separate canonical Work target no longer shows this Tab.
      await render([presentations[1]!]); await settle()
      expect(host.querySelector('.browser-surface')).toBe(pane)
      expect(host.querySelector('[data-browser-presentation-id="survey-original"]')).toBe(stage)
      expect(host.querySelector('[aria-label="Browser address"]')).toBe(input)
      expect(input.value).toBe('https://unsubmitted.example.test/original')
      expect(input.selectionStart).toBe(8); expect(input.selectionEnd).toBe(19)
      expect(stage!.closest('[hidden],[inert]')).toBeNull()
      expect(host.querySelector('.browser-toolbar')).not.toBeNull()
      expect(host.querySelector('[aria-label^="Browser activity:"]')).not.toBeNull()
      expect(document.querySelectorAll('[data-browser-presentation-id="survey-original"]')).toHaveLength(1)
      expect(document.querySelectorAll('[data-native-browser-stage="original-browser"]')).toHaveLength(1)
      expect(vi.mocked(api.browser.updatePresentation).mock.calls.filter(([id]) => id === 'survey-original-lease').at(-1)?.[1]).toMatchObject({ visible: true, bounds: { x: 220, y: 74 } })
      expect(activate.mock.calls.some(([id, action]) => id === 'survey-original-lease' && action.kind === 'select')).toBe(true)
      expect(useAppStore.getState().tabs['original-tab']?.regions['original-region']).toBe(browser)
      expect(create).not.toHaveBeenCalled()
      const replacement = document.createElement('div'); replacement.id = host.id
      const ancestor = document.createElement('section'), laterInput = document.createElement('input')
      ancestor.append(replacement); host.remove(); document.body.append(ancestor, laterInput); laterInput.focus()
      try {
        // The logical slot address is unchanged while its DOM element/ancestor is replaced.
        await render([presentations[1]!]); await settle()
        expect(replacement.querySelector('.browser-surface')).toBe(pane)
        expect(replacement.querySelector('[data-browser-presentation-id="survey-original"]')).toBe(stage)
        expect(replacement.querySelector('[aria-label="Browser address"]')).toBe(input)
        expect(input.value).toBe('https://unsubmitted.example.test/original')
        expect([input.selectionStart, input.selectionEnd]).toEqual([8, 19])
        expect(document.activeElement).toBe(laterInput)
        expect(stage!.closest('[hidden],[inert]')).toBeNull()
      } finally { ancestor.remove(); laterInput.remove() }
    })
  } finally {
    if (previousMedia) Object.defineProperty(navigator, 'mediaDevices', previousMedia)
    else Reflect.deleteProperty(navigator, 'mediaDevices')
    rect.mockRestore(); activate.mockRestore(); arm.mockRestore(); ack.mockRestore(); play.mockRestore()
  }
})

type Shape = 'error' | 'blank' | 'page'
function assertPane(host: HTMLElement, shape: Shape) {
  expect(host.querySelectorAll('.browser-surface')).toHaveLength(1)
  expect(host.querySelectorAll('.browser-toolbar')).toHaveLength(1)
  expect(host.querySelector('[aria-label="Browser address"]')).not.toBeNull()
  if (shape === 'error') {
    expect(host.textContent).toContain('Page needs attention')
    expect(host.textContent).toContain('ERR_NAME_NOT_RESOLVED')
    expect([...host.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Retry')).toBe(true)
  }
}
async function withPane(shape: Shape, early: boolean, check: (fixture: {
  root: ReturnType<typeof createRoot>; primary: HTMLElement; host: HTMLElement;
  render: (next?: WorkbenchBrowserPresentation[], primaryHost?: string) => Promise<void>;
  browser: BrowserWorkbenchSurface; publish: (change: Partial<BrowserSnapshot>) => Promise<void>;
  create: MockInstance<typeof api.browser.create>; presentations: WorkbenchBrowserPresentation[]
}) => Promise<void>, showSpaceFirst = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = useAppStore.getState(), config = await api.config.get()
  const workspace = { id: 'original-workspace', hostId: 'local', path: _hygiene_fixturePath("source-fixture"), name: 'Research', kind: 'folder' as const }
  const page = await api.browser.create('original-browser', shape === 'blank' ? 'about:blank' : 'https://example.invalid/', workspace.id)
  const browser = { ...page, kind: 'browser' as const, browserId: page.id, regionId: 'original-region', workspaceId: workspace.id,
    error: shape === 'error' ? 'ERR_NAME_NOT_RESOLVED (-105)' : null, loading: false }
  const tab = createWorkbenchTab('original-tab', browser)
  const reference = { displayWorkspaceId: workspace.id, groupId: 'original-group', tabId: tab.id, regionId: browser.regionId }
  const make = (surface: 'space' | 'survey', visible: boolean): WorkbenchBrowserPresentation => ({
    occurrence: { presentationId: surface + '-original', location: reference }, stageHostId: surface + '-original-slot', visible,
    active: visible, yieldToFocusRing: false, target: { hostId: surface + '-original-host', surface, active: visible, visible, reference,
      projection: { entity: { kind: 'region', regionId: reference.regionId }, presentationId: surface + '-original',
        displayWorkspaceId: workspace.id, catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [] },
        selection: [reference], onSelect: () => {} } }
  })
  const presentations = [make('space', showSpaceFirst), make('survey', !showSpaceFirst)]
  useAppStore.setState({ ...initial, config: { ...config, workspaces: [workspace] }, mainSurface: 'survey', tabs: { [tab.id]: tab },
    layouts: { [workspace.id]: createWorkspaceLayout('original-group', [tab.id]) }, toolsOpen: false,
    surveyZoneSelection: { zoneId: 'original-zone', selection: [reference], active: reference } }, true)
  const create = vi.spyOn(api.browser, 'create')
  const spies = [create, vi.spyOn(api.browser, 'registerPresentation').mockImplementation(async request => ({ leaseId: request.occurrence.presentationId + '-lease' })),
    vi.spyOn(api.browser, 'updatePresentation').mockResolvedValue(undefined), vi.spyOn(api.browser, 'removePresentation').mockResolvedValue(undefined),
    vi.spyOn(api.browser, 'onPresentationEvent').mockImplementation(() => () => {})]
  const primary = document.createElement('div'); primary.hidden = !showSpaceFirst; document.body.append(primary); const root = createRoot(primary)
  const host = document.createElement('div'); host.id = presentations[1]!.stageHostId; if (early) document.body.append(host)
  const render = (next = presentations, primaryHost = 'space-original-host') => act(async () => {
    const current = useAppStore.getState().tabs[tab.id]?.regions[browser.regionId]
    if (current?.kind !== 'browser') throw new Error('Missing original browser')
    root.render(createElement(BrowserPane, {
      tab: current, presentations: next, visible: false, presentationTargetId: primaryHost,
      renderPresentationFrame: content => createElement('section', { 'data-workbench-region-id': browser.regionId }, content)
    }))
  })
  const publish = async (change: Partial<BrowserSnapshot>) => {
    await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated',
      browser: { ...page, loading: false, appLinkNotice: null, certificateRequest: null, ...change } }))
    await render()
  }
  try { await render(); await settle(); await check({ root, primary, host, render, browser, publish, create, presentations }) }
  catch (error) { if (error instanceof AggregateError) throw new Error(error.errors.map(entry => entry?.stack ?? String(entry)).join("\n")); throw error }
  finally { await act(async () => root.unmount()); primary.remove(); host.remove(); useAppStore.setState(initial, true); spies.forEach(spy => spy.mockRestore()); vi.unstubAllGlobals() }
}

it('[browser-role-handoff] yields the shared primary home to Survey and back without replacing either original input tree', async () => {
  await withPane('page', true, async ({render, presentations, browser, create}) => {
    const sharedId=`browser-pane-home:${JSON.stringify([browser.regionId,'original-browser'])}`
    const shared=document.getElementById(sharedId)!,space=shared.querySelector('.browser-surface')!
    const input=space.querySelector<HTMLInputElement>('[aria-label="Browser address"]')!
    const draft='https://unsubmitted.example.test/kept-original-draft'
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,draft);input.dispatchEvent(new Event('input',{bubbles:true}))})
    input.setSelectionRange(8,19)
    const other=document.createElement('input');document.body.append(other);other.focus()
    try {
      await render([{...presentations[0]!,visible:false,active:false},{...presentations[1]!,visible:true,active:true}],'survey-original-host');await settle()
      expect(shared.querySelectorAll('.browser-surface')).toHaveLength(1)
      expect(shared.querySelector('.browser-surface--survey')).not.toBeNull()
      const originalSpaceSlot=[...document.querySelectorAll<HTMLElement>('[id]')].find(node=>node.id.startsWith('browser-pane-content:')&&node.id.includes('space-original'))!
      expect(originalSpaceSlot).toBeDefined();expect(originalSpaceSlot.closest('.retained-workbench-parking[inert]')).not.toBeNull()
      expect(originalSpaceSlot.querySelector('.browser-surface')).toBe(space)
      expect(space.querySelector('[aria-label="Browser address"]')).toBe(input)
      expect(input.value).toBe(draft);expect([input.selectionStart,input.selectionEnd]).toEqual([8,19]);expect(document.activeElement).toBe(other)
      const survey=shared.querySelector('.browser-surface')!,surveyInput=survey.querySelector('[aria-label="Browser address"]')
      await render([{...presentations[0]!,visible:true,active:true},{...presentations[1]!,visible:false,active:false}],'space-original-host');await settle()
      expect(shared.querySelectorAll('.browser-surface')).toHaveLength(1);expect(shared.querySelector('.browser-surface')).toBe(space)
      expect(document.body.contains(survey)).toBe(true);expect(survey.closest(`#${CSS.escape(presentations[1]!.stageHostId)}`)).not.toBeNull()
      expect(survey.querySelector('[aria-label="Browser address"]')).toBe(surveyInput)
      expect(space.querySelector('[aria-label="Browser address"]')).toBe(input);expect(input.value).toBe(draft)
      expect([input.selectionStart,input.selectionEnd]).toEqual([8,19]);expect(document.activeElement).toBe(other)
      expect(useAppStore.getState().tabs['original-tab']?.regions['original-region']).toBe(browser);expect(create).not.toHaveBeenCalled()
    } finally {other.remove()}
  }, true)
})

it('[browser-role-handoff] keeps the original hidden alias in its private parked frame until the exact late destination arrives', async () => {
  await withPane('error', true, async ({render,presentations,browser,create}) => {
    const shared=document.getElementById(`browser-pane-home:${JSON.stringify([browser.regionId,'original-browser'])}`)!
    const space=shared.querySelector('.browser-surface')!,input=space.querySelector('[aria-label="Browser address"]')
    // No Space stage slot was ever published by this fixture. Its private content slot still exists in its retained frame.
    expect(document.getElementById(presentations[0]!.stageHostId)).toBeNull()
    await render([{...presentations[0]!,visible:false,active:false},{...presentations[1]!,visible:true,active:true}],'survey-original-host');await settle()
    expect(shared.querySelectorAll('.browser-surface')).toHaveLength(1)
    expect(space.closest('.retained-workbench-parking[inert]')).not.toBeNull()
    expect(space.querySelector('[aria-label="Browser address"]')).toBe(input)
    const late=document.createElement('div');late.id=presentations[0]!.stageHostId;document.body.append(late)
    try {
      await render([{...presentations[0]!,visible:true,active:true},{...presentations[1]!,visible:false,active:false}],'survey-original-host');await settle()
      expect(late.querySelector('.browser-surface')).toBe(space);expect(late.querySelector('[aria-label="Browser address"]')).toBe(input)
      expect(shared.querySelectorAll('.browser-surface')).toHaveLength(1)
      expect(useAppStore.getState().tabs['original-tab']?.regions['original-region']).toBe(browser);expect(create).not.toHaveBeenCalled()
    } finally {late.remove()}
  }, true)
})
