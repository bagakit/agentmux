// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { expect, it, vi } from 'vitest'
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import type { WorkbenchBrowserPresentation } from '../src/renderer/src/components/BrowserPresentationStage'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { BrowserWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { configOwnerFixture } from './helpers/config-owner-fixture'

const dom = composerDOM()
const workspace = composerConfig.workspaces[0]!
const url = 'https://example.invalid/original'
const original: BrowserWorkbenchSurface = {
  id: 'original-browser', browserId: 'original-browser', regionId: 'original-region', navigationId: 'original-navigation',
  workspaceId: workspace.id, kind: 'browser', mode: 'normal', profileId: 'default', url, title: 'Original page',
  loading: false, canGoBack: true, canGoForward: false, viewport: 'responsive', driving: false, appLinkPrompt: null, error: null
}
const screenshot = (scope: ParentNode) => scope.querySelector('.browser-toolbar [aria-label="Screenshot"]')
const more = (scope: ParentNode) => scope.querySelector<HTMLButtonElement>('.browser-toolbar [aria-label="More browser tools"]')!
const settings = (scope: ParentNode) => scope.querySelector<HTMLDetailsElement>('.browser-tools-preferences details')!
const checkbox = (scope: ParentNode, name = 'Screenshot') => [...settings(scope).querySelectorAll('label')]
  .find(label => label.textContent?.trim() === name)!.querySelector('input')!
const editorButton = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLButtonElement>('.browser-tools-preferences button')]
  .find(button => button.textContent?.trim() === text)!

