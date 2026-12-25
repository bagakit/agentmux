import { ctxmuxSdkArchive } from '../../../packages/core/scripts/lib/ctxmux-sdk-archive.ts'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { privatePackageSmokeEnvironment } from './package-smoke-context.mjs'
import { macosHostServiceAddress, macosHostServiceRegistration } from '../../host/dist/macos-service.js'
import { stopTerminalProbe } from './fixtures/terminal-product-response/cleanup.mjs'
import { stats, correlateKeyFrames, correlatePtyEcho, measureResponse, responseVerdict, responseWindow, verifyForegroundCoverage } from './fixtures/terminal-product-response/response-window.mjs'
import { verifyActiveReading } from './fixtures/terminal-product-response/active-reading.mjs'
import { markerBits, markerRecord } from './fixtures/terminal-product-response/marker.mjs'
import { nativeProbe, rendererProbe, hiddenReplyLine, hiddenReplyRecord, verifyHiddenWork, verifyRevealedWork } from './fixtures/terminal-product-response/protocol.mjs'
import { startChatFixture } from './fixtures/terminal-product-response/chat.mjs'
import { measureConversationNavigation, readReplySources } from './fixtures/terminal-product-response/chat-navigation.mjs'
import { attachPaneReadings, privatePaneAuthority } from './fixtures/terminal-product-response/chat-reading.mjs'
import { observeInputTrace } from './fixtures/terminal-product-response/input-trace.mjs'
import { runTerminalKeyBurst, verifyKeyboardLoad } from './fixtures/terminal-product-response/keyboard-load.mjs'
import { seedProviderHistory, contendWithProviderReads } from './fixtures/terminal-product-response/history.mjs'
import { desktopFixture } from './fixtures/settings-cli/desktop.mjs'
import { findVisibleTerminal, findVisibleTerminalRecord, installFrameProbe, installWindowProbe, installHiddenProtocolProbe, installTerminalProbe, readTerminalView } from './fixtures/terminal-product-response/observers.mjs'
import { beginScreenProbe, buildScreenProbe, screenBudgetMs, verifyScreenBudget } from './fixtures/terminal-product-response/window-server.mjs'

const foregroundRequired = process.argv[2] === '--foreground'
const screenRequired = foregroundRequired && process.argv[3] === '--screen'
const checkScreen = screenRequired && process.argv[4] === '--check'
const [application, output, codexExecutable = process.env.AGENTMUX_REAL_CODEX_COMMAND] = process.argv.slice(checkScreen ? 5 : screenRequired ? 4 : foregroundRequired ? 3 : 2)
assert.ok(application && output && !application.startsWith('--'), 'Usage: node verify-terminal-product-response.mjs [--foreground [--screen [--check]]] APP_BUNDLE RECEIPT_JSON [CODEX_EXECUTABLE]')
const payload = await realpath(join(application, 'Contents/Resources/app'))
const exec = promisify(execFile)
const hashFile = async file => createHash('sha256').update(await readFile(file)).digest('hex')
const jsonFile = async file => JSON.parse(await readFile(file, 'utf8'))
const sdkBundle = join(payload, 'node_modules/@agentmux/core/vendor/ctxmux/darwin-arm64')
const binary = await realpath(join(sdkBundle, 'bin/ctxmuxd'))
const sdkArchive = ctxmuxSdkArchive(sdkBundle)
const root = await realpath(await mkdtemp('/tmp/amux-key-'))
const userData = join(root, 'profile'), runtime = join(root, 'runtime'), workspace = join(root, 'work')
const env = privatePackageSmokeEnvironment(process.env, { userData, runtimeRoot: runtime, readyFile: join(root, 'ready') })
delete env.AGENTMUX_DESKTOP_EXIT_AFTER_READY
const socketPath = join(runtime, 'ctxmux.sock')
const importFile = file => import(pathToFileURL(file).href)
const privateHost = macosHostServiceAddress(join(runtime, 'control.sock'))
async function unregisterPrivateHost() {
  if (!await macosHostServiceRegistration(privateHost)) return
  await exec('/bin/launchctl', ['bootout', privateHost.target], { timeout: 5000 })
  const deadline = performance.now() + 5000
  while (await macosHostServiceRegistration(privateHost)) {
    assert.ok(performance.now() < deadline, 'Private Host registration is still present')
    await delay(50)
  }
}
const receipt = {
  schema: 'agentmux.desktop-terminal-product-response.v3',
  runs: [], foregroundRequired, screenRequired,
  ...(checkScreen && { screenBudgetMs }),
  clocks: {
    frames: 'Renderer monotonic callback arrivals. frames counts positive intervals, framesOver50Ms excludes boundaries, maxFrameGapMs includes both boundaries.',
    latency: 'Electron Main monotonic clock; Chromium dispatch, SDK attachment and matching pixel capture callback',
    capture: 'Main callbacks on nonempty bitmaps after dispatch. bitmapMs spans all toBitmap copies, included in priorChecksMs plus matchingCheckMs. matchingCheckMs starts at the reported callback. mainTurnMs measures the first setImmediate after dispatch.',
    keyFrames: 'Existing Renderer rAF callbacks observed via CDP. Count bounds cover the period after xterm draw through matching callback across clock uncertainty. Max gap uses only pairs fully inside it. No OS presentation or compositor timestamp.',
    pty: 'Child monotonic ms from stdin data to stdout.write. Each burst bounds Main minus child clock using dispatch and SDK echo. Write-to-SDK includes the write call and Main scheduling. onData observes xterm emission. IPC delivery remains unmeasured.',
    terminal: 'Renderer monotonic clock; xterm data, parsing and changed-row draw callbacks, with Main offsets observed around the sample window',
    inputTrace: 'Completed Renderer, Main and Host durations for one original user sequence. Nested stages overlap. hostCallOutsideRecorderMs includes RPC, scheduling and work outside the Host input recorder. Missing or omitted evidence is not zero.',
    keyboardLoad: 'Probe monotonic clock; original Run status or reader counts inside the first and last key, loopback delta writes flushed between observations',
    ...(screenRequired && { windowServer: 'macOS displayTime of first observed matching marker, in ms since private Main dispatch. Offset bounds include clock round trips. Not panel scan-out.' }),
    unmeasured: ['Desktop Raw/Renderer receipt for individual output records', screenRequired ? 'Physical panel scan-out' : 'OS presentation timestamp'] },
}
const bursts = ['abcdefghijklmnopqrst', 'ABCDEFGHIJKLMNOPQRST', '0123456789uvwxyzUVWX']
let screenProbe, binaryForScreen
let completed = false
const children = new Set(), connections = new Set()
let desktop, main, renderer, monitor, control, chat, phase = 'prepare'
const electronApp = `process.getBuiltinModule('module').createRequire(${JSON.stringify(join(payload, 'package.json'))})('electron').app`

