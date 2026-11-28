import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { privatePackageSmokeEnvironment } from './package-smoke-context.mjs'
import { macosHostServiceRegistration } from '../../host/dist/macos-service.js'
import { stopProbeProcesses } from './probe-process.mjs'
import { markerBits, markerRecord } from './fixtures/terminal-product-response/marker.mjs'
import { seedProviderHistory, contendWithProviderReads } from './fixtures/terminal-product-response/history.mjs'
import { connectCdp } from './fixtures/settings-cli/desktop.mjs'
import { findVisibleTerminal, installFrameProbe, installParseProbe, readTerminalView } from './fixtures/terminal-product-response/observers.mjs'

const [application, output] = process.argv.slice(2)
assert.ok(application && output, 'Usage: node verify-terminal-product-response.mjs APP_BUNDLE RECEIPT_JSON')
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
  schema: 'agentmux.desktop-terminal-product-response.v1',
  runs: [],
  clocks: { latency: 'Electron Main monotonic clock; Chromium dispatch, SDK attachment and passive compositor callback',
    parser: 'Renderer performance.now; per-key parser observation, not clock-aligned with Main',
    unmeasured: ['Desktop Raw/Renderer receipt for individual output records', 'OS presentation timestamp'] },
  passed: false,
}
const connections = new Set()
let desktop, main, renderer, control, stderr = '', phase = 'prepare'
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