async function press(element: HTMLElement, key: string) {
  await act(async () => element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
}
async function click(element: Element) {
  await act(async () => (element as HTMLElement).click())
}
async function open(scope: ParentNode) {
  await press(more(scope), 'ArrowDown')
  const management = document.querySelector('[role="menuitem"][aria-label="Browser tools"]')!
  expect(management).not.toBeNull()
  await click(management)
  await expand(scope)
}
async function expand(scope: ParentNode) {
  const control = settings(scope)
  expect(control).not.toBeNull()
  await act(async () => {
    control.open = true
    control.dispatchEvent(new Event('toggle'))
  })
}

it.each([0, 18])('previews only the exact occurrence with %i extra Browser workfaces and no extra I/O or renders', async (extra) => {
  const before = await configOwnerFixture({ workspaces: [workspace] })
  const saved = vi.spyOn(api.config, 'save')
  const read = vi.spyOn(api.config, 'get')
  const history = vi.spyOn(api.browser, 'listInputHistory')
  const create = vi.spyOn(api.browser, 'create')
  const navigate = vi.spyOn(api.browser, 'navigate')
  const events = vi.spyOn(api.browser, 'onPresentationEvent')
  const commits = vi.fn()
  const ownerCommits = vi.fn()
  const reference = { displayWorkspaceId: workspace.id, groupId: 'group', tabId: 'tab', regionId: original.regionId }
  const presentation = (label: 'space' | 'survey'): WorkbenchBrowserPresentation => ({
    occurrence: { presentationId: label + '-preview', location: reference }, stageHostId: label + '-preview-host',
    visible: true, active: true, yieldToFocusRing: false, target: { hostId: label + '-host', reference, surface: label, active: true }
  })
  const alias = document.createElement('div')
  alias.id = 'survey-preview-host'
  document.body.append(alias)
  const updates = vi.fn()
  const unsubscribe = useAppStore.subscribe(updates)
  try {
    useAppStore.setState({ config: before.owner.current })
    await dom.render(<>
      <section data-owner="original"><Profiler id="edited" onRender={ownerCommits}><BrowserPane tab={original} visible presentations={[presentation('space'), presentation('survey')]}
        presentationTargetId="space-host" renderPresentationFrame={content => <Profiler id="same-original" onRender={commits}>{content}</Profiler>} /></Profiler></section>
      <Profiler id="siblings" onRender={commits}><section data-owner="siblings">{Array.from({ length: extra }, (_, index) => {
        const id = `neighbor-${index}`
        return <BrowserPane key={id} tab={{ ...original, id, browserId: id, regionId: id }} visible />
      })}</section></Profiler>
    </>)
    const owner = dom.container.querySelector('[data-owner="original"]')!
    const beforeBytes = await before.bytes()
    expect(screenshot(owner)).not.toBeNull()
    expect(screenshot(alias)).not.toBeNull()
    await open(owner)
    expect(alias.querySelector('.browser-management-rail')).toBeNull()
    for (const spy of [saved, read, history, create, navigate, events, commits, updates]) spy.mockClear()

    ownerCommits.mockClear()
    await click(checkbox(owner))
    expect(screenshot(owner)).toBeNull()
    expect(ownerCommits.mock.calls.map(([, phase]) => phase)).toEqual(['update'])
    expect(screenshot(alias)).not.toBeNull()
    expect(dom.container.querySelectorAll('[data-owner="siblings"] .browser-toolbar [aria-label="Screenshot"]')).toHaveLength(extra)
    await press(checkbox(owner), 'Escape')
    expect(document.activeElement).toBe(settings(owner).querySelector('summary'))
    expect(screenshot(owner)).not.toBeNull()

    await expand(owner)
    await click(checkbox(owner))
    expect(screenshot(owner)).toBeNull()
    await click(editorButton(owner, 'Cancel'))
    expect(screenshot(owner)).not.toBeNull()

    await expand(owner)
    await click(checkbox(owner))
    expect(screenshot(owner)).toBeNull()
    await click(owner.querySelector('[aria-label="Close browser tools"]')!)
    expect(screenshot(owner)).not.toBeNull()
    expect(settings(owner).open).toBe(false)
    expect(checkbox(owner).checked).toBe(false)
    expect(await before.bytes()).toBe(beforeBytes)
    for (const spy of [saved, read, history, create, navigate, events, commits, updates]) expect(spy).not.toHaveBeenCalled()

    await open(owner)
    expect(screenshot(owner)).toBeNull()
    await click(editorButton(owner, 'Cancel'))
    expect(checkbox(owner).checked).toBe(true)
    expect(await before.bytes()).toBe(beforeBytes)
    for (const spy of [saved, read, history, create, navigate, events, updates]) expect(spy).not.toHaveBeenCalled()
  } finally {
    unsubscribe()
    await dom.render(null)
    alias.remove()
  }
})

it('keeps the controls and preview together when an unedited field changes during Save', async () => {
  const f = await configOwnerFixture({ workspaces: [workspace] })
  useAppStore.setState({ config: f.owner.current })
  let rejectSave!: (reason: Error) => void
  const save = vi.spyOn(api.config, 'save').mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))
    .mockImplementation((next, expected) => f.owner.edit(expected, next))
  await dom.render(<BrowserPane tab={original} visible />)
  const scope = dom.container
  const viewport = () => scope.querySelector('.browser-toolbar [aria-label="Viewport"]')
  await open(scope)
  await click(checkbox(scope))
  expect(viewport()).not.toBeNull()
  await click(editorButton(scope, 'Save Browser bar'))
  expect(save).toHaveBeenCalledOnce()
  await act(async () => {
    await f.owner.update(config => ({ ...config, browser: { ...config.browser, toolbar: { ...config.browser.toolbar, viewport: false } } }))
    useAppStore.setState({ config: f.owner.current })
  })
  expect(viewport()).toBeNull()
  expect(checkbox(scope, 'Viewport').checked).toBe(false)
  expect(screenshot(scope)).toBeNull()
  expect(save.mock.calls[0]![0].browser.toolbar).toMatchObject({ screenshot: false, viewport: true })
  await act(async () => rejectSave(Object.assign(new Error('Concurrent change'), { code: 'CONFIG_CONFLICT' })))
  await click(editorButton(scope, 'Keep mine'))
  expect(checkbox(scope, 'Viewport').checked).toBe(false)
  await click(editorButton(scope, 'Save Browser bar'))
  await act(async () => { await save.mock.results.at(-1)!.value })
  expect(save.mock.calls[1]![1].browser.toolbar).toMatchObject({ screenshot: true, viewport: false })
  expect((await f.disk()).browser.toolbar).toMatchObject({ screenshot: false, viewport: false })
})

