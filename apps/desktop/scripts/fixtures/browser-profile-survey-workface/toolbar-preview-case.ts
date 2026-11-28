import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow, WebContentsView } from 'electron'
import { nativeInput, nativeUntil } from './native-input'

export async function toolbarPreviewCase({ phase, directory, window, evaluate, result, receipt, workspaceId, pageUrl, rejectNextSave }: {
  phase: string; directory: string; window: BrowserWindow; workspaceId: string; pageUrl: string
  evaluate(expression: string): Promise<any>; result(args: string[]): Promise<any>; receipt: any; rejectNextSave(): void
}) {
  const preference = 'browser.toolbar.screenshot'
  const inspect = async () => (await result(['settings', 'inspect', preference])).entries[0]?.value
  const path = join(directory, 'toolbar-preview-identity.json')
  const forBrowser = (id: string) => `[data-browser-surface=${JSON.stringify(id)}]`
  const guest = (url: string) => window.contentView.children.find(view => {
    const contents = (view as WebContentsView).webContents
    return contents && !contents.isDestroyed() && contents.getURL() === url && !contents.isLoading()
  }) as WebContentsView | undefined
  const reopen = async (identity: { id: string; region: string; url: string; neighbor: { id: string; region: string; url: string } }) => {
    const tabs = (await evaluate('profileSurveyNative.read()')).tabs as Record<string, { regions: Record<string, { browserId: string; regionId: string; url: string }> }>
    assert.ok(Object.values(tabs).some(tab => tab.regions[identity.region]?.browserId === identity.id && tab.regions[identity.neighbor.region]?.browserId === identity.neighbor.id))
    for (const page of [identity, identity.neighbor]) {
      await nativeUntil(() => guest(page.url)?.getVisible(), 'original native page after restart')
      assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(forBrowser(page.id) + ' .browser-toolbar [aria-label="Screenshot"]')}).length`), 0)
    }
    assert.equal(await inspect(), false)
  }

  if (phase === 'restart') {
    receipt.recoveredIdentity = JSON.parse(await readFile(path, 'utf8'))
    await reopen(receipt.recoveredIdentity)
    receipt.cases.push({ kind: 'toolbar-preview', passed: true })
    return
  }

  assert.equal(await inspect(), true)
  const task = await evaluate(`profileSurveyNative.prepareTask(${JSON.stringify(workspaceId)})`)
  const launcher = Object.values(task.tabs).flatMap((tab: any) => Object.values(tab.regions)).find((region: any) =>
    region.kind === 'launcher' && region.workspaceId === workspaceId) as { regionId: string } | undefined
  assert.ok(launcher)
  const url = pageUrl + '?toolbar=original'
  const opened = await result(['browser', 'open', '--url', url, '--in-region', launcher.regionId])
  const { browserId: id, regionId: region } = opened.region
  assert.ok(id && region)
  const view = await nativeUntil(() => { const candidate = guest(url); return candidate?.getVisible() && candidate }, 'original active native Browser')
  const chrome = nativeInput(window.webContents, receipt.toolbarInputs = [])
  const scope = forBrowser(id)
  const bar = scope + ' .browser-toolbar'
  const details = scope + ' .browser-tools-preferences details'
  const screenshot = bar + ' [aria-label="Screenshot"]'
  const settings = details + ' summary'
  const more = bar + ' [aria-label="More browser tools"]'
  const close = scope + ' [aria-label="Close browser tools"]'
  const selective = (label: string) => chrome.click(details + ' label', label)
  const visible = (selector: string) => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`)
  const present = (selector: string) => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
  const openTools = async () => {
    await chrome.click(more)
    await chrome.click('[role="menuitem"][aria-label="Browser tools"]')
    await chrome.click(settings)
    await nativeUntil(() => evaluate(`document.querySelector(${JSON.stringify(details)})?.open`), 'the original Browser bar editor')
  }
  const capture = async (scene: string) => {
    const file = `first-toolbar-preview-${scene}.png`
    const image = await window.capturePage()
    await writeFile(join(directory, file), image.toPNG())
    receipt.frames.push({ file, scene, content: 'production Renderer', size: image.getSize() })
  }

  try {
    window.setContentSize(1600, 900)
    await evaluate('profileSurveyNative.appearance("dark")')
    await nativeUntil(() => visible(screenshot), 'wide original Screenshot action')
    await openTools()
    await capture('wide-before')
    const ipcBefore = receipt.ipc.length
    const savedBytes = await readFile(join(directory, 'config.json'), 'utf8')
    await selective('Screenshot')
    assert.equal(await present(screenshot), false, 'Wide original tool reacts to the draft')
    await capture('wide-editing')
    await chrome.key('Escape', 'Escape', 27)
    await nativeUntil(() => visible(screenshot), 'Escape restores the original bar')
    assert.equal(await evaluate(`document.activeElement === document.querySelector(${JSON.stringify(settings)})`), true)
    await capture('wide-escape')
    await chrome.click(settings)
    await selective('Screenshot')
    await chrome.click(close)
    await nativeUntil(() => visible(screenshot), 'closing Browser tools restores the original bar')
    assert.equal(await readFile(join(directory, 'config.json'), 'utf8'), savedBytes)
    assert.equal(await inspect(), true)
    const unrelated = /^(?:config:|browser:(?:create|restore|close|reload|navigate|listInputHistory|registerPresentation|removePresentation))/
    assert.deepEqual(receipt.ipc.slice(ipcBefore).filter((event: { channel: string }) => unrelated.test(event.channel)), [])
    const neighborUrl = pageUrl + '?toolbar=neighbor'
    const split = await result(['browser', 'open', '--url', neighborUrl, '--right-of', region])
    const neighbor = { id: split.region.browserId as string, region: split.region.regionId as string, url: neighborUrl }
    await nativeUntil(() => guest(neighborUrl)?.getVisible(), 'native adjacent Browser')
    window.setContentSize(900, 690)
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await nativeUntil(() => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches && document.querySelector(${JSON.stringify(scope)}).getBoundingClientRect().width < 460`), 'narrow split and reduced motion actually applied')
    await openTools()
    await selective('More')
    assert.equal(await visible(more), true)
    assert.equal(await visible(bar + ' input[aria-label="Browser address"]'), true)
    assert.equal(await visible(bar + ' [aria-label="Close split"]'), true)
    assert.equal(await present(screenshot), false)
    const neighborShot = forBrowser(neighbor.id) + ' .browser-toolbar [aria-label="Screenshot"]'
    assert.equal(await present(neighborShot), true)
    const save = details + ' button'
    await capture('narrow-editing-reduced-motion')
    rejectNextSave()
    await chrome.click(save, 'Save Browser bar')
    await nativeUntil(() => visible(scope + ' .browser-tools-preferences [role="alert"]'), 'the actual save failure remains actionable')
    assert.equal(await present(screenshot), false)
    assert.equal(await inspect(), true)
    await capture('narrow-save-error-reduced-motion')
    await chrome.click(save, 'Save Browser bar')
    await nativeUntil(async () => await inspect() === false, 'actual public read of the saved preference')
    await nativeUntil(async () => !await present(neighborShot), 'adjacent Browser reads the saved toolbar')
    const nativeFile = 'first-toolbar-preview-native-page.png'
    await writeFile(join(directory, nativeFile), (await view.webContents.capturePage()).toPNG())
    receipt.frames.push({ file: nativeFile, content: 'original native Browser' })
    assert.equal(guest(url)?.webContents.id, view.webContents.id)
    await evaluate('profileSurveyNative.checkpoint()')
    receipt.savedIdentity = { id, region, url, neighbor }
    await writeFile(path, JSON.stringify(receipt.savedIdentity))
    receipt.cases.push({ kind: 'toolbar-preview', passed: true })
  } finally {
    chrome.release()
  }
}