async function runCase(label, keys, foreground, sdk, background, reader) {
  const measurement = { label, samples: [], ...(reader && { reader }) }
  receipt.runs.push(measurement)
  const before = await sdk.status(foreground.runId)
  const backgroundBefore = background && await sdk.status(background.runId)
  if (background) assert.equal(await view(background.regionId), null, 'Expected a hidden background PTY View')
  const terminal = await waitFor('the visible focused terminal', () => view(foreground.regionId))
  assert.equal(terminal.focused, true)
  await main.evaluate('probe.reset()', false)
  await renderer.evaluate('productResponseWindow.start()')
  const readBusy = async () => {
    const { metrics } = await renderer.call('Performance.getMetrics')
    return metrics.find(metric => metric.name === 'TaskDuration').value
  }
  const busyBefore = await readBusy()
  for (const key of keys) {
    const byte = key.charCodeAt(0)
    try {
      const observed = await main.evaluate(`probe.type(${JSON.stringify({ key, expected: markerRecord(byte), bits: markerBits(byte), box: terminal.box })})`)
      measurement.samples.push({ key, ...observed })
    } catch (error) {
      measurement.samples.push({ key, error: error.message })
    }
  }
  const busyAfter = await readBusy()
  measurement.renderer = await renderer.evaluate('productResponseWindow.stop()')
  const parsed = await renderer.evaluate(`productParseProbe.read(${JSON.stringify(keys)})`)
  measurement.samples.forEach((sample, index) => { sample.parsedAtRendererMs = parsed[index] })
  measurement.parsedCount = parsed.filter(Number.isFinite).length
  measurement.renderer.taskDurationMs = (busyAfter - busyBefore) * 1000
  const after = await sdk.status(foreground.runId)
  assert.deepEqual([after.id, after.pid, after.state.type], [before.id, before.pid, 'running'])
  measurement.appliedInputBytes = after.applied_input_bytes - before.applied_input_bytes
  measurement.ptyMs = stats(measurement.samples.map(row => row.rawMs))
  measurement.compositorMs = stats(measurement.samples.map(row => row.frameMs))
  measurement.requested = keys.length
  if (backgroundBefore) {
    const current = await sdk.status(background.runId)
    assert.equal(current.pid, backgroundBefore.pid)
    measurement.backgroundPtyBytes = current.latest_output_bytes - backgroundBefore.latest_output_bytes
    assert.ok(measurement.backgroundPtyBytes > 0)
  }
  assert.equal(measurement.appliedInputBytes, keys.length)
  assert.equal(measurement.ptyMs.count, keys.length, label + ' must witness every original PTY echo')
  assert.equal(measurement.compositorMs.count, keys.length, label + ' must witness every first matching compositor frame')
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
  await writeFile(join(userData, 'agentmux.config.json'), JSON.stringify({
    version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private local' }], executors: {
      'probe-history': { label: 'Private history', providerId: 'codex', command: process.execPath,
        args: [], env: { CODEX_HOME: historyHome }, injectAgentMuxGuide: false },
    },
    workspaces: [{ id: 'probe-space', name: 'Terminal response', hostId: 'local', path: workspace, kind: 'folder' }],
    appearance: { terminalTheme: 'graphite' }, notifications: { mode: 'off' },
    browser: { agentAutomation: false, toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } },
  }))
  const executable = await realpath(join(application, 'Contents/MacOS/AgentMux'))
  phase = 'open-private-desktop'
  let spawnError
  desktop = spawn(executable, ['--inspect=0', '--remote-debugging-port=0', '--user-data-dir=' + userData], {
    cwd: payload, env, detached: true, stdio: ['ignore', 'ignore', 'pipe'],
  })
  desktop.on('error', error => { spawnError = error })
  desktop.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-12000) })
  main = await connectCdp(await waitFor('Main inspector', () => {
    if (spawnError) throw spawnError
    return /Debugger listening on (ws:\/\/\S+)/.exec(stderr)?.[1]
  }), connections)
  assert.equal(await main.evaluate(`${electronApp}.getPath('userData')`, false), userData)
  await main.evaluate(`${electronApp}.setPath('home', ${JSON.stringify(env.HOME)})`, false)
  const devtools = new URL(await waitFor('Chromium DevTools', () => /DevTools listening on (ws:\/\/\S+)/.exec(stderr)?.[1]))
  const page = await waitFor('the packaged Renderer', async () =>
    (await (await fetch(`http://${devtools.host}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).find(item => item.type === 'page' && item.url.startsWith('file:')))
  renderer = await connectCdp(page.webSocketDebuggerUrl, connections)
  await renderer.call('Performance.enable')
  await renderer.call('Emulation.setFocusEmulationEnabled', { enabled: true })
  await waitFor('isolated IPC bridge', () => renderer.evaluate('Boolean(window.agentmux && document.querySelector(".window-status-bar"))'))
  assert.equal(await renderer.evaluate('(async () => (await window.agentmux.sessions.snapshot()).localHome)()'), env.HOME)
  const endpoint = join(runtime, 'control.sock.desktop')
  await waitFor('private Core socket', () => access(endpoint).then(() => true, () => false))
  control = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: endpoint } })
  const ready = await waitFor('the original Desktop readiness receipt', async () => {
    try { return await jsonFile(env.AGENTMUX_DESKTOP_READY_FILE) }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }, 25000)
  assert.equal(ready.packaged, true)
  assert.equal(await realpath(ready.executable), executable)
  await click('.project-rail-row[data-workspace-id="probe-space"]')

  phase = 'open-real-ptys'
  const fixture = join(import.meta.dirname, 'fixtures/terminal-product-response/pty.mjs')
  const command = mode => 'stty -echo -icanon -opost min 1 time 0 && exec ' + encode([process.execPath, fixture, mode])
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
  await renderer.evaluate(`globalThis.productParseProbe = (${installParseProbe})((${findVisibleTerminal})(${JSON.stringify(foreground.regionId)}))`)
  await main.evaluate(`(async () => { globalThis.probe = await (${installFrameProbe})(${JSON.stringify({
    payload, sdkPath, socketPath, runId: foreground.runId,
  })}); return true })()`)
  phase = 'idle'
  await runCase('idle', 'abcdefghijklmnopqrst', foreground, sdk)
  phase = 'background-pty'
  const input = await sdk.openInput(background.runId)
  try {
    await input.input(Buffer.from('1'))
    await waitFor('live background PTY output', async () => (await sdk.status(background.runId)).latest_output_bytes > 4096)
    await runCase('background-pty', 'ABCDEFGHIJKLMNOPQRST', foreground, sdk, background)
  } finally {
    await input.input(Buffer.from('0'))
    input.close()
  }
  phase = 'background-public-history'
  const history = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtime, 'control.sock') } })
  try {
    await contendWithProviderReads(history, { hostId: 'local', executorId: 'probe-history', workspacePath: workspace },
      nativeSessionId, observed => runCase('background-public-history', '0123456789uvwxyzUVWX', foreground, sdk, null, observed))
  } catch (error) {
    receipt.historyFailure = error.stack
  } finally { await history.dispose() }

  await renderer.evaluate('productParseProbe.dispose()')
  phase = 'scroll-and-return'
  const tail = await view(foreground.regionId)
  await renderer.call('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: tail.box.x + 40, y: tail.box.y + 40, deltaY: -288, deltaX: 0,
  })
  const scrolled = await waitFor('an earlier original line from Chromium wheel', async () => {
    const current = await view(foreground.regionId)
    return current?.top < tail.top && current
  })
  await click(`button.workbench-tab[data-workbench-tab-id="${tabs[1]}"]`)
  await waitFor('background Tab visible', () => view(background.regionId))
  await click(`button.workbench-tab[data-workbench-tab-id="${tabs[0]}"]`)
  const returned = await waitFor('original line after selecting the original Tab', async () => {
    const current = await view(foreground.regionId)
    return current?.first === scrolled.first && current
  })
  assert.equal((await sdk.status(foreground.runId)).id, foreground.runId)
  receipt.reading = { tail, scrolled, returned }
  assert.equal(receipt.historyFailure, undefined)
  receipt.passed = true
} catch (error) {
  receipt.failure = { phase, error: error.stack, stderr }
} finally {
  await control?.dispose()
  if (main) {
    await main.evaluate('globalThis.probe?.dispose()', false).catch(() => {})
    await main.evaluate(`${electronApp}.quit()`, false).catch(() => {})
  }
  for (const connection of connections) connection.close()
  try {
    if (desktop?.pid) {
      for (let index = 0; index < 40 && !desktopExited(); index++) await delay(100)
      if (!desktopExited()) desktop.kill('SIGTERM')
      for (let index = 0; index < 30 && !desktopExited(); index++) await delay(100)
      assert.ok(desktopExited(), 'Private Desktop did not exit')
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
assert.ok(receipt.passed, receipt.failure?.phase + ': ' + receipt.failure?.error)