it('suspends preview when leaving a workface and reopens through the restored More', async () => {
  const f = await configOwnerFixture({ workspaces: [workspace] })
  useAppStore.setState({ config: f.owner.current })
  const render = (visible: boolean) => dom.render(<BrowserPane tab={original} visible={visible} />)
  await render(true)
  const scope = dom.container
  const optionalMore = 'browser-toolbar__more--optional'
  expect(more(scope).classList.contains(optionalMore)).toBe(false)
  await open(scope)
  await click(checkbox(scope, 'More'))
  expect(more(scope).classList.contains(optionalMore)).toBe(true)
  await render(false)
  expect(more(scope).classList.contains(optionalMore)).toBe(false)
  await render(true)
  expect(settings(scope).open).toBe(false)
  expect(checkbox(scope, 'More').checked).toBe(false)
  await expand(scope)
  expect(more(scope).classList.contains(optionalMore)).toBe(true)
  await click(scope.querySelector('[aria-label="Close browser tools"]')!)
  expect(more(scope).classList.contains(optionalMore)).toBe(false)
  await open(scope)
  expect(more(scope).classList.contains(optionalMore)).toBe(true)
  await press(checkbox(scope, 'More'), 'Escape')
  expect(more(scope).classList.contains(optionalMore)).toBe(false)
})

it('keeps the original save and retry available when workspace tools temporarily disappear', async () => {
  const f = await configOwnerFixture({ workspaces: [workspace] })
  useAppStore.setState({ config: f.owner.current })
  let rejectSave!: (reason: Error) => void
  const save = vi.spyOn(api.config, 'save').mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))
    .mockImplementation((next, expected) => f.owner.edit(expected, next))
  await dom.render(<BrowserPane tab={original} visible />)
  const scope = dom.container
  await open(scope)
  await click(checkbox(scope))
  const retry = editorButton(scope, 'Save Browser bar')
  retry.focus()
  await click(retry)
  expect(scope.querySelector('.browser-profiles')).not.toBeNull()
  await act(async () => useAppStore.setState({ config: { ...f.owner.current, workspaces: [] } }))
  expect(scope.querySelector('.browser-profiles')).toBeNull()
  expect(document.activeElement).toBe(retry)
  await click(retry)
  expect(save).toHaveBeenCalledOnce()
  await act(async () => rejectSave(new Error('Write interrupted')))
  await act(async () => useAppStore.setState({ config: f.owner.current }))
  expect(scope.querySelector('.browser-profiles')).not.toBeNull()
  expect(editorButton(scope, 'Save Browser bar')).toBe(retry)
  expect(scope.querySelector('.browser-tools-preferences [role="alert"]')?.textContent).toContain('Write interrupted')
  expect(checkbox(scope).checked).toBe(false)
  await click(retry)
  await act(async () => { await save.mock.results.at(-1)!.value })
  expect(save).toHaveBeenCalledTimes(2)
  expect((await f.disk()).browser.toolbar.screenshot).toBe(false)
})

