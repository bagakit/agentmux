import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { AgentMuxFileAgentSessionStore } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { RuntimeController } from '../../../src/main/runtime-controller'
import { attachLauncherAgentPosition, launcherCreationSpatialIntent } from '../../../src/main/goal-discussion-handoff'
import { WorkbenchUserStateStore } from '../../../src/main/workbench-user-state'
import { localRuntimeConnector } from '../../../test/helpers/local-runtime-connector'
import type { AgentLaunchInput, AppConfig } from '../../../src/shared/contracts'

const [html, root, phase, preload, evidence, node, provider] = process.argv.slice(2) as string[]
app.setPath('userData', join(root!, 'user-data'))
app.setPath('sessionData', join(root!, 'session-data'))
const executor = { label: 'Private Codex', providerId: 'codex', command: node, args: [provider],
  env: { AGENTMUX_FAKE_READY_MODE: 'before', CODEX_HOME: join(root!, 'codex') }, injectAgentMuxGuide: false }
const config = { version: 9, hosts: [{ id: 'local', label: 'Private Focus device', kind: 'local' }],
  executors: { codex: executor, 'codex-review': { ...executor, label: 'Private Codex review' } },
  workspaces: [
    { id: 'alpha', hostId: 'local', name: 'Launcher Alpha', kind: 'folder', path: join(root!, 'alpha') },
    { id: 'beta', hostId: 'local', name: 'Launcher Beta', kind: 'folder', path: join(root!, 'beta') },
    { id: 'beta-feature', hostId: 'local', name: 'Launcher Beta feature', kind: 'worktree',
      path: join(root!, 'beta-feature'), repoPath: join(root!, 'beta'), branch: 'feature/review' }
  ],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } } as AppConfig
