import assert from 'node:assert/strict'
import { WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import type { SystemWebUrlResult } from '../../../src/shared/system-web-url'
import { nativeUntil } from './native-input'

type Identity = { browserId: string; contentsId: number }
type Request = { url: string; started: number; result: Promise<{ receipt: SystemWebUrlResult; receiptMs: number } | null> }

export function surveyOpeningRequest(open: (url: string) => Promise<SystemWebUrlResult>, url: string): Request {
  const started = performance.now()
  return { url, started, result: open(url).then(receipt => ({ receipt, receiptMs: performance.now() - started })) }
}

export async function clickSavedSurveyPage(window: BrowserWindow, url: string, identity: Identity): Promise<Request> {
  const contents = window.webContents
  const selector = `[data-survey-page-browser-id="${identity.browserId}"] button.survey-item`
  const point = await contents.executeJavaScript(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)})
    if (!button?.checkVisibility()) return null
    button.scrollIntoView({block:'nearest'})
    const r = button.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
    return button.contains(document.elementFromPoint(x,y)) ? {x,y} : null
  })()`)
  assert.ok(point, 'The exact saved Survey page must be reachable from its actual button')
  contents.debugger.attach('1.3')
  try {
    const input = { ...point, button: 'left', clickCount: 1 }
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { ...input, type: 'mousePressed' })
    const started = performance.now()
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { ...input, type: 'mouseReleased' })
    return { url, started, result: Promise.resolve(null) }
  } finally { contents.debugger.detach() }
}

export async function scrollSurveyPage(window: BrowserWindow, contentsId: number): Promise<number> {
  const guest = window.contentView.children.find((view): view is WebContentsView =>
    view instanceof WebContentsView && view.webContents.id === contentsId && view.getVisible())
  assert.ok(guest, 'The saved page must still use the selected visible native view')
  const contents = guest.webContents
  const before = await contents.executeJavaScript('window.scrollY')
  contents.debugger.attach('1.3')
  try {
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 60, y: 150, deltaX: 0, deltaY: 240 })
    for (let frame = 0; frame < 60; frame++) {
      const position = await contents.executeJavaScript('window.scrollY')
      if (position > before) return position
      await new Promise(done => setTimeout(done, 16))
    }
    throw new Error('The selected website did not scroll after real Chromium wheel input')
  } finally { contents.debugger.detach() }
}

async function typeOnOriginalPage(contents: WebContents) {
  const input = await contents.executeJavaScript(`(() => {
    const field = document.getElementById('latency-input')
    if (!field) return null
    const r = field.getBoundingClientRect()
    return { before: field.value, x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })()`)
  assert.ok(input, 'The original visible document owns the input')
  const { before, ...point } = input
  contents.focus()
  contents.debugger.attach('1.3')
  try {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
    }
    assert.equal(await contents.executeJavaScript("document.activeElement?.id"), 'latency-input',
      'The original webpage must receive the pointer and own keyboard focus')
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', text: 'z' })
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ' })
    await nativeUntil(async () => await contents.executeJavaScript("document.getElementById('latency-input')?.value") === before + 'z',
      'original webpage text after Chromium input', 1500)
  } finally { contents.debugger.detach() }
}

/** Observe the sidebar without scrolling it or focusing the page on the test’s behalf. */
export async function verifySelectedSurveyRow(window: BrowserWindow, browserId: string) {
  await nativeUntil(() => window.webContents.executeJavaScript(`(() => {
    const list = document.querySelector('.global-survey-surface .survey-page-list')
    const selected = list?.querySelectorAll('[data-survey-page-region-id][data-selected="true"]')
    if (selected?.length !== 1) return false
    const row = selected[0], area = list.getBoundingClientRect(), rect = row.getBoundingClientRect()
    return row.dataset.surveyPageBrowserId === ${JSON.stringify(browserId)}
      && !!row.querySelector('button[aria-current="page"]') && row.checkVisibility()
      && rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1
  })()`), 'selected original page visible in the Survey list')
}

export async function measureSurveyOpening(window: BrowserWindow, request: Request, expected?: Identity, onPixels?: () => void) {
  const elapsed = () => performance.now() - request.started
  let openingMs: number | null = null
  let shellMs: number | null = null
  let nativeMs: number | null = null
  let captureRetries = 0
  const deadline = performance.now() + 15_000
  const stage = `(() => {
    const home = document.getElementById('survey-surface-home')
    const visible = e => e?.checkVisibility({visibilityProperty:true,opacityProperty:true}) && e.getBoundingClientRect().width > 0
    return {opening:!!visible(home?.querySelector('[data-survey-opening-page]')),
      browserId:[...(home?.querySelectorAll('[data-browser-surface]') ?? [])].find(visible)?.dataset.browserSurface ?? null}
  })()`
  let shellId: string | null = null
  while (performance.now() < deadline) {
    const renderer = await window.webContents.executeJavaScript(stage)
    if (renderer.opening) openingMs ??= elapsed()
    if (renderer.browserId) {
      if (renderer.browserId !== shellId) shellMs = elapsed()
      shellId = renderer.browserId
    }
    const guest = window.contentView.children.find((view): view is WebContentsView =>
      view instanceof WebContentsView && !view.webContents.isDestroyed() && view.webContents.getURL() === request.url)
    if (guest && guest.getVisible() && window.isVisible() && !window.isMinimized() && guest.getBounds().width > 100 && guest.getBounds().height > 100 && shellId && shellMs !== null) {
      nativeMs ??= elapsed()
      const image = await guest.webContents.capturePage().catch(error => {
        if (!(error instanceof Error) || error.message !== 'UnknownVizError') throw error
        captureRetries++
        return null
      })
      if (image && !image.isEmpty()) {
        // Compare the fixture's distinctive background to the actual native pixels.
        const { width, height } = image.getSize(), pixels = image.toBitmap()
        const realWidth = Math.round(Math.sqrt(pixels.length / 4 * width / height))
        const realHeight = Math.floor(pixels.length / (4 * realWidth))
        const center = (Math.floor(realHeight / 2) * realWidth + Math.floor(realWidth / 2)) * 4
        if (Math.abs(pixels[center]! - 117) <= 8 && Math.abs(pixels[center + 1]! - 139) <= 8 && Math.abs(pixels[center + 2]! - 17) <= 8) {
          const pagePixelsMs = elapsed(), contents = guest.webContents
          onPixels?.()
          await typeOnOriginalPage(contents)
          const inputMs = elapsed()
          const result = await request.result
          if (result) {
            assert.equal(result.receipt.state, 'opened', JSON.stringify(result.receipt))
            assert.equal(result.receipt.browserId, shellId, 'Native document and Survey shell must belong to the same completed request')
          }
          const identity = { browserId: shellId, contentsId: contents.id }
          if (expected) assert.deepEqual(identity, expected, 'Reuse must select the same native document')
          await verifySelectedSurveyRow(window, shellId)
          return { url: request.url, openingMs, shellMs, nativeMs, pagePixelsMs, inputMs, receiptMs: result?.receiptMs ?? null, captureRetries, ...identity }
        }
      }
    }
    await new Promise(done => setTimeout(done, 16))
  }
  throw new Error('Exact native Browser pixels were not observed: ' + JSON.stringify({ openingMs, shellMs, nativeMs, shellId, captureRetries }))
}
