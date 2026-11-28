import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { privatePackageSmokeEnvironment } from './package-smoke-context.mjs'
import { macosHostServiceRegistration } from '../../host/dist/macos-service.js'
import { stopProbeProcesses } from './probe-process.mjs'
import { markerBits, markerRecord } from './fixtures/terminal-product-response/marker.mjs'
import { startChatFixture } from './fixtures/terminal-product-response/chat.mjs'
import { seedProviderHistory, contendWithProviderReads } from './fixtures/terminal-product-response/history.mjs'
import { desktopFixture } from './fixtures/settings-cli/desktop.mjs'
import { findVisibleTerminal, installFrameProbe, installTerminalProbe, readTerminalView } from './fixtures/terminal-product-response/observers.mjs'

const [application, output, codexExecutable = process.env.AGENTMUX_REAL_CODEX_COMMAND] = process.argv.slice(2)
assert.ok(application && output, 'Usage: node verify-terminal-product-response.mjs APP_BUNDLE RECEIPT_JSON [CODEX_EXECUTABLE]')
const payload = await realpath(join(application, 'Contents/Resources/app'))
const exec = promisify(execFile)
const hashFile = async file => createHash('sha256').update(await readFile(file)).digest('hex')
const jsonFile = async file => JSON.parse(await readFile(file, 'utf8'))
const sdkBundle = join(payload, 'node_modules/@agentmux/core/vendor/ctxmux/darwin-arm64')
const binary = await realpath(join(sdkBundle, 'bin/ctxmuxd'))
const sdkArchive = join(sdkBundle, 'ctxmux-sdk-0.0.0.tgz')
const root = await realpath(await mkdtemp('/tmp/amux-key-'))
const userData = join(root, 'profile'), runtime = join(root, 'runtime'), workspace = join(root, 'work')
const env = privatePackageSmokeEnvironment(process.env, { userData, runtimeRoot: runtime, readyFile: join(root, 'ready') })
delete env.AGENTMUX_DESKTOP_EXIT_AFTER_READY
const socketPath = join(runtime, 'ctxmux.sock')
const importFile = file => import(pathToFileURL(file).href)
async function unregisterPrivateHost() {
  const { stdout } = await exec('/bin/launchctl', ['list'])
  const labels = stdout.split('\n').map(row => row.trim().split(/\s+/).at(-1))
    .filter(label => /^com\.agentmux\.host\.[0-9a-f]{24}$/.test(label))
  for (const label of labels) {
    const target = `gui/${process.getuid()}/${label}`
    const { stdout: details } = await exec('/bin/launchctl', ['print', target], { timeout: 5000 })
    if (!details.includes(join(userData, label + '.plist'))) continue
    assert.ok(details.includes(env.AGENTMUX_AGENT_SESSION_STORE) && details.includes(runtime),
      'Private Host registration changed its namespace')
    await exec('/bin/launchctl', ['bootout', target], { timeout: 5000 })
    const deadline = performance.now() + 5000
    while (await macosHostServiceRegistration({ label })) {
      assert.ok(performance.now() < deadline, 'Private Host registration is still present')
      await delay(50)
    }
  }
}
const receipt = {
  schema: 'agentmux.desktop-terminal-product-response.v2',
  runs: [],
  clocks: { latency: 'Electron Main monotonic clock; Chromium dispatch, SDK attachment and matching pixel capture callback',
    terminal: 'Renderer monotonic clock; xterm parsing and changed-row draw callbacks, with Main offsets observed around the sample window',
    unmeasured: ['Desktop Raw/Renderer receipt for individual output records', 'OS presentation timestamp'] },
  passed: false,
}
const children = new Set(), connections = new Set()
let desktop, main, renderer, control, chat, phase = 'prepare'
const electronApp = `process.getBuiltinModule('module').createRequire(${JSON.stringify(join(payload, 'package.json'))})('electron').app`
const desktopExited = () => desktop.exitCode !== null || desktop.signalCode !== null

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