async function waitFor(label, observe, budget = 12000) {
  const deadline = performance.now() + budget
  while (performance.now() < deadline) {
    if (desktop && (desktop.exitCode !== null || desktop.signalCode !== null)) throw new Error('Private Desktop exited')
    const value = await observe()
    if (value) return value
    await delay(50)
  }
  throw new Error('Timed out observing ' + label)
}

async function click(selector, stopWhen = 'false') {
  const point = await waitFor(selector, () => renderer.evaluate(`(() => {
    if (${stopWhen}) return 'stopped'
    const shown = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(element => {
      const box = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })
    if (shown.length !== 1) return null
    const box = shown[0].getBoundingClientRect()
    return {x: box.x + box.width / 2, y: box.y + box.height / 2}
  })()`))
  if (point === 'stopped') return false
  for (const type of ['mousePressed', 'mouseReleased']) {
    await renderer.call('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point })
  }
  return true
}

async function openTerminal(shellCommand) {
  await click('button[title="New tab"]')
  const regionId = await waitFor('the original visible launcher', () => renderer.evaluate(`(() => {
    const controls = [...document.querySelectorAll('button[aria-label="Open Terminal"],button[aria-label="Open reusable Terminal in tab"]')]
      .filter(element => element.getClientRects().length && !element.closest('[hidden],[inert]'))
    if (controls.length !== 1) return null
    return controls[0].closest('[data-workbench-region-id]')?.dataset.workbenchRegionId
  })()`))
  const { region } = await control.call('terminal.open', { shellCommand, destination: { kind: 'launcher', regionId } })
  assert.equal(region.regionId, regionId)
  return region
}
const view = regionId => renderer.evaluate(`(${readTerminalView})((${findVisibleTerminal})(${JSON.stringify(regionId)}))`)
const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'"
const encode = args => args.map(quote).join(' ')

async function servingDaemon() {
  const { stdout } = await exec('/bin/ps', ['-axo', 'pid=,command='])
  const rows = stdout.split('\n').map(line => /^\s*(\d+) (.+)$/.exec(line))
    .filter(row => row?.[2].startsWith(binary + ' ') && row[2].includes('--socket ' + socketPath))
  assert.equal(rows.length, 1, 'Expected one packaged daemon on this probe socket')
  const pid = Number(rows[0][1])
  const { stdout: mapping } = await exec('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', 'txt', '-Ffin'])
  const inode = (await stat(binary, { bigint: true })).ino.toString()
  assert.ok(mapping.includes(`ftxt\ni${inode}\nn${binary}\n`), 'The serving process must map the packaged executable')
  return { pid, inode, sha256: await hashFile(binary) }
}