it('retains the exact failed edit for retry, then applies the confirmed save to all workfaces', async () => {
  const f = await configOwnerFixture({ workspaces: [workspace] })
  useAppStore.setState({ config: f.owner.current })
  const save = vi.spyOn(api.config, 'save').mockImplementation((next, expected) => f.owner.edit(expected, next))
  await dom.render(<><section data-owner="original"><BrowserPane tab={original} visible /></section>
    <section data-owner="neighbor"><BrowserPane tab={{ ...original, id: 'neighbor', browserId: 'neighbor', regionId: 'neighbor' }} visible /></section></>)
  const owner = dom.container.querySelector('[data-owner="original"]')!
  const neighbor = dom.container.querySelector('[data-owner="neighbor"]')!
  const bytes = await f.bytes()
  await open(owner)
  await click(checkbox(owner))
  expect(screenshot(owner)).toBeNull()
  f.save.mockRejectedValueOnce(new Error('Private disk temporarily unavailable'))
  await click(editorButton(owner, 'Save Browser bar'))
  expect(owner.querySelector('[role="alert"]')?.textContent).toContain('Private disk temporarily unavailable')
  expect(screenshot(owner)).toBeNull()
  expect(screenshot(neighbor)).not.toBeNull()
  expect(await f.bytes()).toBe(bytes)
  await click(editorButton(owner, 'Save Browser bar'))
  await act(async () => { await save.mock.results.at(-1)!.value })
  expect(save.mock.calls.map(([, expected]) => expected.browser.toolbar.screenshot)).toEqual([true, true])
  expect((await f.disk()).browser.toolbar.screenshot).toBe(false)
  expect(screenshot(neighbor)).toBeNull()
  expect(owner.querySelector('.browser-tools-preferences [role="alert"]')).toBeNull()
})

it.each([false, true])('reveals the original failure locally, with the pane hidden at receipt: %s', async hiddenAtReceipt => {
  const f = await configOwnerFixture({ workspaces: [workspace] })
  useAppStore.setState({ config: f.owner.current })
  let rejectSave!: (reason: Error) => void
  const save = vi.spyOn(api.config, 'save').mockImplementation(() => new Promise((_resolve, reject) => { rejectSave = reject }))
  const render = (visible: boolean) => dom.render(<><section data-owner="original"><BrowserPane tab={original} visible={visible} /></section>
    <section data-owner="neighbor"><BrowserPane tab={{ ...original, id: 'neighbor', browserId: 'neighbor', regionId: 'neighbor' }} visible /></section></>)
  await render(true)
  const owner = dom.container.querySelector<HTMLElement>('[data-owner="original"]')!
  const neighbor = dom.container.querySelector<HTMLElement>('[data-owner="neighbor"]')!
  await open(owner)
  await click(checkbox(owner))

  const rail = owner.querySelector<HTMLElement>('.browser-management-rail')!
  const originalBounds = HTMLElement.prototype.getBoundingClientRect
  Object.defineProperty(rail, 'clientHeight', { value: 240 })
  owner.scrollTop = 17
  neighbor.scrollTop = 34
  rail.scrollTop = 120
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === rail) return new DOMRect(0, 100, 193, 240)
    if (rail.contains(this)) {
      const offset = rail.scrollTop - 120
      if (this.matches('.browser-tools-preferences__actions')) return new DOMRect(0, 304 - offset, 193, 28)
      if (this.matches('.browser-tools-preferences [role="alert"]')) return new DOMRect(0, 346 - offset, 193, 46)
    }
    return originalBounds.call(this)
  })

  const retry = editorButton(owner, 'Save Browser bar')
  retry.focus()
  await click(retry)
  expect(retry.disabled).toBe(false)
  expect(retry.getAttribute('aria-disabled')).toBe('true')
  await click(retry)
  expect(save).toHaveBeenCalledOnce()
  if (hiddenAtReceipt) await render(false)
  await act(async () => rejectSave(new Error('Private disk temporarily unavailable')))

  if (hiddenAtReceipt) {
    expect(rail.scrollTop).toBe(120)
    await render(true)
    expect(rail.scrollTop).toBe(120)
    await expand(owner)
  } else {
    expect(document.activeElement).toBe(retry)
  }
  expect(rail.scrollTop).toBe(172)
  expect(owner.scrollTop).toBe(17)
  expect(neighbor.scrollTop).toBe(34)
  expect(checkbox(owner).checked).toBe(false)
  expect(retry.disabled).toBe(false)
  expect(owner.querySelector('[role="alert"]')?.getBoundingClientRect().bottom).toBe(340)
})