async function click(selector) {
  const point = await waitFor(selector, () => renderer.evaluate(`(() => {
    const shown = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(element => {
      const box = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })
    if (shown.length !== 1) return null
    const box = shown[0].getBoundingClientRect()
    return {x: box.x + box.width / 2, y: box.y + box.height / 2}
  })()`))
  for (const type of ['mousePressed', 'mouseReleased']) {
    await renderer.call('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point })
  }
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
const stats = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1] ?? null
  return { count: sorted.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) }
}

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

async function runCase(label, keys, foreground, sdk, background, reader) {
  const measurement = { label, samples: [], ...(reader && { reader }) }
  receipt.runs.push(measurement)
  const before = await sdk.status(foreground.runId)
  const backgroundBefore = background && await sdk.status(background.runId)
  if (background) assert.equal(await view(background.regionId), null, 'Expected a hidden background PTY View')
  const terminal = await waitFor('the visible focused terminal', () => view(foreground.regionId))
  assert.equal(terminal.focused, true)
  const clockBefore = await main.evaluate('probe.clockBracket()')
  await renderer.evaluate('productResponseWindow.start()')
  const readBusy = async () => {
    const { metrics } = await renderer.call('Performance.getMetrics')
    return metrics.find(metric => metric.name === 'TaskDuration').value
  }
  const busyBefore = await readBusy()
  const requestsBefore = reader?.readers.map(connection => connection.requests)
  for (const key of keys) {
    const byte = key.charCodeAt(0)
    try {
      const observed = await main.evaluate(`probe.type(${JSON.stringify({ key, expected: markerRecord(byte), bits: markerBits(byte), box: terminal.box })})`)
      measurement.samples.push({ key, ...observed })
    } catch (error) {
      measurement.samples.push({ key, error: error.message })
    }
  }
  if (reader) {
    measurement.historyResponsesDuringInput = reader.readers.map((connection, index) => connection.requests - requestsBefore[index])
  }
  const busyAfter = await readBusy()
  measurement.renderer = await renderer.evaluate('productResponseWindow.stop()')
  const terminalTimings = await renderer.evaluate(`productTerminalProbe.read(${JSON.stringify(keys)})`)
  measurement.samples.forEach((sample, index) => Object.assign(sample, terminalTimings[index]))
  measurement.parsedCount = terminalTimings.filter(row => Number.isFinite(row.parsedAtRendererMs)).length
  measurement.renderedCount = terminalTimings.filter(row => Number.isFinite(row.renderedAtRendererMs)).length
  const clockAfter = await main.evaluate('probe.clockBracket()')
  if (clockBefore.origin === clockAfter.origin && clockBefore.lower <= clockAfter.upper && clockAfter.lower <= clockBefore.upper) {
    const lower = Math.min(clockBefore.lower, clockAfter.lower)
    const upper = Math.max(clockBefore.upper, clockAfter.upper)
    measurement.rendererClock = { before: clockBefore, after: clockAfter }
    for (const sample of measurement.samples) {
      if (!Number.isFinite(sample.dispatchAtMainMs)) continue
      const sinceDispatch = timestamp => [lower, upper].map(offset => timestamp - sample.dispatchAtMainMs + offset)
      if (Number.isFinite(sample.parsedAtRendererMs)) sample.parseMsBound = sinceDispatch(sample.parsedAtRendererMs)
      if (Number.isFinite(sample.renderedAtRendererMs)) {
        sample.renderMsBound = sinceDispatch(sample.renderedAtRendererMs)
        if (Number.isFinite(sample.matchingFrameCallbackMs)) {
          sample.renderToFrameCallbackMsBound = [
            sample.matchingFrameCallbackMs - sample.renderMsBound[1],
            sample.matchingFrameCallbackMs - sample.renderMsBound[0]
          ]
        }
      }
    }
  }
  measurement.renderer.taskDurationMs = (busyAfter - busyBefore) * 1000
  const after = await sdk.status(foreground.runId)
  assert.deepEqual([after.id, after.pid, after.state.type], [before.id, before.pid, 'running'])
  measurement.appliedInputBytes = after.applied_input_bytes - before.applied_input_bytes
  measurement.ptyMs = stats(measurement.samples.map(row => row.rawMs))
  measurement.matchingFrameCallbackMs = stats(measurement.samples.map(row => row.matchingFrameCallbackMs))
  measurement.requested = keys.length
  if (backgroundBefore) {
    const current = await sdk.status(background.runId)
    assert.equal(current.pid, backgroundBefore.pid)
    measurement.backgroundPtyBytes = current.latest_output_bytes - backgroundBefore.latest_output_bytes
    assert.ok(measurement.backgroundPtyBytes > 0)
  }
  assert.equal(measurement.appliedInputBytes, keys.length)
  assert.equal(measurement.ptyMs.count, keys.length, label + ' must witness every original PTY echo')
  assert.equal(measurement.matchingFrameCallbackMs.count, keys.length, label + ' must capture matching pixels for every key')
  if (reader) {
    assert.ok(measurement.historyResponsesDuringInput.every(count => count > 0), 'Every reader must make progress during keyboard input')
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
  const executable = await realpath(join(application, 'Contents/MacOS/AgentMux'))
  phase = 'open-private-desktop'
  const launch = desktopFixture({
    desktopRoot: payload, root, privateHome: env.HOME, environment: env, children, connections,
    waitFor: (label, observe) => waitFor(label, observe, 25000), packagedApplication: resolve(application),
    inheritEnvironment: false,
  })
  const probe = await launch('product')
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
  await click('.project-rail-row[data-workspace-id="probe-space"]')

  phase = 'open-real-ptys'
  const fixture = join(import.meta.dirname, 'fixtures/terminal-product-response/pty.mjs')
  const command = mode => 'stty -echo -icanon -opost min 1 time 0 && exec ' + encode([process.execPath, fixture, mode])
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
    receipt.chat = { sessionId: chatOpened.agent.agentSessionId, tabId: chatOpened.to.tabId, regionId: chatOpened.to.regionId,
      runId: session.control.run.runId, observed: chat.observed }
  }
  phase = 'open-real-ptys'
  const background = await openTerminal(command('background'))
  const foreground = await openTerminal(command('foreground'))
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
  await renderer.evaluate(`globalThis.productResponseWindow = (() => {
    let entries, observer, previous, frame, count, slow, frameMs, started
    const visit = now => {
      if (previous !== undefined) { const gap = now - previous; count++; if (gap > 50) slow++; frameMs = Math.max(frameMs, gap) }
      previous = now
      frame = requestAnimationFrame(visit)
    }
    return {
      start() {
        entries = []; previous = undefined; count = 0; slow = 0; frameMs = 0
        started = performance.now()
        if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
          observer = new PerformanceObserver(list => entries.push(...list.getEntries()))
          observer.observe({type:'longtask'})
        }
        frame = requestAnimationFrame(visit)
      },
      stop() {
        cancelAnimationFrame(frame)
        if (observer) { entries.push(...observer.takeRecords()); observer.disconnect() }
        return { elapsedMs: performance.now()-started, frames: count, framesOver50Ms: slow, maxFrameGapMs: frameMs,
          longTasks: observer ? entries.length : null, longTaskBusyMs: observer ? entries.reduce((n, entry) => n + entry.duration, 0) : null }
      }
    }
  })()`)
  await renderer.evaluate(`globalThis.productTerminalProbe = (${installTerminalProbe})((${findVisibleTerminal})(${JSON.stringify(foreground.regionId)}))`)
  await main.evaluate(`(async () => { globalThis.probe = await (${installFrameProbe})(${JSON.stringify({
    payload, sdkPath, socketPath, runId: foreground.runId,
  })}); return true })()`)
  phase = 'idle'
  await runCase('idle', 'abcdefghijklmnopqrst', foreground, sdk)
  phase = 'background-pty'
  await withBackgroundOutput(background, sdk, async () => {
    const chatBefore = chat && await sdk.status(receipt.chat.runId)
    if (chat) chat.release()
    await runCase(chat ? 'background-pty-and-chat' : 'background-pty', 'ABCDEFGHIJKLMNOPQRST', foreground, sdk, background)
    if (chat) {
      assert.ok(chat.observed.deltasWritten > 1, 'No streamed chat data during the input window')
      const chatAfter = await sdk.status(receipt.chat.runId)
      assert.deepEqual([chatAfter.id, chatAfter.pid], [chatBefore.id, chatBefore.pid])
      receipt.chat.deltasDuringInput = chat.observed.deltasWritten
      receipt.chat.nativeOutputBytesDuringInput = chatAfter.latest_output_bytes - chatBefore.latest_output_bytes
    }
  })
  if (chat) {
    await waitFor('original loopback chat settled', () => chat.observed.completed)
    phase = 'verify-private-chat'
    await click(`button.workbench-tab[data-workbench-tab-id="${chatOpened.to.tabId}"]`)
    await waitFor('last exact streamed marker readable through product', () => renderer.evaluate(
      `document.querySelector('[data-workbench-region-id="${chatOpened.to.regionId}"]')?.innerText.includes('Background conversation record 99.')`))
    receipt.chat.lastRecordReadable = true
    await click(`button.workbench-tab[data-workbench-tab-id="${foreground.tabId}"]`)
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
      nativeSessionId, observed => runCase('background-public-history', '0123456789uvwxyzUVWX', foreground, sdk, null, observed))
  } catch (error) {
    historyFailure = error
    receipt.historyFailure = error.stack
  } finally { await Promise.all(history.map(connection => connection.dispose())) }

  await renderer.evaluate('productTerminalProbe.dispose()')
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
  if (historyFailure) {
    phase = 'background-public-history'
    throw historyFailure
  }
  receipt.passed = true
} catch (error) {
  const stderr = await readFile(join(root, 'product-desktop.stderr.txt'), 'utf8').catch(error =>
    error.code === 'ENOENT' ? '' : String(error))
  receipt.failure = { phase, error: error.stack, stderr: stderr.slice(-12000) }
  if (phase === 'verify-private-chat' && receipt.chat) {
    receipt.chat.presentation = await renderer.evaluate(`(() => {
      const region = document.querySelector(${JSON.stringify('[data-workbench-tab-id="' + receipt.chat.tabId + '"]:not(button)')})
      return { mode: region?.querySelector('.agent-surface')?.dataset.agentSurfaceMode, text: region?.innerText.slice(-1200) }
    })()`).catch(error => ({ error: error.message }))
  }
} finally {
  await chat?.close()
  await control?.dispose()
  if (main) {
    await main.evaluate('globalThis.probe?.dispose()', false).catch(() => {})
    await main.evaluate(`${electronApp}.quit()`, false).catch(() => {})
  }
  for (const connection of connections) connection.close()
  desktop ??= children.values().next().value
  try {
    if (desktop?.pid) {
      for (let index = 0; index < 60 && !desktopExited(); index++) await delay(100)
      receipt.desktopExitedBeforeReaping = desktopExited()
      await unregisterPrivateHost()
      await stopProbeProcesses(desktop.pid, root)
    }
    await rm(root, { recursive: true })
    receipt.cleanup = 'complete'
  } catch (error) {
    receipt.cleanup = { retainedRoot: root, error: error.message }
    receipt.passed = false
  }
  await writeFile(resolve(output), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
}
assert.ok(receipt.passed, receipt.failure
  ? receipt.failure.phase + ': ' + receipt.failure.error
  : receipt.cleanup.error)