async function withBackgroundOutput(background, sdk, useOutput) {
  const input = await sdk.openInput(background.runId)
  try {
    const initial = await sdk.status(background.runId)
    await input.input(Buffer.from('1'))
    const started = await waitFor('live background PTY output', async () => {
      const current = await sdk.status(background.runId)
      return current.latest_output_bytes - initial.latest_output_bytes >= 4096 && current
    })
    return await useOutput(started)
  } finally {
    try { await input.input(Buffer.from('0')) } finally { input.close() }
  }
}

async function assertOutput(sdk, runId, afterByte, expected) {
  const attachment = await sdk.attach(runId, afterByte)
  try {
    const { replay, run } = attachment.snapshot
    assert.equal(run.id, runId)
    assert.equal(replay.truncated, false)
    let nextByte = afterByte
    for (const chunk of replay.chunks) {
      assert.equal(chunk.start_byte, nextByte)
      assert.equal(chunk.end_byte, nextByte + chunk.data.length)
      nextByte = chunk.end_byte
    }
    assert.deepEqual(Buffer.concat(replay.chunks.map(chunk => chunk.data)), expected, 'Original PTY output differs')
    return { startByte: afterByte, endByte: nextByte }
  } finally {
    attachment.close()
  }
}

async function verifyHiddenProtocol(sdk, foreground, background) {
  const { regionId, runId, tabId } = foreground
  const original = await sdk.status(runId)
  const reading = await view(regionId)
  assert.ok(reading && reading.top < reading.base, 'Read a historical line before hiding')
  await renderer.evaluate(`globalThis.hiddenProtocolProbe = (${installHiddenProtocolProbe})((${findVisibleTerminal})(${JSON.stringify(regionId)}), ${JSON.stringify([nativeProbe.reply, rendererProbe.reply])})`)
  const readProbe = (record = '') => renderer.evaluate(`hiddenProtocolProbe.read(${JSON.stringify(record)})`)
  const visibleRecord = record => renderer.evaluate(
    `(${findVisibleTerminalRecord})((${findVisibleTerminal})(${JSON.stringify(regionId)}), ${JSON.stringify(record)})`)
  try {
    const selection = await readProbe()
    assert.ok(selection.selection && selection.range, 'Expected a selected historical range')
    await click(`button.workbench-tab[data-workbench-tab-id="${background.tabId}"]`)
    await waitFor('original terminal hidden', async () => await view(background.regionId) && !(await view(regionId)))
    async function queryWhileHidden(probe) {
      const hidden = await readProbe()
      const before = await sdk.status(runId)
      const trigger = await sdk.input(runId, Uint8Array.of(probe.trigger))
      assert.equal(trigger.receipt.type, 'input')
      assert.equal(trigger.run.id, runId)
      assert.deepEqual(trigger.receipt.range, { start_byte: before.applied_input_bytes, end_byte: before.applied_input_bytes + 1 })
      const expected = Buffer.from(probe.query + hiddenReplyRecord(probe.reply))
      const replied = await waitFor('the hidden original PTY to report the ' + probe.owner + ' reply', async () => {
        const current = await sdk.status(runId)
        return current.latest_output_bytes >= before.latest_output_bytes + expected.length && current
      })
      assert.deepEqual([replied.id, replied.pid], [original.id, original.pid])
      const output = await assertOutput(sdk, runId, before.latest_output_bytes, expected)
      const { observation } = await sdk.observeTerminalReplies(runId, output.startByte)
      // Finish the Renderer sample first. Native ownership allows the
      // original canvas to defer its entire projection until reveal.
      const after = probe.owner === 'native' ? await readProbe() : await waitFor('hidden parser to consume the Renderer reply record', async () => {
        const current = await readProbe(hiddenReplyLine(probe.reply))
        return current.received && current
      })
      assert.equal(await view(regionId), null)
      return verifyHiddenWork(probe, hidden, after, observation, output, trigger.receipt.range, replied)
    }
    const rendererQuery = await queryWhileHidden(rendererProbe)
    const query = await queryWhileHidden(nativeProbe)
    assert.equal(query.triggerInput.start_byte, rendererQuery.replyInput.endByte)
    assert.equal(query.output.startByte, rendererQuery.output.endByte)

    await click(`button.workbench-tab[data-workbench-tab-id="${tabId}"]`)
    const returned = await waitFor('the original reading line and position', async () => {
      const current = await view(regionId)
      return current && current.first === reading.first && current.top === reading.top && current
    })
    const reopened = await renderer.evaluate(`(() => {
      const terminal = (${findVisibleTerminal})(${JSON.stringify(regionId)})
      return { selection: terminal.getSelection(), range: terminal.getSelectionPosition() }
    })()`)
    assert.deepEqual(reopened, { selection: selection.selection, range: selection.range })
    const hiddenRecord = hiddenReplyLine(nativeProbe.reply)
    const rendererRecord = hiddenReplyLine(rendererProbe.reply)
    assert.equal(await visibleRecord(rendererRecord), null, 'Keep the original reading position before either reply')
    assert.equal(await visibleRecord(hiddenRecord), null, 'The saved reading viewport must still precede the hidden record')
    await renderer.call('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: returned.box.x + 40, y: returned.box.y + 40, deltaY: returned.box.height * 4, deltaX: 0,
    })
    const readHidden = await waitFor('the hidden PTY record in the original visible terminal', async () => {
      const record = await visibleRecord(hiddenRecord)
      return record && record.top > returned.top && record
    })
    const readRenderer = await visibleRecord(rendererRecord)
    assert.ok(readRenderer && readRenderer.row + 2 === readHidden.row, 'The original replies must be readable in PTY order')
    const bytesThroughReveal = verifyRevealedWork(selection, await readProbe(),
      query.output.endByte - rendererQuery.output.startByte)
    const beforeKey = await sdk.status(runId)
    assert.equal(beforeKey.applied_input_bytes, query.replyInput.endByte, 'Reveal must not duplicate the protocol response')
    await click(`[data-workbench-region-id="${regionId}"] .xterm-screen`)
    assert.equal((await view(regionId))?.focused, true)
    await renderer.call('Input.dispatchKeyEvent', { type: 'char', text: '~' })
    const echo = Buffer.from(markerRecord(126))
    await waitFor('the returned original PTY to echo typing', async () =>
      (await sdk.status(runId)).latest_output_bytes >= beforeKey.latest_output_bytes + echo.length)
    const inputOutput = await assertOutput(sdk, runId, beforeKey.latest_output_bytes, echo)
    await waitFor('the keyboard echo in the original visible terminal', () => visibleRecord('KEY_~'))
    const afterKey = await sdk.status(runId)
    assert.deepEqual([afterKey.id, afterKey.pid, afterKey.applied_input_bytes], [original.id, original.pid, beforeKey.applied_input_bytes + 1])
    return { runId, pid: original.pid, query, rendererQuery, bytesThroughReveal, first: returned.first, top: returned.top, selection: reopened,
      visibleRendererRecord: { text: rendererRecord, ...readRenderer },
      visibleHiddenRecord: { text: hiddenRecord, ...readHidden }, returnedInput: { output: inputOutput,
        afterByte: beforeKey.applied_input_bytes, throughByte: afterKey.applied_input_bytes, visibleRecord: 'KEY_~' } }
  } finally {
    await renderer.evaluate('hiddenProtocolProbe.dispose()')
  }
}

