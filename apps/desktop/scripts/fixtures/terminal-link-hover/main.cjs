const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process'), { pathToFileURL } = require('node:url')
const [html, privateRoot, preload, evidence, coreFile, binary, fileOwner] = process.argv.slice(2)
app.setPath('userData', path.join(privateRoot, 'user-data')); app.setPath('sessionData', path.join(privateRoot, 'session-data'))
const control = { kind: 'terminal', hostId: 'local', runId: '', run: { runId: '' } }
const session = { id: '', kind: 'terminal', hostId: 'local', workspacePath: privateRoot,
  providerId: null, label: 'Private terminal', createdAt: 1, updatedAt: 1, latestOutputBytes: 0,
  status: { state: 'running', source: 'run-process', observedAt: 1 }, processState: 'running', control }
const counts = { attach: 0, detach: 0, resize: 0, write: 0, demand: 0 }, writes = []
const terminalDemands = []
const result = { schema: 'agentmux.terminal-link-hover-native.v1', passed: false, pid: process.pid,
  captureOnly: true, aestheticReview: 'not-performed', userRunTouched: false,
  boundary: 'Private actual Electron/production TerminalView/preload/published xterm, public Core Client and manifest native CtxMux daemon/PTY. Main attachment/resize/write handlers are fixture adapters to public Core APIs; generic live Python producer, no model or user App interaction. Native Linkifier/compositor and trusted CDP pointer/click/wheel/key events; not full product Main bootstrap or a physical pointer test.',
  versions: process.versions, frames: [], scenes: [] }
