import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { listProbeProcesses, stopProbeProcesses } from './probe-process.mjs'
import { preparePrivateNotesIsolation } from './fixtures/settings-cli/desktop.mjs'

const buildPath = process.env.AGENTMUX_PREPARED_RESUME_BUILD_RECEIPT
assert.ok(buildPath, 'Use verify-workbench-persistence-restart --prepared-resume')
const build = JSON.parse(await readFile(buildPath, 'utf8')), repository = resolve(import.meta.dirname, '../../..'), desktop = join(repository, 'apps/desktop')
const receiptPath = process.argv.find(value => value.startsWith('--receipt-path='))?.slice('--receipt-path='.length)
assert.ok(receiptPath && !receiptPath.startsWith(repository + '/'))
assert.equal(build.privateRoot, repository); assert.equal(process.env.HOME, build.privateHome.path); assert.equal(homedir(), build.privateHome.path)
const sha = bytes => createHash('sha256').update(bytes).digest('hex'), exec = promisify(execFile), require = createRequire(import.meta.url)
await writeFile(join(dirname(buildPath), 'worker-home.json'), JSON.stringify({ pid: process.pid, privateRoot: repository,
  sourceCommit: build.sourceCommit, home: process.env.HOME, nodeHome: homedir(), beforeCoreImports: true,
  workerSHA256: sha(await readFile(import.meta.filename)) }, null, 2))
const nativeExecutable = process.env.AGENTMUX_REAL_CODEX_COMMAND ?? 'codex'
const root = join(repository, 'scene'), userData = join(root, 'ui'), runtime = join(root, 'rt'), workspace = join(root, 'ws')
const paths = { home: join(userData, 'home'), appData: join(userData, 'appData'), userData, sessionData: join(userData, 'sessionData') }
const codexHome = join(paths.home, '.codex'), windowDirectory = process.env.AGENTMUX_PRIVATE_WINDOW_DIRECTORY
for (const [name, path] of Object.entries({ HOME: paths.home, CODEX_HOME: codexHome, AGENTMUX_DESKTOP_USER_DATA: userData,
  AGENTMUX_AGENT_SESSION_STORE: join(userData, 'agent-sessions.json'), AGENTMUX_RUNTIME_DIRECTORY: runtime, AGENTMUX_STATE_DIRECTORY: join(runtime, 'state') })) {
  assert.equal(process.env[name], path)
}
delete process.env.AGENTMUX_PREPARED_RESUME_BUILD_RECEIPT
delete process.env.AGENTMUX_REAL_CODEX_COMMAND
delete process.env.AGENTMUX_PRIVATE_WINDOW_DIRECTORY
process.env.AGENTMUX_CONNECTOR_DIRECTORY = join(userData, 'connectors')
for (const path of [...Object.values(paths), process.env.TMPDIR, join(runtime, 'state/ctxmux'), workspace, codexHome]) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  assert.equal(await realpath(path), path)
}
const notes = await preparePrivateNotesIsolation({ root, privateHome: paths.home, environment: process.env })
const { connectLocalAgentMux, AgentMuxFileAgentSessionStore, AgentMuxSpatialStateStore, agentLifecycleOperationIdentity,
  connectAgentMuxRpc, connectHostedAgentMux, mintObjectId } = await import('@agentmux/core')