// Close the load generators first. Waiting for a metrics frame must not
// extend a background reader's progress interval or create another key.
async function traceBurst() {
  const measurement = receipt.runs.at(-1)
  measurement.inputTrace = await observeInputTrace(control, measurement, {
    mainPid: desktop.pid, daemonInstanceId: receipt.runtime.daemonInstanceId,
    previousKeys: receipt.runs.slice(0, -1).reduce((sum, run) => sum + run.requested, 0)
  })
}

async function runCase(label, keys, foreground, sdk, { background, reader } = {}) {
  const measurement = { label, samples: [], ...(reader && { reader }) }
  receipt.runs.push(measurement)
  const before = await sdk.status(foreground.runId)
  measurement.runId = before.id
  measurement.pid = before.pid
  if (background) assert.equal(await view(background.regionId), null, 'Expected a hidden background PTY View')
  const terminal = await waitFor('the visible focused terminal', () => view(foreground.regionId))
  assert.equal(terminal.focused, true)
  if (screenRequired) {
    screenProbe = await beginScreenProbe({ binary: binaryForScreen, main, electron: electronApp.slice(0, -4),
      activation: receipt.activation, box: terminal.box, keys })
  }
  await renderer.evaluate(`productTerminalProbe.begin(${JSON.stringify(keys)})`)
  const clockBefore = await main.evaluate('probe.frames.clockBracket()')
  const readBusy = async () => {
    const { metrics } = await renderer.call('Performance.getMetrics')
    return metrics.find(metric => metric.name === 'TaskDuration').value
  }
  const keyFrames = {}
  const { burst, busyBefore, busyAfter } = await measureResponse(monitor, measurement, async () => {
    const busyBefore = await readBusy()
    const burst = await runTerminalKeyBurst(keys, async key => {
      const byte = key.charCodeAt(0)
      try {
        const started = performance.now()
        const observed = await main.evaluate(`probe.frames.type(${JSON.stringify({ key, expected: markerRecord(byte), bits: markerBits(byte), box: terminal.box })})`)
        return { key, probeRoundTripMs: performance.now() - started, ...observed }
      } catch (error) {
        return { key, error: error.message }
      }
    }, background ? { readStatus: runId => sdk.status(runId), background: background.original, chat: background.chat } : reader)
    measurement.samples = burst.samples
    if (burst.activity) {
      const { originalBackground, originalChat, chatDeltas, ...window } = burst.activity
      measurement.keyboardLoadWindow = window
    }
    const busyAfter = await readBusy()
    return { burst, busyBefore, busyAfter }
  }, { keyFrames })
  const { terminalTimings, focusChanges } = await renderer.evaluate(`({
    terminalTimings: productTerminalProbe.read(${JSON.stringify(keys)}), focusChanges: productTerminalProbe.focusChanges() })`)
  measurement.terminalFocusChanges = focusChanges
  measurement.samples.forEach((sample, index) => Object.assign(sample, terminalTimings[index]))
  measurement.parsedCount = terminalTimings.filter(row => Number.isFinite(row.parsedAtRendererMs)).length
  measurement.renderedCount = terminalTimings.filter(row => Number.isFinite(row.renderedAtRendererMs)).length
  const clockAfter = await main.evaluate('probe.frames.clockBracket()')
  correlateKeyFrames(measurement, clockBefore, clockAfter, keyFrames)
  measurement.renderer.taskDurationMs = (busyAfter - busyBefore) * 1000
  const after = await sdk.status(foreground.runId)
  assert.deepEqual([after.id, after.pid, after.state.type], [before.id, before.pid, 'running'])
  measurement.appliedInputBytes = after.applied_input_bytes - before.applied_input_bytes
  measurement.ptyMs = stats(measurement.samples.map(row => row.rawMs))
  measurement.matchingFrameCallbackMs = stats(measurement.samples.map(row => row.matchingFrameCallbackMs))
  measurement.mainTurnMs = stats(measurement.samples.map(row => row.mainTurnMs))
  measurement.bitmapMs = stats(measurement.samples.map(row => row.capture?.bitmapMs))
  measurement.priorChecksMs = stats(measurement.samples.map(row => row.capture?.priorChecksMs))
  measurement.requested = keys.length
  if (screenProbe) {
    measurement.windowServer = await screenProbe.finish([measurement], (await view(foreground.regionId)).box)
    screenProbe = undefined
    receipt.windowServer.frames += measurement.windowServer.frames
    receipt.windowServer.matched += measurement.windowServer.matched
    measurement.windowServerMs = { lower: stats(measurement.samples.map(s => s.windowServerMsBound?.[0])),
      upper: stats(measurement.samples.map(s => s.windowServerMsBound?.[1])) }
  }
  assert.equal(measurement.appliedInputBytes, keys.length)
  assert.equal(measurement.ptyMs.count, keys.length, label + ' must witness every original PTY echo')
  assert.equal(measurement.matchingFrameCallbackMs.count, keys.length, label + ' must capture matching pixels for every key')
  if (burst.activity) {
    const { chat, ...progress } = verifyKeyboardLoad(burst)
    Object.assign(measurement, progress)
    if (chat) Object.assign(receipt.chat, chat)
  }
}

