import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WebContentsView, type BrowserWindow } from 'electron'

export async function workfaceExitCase({ window, directory, workspaceId, pageUrl, result, cli, click, evaluate, until, holdSurveyReply, receipt }: {
  window: BrowserWindow; directory: string; workspaceId: string; pageUrl: string
  result(args: string[]): Promise<any>; click(selector: string): Promise<void>; evaluate(expression: string): Promise<any>
  cli(args: string[], code: string, actor: string): Promise<any>
  until<T>(read: () => Promise<T> | T, label: string, budget?: number): Promise<T>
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
  const capture = async (name: string) => writeFile(join(directory, 'first-' + name + '.png'), (await window.capturePage()).toPNG())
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
    await click('[aria-label="Space: show terminal and file workbench"]')
    await click('button.workbench-tab[data-workbench-tab-id="' + opened.region.tabId + '"]')
    await until(() => window.contentView.children.includes(page) && page.getVisible(), 'original native page returned')
    assert.equal(page.webContents.id, id)
    assert.equal(await page.webContents.executeJavaScript(draft + '.value'), 'Original text')
    const after = await read()
    assert.equal(after.mainSurface, 'workbench')
    assert.deepEqual(after.launcherDrafts, before.launcherDrafts)
    receipt.exit.returned = page.webContents.id
    await capture('returned')
    await writeFile(join(directory, 'first-native.png'), (await page.webContents.capturePage()).toPNG())
    receipt.cases.push({ kind: 'workface-exit', passed: true })
  } finally { held.release() }
}
