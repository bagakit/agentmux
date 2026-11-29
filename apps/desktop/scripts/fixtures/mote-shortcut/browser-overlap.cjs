const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { systemPreferences } = require('electron')

const contains = (box, { x, y }) => box.x <= x && x < box.x + box.width && box.y <= y && y < box.y + box.height
const topmost = (owners, point) => [...owners.orderedChildren].reverse().find(owner => owner.drawn && contains(owner.bounds, point))

async function captureOriginalWindow(win, evidence, label) {
  if (process.platform !== 'darwin') return { captured: false, reason: 'macOS exact-window capture is unavailable' }
  const access = systemPreferences.getMediaAccessStatus('screen')
  const sourceId = win.getMediaSourceId()
  const id = /^window:(\d+):\d+$/.exec(sourceId)?.[1]
  if (access !== 'granted' || !id) return { captured: false, access, sourceId }
  const file = 'browser-overlap-' + label + '-os-compositor.png'
  const identity = { file, sourceId, nativeId: id, windowId: win.id, pid: process.pid }
  try {
    execFileSync('/usr/sbin/screencapture', ['-x', '-o', '-l', id, join(evidence, file)], { timeout: 5000, stdio: 'pipe' })
    const bytes = await readFile(join(evidence, file))
    assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    return { captured: true, ...identity, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  } catch (error) { return { captured: false, ...identity, reason: String(error) } }
}

module.exports = async ({ result, win, native, read, until, waitNative, capture, pin, close, click, facts, panel, evidence }) => {
  const id = 'private-browser-behind'
  const geometry = () => read(`(() => {
    const box = element => { const {x, y, width, height} = element.getBoundingClientRect(); return {x, y, width, height} }
    const float = ${panel}, stage = [...document.querySelectorAll('[data-native-browser-stage="${id}"]')].find(node => node.getBoundingClientRect().width)
    const browser = stage.closest('.browser-surface'), toolbar = browser.querySelector('.browser-toolbar')
    return { float: box(float), browser: box(browser), stage: box(stage), toolbar: box(toolbar), visible: float.matches(':popover-open'),
      ready: float.style.visibility, overlayMotion: float.dataset.nativeOverlayMotion, backdrop: getComputedStyle(float).backgroundColor }
  })()`)
  result.step = 'actual-right-browser-and-mote-launcher'
  await read('window.moteProof.showSplitBrowser()')
  const original = (await waitNative(owners => owners.browsers.some(owner => owner.browserId === id && owner.drawn && owner.bounds.width > 0 && !owner.loading))).browsers.find(owner => owner.browserId === id)
  assert.equal((await native.verifyPageInput(id, 'original-page-before-mote', 'click', false)).passed, true)
  const before = await facts()
  const notifications = 'document.querySelector(".global-system-notices__trigger").getAttribute("aria-label")'
  const beforeNotifications = await read(notifications)
  const capturePage = win.webContents.capturePage.bind(win.webContents)
  const injected = []
  const fault = process.env.AGENTMUX_BROWSER_OVERLAP_FAIL
  let failNext = fault === 'open' ? 1 : fault === 'exhausted' ? 2 : 0
  let recoveredFrames = 0
  if (fault) win.webContents.capturePage = (bounds, ...rest) => {
    const originalFloat = bounds?.width >= 700 && bounds?.height >= 500 && bounds?.x < 20
    if (failNext && originalFloat) {
      failNext--
      injected.push({ bounds, at: Date.now() })
      return Promise.reject(new Error('Private original Renderer frame temporarily unavailable'))
    }
    const captured = capturePage(bounds, ...rest)
    return originalFloat && injected.length ? captured.then(image => { recoveredFrames++; return image }) : captured
  }
  const openedAt = Date.now()
  await pin()
  await until(`(${panel}).style.visibility === 'visible'`)
  const shown = await geometry()
  const point = { x: Math.max(shown.float.x, original.bounds.x) + 20, y: Math.max(shown.float.y, original.bounds.y) + 20 }
  assert.ok(contains(shown.float, point) && contains(original.bounds, point), 'The actual Mote overlaps the right Browser stage')
  result.browserOverlap = { shown, point, firstAt: Date.now() - openedAt, first: native.owners(), original, injected, evidence: [] }
  if (fault === 'exhausted') {
    result.step = 'actual-mote-failed-frame-servicing-and-reopen'
    const failure = () => native.receipt.overlayUpdates.find(entry => entry.receipt.warning?.includes('Private original Renderer frame temporarily unavailable'))
    const failed = await waitNative(owners => failure() && !owners.chrome.some(one => contains(one.bounds, point)))
    assert.equal(injected.length, 2, 'Both bounded attempts actually failed')
    assert.equal(topmost(failed, point)?.webContentsId, original.webContentsId, 'An unpainted owner does not occupy Browser input')
    await until(`${notifications} !== ${JSON.stringify(beforeNotifications)}`)
    result.browserOverlap.failure = { receipt: failure(), notifications: await read(notifications), beforeNotifications }
    result.browserOverlap.evidence.push(await captureOriginalWindow(win, evidence, 'unavailable-original-frame'))
    await close()
    await pin()
    await until(`${panel}.style.visibility === "visible"`)
  }
  result.step = 'actual-overlap-native-chrome-paint'
  const owners = await waitNative(owners => owners.chrome.some(owner => owner.interactive && owner.drawn && contains(owner.bounds, point)))
  const top = topmost(owners, point)
  const chrome = owners.chrome.find(owner => owner.webContentsId === top?.webContentsId)
  assert.ok(chrome, 'Browser overlap is painted and receives input through original Chrome')
  result.browserOverlap.settled = owners
  result.browserOverlap.settledAt = Date.now() - openedAt
  if (fault === 'repaint') {
    result.step = 'actual-original-frame-transient-repaint-recovery'
    failNext = 1
    await click(`${panel}.querySelector(${JSON.stringify('button[aria-label="Show Mote avatars only"]')})`)
    await until(panel + '.dataset.moteNavigation === "avatars"')
    await waitNative(current => injected.length === 1 && recoveredFrames > 0 && current.chrome.some(one => one.webContentsId === chrome.webContentsId &&
      one.interactive && one.paintStage === 'Chrome image'))
    assert.equal(topmost(native.owners(), point)?.webContentsId, chrome.webContentsId)
  }
  if (fault && fault !== 'exhausted') assert.equal(injected.length, 1, 'The requested frame failure was actually consumed')

  const interact = async (target, label, action, regionId) => {
    const control = await read(`(() => { const e = document.querySelector(${JSON.stringify(target)}), r = e.getBoundingClientRect()
      const hit = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      if (!e.contains(document.elementFromPoint(hit.x, hit.y))) throw new Error('Original control is clipped or occluded: ' + e.getAttribute('aria-label'))
      return hit
    })()`)
    assert.ok(contains(original.bounds, control), 'The chosen original control actually overlaps the Browser')
    const current = await waitNative(current => current.chrome.some(one => one.interactive &&
      (!regionId || one.regionId === regionId) && one.webContentsId === topmost(current, control)?.webContentsId))
    const response = await native.verifyChromeControl(topmost(current, control).bounds, label, control, action)
    assert.equal(response.passed, true, JSON.stringify(response.failure))
    return response
  }
  result.step = 'actual-mote-menu-over-native-browser'
  await interact('#pmo-teams-topic-floating-panel [data-mote-main-agent-trigger]', 'overlapping-main-agent-open')
  await until(`(() => { const menu = document.querySelector('[data-mote-main-agent-dialog]')
    return menu?.checkVisibility() && menu.hasAttribute('data-positioned') && getComputedStyle(menu).opacity === '1'
  })()`)
  const menuOwner = (await waitNative(current => current.chrome.some(one => one.interactive && one.attached &&
    one.regionId !== chrome.regionId && one.bounds.x > 0 && one.bounds.y > 0))).chrome.find(one => one.interactive &&
      one.attached && one.regionId !== chrome.regionId && one.bounds.x > 0 && one.bounds.y > 0)
  await capture('right-browser-mote-menu-renderer')
  result.browserOverlap.evidence.push(await captureOriginalWindow(win, evidence, 'mote-menu'))
  await interact('[data-mote-main-agent-dialog] button[aria-label="关闭主 Agent 菜单"]', 'overlapping-main-agent-close', undefined, menuOwner.regionId)
  await until('!document.querySelector("[data-mote-main-agent-dialog]")?.checkVisibility()')
  await until(`${panel}?.matches(":popover-open")`)

  result.step = 'actual-mote-resize-over-native-browser'
  await interact('#pmo-teams-topic-floating-panel [aria-label="Resize Mote window"]', 'overlapping-mote-resize', { drag: { x: 76, y: -35 } })
  await until(`${panel}.getBoundingClientRect().width > ${shown.float.width + 40} && ${panel}.dataset.moteResizing === "false"`)
  const resized = await geometry()
  await waitNative(current => current.chrome.some(one => one.interactive && one.bounds.width === resized.float.width && one.bounds.height === resized.float.height))
  result.browserOverlap.resized = resized
  await capture('right-browser-mote-renderer')
  result.browserOverlap.evidence.push(await captureOriginalWindow(win, evidence, 'right-browser-mote'))

  result.step = 'original-browser-input-after-mote-closes'
  await close()
  const closed = await waitNative(owners => !owners.chrome.some(owner => contains(owner.bounds, point)))
  assert.equal(topmost(closed, point)?.webContentsId, original.webContentsId, 'Closing Mote restores input to the same original Browser')
  const after = await facts()
  for (const key of ['tabs', 'layouts', 'activeWorkspaceId', 'mainSurface', 'drafts', 'outbox', 'runs']) assert.deepEqual(after[key], before[key])
  result.browserOverlap.closed = closed
  const pageInput = await native.verifyPageInput(id, 'original-page-after-mote', 'click', false)
  assert.equal(pageInput.passed, true, JSON.stringify(pageInput.failure))
  assert.equal(pageInput.expectedWebContentsId, original.webContentsId)
  assert.equal(pageInput.pageAfter.clicks, 2, 'The original live page and its two trusted clicks survive')
  result.browserOverlap.evidence.push(await captureOriginalWindow(win, evidence, 'original-browser-restored'))
}