const { parseAgentMuxMessagePrefix } = await import('@agentmux/core/agent-message-render')
const { macosHostServiceAddress, macosHostServiceRegistration } = await import('@agentmux/host/macos-service')
const privateService = macosHostServiceAddress(join(runtime, 'control.sock'))
const id = mintObjectId(), tabId = 'resume-tab', regionId = 'resume-agent', fileId = 'resume-neighbor', workspaceId = 'resume-workspace'
const originalPrompt = 'PRIVATE_ORIGINAL_CONTEXT ' + randomUUID(), unknownPrompt = 'PRIVATE_UNKNOWN_INPUT_MUST_NOT_REPLAY', draft = 'Unsent original draft survives resume and Desktop restart'
const neighborText = 'Original neighboring file remains visible'
const neighborView = `(() => {
  const pane = document.querySelector('[data-workbench-region-id="${fileId}"] .editor-pane[data-file-state="clean"]')
  const editor = pane?.querySelector('.monaco-editor')
  if (!editor?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null
  const lines = [...editor.querySelectorAll('.view-lines .view-line')]
  const box = lines[0]?.getBoundingClientRect()
  if (!box?.width || !box.height || document.elementFromPoint(box.left + 2, box.top + box.height / 2)?.closest('.monaco-editor') !== editor) return null
  return { path: pane.querySelector('.editor-header__path')?.title, text: lines.map(line => line.textContent).join('').replaceAll('\\u00a0', ' ').trim() }
})()`
const originalReply = 'PRIVATE_NATIVE_CONTEXT_ACK ' + randomUUID()
const store = new AgentMuxFileAgentSessionStore(join(userData, 'agent-sessions.json'))
const canonical = () => store.readMetadata(id)
const progress = async stage => { report.phases.push(stage); (report.phaseRequests ??= []).push({ stage, count: requests.length }); await writeFile(receiptPath, JSON.stringify(report, null, 2)); console.log('private_resume_stage=' + stage) }
const requests = [], children = new Set(), cleanup = {}, report = { schema: 'agentmux.prepared-resume-restart.v1', passed: false, userRunTouched: false, buildReceipt: buildPath, phases: [] }
let failure, backendFailure, daemon, client, rpc, hosted, host, hostClosed, first, second, nativeRun, originalNative, daemonClosed
const delay = ms => new Promise(done => setTimeout(done, ms))
async function observeSystem(label, read) {
  try { return await read() }
  catch (error) {
    if (!error.killed || error.signal !== 'SIGTERM') throw error
    report.observationRetries ??= []
    report.observationRetries.push({ label, command: error.cmd, signal: error.signal })
    return await read()
  }
}
const registration = () => observeSystem('private service registration', () => macosHostServiceRegistration(privateService))
async function until(label, read, budget = 35_000) {
  const end = Date.now() + budget
  do {
    if (backendFailure) throw backendFailure
    try { const value = await read(); if (value) return value }
    catch (error) {
      // This external polling reader can overlap the real Host writer. A failed read
      // is unknown, never an absent Session or successful transition; retain its cause.
      if (error.code !== 'AGENT_SESSION_STORE_UNAVAILABLE') throw error
      report.storeObservation ??= { failures: 0 }; report.storeObservation.failures++
      report.storeObservation.last = { label, code: error.code, detail: error.detail, observedAt: Date.now() }
    }
    await delay(40)
  } while (Date.now() < end)
  throw new Error('Private resume scene timeout: ' + label)
}
const originalRequests = () => requests.filter((request, index) => report.protocolRequests[index].metadata.session_id === originalNative.sessionId)
const userInputs = request => request.input?.filter(item => item.role === 'user').map(item => item.content.map(part => part.text ?? '').join('')) ?? []
const textOf = request => userInputs(request).at(-1) ?? ''
function assertPrompt(request, admission, expected, run) {
  const text = textOf(request), message = parseAgentMuxMessagePrefix(text)
  const { metadata, method, path } = report.protocolRequests[requests.indexOf(request)]
  assert.equal(method, 'POST')
  assert.equal(path, '/v1/responses')
  assert.equal(metadata.session_id, originalNative.sessionId)
  assert.equal(metadata.thread_id, originalNative.sessionId)
  assert.equal(metadata.thread_source, 'user')
  assert.equal(admission.acknowledged, true)
  assert.equal(admission.inputKey.agentSessionId, id)
  assert.deepEqual(admission.inputKey.expectedRun, run)
  assert.deepEqual(admission.intent.run, run)
  assert.equal(admission.intent.textInputSource.nativeSessionId, originalNative.sessionId)
  if (admission.transport === 'native') {
    assert.equal(admission.native.outcome, 'admitted')
    assert.equal(admission.native.plan.threadId, originalNative.sessionId)
    assert.equal(admission.native.turnId, metadata.turn_id)
  } else {
    assert.equal(admission.transport ?? 'pty', 'pty')
    assert.ok(admission.endByte > admission.startByte)
  }
  assert.equal(text, admission.intent.prompt)
  assert.ok(message?.declaredHumanMessageId)
  assert.equal(message.declaredHumanMessageId, admission.intent.messageId)
  assert.equal(message.body, expected)
}
const backend = createServer(async (request, response) => {
  try {
    let body = ''; for await (const chunk of request) body += chunk
    report.httpRequests ??= []
    report.httpRequests.push({ phase: report.phases.at(-1), method: request.method, path: request.url,
      bodySHA256: sha(body), unknownInputPresent: body.includes(unknownPrompt) })
    assert.ok(!body.includes(unknownPrompt), 'The old unknown input must not occur anywhere in any HTTP request body')
    if (request.method === 'GET') { response.end('{"data":[]}'); return }
    const value = JSON.parse(body), user = textOf(value)
    if (!user) { response.end('{}'); return }
    const metadata = JSON.parse(request.headers['x-codex-turn-metadata'] ?? 'null')
    assert.ok(metadata && typeof metadata.session_id === 'string' && typeof metadata.turn_id === 'string' && typeof metadata.thread_source === 'string')
    report.protocolRequests ??= []
    report.protocolRequests.push({ metadata, phase: report.phases.at(-1), method: request.method, path: request.url, model: value.model,
      headers: Object.fromEntries(Object.entries(request.headers).filter(([key]) => /session|turn|request-id/u.test(key))),
      user, userInputSHA256: userInputs(value).map(sha), requestSHA256: sha(body) })
    requests.push(value); response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = item => response.write('event: ' + item.type + '\ndata: ' + JSON.stringify(item) + '\n\n')
    const responseId = 'private_response_' + requests.length
    const text = metadata.thread_source === 'user' && user.includes(originalPrompt) ? originalReply : 'PRIVATE_ACK'
    const item = { type: 'message', id: 'private_assistant_' + requests.length, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
    event({ type: 'response.created', response: { id: responseId, status: 'in_progress', output: [] } })
    event({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
    event({ type: 'response.content_part.added', output_index: 0, item_id: item.id, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })
    event({ type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: text })
    event({ type: 'response.output_text.done', output_index: 0, item_id: item.id, content_index: 0, text })
    event({ type: 'response.output_item.done', output_index: 0, item })
    event({ type: 'response.completed', response: { id: responseId, status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 2, total_tokens: 22 } } }); response.end()
  } catch (error) { backendFailure = error; response.end() }
})
await new Promise(done => backend.listen(0, '127.0.0.1', done))
async function birth(pid) {
  try { const { stdout } = await exec('/bin/ps', ['-p', String(pid), '-o', 'pid=,pgid=,lstart=']); const fields = stdout.trim().split(/\s+/); return fields.length >= 7 ? { pid: Number(fields[0]), group: Number(fields[1]), born: fields.slice(2).join(' ') } : null }
  catch (error) { if (error.code === 1 && !error.stdout?.trim()) return null; throw error }
}
function windowDriver(child, rendererPid) {
  async function call(method, params) {
    const id = randomUUID()
    const response = once(child, 'message', { signal: AbortSignal.timeout(12_000) })
    child.send({ id, rendererPid, method, params })
    const [reply] = await response
    assert.equal(reply.id, id)
    if (reply.error) throw new Error(reply.error)
    return reply.result
  }
  return { call, async evaluate(expression) {
    const reply = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
    return reply.result.value
  } }
}
async function launch(label) {
  const ready = join(root, label + '-ready.json'), windowFile = join(windowDirectory, 'window-' + label + '.json')
  const env = { ...process.env, AGENTMUX_DESKTOP_READY_FILE: ready, AGENTMUX_PRIVATE_WINDOW: windowFile, AGENTMUX_DESKTOP_RECOVERY_REPORT: join(root, label + '-recovery.json') }
  assert.equal(env.AGENTMUX_DESKTOP_RECOVERY_SEED, undefined)
  assert.equal(JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8')).main, './out/main/index.js')
  for (const entry of ['main/private-launch.mjs', 'main/index.js', 'preload/index.cjs', 'renderer/index.html']) {
    assert.equal(sha(await readFile(join(desktop, 'out', entry))), build.compiled['apps/desktop/out/' + entry])
  }
  assert.deepEqual(await birth(host.pid), host.probeBirth)
  const child = spawn(require('electron'), [join(desktop, 'out/main/private-launch.mjs'), '--user-data-dir=' + userData],
    { cwd: desktop, detached: true, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  children.add(child)
  child.probeClosed = new Promise(done => child.once('close', done)); child.once('exit', () => { child.stdout.destroy(); child.stderr.destroy() })
  child.probeBirth = await birth(child.pid)
  const startedAt = Date.now(), observation = { label, pid: child.pid, birth: child.probeBirth, startedAt, stdout: '', stderr: '' }
  report.appStarts ??= []; report.appStarts.push(observation)
  child.stdout.on('data', bytes => { observation.stdout = (observation.stdout + bytes).slice(-32768) })
  child.stderr.on('data', bytes => { observation.stderr = (observation.stderr + bytes).slice(-32768) })
  const alive = () => { if (child.exitCode !== null || child.signalCode !== null) throw new Error('Private Desktop exited: ' + observation.stderr) }
  const renderer = pathToFileURL(join(desktop, 'out/renderer/index.html')).href
  const window = await until(label + ' original workbench window', async () => {
    alive()
    try { return JSON.parse(await readFile(windowFile, 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return false; throw error }
  })
  assert.equal(window.pid, child.pid); assert.deepEqual(window.paths, paths)
  assert.equal(window.url.split('?')[0], renderer)
  observation.renderer = await birth(window.rendererPid)
  assert.ok(observation.renderer && observation.renderer.pid !== child.pid)
  const cdp = windowDriver(child, window.rendererPid)
  observation.beforeVirtualFocus = await cdp.evaluate('({ready:document.readyState,visibility:document.visibilityState,focused:document.hasFocus()})')
  await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: true })
  observation.afterVirtualFocus = await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => resolve({ready:document.readyState,visibility:document.visibilityState,focused:document.hasFocus(),frameObserved:true})))')
  try {
    await until(label + ' Main readiness', async () => { alive(); try { return JSON.parse(await readFile(ready, 'utf8')) } catch { return false } }, Math.max(1, 35_000 - (Date.now() - startedAt)))
    observation.readyAfterMs = Date.now() - startedAt
  } catch (error) {
    observation.failedAfterMs = Date.now() - startedAt; observation.exitCode = child.exitCode; observation.signalCode = child.signalCode
    observation.readyFile = await readFile(ready, 'utf8').catch(readError => ({ code: readError.code }))
    observation.crashLog = await readFile(join(userData, 'crash-log.ndjson'), 'utf8').catch(readError => ({ code: readError.code }))
    observation.neighbor = await cdp.evaluate(`document.querySelector('[data-workbench-region-id="${fileId}"]')?.outerHTML.slice(0,6000)`).catch(() => null)
    observation.page = await cdp.evaluate('document.body.innerText.slice(0,12000)').catch(() => null)
    throw error
  }
  observation.recovery = JSON.parse(await readFile(env.AGENTMUX_DESKTOP_RECOVERY_REPORT, 'utf8'))
  assert.equal(observation.recovery.pid, child.pid)
  assert.equal(observation.recovery.userData, userData)
  assert.equal(observation.recovery.runtimeDirectory, runtime)
  const config = await cdp.evaluate('window.agentmux.config.get()')
  const mounted = config.workspaces.filter(item => item.hostId === 'local').map(item => item.path)
  assert.ok(mounted.includes(workspace) && mounted.includes(notes.directory) && mounted.includes(join(paths.home, '.agentmux/scratch')))
  observation.mounted = mounted
  assert.ok(mounted.every(path => path.startsWith(root + '/')))
  try {
    await until(label + ' original workface', () => cdp.evaluate(`Boolean(document.querySelector('[data-workbench-region-id="${regionId}"] .composer [role="textbox"]') && document.querySelector('[data-workbench-region-id="${fileId}"]'))`))
    // The split shell can be visible before the restored document and Monaco have mounted.
    await until(label + ' original neighboring editor', async () => {
      const neighbor = await cdp.evaluate(neighborView)
      return neighbor?.path === 'neighbor.txt' && neighbor.text === neighborText
    })
  } catch (error) {
    observation.page = await cdp.evaluate('document.body.innerText.slice(0,12000)').catch(() => null)
    throw error
  }
  return { child, cdp, observation }
}
async function stopApp(app) {
  if (!app) return
  const child = app.child ?? app
  if (app.observation) {
    assert.deepEqual(await birth(child.pid), child.probeBirth)
    child.send('quit')
    await until('ordinary Desktop exit', () => child.exitCode !== null || child.signalCode !== null)
    app.observation.exitCode = child.exitCode
    assert.equal(child.exitCode, 0)
    await until('original Renderer exit', async () => !await birth(app.observation.renderer.pid))
    app.observation.rendererExited = true
  }
  if (child.exitCode === null && child.signalCode === null) { assert.deepEqual(await birth(child.pid), child.probeBirth); assert.equal(child.probeBirth.group, child.pid); process.kill(-child.pid, 'SIGKILL') }
  await child.probeClosed; children.delete(child)
}
async function surface(cdp) { return cdp.evaluate(`(async () => {
  const state = JSON.parse(await window.agentmux.ui.readWorkbenchState()).state
  const visible = selector => [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
  const panel = document.querySelector('[data-workbench-tab-id="${tabId}"] .workbench-region-split > [data-panel]')
  return { draft: state.agentComposerDrafts[${JSON.stringify(id)}], focus: state.agentFocus,
    neighbor: ${neighborView},
    editor: document.querySelector('[data-workbench-region-id="${regionId}"] .composer [role="textbox"]')?.innerText,
    tabs: visible('button.workbench-tab[data-workbench-tab-id]').map(el => el.dataset.workbenchTabId).sort(),
    regions: visible('[data-workbench-region-id]').map(el => el.dataset.workbenchRegionId).sort(),
    activeRegions: visible('.workbench-region--active[data-workbench-region-id]').map(el => el.dataset.workbenchRegionId).sort(),
    split: panel ? Number(panel.getAttribute('data-panel-size')) : null }
})()`) }
try {
  assert.equal(await registration(), null, 'This fresh private namespace must have no existing platform owner')
  report.privateService = { label: privateService.label, initiallyAbsent: true }
  const executable = (await exec('which', [nativeExecutable])).stdout.trim()
  const version = await exec(executable, ['--version'], { timeout: 5000 }).then(result => result.stdout.trim(), () => null)
  report.provider = { version, launcherSHA256: sha(await readFile(executable)) }
  await progress('private-native-start')
  daemon = spawn(join(repository, 'packages/core/vendor/ctxmux', process.platform + '-' + process.arch, 'bin/ctxmuxd'),
    ['--socket', join(runtime, 'ctxmux.sock'), '--state-dir', join(runtime, 'state/ctxmux'), '--readiness-fd', '3'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
  let daemonError = ''; daemon.stderr.on('data', bytes => { daemonError += bytes }); daemonClosed = once(daemon, 'close')
  await Promise.race([once(daemon.stdio[3], 'data'), daemonClosed.then(() => { throw new Error(daemonError) })])
  const args = ['--no-alt-screen', '-s', 'read-only', '-a', 'on-request', '-c', 'cli_auth_credentials_store="file"', '-c', 'notify=[]',
    '-c', 'check_for_update_on_startup=false', '-c', 'model_provider="private_resume"', '-c', 'model="private-resume"',
    '-c', 'model_providers.private_resume.name="Private resume"', '-c', `model_providers.private_resume.base_url="http://127.0.0.1:${backend.address().port}/v1"`,
    '-c', 'model_providers.private_resume.wire_api="responses"', '-c', 'model_providers.private_resume.requires_openai_auth=false', '-c', 'model_providers.private_resume.supports_websockets=false',
    '-c', 'features.plugins=false', '-c', 'features.plugin_hooks=false', '-c', 'features.memories=false', '-c', 'features.chronicle=false', '-c', 'features.hooks=true', '-c', `projects={"${workspace}"={trust_level="trusted"}}`]
  client = await connectLocalAgentMux({ store })
  await progress('initial-original-context')
  const initial = await client.createAgent({ agentSessionId: id, createOperationId: randomUUID(), providerId: 'codex', executorId: 'private-resume', commandOverride: executable, args,
    workspacePath: workspace, env: { CODEX_HOME: codexHome }, injectAgentMuxGuide: false, prompt: originalPrompt, cols: 120, rows: 40 })
  const identified = await until('real original native context', async () => { const value = await canonical(); return value?.nativeHandle?.transcriptPath && value.semanticStatus?.state === 'done' && value })
  originalNative = identified.nativeHandle
  assert.ok((await realpath(originalNative.transcriptPath)).startsWith(codexHome + '/'))
  report.originalPromptReceipt = identified.promptCompletionAdmission
  assert.equal(originalRequests().length, 1)
  assertPrompt(originalRequests()[0], identified.promptCompletionAdmission, originalPrompt, initial.run)
  assert.ok((await readFile(originalNative.transcriptPath, 'utf8')).includes(originalPrompt))
  report.originalNativeRun = await client.kernel.status(initial.run.runId)
  await client.kernel.stop(await client.kernel.prepareStop(initial.run.runId))
  await until('exact original Run ended', async () => (await client.kernel.status(initial.run.runId)).state.type !== 'running')
  const oldKey = agentLifecycleOperationIdentity('resume', id, 'private-unknown-start')
  const originalStart = client.kernel.startPrepared
  client.kernel.startPrepared = async (request, key) => {
    report.interruptedStart = key
    throw new Error('Private controlled Start outcome unknown before Native')
  }
  try { await assert.rejects(client.resumeAgent({ agentSessionId: id, operationId: 'private-unknown-start', prompt: unknownPrompt, commandOverride: executable, args, env: { CODEX_HOME: codexHome } }), { code: 'AGENT_RESUME_UNCONFIRMED' }) }
  finally { client.kernel.startPrepared = originalStart }
  assert.equal(report.interruptedStart, oldKey)
  await progress('unknown-original-prepared')
  const observe = client.kernel.observePreparedStartRetirement
  client.kernel.observePreparedStartRetirement = async key => {
    report.interruptedObservation = key
    throw new Error('Private controlled pre-send resolution boundary')
  }
  const manualId = 'private-desktop-resolution'
  const admitted = await client.ensureAgentContinuity({ agentSessionId: id, expectedRun: initial.run, operationId: manualId, trigger: 'manual', commandOverride: executable, args, env: { CODEX_HOME: codexHome } })
    .finally(() => { client.kernel.observePreparedStartRetirement = observe })
  assert.equal(admitted.kind, 'pending'); assert.equal(admitted.continuity.resolution.outcome, 'pending')
  assert.equal(report.interruptedObservation, oldKey)
  assert.equal((await client.kernel.observePreparedStartRetirement(oldKey, (await store.readLifecycleReservation(id)).preparedDispatch.runtime)).outcome, 'not_retired')
  await client.dispose(); client = null
  await progress('same-manual-durable-admission')
  await writeFile(join(workspace, 'neighbor.txt'), neighborText + '\n')
  const config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private resume' }], executors: { 'private-resume': { label: 'Private native', providerId: 'codex', command: executable, args, env: { CODEX_HOME: codexHome }, injectAgentMuxGuide: false } },
    workspaces: [{ id: workspaceId, name: 'Private resume', hostId: 'local', path: workspace, kind: 'folder' }], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  await writeFile(join(userData, 'agentmux.config.json'), JSON.stringify(config))
  const tab = { id: tabId, workspaceId, titleRegionId: regionId, layout: { root: { type: 'split', direction: 'horizontal', ratio: 0.7, first: { type: 'leaf', regionId }, second: { type: 'leaf', regionId: fileId } }, activeRegionId: regionId },
    regions: { [regionId]: { regionId, kind: 'agent', phase: 'attached', workspaceId, sessionId: id }, [fileId]: { regionId: fileId, kind: 'file', workspaceId, path: 'neighbor.txt' } } }
  const workbench = { tabs: { [tabId]: tab }, layouts: { [workspaceId]: { root: { type: 'leaf', groupId: 'resume-group' }, groups: [{ id: 'resume-group', tabOrder: [tabId], activeTabId: tabId, recentTabIds: [tabId] }], activeGroupId: 'resume-group' } } }
  const adapterPath = join(desktop, 'workbench-fixture.mjs')
  await createRequire(require.resolve('vite/package.json'))('esbuild').build({
    stdin: { resolveDir: desktop, contents: `
      export { desktopSpatialGraph } from './src/renderer/src/lib/desktop-spatial-state.ts'
      export { WorkbenchUserStateStore } from './src/main/workbench-user-state.ts'
      export { WorkbenchWindowStore } from './src/main/workbench-window-store.ts'` },
    outfile: adapterPath, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent' })
  const { desktopSpatialGraph, WorkbenchUserStateStore, WorkbenchWindowStore } = await import(pathToFileURL(adapterPath))
  const baseline = { id, kind: 'agent', hostId: 'local', workspacePath: workspace, providerId: 'codex', executorId: 'private-resume', control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: initial.run } }
  const spatial = new AgentMuxSpatialStateStore()
  await spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph({ config, sessions: [baseline], ...workbench, spaceZoneBindings: {}, spatialRequests: {} }, []) })
  const seed = { version: 1, state: { activeWorkspaceId: workspaceId, mainSurface: 'workbench', viewModes: { [id]: 'conversation' }, agentComposerDrafts: { [id]: draft }, agentSteerQueues: {},
    agentFocus: { execution: { sessionId: id, reference: { displayWorkspaceId: workspaceId, groupId: 'resume-group', tabId, regionId }, history: [{ sessionId: id, focusedAt: 1 }] }, pmo: { sessionId: null } } } }
  const userState = new WorkbenchUserStateStore(join(userData, 'workbench-user-state.json'))
  const windows = new WorkbenchWindowStore(join(userData, 'workbench-windows.json'))
  report.seedReceipt = await userState.write(JSON.stringify(seed))
  await windows.save((await windows.load()).state)
  assert.equal(JSON.parse(await userState.read()).state.agentComposerDrafts[id], draft)
  // Start the real current-source Node Host in this private namespace. Desktop uses
  // its original alive-endpoint route; platform service installation is not this task.
  await progress('private-real-node-host')
  const hostEntry = join(repository, 'apps/host/dist/index.js'), hostObservation = receiptPath + '.host-home.json'
  assert.equal(sha(await readFile(hostEntry)), build.compiled['apps/host/dist/index.js'])
  const observeHome = `import{homedir}from'node:os';import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(hostObservation)},JSON.stringify({pid:process.pid,home:process.env.HOME,nodeHome:homedir(),beforeHostImports:true}));`
  host = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(observeHome), hostEntry, '--local-store', store.path], { cwd: repository, detached: true,
    env: { ...process.env, AGENTMUX_AGENT_SESSION_STORE: store.path, AGENTMUX_HOST_CONFIGURATION_PATH: join(userData, 'agentmux.config.json'), AGENTMUX_MOTE_CONFIGURATION_PATH: join(userData, 'agentmux.config.json'), AGENTMUX_MOBILE_BUILD_DIRECTORY: join(root, 'mobile') },
    stdio: ['ignore', 'pipe', 'pipe'] })
  hostClosed = once(host, 'close'); host.probeBirth = await birth(host.pid); assert.ok(host.probeBirth)
  let hostOutput = ''
  host.stdout.on('data', bytes => { hostOutput += bytes }); host.stderr.on('data', bytes => { report.hostError = ((report.hostError ?? '') + bytes).slice(-32768) })
  await until('actual private Host public endpoint', () => { if (host.exitCode !== null || host.signalCode !== null) throw new Error(report.hostError); return hostOutput.split('\n').slice(0, -1).find(line => line.startsWith('{') && JSON.parse(line).protocol === 'jsonrpc-2.0') })
  const home = JSON.parse(await readFile(hostObservation, 'utf8'))
  assert.deepEqual(home, { pid: host.pid, home: build.privateHome.path, nodeHome: build.privateHome.path, beforeHostImports: true })
  rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtime, 'control.sock') } })
  const hostIdentity = await rpc.call('runtime.owner.identity', {})
  assert.equal(hostIdentity.owner.processId, host.pid)
  await rpc.dispose(); rpc = null
  report.host = { pid: host.pid, birth: host.probeBirth, home, compiledSHA256: build.compiled['apps/host/dist/index.js'] }
  await progress('first-real-desktop')
  first = await launch('first')
  const before = await surface(first.cdp)
  report.before = before
  assert.equal(before.split, 70)
  assert.equal(before.draft, draft)
  assert.equal(before.editor, draft)
  assert.deepEqual(before.neighbor, { path: 'neighbor.txt', text: neighborText })
  assert.deepEqual(before.tabs, [tabId])
  assert.deepEqual(before.regions, [regionId, fileId])
  assert.deepEqual(before.activeRegions, [regionId])
  assert.equal(before.focus.execution.sessionId, id)
  assert.deepEqual(before.focus.execution.reference, seed.state.agentFocus.execution.reference)
  const action = `[data-workbench-region-id="${regionId}"] .session-recovery-actions > button:first-child`
  await until('actual enabled original recovery action', () => first.cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(action)}) && !document.querySelector(${JSON.stringify(action)}).disabled)`))
  const pendingFrame = await first.cdp.call('Page.captureScreenshot', { format: 'png' }); await writeFile(receiptPath + '.pending.png', Buffer.from(pendingFrame.data, 'base64'))
  assert.equal(await first.cdp.evaluate(`(() => { const button=document.querySelector(${JSON.stringify(action)});button.click();return true })()`), true)
  await progress('actual-gui-retry')
  const restored = await until('same manual GUI intent completes actual Native handoff', async () => { const value = await canonical(); return value?.continuity?.operationId === manualId && value.continuity.kind === 'resumed' && value.run.runId !== initial.run.runId && value })
  assert.equal(restored.nativeHandle.sessionId, originalNative.sessionId); assert.equal(restored.continuity.resolution.outcome, 'retired')
  assert.equal(restored.continuity.resolution.originalCreationKey, oldKey); assert.equal(restored.continuity.resolution.continuedBy.operationId, manualId)
  rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtime, 'control.sock') } })
  hosted = await connectHostedAgentMux({ rpc })
  const inspected = await rpc.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: id } }); assert.equal(inspected.session.run.runId, restored.run.runId)
  await until('actual Native context remains readable in original Region', () => first.cdp.evaluate(`document.querySelector('[data-workbench-region-id="${regionId}"]')?.innerText.includes('PRIVATE_ORIGINAL_CONTEXT')`))
  const current = await surface(first.cdp)
  assert.deepEqual(current, before)
  const readyNative = await until('original Run terminal handshake acknowledged', async () => {
    const value = await hosted.statusAgent(id), handshake = value.session.terminalHandshake
    return handshake?.acknowledged && handshake.run.runId === restored.run.runId &&
      value.run.acceptedInputBytes >= handshake.inputByteRange.endByte && value
  })
  report.originalHandshake = readyNative.session.terminalHandshake
  nativeRun = readyNative.run; report.nativeAfterResume = nativeRun
  assert.ok(Number.isSafeInteger(nativeRun.acceptedInputBytes) && nativeRun.acceptedInputBytes >= 0)
  const nativeBirth = await birth(nativeRun.pid); assert.ok(nativeBirth)
  const transcript = await readFile(originalNative.transcriptPath, 'utf8'); assert.ok(!transcript.includes(unknownPrompt)); assert.equal(requests.filter(request => textOf(request).includes(unknownPrompt)).length, 0)
  await hosted.dispose(); hosted = null; await rpc.dispose(); rpc = null; await stopApp(first)
  const graphBefore = (await spatial.read()).graph
  report.graph = graphBefore
  const savedRegion = graphBefore.regions.find(region => region.tabId === tabId && region.regionId === regionId)
  assert.equal(savedRegion.agentSessionId, id)
  assert.equal(savedRegion.runId, restored.run.runId)
  assert.equal(savedRegion.execution.cwd, workspace)
  assert.deepEqual(graphBefore.tabLayouts[tabId], tab.layout)
  assert.deepEqual(graphBefore.layouts[workspaceId], workbench.layouts[workspaceId])
  await progress('second-real-desktop-no-seed')
  second = await launch('second')
  assert.notEqual(first.child.pid, second.child.pid)
  assert.notEqual(first.observation.renderer.pid, second.observation.renderer.pid)
  const after = await surface(second.cdp)
  report.after = after
  assert.deepEqual(after, current); assert.deepEqual((await spatial.read()).graph, graphBefore)
  await until('restored original Native conversation visible', () => second.cdp.evaluate(`document.querySelector('[data-workbench-region-id="${regionId}"]')?.innerText.includes('PRIVATE_ORIGINAL_CONTEXT')`))
  const final = await canonical(); assert.equal(final.run.runId, restored.run.runId); assert.equal(final.nativeHandle.sessionId, originalNative.sessionId)
  assert.deepEqual(await birth(nativeRun.pid), nativeBirth)
  rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtime, 'control.sock') } })
  hosted = await connectHostedAgentMux({ rpc }); const afterRun = (await hosted.statusAgent(id)).run; report.nativeAfterRestart = afterRun
  assert.equal(afterRun.acceptedInputBytes, nativeRun.acceptedInputBytes); assert.equal(afterRun.pid, nativeRun.pid)
  assert.equal(originalRequests().length, 1, 'No automatic input/default reminder was sent to the original native Session on resolution or restart')
  for (const [label, app] of [['restored', second]]) { const frame = await app.cdp.call('Page.captureScreenshot', { format: 'png' }); await writeFile(receiptPath + '.' + label + '.png', Buffer.from(frame.data, 'base64')) }
  await progress('explicit-new-input-proves-original-native-context')
  const probe = 'PRIVATE_NEW_EXPLICIT_CONTEXT_PROBE'
  const composer = `[data-workbench-region-id="${regionId}"] .composer [contenteditable="true"]`
  assert.equal(await second.cdp.evaluate(`(() => { const input=document.querySelector(${JSON.stringify(composer)});input.focus();return document.activeElement===input })()`), true)
  await second.cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4 })
  await second.cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4 })
  await second.cdp.call('Input.insertText', { text: probe })
  await until('new explicit Composer body', () => second.cdp.evaluate(`document.querySelector(${JSON.stringify(composer)})?.textContent===${JSON.stringify(probe)}`))
  const send = `[data-workbench-region-id="${regionId}"] .composer button.composer-send:not(.composer-send--options):not(.composer-send--working)`
  await until('new explicit Composer Send enabled', () => second.cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(send)}) && !document.querySelector(${JSON.stringify(send)}).disabled)`))
  assert.equal(await second.cdp.evaluate(`(() => { document.querySelector(${JSON.stringify(send)}).click();return true })()`), true)
  const admission = await until('original Composer prompt receipt', async () => {
    const value = await canonical(), input = value?.promptCompletionAdmission
    return input?.acknowledged && parseAgentMuxMessagePrefix(input.intent.prompt)?.body === probe && input.intent.admissionIntent?.kind === 'manual-actor' && value
  })
  assert.deepEqual(admission.run, final.run)
  report.explicitPromptReceipt = admission.promptCompletionAdmission
  const contextRequest = await until('new actual Native request contains both original context and new explicit input', () => {
    const found = requests.filter((request, index) => report.protocolRequests[index].metadata.thread_source === 'user' && textOf(request).includes(probe))
    assert.ok(found.length <= 1, 'The explicit new probe is submitted only once')
    if (!found.length) return false
    assertPrompt(found[0], admission.promptCompletionAdmission, probe, final.run)
    const history = userInputs(found[0]).slice(0, -1)
    assert.equal(history.filter(text => text === report.originalPromptReceipt.intent.prompt).length, 1,
      'The resumed model request must consume the original admitted user input exactly once before the new input')
    const conversation = found[0].input
    const initialIndex = conversation.findIndex(item => item.role === 'user' && item.content.map(part => part.text).join('') === report.originalPromptReceipt.intent.prompt)
    const newIndex = conversation.findLastIndex(item => item.role === 'user')
    const replies = conversation.slice(initialIndex + 1, newIndex).filter(item => item.role === 'assistant' && item.content.map(part => part.text).join('') === originalReply)
    assert.equal(replies.length, 1, 'The resumed request must carry the original answer between both inputs')
    return found[0]
  })
  const transport = report.protocolRequests[requests.indexOf(contextRequest)]
  const turnId = transport.metadata.turn_id
  const observed = await until('new native record is in the original actual transcript', async () => {
    const value = await canonical(), bytes = await readFile(originalNative.transcriptPath, 'utf8')
    if (value.semanticStatus?.state !== 'done' || !bytes.endsWith('\n')) return false
    const records = bytes.trimEnd().split('\n').map(line => JSON.parse(line))
    const completed = records.find(row => row.type === 'event_msg' && row.payload.type === 'task_complete' && row.payload.turn_id === turnId)
    if (!completed) return false
    assert.equal(completed.payload.error ?? null, null)
    const messages = records.filter(row => row.type === 'response_item' && row.payload.role === 'user' &&
      row.payload.internal_chat_message_metadata_passthrough?.turn_id === turnId && row.payload.content.some(part => part.text === transport.user))
    assert.equal(messages.length, 1)
    assert.equal(value.run.runId, final.run.runId); assert.equal(value.nativeHandle.sessionId, originalNative.sessionId)
    assert.equal(value.nativeHandle.transcriptPath, originalNative.transcriptPath)
    assert.ok(!bytes.includes(unknownPrompt))
    return { session: value, transcriptSHA256: sha(bytes), requestSHA256: transport.requestSHA256 }
  })
  const delivered = (await hosted.statusAgent(id)).run
  assert.equal(delivered.runId, afterRun.runId)
  if (admission.promptCompletionAdmission.transport !== 'native') {
    assert.equal(admission.promptCompletionAdmission.startByte, afterRun.acceptedInputBytes)
    assert.ok(delivered.acceptedInputBytes >= admission.promptCompletionAdmission.endByte)
  }
  await stopApp(second)
  assert.equal(originalRequests().length, 2)
  for (const request of report.protocolRequests) {
    if (request.metadata.session_id !== originalNative.sessionId) assert.equal(request.metadata.thread_source, 'thread_title', 'Every other protocol thread must be accounted for')
  }
  assert.equal(new Set(report.protocolRequests.filter(request => request.metadata.session_id === originalNative.sessionId).map(request => request.metadata.turn_id)).size, 2)
  Object.assign(report, { firstPid: first.child.pid, secondPid: second.child.pid,
    explicitProbe: { operationId: admission.promptCompletionAdmission.operationId, submissionId: admission.promptCompletionAdmission.submissionId,
      originalNativeSessionId: originalNative.sessionId, turnId, run: observed.session.run, acceptedInputBytes: delivered.acceptedInputBytes,
      originalAndNewContextConfirmed: true, originalReplySHA256: sha(originalReply), unknownInputAbsent: true,
      transcriptSHA256: observed.transcriptSHA256, requestSHA256: observed.requestSHA256 },
    original: { agentSessionId: id, run: initial.run, nativeSessionId: originalNative.sessionId, unknownOperationId: 'private-unknown-start' }, resolution: final.continuityOperations[manualId].resolution,
    nativeRun, afterRun, nativeBirth, inputRequests: originalRequests().length, totalTransportRequests: requests.length,
    scope: 'Exact current-source private Desktop/Main/Renderer two processes; actual original Native conversation, original SID/Tab/Region/split/focus/draft, same manual GUI recovery; no user Session or terminal-reading claim.' })
} catch (error) {
  failure = error
  report.failure = { name: error.name, code: error.code, detail: error.detail, message: error.message, stack: error.stack }
  const active = second ?? first
  if (active && children.has(active.child)) report.visible = await active.cdp.evaluate('document.body.innerText.slice(0,12000)').catch(() => null)
}
finally {
  const errors = []
  try {
    const value = await canonical()
    report.crashLog = await readFile(join(userData, 'crash-log.ndjson'), 'utf8').catch(readError => ({ code: readError.code }))
    report.promptObservation = value && { run: value.run, continuity: value.continuity, operations: value.continuityOperations,
      promptCompletionAdmission: value.promptCompletionAdmission, terminalPromptDelivery: value.terminalPromptDelivery }
    if (originalNative?.transcriptPath) report.nativeProtocol = (await readFile(originalNative.transcriptPath, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line))
      .filter(row => row.type === 'event_msg' || row.type === 'response_item' && row.payload?.role === 'user' || row.type === 'turn_context')
  } catch (error) { report.protocolObservationError = { code: error.code, detail: error.detail, message: error.message } }
  for (const child of [...children]) try { await stopApp(child) } catch (error) { errors.push(error.message) }
  try { await hosted?.dispose() } catch (error) { errors.push(error.message) }
  try { await rpc?.dispose() } catch (error) { errors.push(error.message) }
  try {
    if (report.privateService && await registration()) {
      failure ??= new Error('The private Desktop unexpectedly installed a platform service instead of consuming its original live Node Host')
      await exec('/bin/launchctl', ['bootout', privateService.target])
      assert.equal(await registration(), null)
      cleanup.unexpectedPrivateRegistrationRemoved = privateService.label
    }
    if (report.privateService) cleanup.privateServiceAbsent = true
  } catch (error) { errors.push(error.message) }
  try { if (host?.exitCode === null && host.signalCode === null) { assert.deepEqual(await birth(host.pid), host.probeBirth); host.kill('SIGTERM') } if (hostClosed) { await hostClosed; cleanup.privateHostExited = true } } catch (error) { errors.push(error.message) }
  try {
    if (daemon?.exitCode === null && !client) client = await connectLocalAgentMux({ store })
    const current = await canonical()
    if (current) {
      assert.equal(current.workspacePath, workspace)
      const run = await client.kernel.status(current.run.runId)
      if (run.state.type === 'running') await client.kernel.stop(await client.kernel.prepareStop(run.runId))
      if (run.pid) await until('exact private Native PID reaped', async () => !(await birth(run.pid)), 5000)
      cleanup.exactNativeStopped = true
    }
  } catch (error) { errors.push(error.message) }
  try { await client?.dispose() } catch (error) { errors.push(error.message) }
  try { backend.closeAllConnections(); await new Promise(done => backend.close(done)); failure ??= backendFailure } catch (error) { errors.push(error.message) }
  try { if (daemon?.exitCode === null && daemon.signalCode === null) daemon.kill('SIGINT'); if (daemonClosed) { await daemonClosed; cleanup.daemonExited = true } } catch (error) { errors.push(error.message) }
  try {
    await stopProbeProcesses(-1, root)
    cleanup.remaining = await observeSystem('private process inventory', () => listProbeProcesses(-1, root))
    assert.deepEqual(cleanup.remaining, [])
    cleanup.privateProcessesReaped = true
  } catch (error) { errors.push(error.message) }
  if (errors.length) { cleanup.errors = errors; failure ??= new Error(errors.join('; ')) }
  if (failure) { const current = await canonical().catch(() => null); report.lastContinuity = current?.continuity; report.hostExit = host ? { code: host.exitCode, signal: host.signalCode } : null }
  if (failure && !report.failure) report.failure = { name: failure.name, message: failure.message, stack: failure.stack }
  report.cleanup = cleanup; report.passed = !failure; report.preparedResume = { passed: !failure }; await writeFile(receiptPath, JSON.stringify(report, null, 2))
}
console.log(JSON.stringify({ passed: report.passed, failure: failure?.name }))
if (failure) process.exitCode = 1