try {
  await Promise.all([env.HOME, env.TMPDIR, workspace].map(directory => mkdir(directory, { recursive: true })))
  const sdkFolder = join(root, 'sdk')
  await mkdir(sdkFolder)
  await exec('/usr/bin/tar', ['-xf', sdkArchive, '-C', sdkFolder, '--strip-components', '1'])
  const sdkPath = join(sdkFolder, 'dist/index.js')
  const { CtxmuxClient } = await importFile(sdkPath)
  const { connectAgentMuxRpc } = await importFile(join(payload, 'node_modules/@agentmux/core/dist/public-rpc-client.js'))
  receipt.identity = {
    desktop: await jsonFile(join(payload, 'package-identity.json')),
    runtimeArtifact: (await jsonFile(join(sdkBundle, 'manifest.json'))).source,
    sdkSha256: await hashFile(sdkArchive),
    desktopMainSha256: await hashFile(join(payload, 'out/main/index.js')),
  }
  assert.ok(receipt.identity.desktop.sourceCommit && receipt.identity.runtimeArtifact.commit)
  const historyHome = join(env.HOME, 'probe-codex')
  const nativeSessionId = await seedProviderHistory(historyHome, workspace)
  if (codexExecutable) {
    const executable = await realpath(codexExecutable), chatHome = join(env.HOME, 'probe-chat')
    chat = await startChatFixture(executable, chatHome)
    receipt.chatExecutableSha256 = await hashFile(executable)
    await mkdir(chatHome)
    await writeFile(join(chatHome, 'config.toml'), `[projects.${JSON.stringify(workspace)}]\ntrust_level = "trusted"\n`)
  }
  await writeFile(join(userData, 'agentmux.config.json'), JSON.stringify({
    version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private local' }], executors: {
      'probe-history': { label: 'Private history', providerId: 'codex', command: process.execPath,
        args: [], env: { CODEX_HOME: historyHome }, injectAgentMuxGuide: false },
      ...(chat && { 'probe-chat': chat.executor }),
    },
    workspaces: [{ id: 'probe-space', name: 'Terminal response', hostId: 'local', path: workspace, kind: 'folder' }],
    appearance: { terminalTheme: 'graphite' }, notifications: { mode: 'off' },
    browser: { agentAutomation: false, toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } },
  }))
  if (screenRequired) {
    phase = 'build-window-server-probe'
    binaryForScreen = await buildScreenProbe(root)
    receipt.windowServer = { frames: 0, matched: 0, requested: bursts.join('').length }
  }
  const executable = await realpath(join(application, 'Contents/MacOS/AgentMux'))
  phase = 'open-private-desktop'
  receipt.launchObservations = []
  const launch = desktopFixture({
    desktopRoot: payload, root, privateHome: env.HOME, environment: env, children, connections,
    packagedApplication: resolve(application),
    async waitFor(label, observe) {
      const started = performance.now()
      const observation = { label, budgetMs: 25_000, observed: false }
      receipt.launchObservations.push(observation)
      try {
        const result = await waitFor(label, observe, observation.budgetMs)
        observation.observed = true
        return result
      } finally { observation.elapsedMs = performance.now() - started }
    },
    inheritEnvironment: false,
  })
  assert.equal(await macosHostServiceRegistration(privateHost), null, 'The isolated Host address must be unused')
  receipt.privateHost = { label: privateHost.label }
  const probe = await launch('product', undefined, { emulateFocus: !foregroundRequired })
  receipt.focusEmulated = probe.focusEmulated
  monitor = responseWindow(probe.main, probe.cdp, probe.focusEmulated)
  desktop = probe.child
  main = probe.main
  renderer = probe.cdp
  await renderer.call('Performance.enable')
  const { ready } = probe
  assert.equal(ready.packaged, true)
  assert.equal(await realpath(ready.executable), executable)
  assert.equal(await main.evaluate(`${electronApp}.getPath('userData')`, false), userData)
  const endpoint = join(runtime, 'control.sock.desktop')
  await waitFor('private Core socket', () => access(endpoint).then(() => true, () => false))
  control = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: endpoint } })
  const rendererDocument = await renderer.evaluate('location.href')
  assert.equal(await realpath(fileURLToPath(rendererDocument)), await realpath(join(payload, 'out/renderer/index.html')))
  const release = await jsonFile(join(payload, 'out/renderer/release.json'))
  receipt.identity.loadedRenderer = { id: release.id, identity: release.identity }
  await main.evaluate(`void (globalThis.probe = (${installWindowProbe})(${JSON.stringify(payload)}))`)
  if (foregroundRequired) {
    phase = 'acquire-private-foreground'
    await monitor.acquire(receipt, { pid: desktop.pid, userData, rendererDocument, token: randomUUID() }, waitFor)
  }
  phase = 'open-workspace'
  await click('.project-rail-row[data-workspace-id="probe-space"]')

  phase = 'open-real-ptys'
  const fixture = join(import.meta.dirname, 'fixtures/terminal-product-response/pty.mjs')
  const ptyReceipt = join(root, 'pty-timings.json')
  const command = (...args) => 'stty -echo -icanon -opost min 1 time 0 && exec ' + encode([process.execPath, fixture, ...args])
  let chatOpened
  if (chat) {
    phase = 'open-private-chat'
    const zone = await waitFor('original isolated space zone', async () =>
      (await renderer.evaluate('window.agentmux.spatial.read()'))?.graph.zones.find(item => item.workspaceId === 'probe-space'))
    chatOpened = await control.call('agent.open', {
      operationId: randomUUID(), destination: { zoneId: zone.zoneId, newTab: true }, focus: true,
      content: { kind: 'new-agent', executorId: 'probe-chat', executionWorkspaceId: 'probe-space', prompt: chat.prompt },
    })
    assert.equal(chatOpened.outcome, 'opened', JSON.stringify(chatOpened))
    await waitFor('mounted original chat Composer', () => renderer.evaluate(
      `Boolean(document.querySelector('[data-workbench-region-id="${chatOpened.to.regionId}"] .composer'))`))
    const chatRegion = `[data-workbench-region-id="${chatOpened.to.regionId}"]`
    const mode = await waitFor('original Agent presentation mode', () => renderer.evaluate(
      `document.querySelector(${JSON.stringify(chatRegion + ' .agent-surface')})?.dataset.agentSurfaceMode`))
    if (mode === 'terminal') await click(chatRegion + ' button[aria-label="Show Activity"]')
    await waitFor('original conversation pane', () => renderer.evaluate(
      `document.querySelector(${JSON.stringify(chatRegion + ' .agent-surface')})?.dataset.agentSurfaceMode === 'activity'`))
    await waitFor('real Codex accepted the loopback request', () => chat.observed.requests === 1, 30000)
    const session = await waitFor('the streamed chat original Run', () => renderer.evaluate(
      `window.agentmux.sessions.snapshot().then(snapshot => snapshot.sessions.find(session => session.control?.agentSessionId === ${JSON.stringify(chatOpened.agent.agentSessionId)} && session.processState === 'running'))`))
    receipt.chat = { hostId: session.control.hostId, sessionId: chatOpened.agent.agentSessionId, tabId: chatOpened.to.tabId, regionId: chatOpened.to.regionId,
      runId: session.control.run.runId, observed: chat.observed }
  }
  phase = 'open-real-ptys'
  const background = await openTerminal(command('background'))
  const foreground = await openTerminal(command('foreground', ptyReceipt))
  const sdk = new CtxmuxClient({ socketPath })
  receipt.runtime = await sdk.runtimeInfo()
  receipt.daemon = await servingDaemon()
  const readyTerminal = await waitFor('the original foreground xterm', async () => {
    const current = await view(foreground.regionId)
    return current?.first?.includes('PROBE_') && current
  })
  const tabs = [foreground.tabId, background.tabId]
  receipt.workface = { foreground, background, tabs, initialReading: readyTerminal }
  await click(`[data-workbench-region-id="${foreground.regionId}"] .xterm-screen`)
  assert.ok((await view(foreground.regionId)).focused)
  await renderer.evaluate(`globalThis.productTerminalProbe = (${installTerminalProbe})((${findVisibleTerminal})(${JSON.stringify(foreground.regionId)}))`)
  await main.evaluate(`probe.attachFrames(${installFrameProbe}, ${JSON.stringify({
    sdkPath, socketPath, runId: foreground.runId,
  })})`)
  phase = 'idle'
  await runCase('idle', bursts[0], foreground, sdk)
  await traceBurst()
  phase = 'background-pty'
  await withBackgroundOutput(background, sdk, async original => {
    const originalChat = chat && await sdk.status(receipt.chat.runId)
    await runCase(chat ? 'background-pty-and-chat' : 'background-pty', bursts[1], foreground, sdk, {
      background: { regionId: background.regionId, original: { id: original.id, pid: original.pid },
        ...(chat && { chat: { original: { id: originalChat.id, pid: originalChat.pid }, release: chat.release, readDeltas: chat.readDeltas } }) }
    })
  })
  await traceBurst()
  let visits
  if (chat) {
    await waitFor('original loopback chat settled', () => chat.observed.completed)
    phase = 'verify-private-chat'
    const bringBackTerminal = () => click(`button.workbench-tab[data-workbench-tab-id="${foreground.tabId}"]`)
    receipt.chat.navigation = {}
    const { hostId, sessionId, runId } = receipt.chat
    const readChatRun = async () => {
      const displayed = await renderer.evaluate(`window.agentmux.sessions.snapshot().then(snapshot => snapshot.sessions.find(row =>
        row.control?.hostId === ${JSON.stringify(hostId)} && row.control.agentSessionId === ${JSON.stringify(sessionId)}))`)
      assert.equal(displayed?.control.run.runId, runId, 'The original Session still binds its original Run')
      return sdk.status(runId)
    }
    const readSources = async () => {
      const history = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtime, 'control.sock') } })
      try { return await readReplySources(history, receipt.chat) }
      finally { await history.dispose() }
    }
    visits = await withBackgroundOutput(background, sdk, async started => {
      const observed = await measureConversationNavigation({ renderer, monitor, click, waitFor,
        opened: { ...receipt.chat, leaveConversation: bringBackTerminal }, readRun: readChatRun, readSources,
        receipt: receipt.chat.navigation,
      })
      receipt.chat.backgroundPtyBytesDuringNavigation = (await sdk.status(background.runId)).latest_output_bytes - started.latest_output_bytes
      assert.ok(receipt.chat.backgroundPtyBytesDuringNavigation > 0, 'The background PTY must advance during navigation')
      return observed
    })
    receipt.chat.originalReplyReadable = true
    await waitFor('the same foreground Terminal after chat', () => view(foreground.regionId))
    await click(`[data-workbench-region-id="${foreground.regionId}"] .xterm-screen`)
  }
  phase = 'background-public-history'
  const history = []
  let historyFailure
  try {
    for (let index = 0; index < 4; index++) {
      history.push(await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtime, 'control.sock') } }))
    }
    await contendWithProviderReads(history, { hostId: 'local', executorId: 'probe-history', workspacePath: workspace },
      nativeSessionId, reader => runCase('background-public-history', bursts[2], foreground, sdk, { reader }))
  } catch (error) {
    historyFailure = error
    receipt.historyFailure = error.stack
  } finally { await Promise.all(history.map(connection => connection.dispose())) }

  if (!historyFailure) await traceBurst()
  await renderer.evaluate('productTerminalProbe.dispose()')
  phase = 'active-terminal-reading'
  receipt.activeReading = {}
  await verifyActiveReading({ foreground, background, renderer, monitor, sdk, view, waitFor, click, assertOutput,
    receipt: receipt.activeReading })
  if (!historyFailure) {
    phase = 'verify-pty-timings'
    correlatePtyEcho(receipt.runs, receipt.activeReading, await jsonFile(ptyReceipt))
  }
  phase = 'scroll-and-return'
  await withBackgroundOutput(background, sdk, async started => {
    const originalRun = await sdk.status(foreground.runId)
    const tail = await view(foreground.regionId)
    await renderer.call('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: tail.box.x + 40, y: tail.box.y + 40, deltaY: -288, deltaX: 0,
    })
    const scrolled = await waitFor('an earlier original line from Chromium wheel', async () => {
      const current = await view(foreground.regionId)
      return current?.top < tail.top && current
    })
    const afterScroll = await sdk.status(background.runId)
    const readingProgress = await waitFor('the hidden PTY to continue while reading', async () => {
      const current = await sdk.status(background.runId)
      return current.latest_output_bytes > afterScroll.latest_output_bytes && current
    })
    assert.equal((await view(foreground.regionId)).first, scrolled.first)
    assert.equal(readingProgress.pid, started.pid)
    await click(`button.workbench-tab[data-workbench-tab-id="${tabs[1]}"]`)
    await waitFor('background Tab visible', () => view(background.regionId))
    await click(`button.workbench-tab[data-workbench-tab-id="${tabs[0]}"]`)
    const returned = await waitFor('original line after selecting the original Tab', async () => {
      const current = await view(foreground.regionId)
      return current?.first === scrolled.first && current
    })
    const returnedRun = await sdk.status(foreground.runId)
    assert.deepEqual([returnedRun.id, returnedRun.pid], [originalRun.id, originalRun.pid])
    receipt.reading = { tail, scrolled, returned, backgroundPtyBytesWhileReading: readingProgress.latest_output_bytes - afterScroll.latest_output_bytes }
  })
  phase = 'hidden-protocol-and-return'
  receipt.hiddenProtocol = await verifyHiddenProtocol(sdk, foreground, background)
  if (visits) receipt.chat.navigation.paneDiagnostics = await attachPaneReadings(control, receipt.chat, visits,
    () => privatePaneAuthority(userData))
  if (historyFailure) {
    phase = 'background-public-history'
    throw historyFailure
  }
  if (foregroundRequired) {
    phase = 'foreground-coverage'
    verifyForegroundCoverage(receipt)
  }
  if (screenRequired) {
    phase = 'window-server-coverage'
    assert.equal(receipt.windowServer.matched, bursts.join('').length, 'Missing original WindowServer markers')
    if (checkScreen) {
      phase = 'window-server-latency'
      verifyScreenBudget(receipt.runs, bursts)
    }
  }
  completed = true
} catch (error) {
  const stderr = await readFile(join(root, 'product-desktop.stderr.txt'), 'utf8').catch(error =>
    error.code === 'ENOENT' ? '' : String(error))
  receipt.failure = { phase, error: error.stack, stderr: stderr.slice(-12000) }
  if (phase === 'verify-private-chat' && receipt.chat) {
    receipt.chat.presentation = await renderer.evaluate(`(() => {
      const region = document.querySelector(${JSON.stringify('[data-workbench-tab-id="' + receipt.chat.tabId + '"]:not(button)')})
      return { mode: region?.querySelector('.agent-surface')?.dataset.agentSurfaceMode,
        hasFeed: Boolean(region?.querySelector('.activity-feed')),
        hasEditor: Boolean(region?.querySelector('.tiptap[contenteditable="true"]')) }
    })()`).catch(error => ({ error: error.message }))
  }
} finally {
  const disposals = await Promise.allSettled([screenProbe?.dispose(), chat?.close(), control?.dispose()])
  const errors = disposals.flatMap(result => result.status === 'rejected' ? [String(result.reason)] : [])
  if (errors.length) {
    receipt.failure ??= { phase: 'close-private-clients', error: errors.join(' | ') }
    completed = false
  }
  if (main) {
    await main.evaluate('globalThis.probe?.dispose()', false).catch(() => {})
    await main.evaluate(`${electronApp}.quit()`, false).catch(() => {})
  }
  for (const connection of connections) connection.close()
  desktop ??= children.values().next().value
  try {
    if (desktop?.pid) {
      if (!main && desktop.exitCode === null && desktop.signalCode === null) desktop.kill('SIGTERM')
      receipt.desktopExitedBeforeReaping = await stopTerminalProbe(desktop, root, unregisterPrivateHost)
      assert.equal(await macosHostServiceRegistration(privateHost), null, 'Private Host returned after Desktop exit')
      receipt.privateHost.absent = true
    }
    await rm(root, { recursive: true })
    receipt.cleanup = 'complete'
  } catch (error) {
    receipt.cleanup = { retainedRoot: root, error: error.message }
    completed = false
  }
  Object.assign(receipt, responseVerdict(foregroundRequired, completed))
  await writeFile(resolve(output), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
}
assert.ok(completed, receipt.failure
  ? receipt.failure.phase + ': ' + receipt.failure.error
  : receipt.cleanup.error)