const runtime = new RuntimeController(new AgentMuxFileAgentSessionStore(join(root!, 'agent-sessions.json')), localRuntimeConnector)
const spatial = new AgentMuxSpatialStateStore()
const user = new WorkbenchUserStateStore(join(app.getPath('userData'), 'workbench-user-state.json'))
const receipt: Record<string, unknown> = { phase, pid: process.pid, passed: false }
const launches: AgentLaunchInput[] = []
let win: BrowserWindow
let originals: Awaited<ReturnType<RuntimeController['launchAgent']>>[] = []
let next: 'fail' | 'delayed' | 'interrupted' | undefined
let release: (() => void) | undefined
let delayed: Awaited<ReturnType<RuntimeController['launchAgent']>> | undefined
let delayedFailure: unknown
let delayedStage: 'runtime' | 'spatial' | undefined
const interruptedStorage = new Map<string, { request: unknown; diskDurability: string }>()
let utilityLaunches = 0
ipcMain.handle('project-history:request', async (event, operation, ...args) => {
  switch (operation) {
    case 'setup': return { config, phase, originals: originals.map(value => value.session) }
    case 'snapshot': return await runtime.snapshot(config)
    case 'spatial-read': return await spatial.read()
    case 'spatial-commit': return await spatial.commit(args[0])
    case 'user-read': return await user.read()
    case 'user-write': return await user.writeFromRenderer(event.senderFrame!, args[0], () => event.sender === win.webContents)
    case 'user-import': return await user.importIfAbsent(args[0])
    case 'flush': await user.read(); return
    case 'attach': return await runtime.attachSession(event.sender.id, args[0], args[1] ?? 0, config)
    case 'detach': return await runtime.detachSession(event.sender.id, args[0])
    case 'replay': return await runtime.readSessionReplay(event.sender.id, args[0], args[1])
    case 'resize': return await runtime.resizeSessionAttachment(event.sender.id, args[0], args[1], args[2])
    case 'timeline': return await runtime.sessionTimeline(args[0])
    case 'historySources': return await runtime.sessionHistorySources()
    case 'refresh': return await runtime.refresh(args[0], config)
    case 'resolve': return await runtime.resolveSession(args[0], config)
    case 'launch-terminal': utilityLaunches++; return await runtime.launchTerminal(args[0], config)
    case 'launch-agent': {
      const input: AgentLaunchInput = args[0], mode = next
      next = undefined
      launches.push(input)
      if (mode === 'fail') return { failure: {
        message: 'Private launch refusal',
        controlFailure: { disposition: 'not_applied', confirmedInputBytes: null }
      } }
      if (mode === 'interrupted') {
        const saved = JSON.parse(await user.read() ?? '{}')
        const observed = user.observe()
        const written = observed.lastConfirmedWrite
        interruptedStorage.set(input.agentSessionId!, {
          request: saved.state?.pendingAgentLaunches?.[input.agentSessionId!]?.request,
          diskDurability: written && written.contentDigest === observed.contentDigest ? written.diskDurability : 'unconfirmed'
        })
        return await new Promise<never>(() => {})
      }
      try {
        const started = performance.now()
        if (mode === 'delayed') delayedStage = 'runtime'
        const result = await runtime.launchAgent(input, config, launcherCreationSpatialIntent(input, config.workspaces))
        const created = performance.now()
        if (mode === 'delayed') delayedStage = 'spatial'
        const issue = await attachLauncherAgentPosition(input, result, null, config.workspaces, spatial)
        if (issue) result.placementIssue = { scope: 'launcher-position', message: issue }
        if (mode === 'delayed') {
          receipt.retryTiming = { runtimeMs: Math.round(created - started), placementMs: Math.round(performance.now() - created) }
          delayed = result
          await new Promise<void>(done => { release = done })
        }
        return result
      } catch (error) {
        if (mode === 'delayed') delayedFailure = error
        throw error
      }
    }
    default: throw new Error('Unsupported fixture request: ' + operation)
  }
})
const sleep = () => new Promise(done => setTimeout(done, 30))
const evalJs = (source: string) => win.webContents.executeJavaScript(source)
const wait = async (condition: () => unknown | Promise<unknown>, label: string, timeoutMs = 9_000) => {
  const deadline = performance.now() + timeoutMs
  do { if (await condition()) return; await sleep() } while (performance.now() < deadline)
  throw new Error('Focus launcher condition did not settle: ' + label)
}
const until = (expression: string) => wait(() => evalJs(expression), expression)
const query = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')'
const facts = () => evalJs('focusLauncherProof.facts()')
const panel = '[data-focus-project-launcher]'
const editor = panel + ' [aria-label="Agent prompt"]'
const heading = (name: string) => 'button[aria-label="New Agent · Launcher ' + name + '"]'
const launchButton = ' .launcher-launch-button:not(:disabled)'
const selectedExecutor = (id: string) => panel + ' [data-executor-id="' + id + '"][aria-pressed="true"]'
async function click(selector: string) {
  await until('!!' + query(selector))
  const point = await evalJs('(() => { const n=' + query(selector) + '; n.scrollIntoView({block:"nearest"}); const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()')
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
    { type, ...point, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
}
const locationField = panel + ' button[aria-label="New tab location"]'
const options = '[role="listbox"][aria-label="New tab location"] [role="option"]'
const hasLocationField = () => evalJs('Boolean(' + query(locationField) + ')')
const hasLocationMenu = () => evalJs('Boolean(' + query(options) + ')')
function recordLocationMode(context: string, mode: 'single' | 'multiple') {
  const modes = Array.isArray(receipt.locationModes) ? receipt.locationModes : []
  modes.push({ context, mode })
  receipt.locationModes = modes
}
async function chooseGroup(name: string, saveChooser = false, group = 2) {
  const initialResolutions = await evalJs('focusLauncherProof.locationResolutions()')
  await click(heading(name))
  if (name !== 'Beta') {
    await until('!!' + query(editor))
    assert.equal(await hasLocationField(), false, 'A single-location Launcher omits the location selector')
    recordLocationMode(name, 'single')
    return
  }
  await until('!!' + query(locationField))
  recordLocationMode(name, 'multiple')
  if (saveChooser || phase === 'repeated-location-resolution') {
    const afterOpening = await evalJs('focusLauncherProof.locationResolutions()')
    await evalJs('focusLauncherProof.updateUnrelatedStore()')
    const afterUnrelatedUpdate = await evalJs('focusLauncherProof.locationResolutions()')
    receipt.locationCost = { opening: afterOpening - initialResolutions, unrelatedUpdate: afterUnrelatedUpdate - afterOpening }
    assert.equal(afterOpening - initialResolutions, 1, 'Opening with the confirmed default enumerates project locations once')
    assert.equal(afterUnrelatedUpdate, afterOpening, 'An unrelated Store update does not enumerate project locations')
  }
  if (saveChooser) {
    assert.match(await evalJs(query(locationField) + '.textContent'), /Review changes/)
    await until('!!' + query(editor))
  }
  const selectorWasOpen = Boolean(await evalJs('!!' + query(options)))
  if (!selectorWasOpen) {
    await click(locationField)
    await until('!!' + query(options))
  }
  if (saveChooser) {
    await capture('focus-project-launcher-locations-wide-dark.png', 1440, 'dark', true)
    await capture('focus-project-launcher-locations-narrow-light.png', 980, 'light', true)
  }
  const locations = await evalJs(`[...document.querySelectorAll(${JSON.stringify(options)})].map(item => ({
    name: item.textContent, id: item.dataset.value,
    highlighted: [...item.querySelectorAll('.focus-launch-pane__cell')].findIndex(cell => cell.hasAttribute('data-destination'))
  }))`)
  assert.equal(locations.length, 6, 'Same-directory Zones must not repeat the project’s display groups')
  if (saveChooser) assert.equal(locations[0].name, 'Review changesPane 1 of 5')
  assert.deepEqual(locations.map((location: { highlighted: number }) => location.highlighted), [0, 1, 2, 3, 4, -1],
    'Each picture highlights the actual destination pane in layout order')
  assert.ok(locations.every((item: { name: string }) => !/Top ·|\/private\//.test(item.name)), 'The menu must omit raw split paths and repeated directories')
  const headings = await evalJs('[...document.querySelectorAll(".focus-launch-location-menu .selection-field__group")].map(item => item.textContent)')
  assert.deepEqual(headings, ['Launcher Beta'], 'Only the split location needs a heading')
  assert.ok(locations[5].name.startsWith('feature/review'), 'The single-pane worktree is named directly without a grid')
  if (saveChooser) {
    assert.equal(await evalJs('!!' + query(editor)), true, 'The single select shares the Launcher with its prompt')
  }
  const groupId = group === 1 ? 'beta-group' : 'beta-second-group'
  const choice = locations.find((location: { id: string }) => JSON.parse(location.id.slice('focus-project:'.length)).at(-1) === groupId)
  assert.ok(choice)
  const choiceSelector = options + '[data-value=' + JSON.stringify(choice.id) + ']'
  await evalJs(query(choiceSelector) + '.scrollIntoView({block:"nearest"})')
  const choiceVisibility = await evalJs(`(()=>{
    const option = document.querySelector(${JSON.stringify(choiceSelector)})
    const menu = option?.closest('[role="listbox"]')?.getBoundingClientRect()
    const rect = option?.getBoundingClientRect()
    return Boolean(option && menu && rect && rect.width > 0 && rect.height > 0 &&
      rect.top >= menu.top - 1 && rect.bottom <= menu.bottom + 1)
  })()`)
  assert.equal(choiceVisibility, true, `The ${groupId} option is visible at the current window size`)
  await click(options + '[data-value=' + JSON.stringify(choice.id) + ']')
  await until(`JSON.parse(${query(locationField)}.dataset.value.slice('focus-project:'.length)).at(-1) === ${JSON.stringify(groupId)}`)
}
async function open(name: string, saveChooser = false, group = 2) {
  await chooseGroup(name, saveChooser, group)
  await until('!!' + query(editor))
}
async function enter(text: string) {
  await click(editor)
  await win.webContents.debugger.sendCommand('Input.insertText', { text })
  await until(query(editor) + '?.textContent?.includes(' + JSON.stringify(text) + ')')
}
const readDraft = () => evalJs(query(editor) + '.textContent.trim()')
const back = () => click(panel + ' [aria-label="Return to previous Focus workface"]')
async function assertSavedLocations(saveVisual: boolean) {
  const saved = await evalJs('focusLauncherProof.retainAliasDrafts(true)') as { id: string; prompt: string }[]
  const beta = heading('Beta')
  await click(beta)
  await click(locationField)
  await until('!!' + query(options))
  recordLocationMode('saved-drafts', 'multiple')
  if (saveVisual) {
    await capture('focus-project-launcher-saved-wide-dark.png', 1440, 'dark', true)
    await capture('focus-project-launcher-saved-narrow-light.png', 980, 'light', true)
  }
  const rows = await evalJs(`[...document.querySelectorAll(${JSON.stringify(options)})].map(row => ({
    id: row.dataset.value, text: row.textContent, accessibleName: row.getAttribute('aria-label')
  }))`) as { id: string; text: string; accessibleName: string }[]
  const retained = rows.filter(row => saved.some(draft => draft.id === row.id))
  assert.equal(retained.length, 4)
  assert.equal(rows.length - retained.length, 6, 'Retained same-directory drafts do not duplicate ordinary destinations')
  assert.equal(new Set(retained.map(row => row.text)).size, 4, 'Saved setups in one pane have distinct visible labels')
  assert.equal(new Set(retained.map(row => row.accessibleName)).size, 4, 'Saved setups in one pane have distinct accessible names')
  const betaRow = retained.find(row => row.id === saved[2]!.id)
  assert.ok(betaRow)
  assert.match(betaRow.text, /…before publishing Beta/u, 'The visible saved draft clue omits the whole emoji at the cut')
  assert.match(betaRow.accessibleName, /…before publishing Beta/u, 'The accessible saved draft clue omits the whole emoji at the cut')
  const rowSelector = (id: string) => options + '[data-value=' + JSON.stringify(id) + ']'
  if (saveVisual) {
    await evalJs(query(rowSelector(saved[1]!.id)) + '.scrollIntoView({block:"center"})')
    const narrowClues = await evalJs(`[${JSON.stringify(rowSelector(saved[0]!.id))}, ${JSON.stringify(rowSelector(saved[2]!.id))}].map((selector, index) => {
      const description = document.querySelector(selector + ' .selection-field__description')
      const text = description?.firstChild
      const clue = ['Alpha', 'Beta'][index]
      const offset = text?.textContent?.indexOf(clue) ?? -1
      if (offset < 0 || !description || !text) return { clue, visible: false }
      const range = new Range()
      range.setStart(text, offset)
      range.setEnd(text, offset + clue.length)
      const rect = range.getBoundingClientRect()
      const bounds = description.getBoundingClientRect()
      return { clue, visible: rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 }
    })`)
    assert.deepEqual(narrowClues, [{ clue: 'Alpha', visible: true }, { clue: 'Beta', visible: true }],
      'Different saved drafts have readable content clues in the narrow menu')
    receipt.narrowDraftClues = narrowClues
    await screenshot('focus-project-launcher-saved-details-light.png')
  }
  for (const [index, draft] of saved.entries()) {
    if (index) await click(locationField)
    await click(rowSelector(draft.id))
    await until(query(locationField) + '?.dataset.value === ' + JSON.stringify(draft.id))
    await until('!!' + query(editor))
    assert.equal(await readDraft(), draft.prompt)
  }
  await back()
  await evalJs('focusLauncherProof.retainAliasDrafts(false)')
  receipt.savedLocations = { visible: retained.map(row => row.text), accessible: retained.map(row => row.accessibleName),
    exactDraftsRestored: saved.length, ordinaryDestinations: rows.length - retained.length }
}
async function capture(name: string, width: number, appearance: 'light' | 'dark', keepLocationMenuOpen = false) {
  win.setContentSize(width, 900)
  await evalJs('focusLauncherProof.theme(' + JSON.stringify(appearance) + ')')
  await evalJs('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
  await sleep()
  const fieldPresent = Boolean(await hasLocationField())
  const selectorWasOpen = Boolean(await hasLocationMenu())
  if (keepLocationMenuOpen) {
    assert.equal(fieldPresent, true, 'A multi-location screenshot requires a location selector')
    assert.equal(selectorWasOpen, true, 'A multi-location screenshot keeps its selector open before reading options')
  } else if (fieldPresent && !selectorWasOpen) {
    await click(locationField)
    await until('!!' + query(options))
  }
  const menuOpen = Boolean(await hasLocationMenu())
  const locationVisibility: { id: string; visible: boolean }[] = menuOpen ? await evalJs(`[...document.querySelectorAll(${JSON.stringify(options)})].map(item => {
    const rect = item.getBoundingClientRect()
    const menu = item.closest('[role="listbox"]')?.getBoundingClientRect()
    return { id: item.dataset.value, visible: Boolean(menu && rect.width > 0 && rect.height > 0 &&
      rect.top >= menu.top - 1 && rect.bottom <= menu.bottom + 1) }
  })`) : []
  const selectedLocation = fieldPresent ? await evalJs(query(locationField) + '?.dataset.value') : null
  if (fieldPresent) {
    assert.ok(locationVisibility.some(item => item.id === selectedLocation && item.visible),
      `The selected Group remains visible at ${width}px while its location selector is open`)
  } else {
    assert.equal(menuOpen, false, 'A single-location Launcher has no location menu')
  }
  const locationChecks = Array.isArray(receipt.locationVisibility) ? receipt.locationVisibility : []
  locationChecks.push({ name, width, mode: fieldPresent ? 'multiple' : 'single', menuOpen, selectedLocation, options: locationVisibility })
  receipt.locationVisibility = locationChecks
  if (!keepLocationMenuOpen && fieldPresent && !selectorWasOpen) {
    await click(locationField)
    await until('!' + query(options))
  }
  return screenshot(name)
}
async function screenshot(name: string) {
  const { data } = await win.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true })
  const file = join(evidence!, name)
  await writeFile(file, Buffer.from(data, 'base64'))
  return file
}
async function coreRuns() {
  return (await runtime.snapshot(config)).sessions.map(session => ({
    id: session.id, run: session.control.run.runId, path: session.workspacePath
  })).sort((left, right) => left.id.localeCompare(right.id))
}

async function interruptLaunch(selector: string, expectedCount: number) {
  next = 'interrupted'
  await click(selector)
  await wait(() => launches.length === expectedCount, 'launch reaches the transport before interruption')
  const request = launches[expectedCount - 1]!, sessionId = request.agentSessionId!
  await wait(async () => (await facts()).pending[sessionId]?.createOperationId === request.createOperationId, 'same pending request remains')
  await wait(() => interruptedStorage.has(sessionId), 'Main reads the prepared launch from its durable document')
  const saved = interruptedStorage.get(sessionId)!
  assert.deepEqual(saved.request, request, 'IPC arrives after the exact request is saved in Main')
  assert.equal(saved.diskDurability, 'confirmed')
  return request
}

app.whenReady().then(async () => {
  try {
    runtime.commit(await runtime.prepare(config))
    if (['seed', 'mutation', 'duplicate-location', 'wrong-pane-preview', 'duplicate-draft-label', 'repeated-location-resolution'].includes(phase ?? '')) {
      for (const workspace of config.workspaces.slice(0, 2)) originals.push(await runtime.launchAgent({
        executorId: 'codex', hostId: workspace.hostId, workspacePath: workspace.path
      }, config))
    }
    const runs = await coreRuns()
    assert.ok(runs.length >= 2)
    win = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, preload: preload! } })
    runtime.attach(win.webContents)
    win.webContents.on('console-message', ({ message, level }) => { if (level === 'error') process.stderr.write(message + '\n') })
    await win.loadURL(html!)
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await until('window.focusLauncherProof?.facts().ready && !!' + query(heading('Alpha')))
    await evalJs('focusLauncherProof.flush()')
    const before = await facts()
    assert.equal(before.mainSurface, 'agents')
    assert.ok(before.tabs['alpha-tab'] && before.tabs['beta-tab'])
    assert.ok(((await spatial.read())?.graph.zones.filter(zone => zone.workspaceId === 'beta').length ?? 0) >= 3,
      'The private Core retains the registered project Zone and its two same-directory contexts')
    if (phase === 'duplicate-draft-label') {
      await assertSavedLocations(false)
    } else if (phase === 'duplicate-location' || phase === 'wrong-pane-preview' || phase === 'repeated-location-resolution') {
      await open('Beta')
    } else if (phase === 'seed' || phase === 'mutation') {
      await open('Alpha')
      const opened = await facts()
      assert.equal(Object.keys(opened.tabs).length, Object.keys(before.tabs).length, 'Opening the virtual Launcher must add zero Tabs')
      for (const key of ['tabs', 'layouts', 'selected', 'focus', 'drafts']) assert.deepEqual(opened[key], before[key], key)
      assert.equal(launches.length + utilityLaunches, 0)
      assert.deepEqual(await coreRuns(), runs)
      if (phase === 'seed') {
        await enter('Private Alpha Launcher draft')
        await click(panel + ' [data-executor-id="codex-review"]')
        await until('!!' + query(selectedExecutor('codex-review')))
        await back()
        await open('Beta', true)
        assert.equal(await readDraft(), '')
        await until('!!' + query(selectedExecutor('codex')))
        await enter('Private Beta Launcher draft')
        await back()
        await open('Beta', false, 1)
        assert.equal(await readDraft(), '', 'Another Group in the same project has independent input')
        await enter('Private Beta first Group draft')
        await back()
        await open('Alpha')
        assert.match(await readDraft(), /Private Alpha Launcher draft/)
        await until('!!' + query(selectedExecutor('codex-review')))
        receipt.visual = [
          await capture('focus-project-launcher-wide-dark.png', 1440, 'dark'),
          await capture('focus-project-launcher-narrow-light.png', 980, 'light')
        ]
        await back()
        await assertSavedLocations(true)
        await writeFile(join(root!, 'original-runs.json'), JSON.stringify(runs))
      }
    } else if (phase === 'restore') {
      assert.deepEqual(runs, JSON.parse(await readFile(join(root!, 'original-runs.json'), 'utf8')))
      await open('Beta', false, 1)
      assert.match(await readDraft(), /Private Beta first Group draft/)
      await back()
      await open('Beta')
      assert.match(await readDraft(), /Private Beta Launcher draft/)
      await until('!!' + query(selectedExecutor('codex')))
      await back()
      await open('Alpha')
      assert.match(await readDraft(), /Private Alpha Launcher draft/)
      await until('!!' + query(selectedExecutor('codex-review')))
      receipt.restoredConfiguration = { alpha: 'codex-review', beta: 'codex', independentGroups: true }
      next = 'fail'
      await click(panel + launchButton)
      await wait(() => launches.length === 1, 'first launch reaches the original consumer')
      assert.equal(launches[0]!.executorId, 'codex-review')
      await until('!!' + query('.focused-tab-workspace' + launchButton))
      const refused = await facts(), original = launches[0]!.launcher!
      assert.deepEqual(await coreRuns(), runs)
      assert.equal(refused.pending[launches[0]!.agentSessionId!], undefined)
      assert.equal(Object.keys(refused.tabs).length, Object.keys(before.tabs).length + 1)
      assert.equal(refused.drafts[original.regionId], 'Private Alpha Launcher draft')
      assert.equal(refused.drafts['alpha-region'], 'Original Agent draft')
      assert.equal(refused.tabs[original.tabId].space.zoneId, refused.selected.zoneId)
      assert.equal(refused.selected.workspaceId, 'alpha')
      next = 'delayed'
      await click('.focused-tab-workspace' + launchButton)
      await wait(() => launches.length === 2, 'the original Renderer retry reaches the Runtime')
      await wait(() => release || delayedFailure, 'real Runtime creation held before the Renderer response', 25_000)
      if (delayedFailure) throw delayedFailure
      await open('Beta')
      assert.deepEqual(launches[1]!.launcher, original)
      assert.equal(launches[1]!.executorId, 'codex-review')
      assert.equal(launches[1]!.workspacePath, config.workspaces[0]!.path)
      assert.match(await readDraft(), /Private Beta Launcher draft/)
      release!()
      await wait(async () => (await facts()).tabs[original.tabId].regions[original.regionId].phase === 'attached', 'original Region receives the Run')
      assert.ok(await evalJs('!!' + query(panel)), 'A late launch receipt must preserve the later project Launcher')
      assert.equal(Object.keys((await facts()).tabs).length, Object.keys(before.tabs).length + 1)
      assert.equal((await coreRuns()).length, runs.length + 1)
      const graph = (await spatial.read())!.graph
      const region = graph.regions.find(item => item.regionId === original.regionId)
      assert.equal(region?.runId, delayed?.created.run.runId)
      assert.equal(region?.agentSessionId, delayed?.created.agentSessionId)
      assert.equal(graph.tabs.find(tab => tab.tabId === original.tabId)?.workspaceId, 'alpha')
      assert.equal(delayed?.created.creation?.createOperationId, launches[1]!.createOperationId)
      receipt.created = { request: launches[1], run: delayed?.created.run, region }
      const initial = await interruptLaunch(panel + launchButton, 3)
      await open('Beta', false, 1)
      assert.equal(await readDraft(), 'Private Beta first Group draft')
      next = 'fail'
      await click(panel + launchButton)
      await wait(() => launches.length === 4, 'the materialized Launcher receives a confirmed refusal')
      await until('!!' + query('.focused-tab-workspace' + launchButton))
      const rejected = launches[3]!
      assert.equal((await facts()).pending[rejected.agentSessionId!], undefined)
      const retry = await interruptLaunch('.focused-tab-workspace' + launchButton, 5)
      assert.deepEqual(retry.launcher, rejected.launcher, 'Explicit retry uses the original Tab and Region')
      assert.equal(retry.executorId, rejected.executorId)
      assert.equal(retry.prompt, rejected.prompt)
      assert.notEqual(retry.createOperationId, rejected.createOperationId)
      assert.equal((await coreRuns()).length, runs.length + 1)
      await writeFile(join(root!, 'pending.json'), JSON.stringify({ initial, retry }))
      receipt.pending = initial
      receipt.retryPending = retry
      receipt.interruptedWithoutReply = true
      receipt.userStateDurability = { initial: 'confirmed', retry: 'confirmed' }
    } else {
      const { initial, retry } = JSON.parse(await readFile(join(root!, 'pending.json'), 'utf8'))
      const restored = await facts()
      for (const { pending, group, groupId } of [
        { pending: initial, group: 2, groupId: 'beta-second-group' },
        { pending: retry, group: 1, groupId: 'beta-group' }
      ]) {
        assert.deepEqual(restored.pending[pending.agentSessionId], pending, 'Restart retains the exact request before any reply')
        assert.equal(restored.drafts[pending.launcher.regionId], pending.prompt)
        assert.equal(restored.tabs[pending.launcher.tabId].regions[pending.launcher.regionId].sessionId, pending.agentSessionId)
        await chooseGroup('Beta', false, group)
        assert.ok(await evalJs('!!' + query(editor)), 'A retained creation must leave the new Agent form available')
        await click(panel + ' button[aria-label="Open saved launch"]')
        await wait(async () => (await facts()).selected?.tabId === pending.launcher.tabId, 'original pending workface is reopened')
        assert.equal((await facts()).selected.groupId, groupId)
      }
      assert.equal(launches.length, 0)
      await open('Beta')
      await enter('Independent new task')
      await click(locationField)
      await until('!!' + query(options))
      recordLocationMode('independent-launch', 'multiple')
      receipt.visual = [
        await capture('focus-independent-launch-wide-dark.png', 1440, 'dark', true),
        await capture('focus-independent-launch-narrow-light.png', 980, 'light', true)
      ]
      await click(locationField)
      await until('!' + query(options))
      await click(panel + launchButton)
      await wait(() => launches.length === 1, 'independent creation reaches Main')
      const fresh = launches[0]!
      assert.notEqual(fresh.createOperationId, initial.createOperationId)
      assert.notDeepEqual(fresh.launcher, initial.launcher)
      assert.equal(fresh.prompt, 'Independent new task')
      await wait(async () => (await coreRuns()).some(run => run.id === fresh.agentSessionId), 'independent creation starts a real Run', 25_000)
      assert.deepEqual((await facts()).pending[initial.agentSessionId], initial)
      assert.deepEqual((await facts()).pending[retry.agentSessionId], retry)
      receipt.pending = initial
      receipt.retryPending = retry
      receipt.independentCreation = fresh
    }
    if (phase !== 'restore') await evalJs('focusLauncherProof.flush()')
    receipt.runs = await coreRuns()
    receipt.passed = true
  } catch (error) {
    const cause = error as Error
    receipt.failure = { message: cause.message, stack: cause.stack, delayedStage }
    if (win && !win.isDestroyed()) {
      receipt.visible = await evalJs('document.body.innerText').catch(() => undefined)
      receipt.rendererFacts = await evalJs('window.focusLauncherProof?.facts()').catch(() => undefined)
    }
  } finally {
    receipt.launches = launches
    receipt.utilityLaunches = utilityLaunches
    await writeFile(join(evidence!, phase + '.json'), JSON.stringify(receipt, null, 2))
    if (phase === 'restore' && receipt.passed) process.kill(process.pid, 'SIGKILL')
    if (phase === 'pending' || phase === 'mutation' || !receipt.passed) {
      const snapshot = await runtime.snapshot(config).catch(() => ({ sessions: [] }))
      for (const session of snapshot.sessions) await runtime.stopSession(session.control).catch(() => {})
    }
    await runtime.dispose().catch(() => {})
    if (win && !win.isDestroyed()) win.destroy()
    app.exit(receipt.passed ? 0 : 1)
  }
})
