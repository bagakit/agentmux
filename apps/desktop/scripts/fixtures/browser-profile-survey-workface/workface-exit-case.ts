import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WebContentsView, type BrowserWindow } from 'electron'

export async function workfaceExitCase({ window, directory, workspaceId, pageUrl, result, cli, click, evaluate, until, holdSurveyReply, receipt }: {
  window: BrowserWindow; directory: string; workspaceId: string; pageUrl: string
  result(args: string[]): Promise<any>; click(selector: string): Promise<void>; evaluate(expression: string): Promise<any>
  cli(args: string[], code: string, actor?: string): Promise<any>
  until<T>(read: () => Promise<T> | T, label: string, budget?: number): Promise<NonNullable<T>>
  holdSurveyReply(channel: 'browser:updatePresentation'): { arrived: Promise<void>; release(): void }
  receipt: any
}) {
  const contents = window.webContents
  contents.debugger.attach('1.3')
  const prepared = await evaluate(`profileSurveyNative.prepareTask(${JSON.stringify(workspaceId)})`)
  const launcher = Object.values<any>(prepared.tabs).flatMap(tab => Object.values<any>(tab.regions))
    .find(region => region.kind === 'launcher' && region.workspaceId === workspaceId)
  assert.ok(launcher)
  // Focus projects the active Tab. Pick an independent Tab so the new
  // workface has no legitimate presentation of the original Browser.
  const actor = await result(['agent', 'open', '--executor', 'proof', '--execution-workspace', workspaceId,
    '--zone', prepared.workbenchSpaceSelection.zoneId, '--new-tab'])
  const other = actor.to
  assert.notEqual(other.tabId, prepared.workbenchSpaceSelection.tabId)
  await until(async () => {
    try {
      const original = JSON.parse(await readFile(join(directory, 'workface-credential.json'), 'utf8'))
      return original.agentSessionId === actor.agent.agentSessionId && Boolean(original.capability)
    } catch { return false }
  }, 'fixture Agent ready')
  await click('button.workbench-tab[data-workbench-tab-id="' + prepared.workbenchSpaceSelection.tabId + '"]')
  const url = pageUrl + '?workface=original'
  const held = holdSurveyReply('browser:updatePresentation')
  // The renderer image excludes native child views. Keep their actual pixels separately.
  const capture = async (name: string, view?: WebContentsView) => {
    if (view) assert.ok(view.getVisible() && window.contentView.children.includes(view))
    const image = await (view?.webContents ?? window).capturePage()
    assert.ok(!image.isEmpty())
    await writeFile(join(directory, 'first-' + name + '.png'), image.toPNG())
  }
  try {
    const opening = await cli(['browser', 'open', '--url', url, '--right-of', launcher.regionId], '', 'workface')
    assert.equal(opening.value.ok, true, JSON.stringify(opening.value.error))
    const opened = opening.value.result
    const browserId = opened.region.browserId
    const page = await until(() => window.contentView.children.find((view): view is WebContentsView =>
      view instanceof WebContentsView && view.getVisible() && view.webContents.getURL() === url && !view.webContents.isLoading()),
    'original Browser visible alongside the launcher')
    let accepted = false
    void held.arrived.then(() => { accepted = true })
    await until(() => accepted, 'visible geometry accepted by the original Main')
    const id = page.webContents.id
    const read = () => evaluate('profileSurveyNative.read()')
    const before = await read()
    assert.equal(before.mainSurface, 'workbench')
    assert.deepEqual(before.launcherDrafts, prepared.launcherDrafts)
    assert.equal(before.tabs[opened.region.tabId].regions[opened.region.regionId].browserId, browserId)
    const draft = 'document.querySelector(\'input[aria-label="Page draft"]\')'
    await page.webContents.executeJavaScript(draft + '.select()')
    await page.webContents.insertText('Original text')
    assert.equal(await page.webContents.executeJavaScript(draft + '.value'), 'Original text')
    receipt.exit = { browserId, id, bounds: page.getBounds(), opening: page.getVisible(), surface: before.mainSurface,
      agentSessionId: actor.agent.agentSessionId }
    await click('button.workbench-tab[data-workbench-tab-id="' + other.tabId + '"]')
    await until(() => evaluate('profileSurveyNative.read().workbenchSpaceSelection?.tabId === ' + JSON.stringify(other.tabId)), 'other Tab selected')
    await click('button[aria-label^="Focus: show execution contexts"]')
    await until(() => evaluate('profileSurveyNative.read().mainSurface === "agents" && document.querySelector(".global-focus-surface")?.checkVisibility()'),
      'actual Focus switch')
    receipt.exit.drawnOnSwitch = page.getVisible()
    const otherRegion = '[data-workbench-region-id="' + other.regionId + '"]'
    await until(() => evaluate('[...document.querySelectorAll(' + JSON.stringify(otherRegion) + ')].some(node => node.checkVisibility())'), 'independent target in Focus')
    await until(() => !page.getVisible(), 'original native page hidden before the outstanding reply', 2000)
    receipt.exit.hiddenBeforeReply = !page.getVisible()
    await capture('focus')
    held.release()
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    assert.equal(page.getVisible(), false, 'Late acknowledgement must not put a native page over Focus')
    receipt.exit.hiddenAfterReply = !page.getVisible()

    // Keep the same Tab selected. The launcher takes its place in Focus
    // while an Agent adds a Browser split to that Tab.
    const newAgent = '.global-focus-surface .focus-project-launcher-button'
    const back = '[aria-label="Return to previous Focus workface"]'
    const launcherOpen = '!!document.querySelector("[data-focus-project-launcher]")?.checkVisibility()'
    const composer = '[data-focus-project-launcher] [contenteditable="true"][role="textbox"]'
    const editing = 'document.activeElement === document.querySelector(' + JSON.stringify(composer) + ')'
    await click(newAgent)
    await until(() => evaluate(launcherOpen), 'New Agent replaces the selected Focus workface')
    await click(composer)
    await contents.debugger.sendCommand('Input.insertText', { text: 'Pending launcher draft' })
    const selection = (await read()).workbenchSpaceSelection
    assert.equal(selection.tabId, other.tabId)
    const start = receipt.ipc.length
    const lateUrl = pageUrl + '?workface=late'
    const additional = await cli(['browser', 'open', '--url', lateUrl, '--right-of', other.regionId], '', 'workface')
    assert.equal(additional.value.ok, true, JSON.stringify(additional.value.error))
    const split = additional.value.result.region
    assert.equal(split.tabId, selection.tabId)
    const late = await until(() => window.contentView.children.find((view): view is WebContentsView =>
      view instanceof WebContentsView && view.webContents.getURL() === lateUrl && !view.webContents.isLoading()),
    'Browser opened by the focused Agent')
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const hiddenRequests = receipt.ipc.slice(start).map(({ channel }: { channel: string }) => channel)
      .filter((channel: string) => ['browser:registerPresentation', 'browser:activatePresentation'].includes(channel))
    receipt.launch = { originalVisible: page.getVisible(), nativeShown: late.getVisible(), bounds: late.getBounds(),
      launcher: await evaluate(launcherOpen), editing: await evaluate(editing), id: late.webContents.id, hiddenRequests }
    await capture('focus-launcher')
    assert.equal(receipt.launch.launcher, true)
    assert.equal(late.getVisible(), false, 'A background split must not cover New Agent')
    assert.equal(page.getVisible(), false)
    assert.deepEqual(hiddenRequests, [], 'No native presentation work for a split without a host')
    assert.equal(receipt.launch.editing, true)
    assert.deepEqual((await read()).workbenchSpaceSelection, selection)
    const stageSelector = JSON.stringify('.focused-tab-workspace [data-native-browser-stage="' + split.browserId + '"]')
    const matchesStage = (view: WebContentsView, rect: Electron.Rectangle) => {
      const actual = view.getBounds(), scale = contents.getZoomFactor()
      return view.getVisible() && (['x', 'y', 'width', 'height'] as const).every(key => actual[key] === Math.round(rect[key] * scale))
    }
    const resume = async () => {
      await click(back)
      await until(async () => {
        const stage = await evaluate(`document.querySelector(${stageSelector})?.getBoundingClientRect().toJSON()`)
        receipt.launch.resumed = { stage, actual: late.getBounds(), scale: contents.getZoomFactor() }
        return stage && matchesStage(late, stage)
      }, 'same split in the actual Focus stage after leaving New Agent')
      assert.equal(late.webContents.id, receipt.launch.id)
    }
    await resume()
    await capture('focus-resume')
    await capture('focus-resume-native', late)
    await click(newAgent)
    await until(() => evaluate(launcherOpen), 'New Agent replaces an already visible Browser')
    await until(() => !late.getVisible(), 'existing native split hidden under New Agent')
    assert.equal(await evaluate('document.querySelector(' + JSON.stringify(composer) + ').textContent'), 'Pending launcher draft')
    await capture('focus-launcher-return')
    await resume()

    // Splitting a leaf replaces the Region slot but preserves its address.
    // The original page must follow the new upper slot, even with a live sibling.
    await evaluate(`(() => {
      const stage = document.querySelector(${stageSelector})
      const slot = stage.closest('[data-workbench-region-reference]').parentElement
      window.readReplacement = () => {
        const current = document.querySelector(${stageSelector})
        const next = current?.closest('[data-workbench-region-reference]')?.parentElement
        return { retained: current === stage, replaced: !slot.isConnected && next?.id === slot.id,
          rect: current?.getBoundingClientRect().toJSON() }
      }
    })()`)
    const belowUrl = pageUrl + '?workface=below'
    const below = await cli(['browser', 'open', '--url', belowUrl, '--below', split.regionId], '', 'workface')
    assert.equal(below.value.ok, true, JSON.stringify(below.value.error))
    assert.equal(below.value.result.region.tabId, split.tabId)
    const lower = await until(() => window.contentView.children.find((view): view is WebContentsView =>
      view instanceof WebContentsView && view.webContents.getURL() === belowUrl && !view.webContents.isLoading() && view.getVisible()),
    'second native page in the new lower split')
    const lowerId = below.value.result.region.browserId
    await until(async () => {
      const { retained, replaced, rect } = await evaluate('window.readReplacement()')
      const sibling = await evaluate(`document.querySelector('.focused-tab-workspace [data-native-browser-stage="${lowerId}"]')?.getBoundingClientRect().toJSON()`)
      const actual = late.getBounds(), scale = contents.getZoomFactor()
      receipt.launch.replacement = { retained, replaced, rect, actual, scale, sibling, lower: lower.getBounds() }
      return retained && replaced && sibling && matchesStage(late, rect) && matchesStage(lower, sibling) &&
        actual.y + actual.height <= lower.getBounds().y
    }, 'the original native page follows the replacement Region slot')
    await evaluate('delete window.readReplacement')
    assert.deepEqual((await read()).workbenchSpaceSelection, selection)
    assert.equal(late.webContents.id, receipt.launch.id)
    await capture('focus-split')
    await capture('focus-split-upper-native', late)
    await capture('focus-split-lower-native', lower)

    await click('[aria-label="Space: show terminal and file workbench"]')
    await click('button.workbench-tab[data-workbench-tab-id="' + opened.region.tabId + '"]')
    await until(() => window.contentView.children.includes(page) && page.getVisible(), 'original native page returned')
    await until(() => !late.getVisible() && !lower.getVisible(), 'both split pages retired from the other Tab')
    assert.equal(page.webContents.id, id)
    assert.equal(await page.webContents.executeJavaScript(draft + '.value'), 'Original text')
    const after = await read()
    assert.equal(after.mainSurface, 'workbench')
    for (const [key, value] of Object.entries(before.launcherDrafts)) assert.deepEqual(after.launcherDrafts[key], value)
    receipt.exit.returned = page.webContents.id
    await capture('returned')
    await capture('native', page)
    // Compare the actual WorkspaceWorkbench focus ring with the native child.
    // A Stage-only test cannot catch a missing focus prop at the parent.
    const measure = async (focused: boolean) => {
      const dom = await evaluate(`(() => {
        const stage = [...document.querySelectorAll('[data-native-browser-stage]')].find(node =>
          node.dataset.nativeBrowserStage === ${JSON.stringify(browserId)} && node.checkVisibility())
        const region = stage?.closest('[data-workbench-region-id]')
        if (!region) return null
        const { x, y, width, height } = stage.getBoundingClientRect()
        return { active: region.classList.contains('workbench-region--active'),
          ring: parseFloat(getComputedStyle(region).getPropertyValue('--region-focus-ring-width')), x, y, width, height }
      })()`)
      if (!dom || dom.active !== focused || !(dom.ring > 0) || !page.getVisible()) return null
      const actual = page.getBounds(), inset = focused ? dom.ring : 0
      const expected = { x: dom.x + inset, y: dom.y, width: dom.width - 2 * inset, height: dom.height - inset }
      const scale = contents.getZoomFactor()
      receipt.exit[focused ? 'focused' : 'unfocused'] = { dom, actual, scale }
      return (['x', 'y', 'width', 'height'] as const).every(key => actual[key] === Math.round(expected[key] * scale))
    }
    await until(() => measure(false), 'unfocused page fills the original stage')
    const focus = await cli(['space', 'focus', '--region', opened.region.regionId, '--input', 'target'], '')
    assert.equal(focus.value.ok, true)
    assert.equal(focus.value.result.navigation.selection.space.regionId, opened.region.regionId)
    await until(() => measure(true), 'focused page clears the native ring without moving the toolbar edge')
    assert.equal(page.webContents.id, id)
    receipt.cases.push({ kind: 'workface-exit', passed: true })
  } finally { held.release() }
}