let win, client, daemon, run, unsubscribe, files
const outputQueue = []
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const evaluate = source => win.webContents.executeJavaScript(source)
const facts = () => evaluate('hoverFacts()')
async function wait(read, predicate, message) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) { const value = await read(); if (predicate(value)) return value; await delay(35) }
  throw Error(message)
}
async function paint() { await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))') }
async function pointer(point) { await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y }); await paint() }
async function click(point) {
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 })
  await paint()
}
async function key(value) {
  for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: value, code: value })
  await paint()
}
async function destinationFacts(url) {
  const panel = await wait(() => evaluate(`(() => {
    const dialog = document.querySelector('.open-destination-bar')
    if (!dialog || getComputedStyle(dialog).visibility !== 'visible' || dialog.getAnimations().some(animation => animation.pending || animation.playState === 'running')) return null
    const box = element => {
      const {left, top, right, bottom} = element.getBoundingClientRect()
      return {left, top, right, bottom}
    }
    return { bounds: box(dialog), width: innerWidth, height: innerHeight,
      target: dialog.querySelector('.open-destination-bar__url span').textContent,
      actions: [...dialog.querySelectorAll('[data-destination]')].map(button => {
        const use = button.querySelector('svg use'), symbol = use?.getAttribute('href')?.slice(1)
        return { name: button.dataset.destination, label: button.getAttribute('aria-label'), disabled: button.disabled,
          symbol: symbol && document.getElementById(symbol) ? symbol : null, bounds: box(button) }
      }) }
  })()`), Boolean, 'Native destinations did not become visible')
  assert.equal(panel.target, url)
  assert.deepEqual(panel.actions.map(action => action.name).sort(), ['down', 'left', 'right', 'system', 'tab', 'up'])
  for (const bounds of [panel.bounds, ...panel.actions.map(action => action.bounds)]) {
    assert.ok(bounds.left >= -1 && bounds.top >= -1 && bounds.right <= panel.width + 1 && bounds.bottom <= panel.height + 1)
    assert.ok(bounds.right > bounds.left && bounds.bottom > bounds.top)
  }
  assert.ok(panel.actions.every(action => !action.disabled && action.label && action.symbol))
  return panel
}
function output(data) {
  outputQueue.push(data)
  const temporary = path.join(privateRoot, 'output.pending')
  fs.writeFileSync(temporary, JSON.stringify(outputQueue)); fs.renameSync(temporary, path.join(privateRoot, 'output.json'))
}
async function frame(name) {
  await paint(); const image = await win.webContents.capturePage(); assert.equal(image.isEmpty(), false)
  const png = image.toPNG(), file = name + '.png'; fs.writeFileSync(path.join(evidence, file), png)
  result.frames.push({ file, sha256: createHash('sha256').update(png).digest('hex'), size: image.getSize() })
}
async function hoverFile(name, row, firstText, fullPath, expectedStart, suffixLength = 0) {
  await pointer({ x: 2, y: 2 })
  const before = await facts(), point = await evaluate(`cellPoint(${row},${JSON.stringify(firstText)})`)
  if (expectedStart !== undefined) assert.equal(point.column, expectedStart, 'Independent expected first character cell')
  const beforeCounts = { ...counts }
  await pointer(point)
  await wait(facts, x => x.pathHovers.length > before.pathHovers.length && x.pathHovers.at(-1).text === fullPath,
    'Native Linkifier hover did not reach expected full path: ' + name)
  await delay(420); await paint()
  const hovered = await facts()
  assert.equal(hovered.pathHovers.at(-1).trusted, true, 'The native callback follows a trusted pointer')
  assert.ok(hovered.readout === null || hovered.readout === fullPath + ':3:2', 'Passive readout can hide while the native link remains usable')
  assert.deepEqual(hovered.readoutGlyphOverlap, [], 'Measured passive readout does not cover visible glyph cells')
  const matches = hovered.queries.flatMap(query => query.links).filter(link => link.text === fullPath)
  assert.ok(matches.length > 0, 'Actual product path provider returned populated expected links')
  const range = hovered.pathHovers.at(-1).range
  if (!['scrollback', 'narrow-wrapped'].includes(name)) assert.equal(hovered.readout, fullPath + ':3:2', 'Unoccupied baseline corner keeps its useful passive readout')
  const span = fullPath.length + suffixLength, last = point.column - 1 + span - 1
  assert.deepEqual(range, { start: { x: point.column, y: row + 1 },
    end: { x: last % hovered.cols + 1, y: row + 1 + Math.floor(last / hovered.cols) } }, 'Native provider range covers the exact visible ASCII path token and suffix')
  assert.deepEqual(counts, beforeCounts, 'Hover makes no IPC calls, resize or input')
  assert.equal(hovered.sameTerminal, true); assert.equal(hovered.terminalCount, 1)
  assert.deepEqual(hovered.buffer, before.buffer); assert.deepEqual(hovered.lines, before.lines)
  assert.equal(hovered.selection, before.selection); assert.equal(hovered.unicode, '11'); assert.deepEqual(hovered.errors, [])
  await frame(name)
  await click(point)
  const opened = await wait(facts, x => x.opens.length === before.opens.length + 1, 'Actual file click missed original opener')
  assert.deepEqual(opened.opens.at(-1), { kind: 'file', args: [fullPath, 'hover-private-group', { line: 3, column: 2 }, 'hover-private-workspace'] })
  await pointer({ x: 2, y: 2 })
  await wait(facts, x => x.readout === null, 'Native leave did not clear passive readout')
  result.scenes.push({ name, point, range, readout: hovered.readout, readoutGlyphOverlap: hovered.readoutGlyphOverlap, buffer: hovered.buffer, grid: { cols: hovered.cols, rows: hovered.rows }, ipcBefore: beforeCounts, ipcAfter: { ...counts }, originalTerminalPreserved: true })
}
app.whenReady().then(async () => {
  try {
    const initial = ['', 'ASCII src/example.ts:3:2', '说明 src/example.ts:3:2', 'e\u0301 src/example.ts:3:2', '😀 src/example.ts:3:2',
      '说明 https://example.test/path', 'e\u0301 \x1b]8;;https://example.test/declared\x07declared link\x1b]8;;\x07'].join('\r\n')
    fs.writeFileSync(path.join(privateRoot, 'initial.json'), JSON.stringify(initial)); fs.writeFileSync(path.join(privateRoot, 'output.json'), '[]')
    daemon = spawn(binary, ['--socket', path.join(privateRoot, 'runtime/ctxmux.sock'), '--state-dir', path.join(privateRoot, 'runtime/state/ctxmux')], { stdio: ['ignore', 'ignore', 'pipe'] })
    daemon.stderr.on('data', data => { result.daemonDiagnostics = ((result.daemonDiagnostics ?? '') + data).slice(-3000) })
    await wait(() => Promise.resolve(fs.existsSync(path.join(privateRoot, 'runtime/ctxmux.sock'))), Boolean, 'Private native daemon did not create its socket')
    const core = await import(pathToFileURL(coreFile).href)
    let reportWorkspace, report
    if (fileOwner) {
      session.workspacePath = path.join(privateRoot, 'original')
      reportWorkspace = { id: 'registered-report', hostId: 'local', kind: 'folder', name: 'Registered report', path: path.join(privateRoot, 'registered') }
      fs.mkdirSync(session.workspacePath); fs.mkdirSync(reportWorkspace.path)
      report = path.join(reportWorkspace.path, 'result.md')
      fs.writeFileSync(report, '# Result from its registered owner\n')
      const { WorkspaceFiles } = await import(pathToFileURL(fileOwner).href), host = new core.LocalExecutionHost()
      files = new WorkspaceFiles(() => host)
      ipcMain.handle('config:get', () => ({ version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }], executors: {},
        workspaces: [{ id: 'hover-private-workspace', hostId: 'local', path: session.workspacePath, name: 'Original Terminal', kind: 'folder' }, reportWorkspace] }))
      result.fileReads = []
      ipcMain.handle('files:observe', () => undefined)
      ipcMain.handle('files:unobserve', () => undefined)
      ipcMain.handle('files:read', async (_event, workspaceId, requestedPath) => {
        assert.equal(workspaceId, reportWorkspace.id); assert.equal(requestedPath, 'result.md')
        const observed = await files.read(reportWorkspace, requestedPath)
        result.fileReads.push({ workspaceId, path: requestedPath, status: observed.status })
        return observed
      })
    }
    client = new core.AgentMuxClient({ store: new core.AgentMuxMemoryAgentSessionStore(), providers: [] }); await client.connect()
    result.runtime = client.runtimeIdentity()
    run = await client.createTerminal({ workspacePath: session.workspacePath, command: '/usr/bin/python3', args: [path.join(__dirname, 'program.py'), privateRoot], cols: 80, rows: 24 })
    control.runId = run.runId; control.run.runId = run.runId; session.id = run.runId
    await wait(() => client.listRuns(), runs => runs.some(item => item.runId === run.runId && item.latestOutputBytes > 50), 'Private actual PTY did not emit initial bytes')
    result.runBefore = (await client.listRuns()).find(item => item.runId === run.runId)
    ipcMain.on('ui:themeBootstrap', event => { event.returnValue = null })
    ipcMain.handle('clientIncidents:open', () => null)
    ipcMain.handle('sessions:snapshot', () => ({ sessions: [session], timelines: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [] }))
    ipcMain.handle('sessions:setTerminalEventDemand', (_event, hostId, runId, active) => {
      assert.equal(hostId, control.hostId)
      assert.equal(runId, control.runId)
      assert.equal(typeof active, 'boolean')
      counts.demand++
      terminalDemands.push({ hostId, runId, active })
    })
    const attach = async (value, after) => {
      assert.deepEqual(value, control)
      const attached = await client.attachTerminal(run.runId, after, 'terminal')
      return { ok: true, result: { attachmentId: 'hover-private-attachment', session: { ...session, latestOutputBytes: attached.run.latestOutputBytes },
        terminal: attached.terminal, replay: attached.replay, resizeRevision: attached.resizeRevision,
        currentSize: { cols: attached.run.cols, rows: attached.run.rows }, gap: attached.gap } }
    }
    ipcMain.handle('sessions:attach', (_event, value, after) => { counts.attach++; return attach(value, after) })
    ipcMain.handle('sessions:refreshAttachment', (_event, value, id, after) => {
      assert.ok(id === null || id === 'hover-private-attachment'); return attach(value, after)
    })
    ipcMain.handle('sessions:resize', async (_event, id, cols, rows) => { assert.equal(id, 'hover-private-attachment'); counts.resize++; return await client.resizeTerminal(control.run, cols, rows) })
    ipcMain.handle('sessions:detach', async (_event, id) => { assert.equal(id, 'hover-private-attachment'); counts.detach++; await client.releaseRunAttachment(control.run); return true })
    ipcMain.handle('sessions:write', async (_event, value, data) => {
      assert.deepEqual(value, control); counts.write++; writes.push({ control: value, data })
      const current = (await client.listRuns()).find(item => item.runId === run.runId)
      result.inputAck = await client.writeTerminal(control.run, { ownerInstanceId: client.runtimeIdentity().instanceId,
        operationId: require('node:crypto').randomUUID(), expectedByte: current.acceptedInputBytes, data })
      assert.equal(result.inputAck.runId, control.runId)
      assert.equal(result.inputAck.acceptedThroughByte, current.acceptedInputBytes + Buffer.byteLength(data))
      return { ok: true }
    })
    win = new BrowserWindow({ width: 1000, height: 490, show: false, webPreferences: { preload, nodeIntegration: false, contextIsolation: true, sandbox: false, backgroundThrottling: false } })
    result.console = []
    win.webContents.on('console-message', event => { if (event.level === 'error') result.console.push(event.message) })
    unsubscribe = client.onEvent(event => { if (!win.isDestroyed()) win.webContents.send('agentmux:session-event', { type: 'core', hostId: 'local', event }) })
    await win.loadFile(html, fileOwner ? { query: { registeredFiles: 'true' } } : {}); win.showInactive(); win.webContents.debugger.attach('1.3')
    await wait(() => evaluate('window.ready === true'), value => value, 'Native fixture module did not mount')
    const boot = await wait(facts, x => x.terminalCount === 1 && !x.hydrating && x.lines?.[1]?.startsWith('ASCII '), 'Actual production terminal failed to replay')
    await delay(400); result.boot = await facts(); assert.deepEqual(result.boot.errors, [])
    assert.ok(terminalDemands.some(demand => demand.active), 'The visible original Terminal requested live events through preload')
    result.terminalDemands = terminalDemands
    if (fileOwner) {
      output('\r\nReport (' + report + ')')
      const painted = await wait(facts, value => value.lines.join('').includes(report), 'The private PTY did not paint the exact report path')
      const row = painted.lines.findLastIndex(line => line.startsWith('Report ('))
      const point = await evaluate(`cellPoint(${row},'/')`)
      await pointer(point)
      const hovered = await wait(facts, value => value.pathHovers.at(-1)?.text === report, 'Registered report did not become a native xterm link')
      assert.equal(hovered.pathHovers.at(-1).trusted, true)
      assert.deepEqual(result.fileReads, [], 'Hover must not read the file')
      await click(point)
      const opened = await wait(() => evaluate('fileFacts()'), value => value.file?.content && value.opened, 'The real File store did not read and place the registered report')
      assert.equal(opened.file.content, '# Result from its registered owner\n')
      assert.equal(opened.opened.workspaceId, reportWorkspace.id)
      assert.equal(opened.original.sessionId, session.id)
      assert.equal(opened.group[0], 'hover-private-tab'); assert.equal(opened.group.length, 2)
      assert.deepEqual(result.fileReads, [{ workspaceId: reportWorkspace.id, path: 'result.md', status: 'read' }])
      result.runAfter = (await client.listRuns()).find(item => item.runId === run.runId)
      assert.equal(result.runAfter.pid, result.runBefore.pid); assert.equal(result.runAfter.state, 'running'); assert.equal(counts.write, 0)
      result.registeredFile = { shownIn: opened.group, original: opened.original, target: opened.opened, control, point }
      await frame('registered-report'); result.passed = true; return
    }
    for (const [name, row, start] of [['ascii', 1, 7], ['cjk', 2, 6], ['combining', 3, 3], ['emoji', 4, 4]])
      await hoverFile(name, row, 'src/', 'src/example.ts', start, ':3:2'.length)
    // This control proves the existing live OSC 8 owner. Initial checkpoint restoration
    // of hyperlink metadata is a separately recorded follow-up, not this range closure.
    result.osc8ControlBoundary = 'Fresh declared link emitted through the actual live PTY after attach; does not claim OSC 8 checkpoint restoration.'
    const beforeDeclared = (await client.listRuns()).find(item => item.runId === run.runId).latestOutputBytes
    output('\x1b[7;1He\u0301 \x1b]8;;https://example.test/declared\x07declared link\x1b]8;;\x07\x1b[K')
    await wait(() => client.listRuns(), runs => runs.some(item => item.runId === run.runId && item.latestOutputBytes > beforeDeclared), 'Actual live OSC 8 bytes were not observed')
    // Existing native bare-URL and OSC 8 providers must still enter their common destination owner.
    for (const [name, row, text, url] of [['bare-url', 5, 'https://', 'https://example.test/path'], ['osc8', 6, 'declared', 'https://example.test/declared']]) {
      await pointer({ x: 2, y: 2 }); const point = await evaluate(`cellPoint(${row},${JSON.stringify(text)})`), before = { ...counts }
      await pointer(point); await wait(facts, x => x.readout === url, 'Existing native HTTP hover owner was lost')
      const httpHover = await facts(); assert.deepEqual(httpHover.readoutGlyphOverlap, [])
      await frame(name); await click(point)
      if (name === 'bare-url') {
        result.wideDestinations = await destinationFacts(url)
        await frame('wide-destinations')
      }
      await wait(() => evaluate('document.querySelectorAll("[data-destination=tab]").length'), x => x === 1, 'HTTP native click did not show original destination menu')
      const menu = await evaluate('(()=>{const r=document.querySelector("[data-destination=tab]").getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()')
      await click(menu)
      const after = await facts(); assert.deepEqual(after.opens.at(-1), { kind: 'http', args: [{ workspaceId: 'hover-private-workspace', tabGroupId: 'hover-private-group', tabId: 'hover-private-tab', regionId: 'hover-private-region' }, url, 'tab', { active: true, retainedRegionId: null }] })
      assert.deepEqual(counts, before); result.scenes.push({ name, url, commonDestinationOwner: true })
    }
    // Real scrollback, trusted wheel, selection and healthy input through the retained product view.
    output('\r\n' + Array.from({ length: 120 }, (_, i) => `history-${String(i).padStart(3, '0')} 说明 src/example.ts:3:2`).join('\r\n'))
    const bottom = await wait(facts, x => x.buffer.baseY > 80 && x.buffer.viewportY === x.buffer.baseY, 'Synthetic live output did not produce actual retained history')
    await pointer({ x: 2, y: 2 }); const wheelPoint = { x: bottom.screen.x + 15, y: bottom.screen.y + 60 }, beforeWheel = { ...counts }
    result.continuousReading = []
    let scrolled = bottom
    for (let step = 0; step < 3; step++) {
      const previous = scrolled
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheelPoint, deltaX: 0, deltaY: -180 })
      scrolled = await wait(facts, x => x.buffer.viewportY < previous.buffer.viewportY, 'Native continuous wheel did not reveal earlier retained rows')
      assert.deepEqual(scrolled.lines, bottom.lines); assert.deepEqual(counts, beforeWheel); assert.equal(scrolled.sameTerminal, true)
      const observedRun = (await client.listRuns()).find(item => item.runId === run.runId)
      assert.equal(observedRun.pid, result.runBefore.pid); assert.equal(observedRun.state, 'running'); assert.equal(observedRun.acceptedInputBytes, 0)
      result.continuousReading.push({ step, from: previous.buffer.viewportY, to: scrolled.buffer.viewportY,
        firstVisibleLine: scrolled.lines[scrolled.buffer.viewportY], runId: observedRun.runId, pid: observedRun.pid, noReadingIpc: true })
    }
    const row = scrolled.buffer.viewportY + 2
    await hoverFile('scrollback', row, 'src/', 'src/example.ts', undefined, ':3:2'.length)
    await click(wheelPoint); await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'char', text: 'z' })
    await wait(() => Promise.resolve(writes), x => x.length === 1, 'Retained terminal input did not use original control')
    assert.deepEqual(writes, [{ control, data: 'z' }])
    await wait(() => Promise.resolve(JSON.parse(fs.readFileSync(path.join(privateRoot, 'program-state.json')))), state => state.received.length === 1, 'Live PTY did not receive retained view input')
    const preResize = await facts()
    await pointer({ x: 2, y: 2 }); win.setContentSize(430, 420)
    result.viewportTransition = 'Real private BrowserWindow content resize; OS device pixel ratio stays unchanged.'
    const narrow = await wait(facts, x => x.cols < 45 && x.cols !== preResize.cols, 'Actual narrow Region did not settle its real terminal grid')
    let latest = narrow
    for (let step = 0; step < 8 && latest.buffer.viewportY !== latest.buffer.baseY; step++) {
      const previous = latest
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: latest.screen.x + 10, y: latest.screen.y + 50, deltaX: 0, deltaY: 180 })
      latest = await wait(facts, x => x.buffer.viewportY > previous.buffer.viewportY || x.buffer.viewportY === x.buffer.baseY, 'Native downward wheel did not advance retained reading')
    }
    assert.equal(latest.buffer.viewportY, latest.buffer.baseY, 'Bounded ordinary wheel sequence returns to latest retained output')
    // A private synthetic producer writes one long path; all pre-existing retained bytes remain.
    const longPath = 'src/' + 'deep/'.repeat(8) + 'example.ts'
    output('\r\n说明 ' + longPath + ':3:2')
    const wrapped = await wait(facts, x => x.lines.join('').includes(longPath) && x.buffer.viewportY === x.buffer.baseY, 'Actual wide-to-narrow wrapped token not delivered')
    const first = wrapped.lines.findLastIndex(line => line.startsWith('说明 src/'))
    await hoverFile('narrow-wrapped', first, 'src/', longPath, 6, ':3:2'.length)
    // Hovering the continuation is equally connected to the full original target.
    const continuation = await evaluate(`cellPoint(${first + 1},${JSON.stringify(wrapped.lines[first + 1].slice(0, 4))})`)
    const beforeContinuation = await facts()
    await pointer(continuation); await wait(facts, x => x.pathHovers.length > beforeContinuation.pathHovers.length && x.pathHovers.at(-1).text === longPath, 'Wrapped continuation native hover lost full target')
    await delay(420); await paint()
    const continuationHover = await facts(); assert.deepEqual(continuationHover.readoutGlyphOverlap, [])
    assert.equal(continuationHover.pathHovers.at(-1).trusted, true)
    await frame('narrow-wrapped-continuation'); await click(continuation)
    const wrappedClick = await facts()
    assert.deepEqual(wrappedClick.opens.at(-1), { kind: 'file', args: [longPath, 'hover-private-group', { line: 3, column: 2 }, 'hover-private-workspace'] })

    await pointer({ x: 2, y: 2 }); win.setContentSize(430, 290)
    const short = await wait(facts, value => value.screen.height < wrapped.screen.height && value.buffer.viewportY === value.buffer.baseY,
      'Actual short Terminal did not settle')
    const longUrl = 'https://example.test/docs/terminal-routing/keep-the-original-terminal-and-its-retained-output?view=compact#verified-target'
    output('\r\n' + ' '.repeat(short.cols - 4) + '\x1b]8;;' + longUrl + '\x07edge\x1b]8;;\x07')
    const edge = await wait(facts, value => value.lines.at(-1)?.endsWith('edge') && value.buffer.viewportY === value.buffer.baseY,
      'The real PTY did not deliver the bottom-right long OSC 8 target')
    const edgePoint = await evaluate(`cellPoint(${edge.lines.length - 1},'edge')`)
    assert.ok(edgePoint.x > edge.screen.x + edge.screen.width * .8 && edgePoint.y > edge.screen.y + edge.screen.height * .8)
    const beforeDestinations = { ...counts }
    await pointer(edgePoint); await click(edgePoint)
    const panel = await destinationFacts(longUrl)
    await frame('narrow-short-edge-destinations')
    assert.equal(await evaluate("document.activeElement?.getAttribute('role')"), 'toolbar')
    await key('ArrowDown'); await key('ArrowDown'); await key('ArrowRight')
    assert.equal(await evaluate('document.activeElement?.dataset.destination'), 'right')
    await frame('narrow-short-edge-keyboard')
    await key('Escape')
    await wait(() => evaluate("!document.querySelector('.open-destination-bar')"), Boolean, 'Escape did not dismiss the actual destination menu')
    assert.equal((await facts()).opens.length, wrappedClick.opens.length)
    await pointer(edgePoint); await click(edgePoint); await destinationFacts(longUrl)
    const expand = await evaluate(`(() => {const r = document.querySelector('[aria-label="Show full link target"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    await click(expand)
    await wait(() => evaluate("document.querySelector('[aria-label=\"Collapse link target\"]')?.getAttribute('aria-expanded') === 'true'"),
      Boolean, 'The real long target did not expand')
    const expanded = await destinationFacts(longUrl)
    await frame('narrow-short-edge-full-target')
    const direction = await evaluate(`(() => {const r = document.querySelector('[data-destination="right"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    await click(direction)
    const end = await facts()
    assert.equal(end.opens.length, wrappedClick.opens.length + 1)
    assert.deepEqual(end.opens.at(-1), { kind: 'http', args: [{ workspaceId: 'hover-private-workspace', tabGroupId: 'hover-private-group', tabId: 'hover-private-tab', regionId: 'hover-private-region' }, longUrl, 'right', { active: true, retainedRegionId: null }] })
    assert.deepEqual(counts, beforeDestinations)
    result.edgeDestinations = { point: edgePoint, panel, expanded, opened: end.opens.at(-1), escapeOpenedNothing: true }
    assert.equal(end.sameTerminal, true); assert.equal(end.terminalCount, 1); assert.equal(counts.attach, 1); assert.equal(counts.detach, 0)
    assert.deepEqual(end.errors, []); assert.ok(end.lines.some(line => line.includes('history-000')), 'Earlier history retained after genuine reflow')
    result.runAfter = (await client.listRuns()).find(item => item.runId === run.runId)
    assert.equal(result.runAfter.pid, result.runBefore.pid); assert.equal(result.runAfter.runId, result.runBefore.runId); assert.equal(result.runAfter.state, 'running')
    assert.equal(result.runAfter.acceptedInputBytes, result.runBefore.acceptedInputBytes + 1)
    result.program = JSON.parse(fs.readFileSync(path.join(privateRoot, 'program-state.json')))
    assert.deepEqual(result.program.received, [122]); assert.equal(result.program.pid, result.runAfter.pid)
    result.end = end; result.counts = counts; result.writes = writes; result.passed = true
  } catch (error) { result.failure = error.stack; try { result.last = await facts(); await frame('failure') } catch {} }
  finally {
    result.cleanup = { errors: [] }; unsubscribe?.()
    if (client && run) try { await client.stopTerminal({ runId: run.runId }) } catch (error) { result.cleanup.errors.push(String(error)) }
    if (client) try { await client.dispose() } catch (error) { result.cleanup.errors.push(String(error)) }
    if (files) try { await files.dispose() } catch (error) { result.cleanup.errors.push(String(error)) }
    if (daemon && daemon.exitCode === null && daemon.signalCode === null) { daemon.kill('SIGTERM'); await Promise.race([new Promise(resolve => daemon.once('exit', resolve)), delay(1500)]); if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill('SIGKILL') }
    fs.writeFileSync(path.join(evidence, 'native.json'), JSON.stringify(result, null, 2)); app.exit(result.passed && result.cleanup.errors.length === 0 ? 0 : 1)
  }
})
