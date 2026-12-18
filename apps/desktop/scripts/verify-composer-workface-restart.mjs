import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { click, desktopFixture } from './fixtures/settings-cli/desktop.mjs'
import { fixturePath } from './lib/fixture-values.mjs'
import { readPackageIdentity } from './package-identity.mjs'
import { listProbeProcesses, signalOwnedProbeProcess, stopProbeProcesses } from './probe-process.mjs'
import { copyRuntimePayload, inspectRuntimeApplicationPayload } from './runtime-application-payload.mjs'

const [appInput, expectedCommit, evidenceInput] = process.argv.slice(2)
assert.ok(appInput && /^[0-9a-f]{40}$/u.test(expectedCommit) && evidenceInput,
  'Pass a signed AgentMux.app or --built, its complete source commit, and a new evidence directory.')
const built = appInput === '--built'
const app = built ? undefined : await realpath(appInput)
const repository = resolve(import.meta.dirname, '../../..')
const exec = promisify(execFile)
const git = async (...args) => (await exec('git', args, { cwd: repository })).stdout.trim()
const hashFile = async file => createHash('sha256').update(await readFile(file)).digest('hex')
const desktopBuild = join(repository, 'apps/desktop')
const buildIdentity = async () => {
  assert.equal(await git('status', '--porcelain'), '', 'Use a clean verification checkout')
  const rendererDirectory = join(desktopBuild, 'out/renderer')
  const renderer = JSON.parse(await readFile(join(rendererDirectory, 'release.json'), 'utf8'))
  const files = Object.keys(renderer.files).filter(file => /\.(?:css|html|js)$/u.test(file))
  assert.ok(files.includes('index.html') && files.some(file => file.endsWith('.css')) && files.some(file => file.endsWith('.js')),
    'The normal Renderer build includes its entry, styles and scripts')
  for (const file of files) assert.equal(await hashFile(join(rendererDirectory, file)), renderer.files[file], file)
  return { sourceCommit: await git('rev-parse', 'HEAD'), rendererRelease: renderer.id,
    mainSha256: await hashFile(join(desktopBuild, 'out/main/index.js')), rendererFiles: Object.fromEntries(files.map(file => [file, renderer.files[file]])) }
}
const identity = built ? await buildIdentity() : await readPackageIdentity(app)
assert.equal(identity.sourceCommit, expectedCommit)
const evidence = resolve(evidenceInput)
await mkdir(resolve(evidence, '..'), { recursive: true })
await mkdir(evidence)
const root = await realpath(await mkdtemp(fixturePath('tmp/amx-cr-')))
const candidate = built ? undefined : join(root, 'AgentMux.app')
const desktopRoot = built ? join(root, 'payload') : join(candidate, 'Contents/Resources/app')
const privateHome = join(root, 'home'), userData = join(root, 'user-data'), runtime = join(root, 'runtime')
const codexHome = join(privateHome, 'codex')
const workspace = join(root, 'work'), workspaceId = 'private-composer', cli = join(root, 'private-agent')
const draft = 'Original unsent Composer draft survives restart'
const children = new Set(), connections = new Set()
const q = JSON.stringify
const receipt = { ...(built ? { build: identity } : { package: identity }), passed: false, processes: [], phase: 'prepare',
  boundary: `Two ordinary Desktop generations from one ${built ? 'local production build' : 'signed package'}, private workbench and real ctxmux Run. The CLI is a private fixture, not a vendor TUI. The user App and its profile are outside this proof.` }
const waitFor = async (label, read) => {
  const until = Date.now() + 20_000
  while (Date.now() < until) {
    const result = await read()
    if (result) return result
    await delay(45)
  }
  throw new Error(`Private Composer proof timed out: ${label}`)
}
let rpc, hosted, executable

async function quit(probe) {
  try { await probe.main.evaluate(`process.getBuiltinModule('module').createRequire(${q(join(desktopRoot, 'package.json'))})('electron').app.quit()`) }
  catch (error) { receipt.quitReply = error.message }
  probe.main.close(); probe.cdp.close()
  await waitFor('ordinary Main exit', () => probe.child.exitCode !== null || probe.child.signalCode !== null)
  assert.equal(probe.child.exitCode, 0)
  assert.equal(probe.child.signalCode, null)
}

async function unregisterPrivateHost() {
  let files
  try { files = await readdir(userData) } catch (error) { if (error.code !== 'ENOENT') throw error; return }
  const definitions = files.filter(name => /^com\.agentmux\.host\.[0-9a-f]{24}\.plist$/u.test(name))
  if (!definitions.length) return
  assert.equal(definitions.length, 1, 'The private proof must have a single Host registration')
  const definition = JSON.parse((await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(userData, definitions[0])])).stdout)
  assert.equal(definitions[0], `${definition.Label}.plist`)
  assert.deepEqual(definition.ProgramArguments, [executable, join(desktopRoot, 'out/main/agentmux-host.js'), '--store', join(userData, 'agent-sessions.json')])
  assert.equal(definition.EnvironmentVariables.AGENTMUX_RUNTIME_DIRECTORY, runtime)
  assert.equal((await exec('/bin/launchctl', ['managername'])).stdout.trim(), 'Aqua')
  assert.equal((await exec('/bin/launchctl', ['manageruid'])).stdout.trim(), String(process.getuid()))
  const target = `gui/${process.getuid()}/${definition.Label}`
  const registered = async () => (await exec('/bin/launchctl', ['list'])).stdout.split('\n')
    .some(row => row.trim().split(/\s+/u).at(-1) === definition.Label)
  if (await registered()) await exec('/bin/launchctl', ['bootout', target], { timeout: 10_000 })
  await waitFor('private Host registration removed', async () => !await registered())
  receipt.hostRegistration = { label: definition.Label, state: 'unregistered' }
}

try {
  if (built) {
    await mkdir(desktopRoot)
    await copyRuntimePayload(await inspectRuntimeApplicationPayload(repository), desktopRoot,
      { commit: identity.sourceCommit, tree: await git('rev-parse', 'HEAD^{tree}') })
    assert.equal(await hashFile(join(desktopRoot, 'out/main/index.js')), identity.mainSha256)
    for (const [file, digest] of Object.entries(identity.rendererFiles)) {
      assert.equal(await hashFile(join(desktopRoot, 'out/renderer', file)), digest, file)
    }
  } else {
    await exec('/bin/cp', ['-cR', app, candidate], { timeout: 90_000 })
    assert.deepEqual(await readPackageIdentity(candidate), identity)
    await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', candidate], { timeout: 45_000 })
  }
  executable = built ? createRequire(join(desktopBuild, 'package.json'))('electron') : join(candidate, 'Contents/MacOS/AgentMux')
  receipt.executableSha256 = await hashFile(executable)
  for (const dir of [privateHome, userData, workspace, runtime]) await mkdir(dir)
  await mkdir(codexHome)
  await writeFile(cli, '#!/bin/sh\nif [ "$1" = --version ]; then echo "codex-cli 0.159.2"; exit 0; fi\nstty -echo -icanon\nprintf "Private Composer shell ready\\r\\n"\nexec /bin/cat\n', { mode: 0o700 })
  await writeFile(join(userData, 'agentmux.config.json'), q({ version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private local' }],
    workspaces: [{ id: workspaceId, hostId: 'local', kind: 'folder', name: 'Private Composer', path: workspace }],
    executors: { composer: { label: 'Private Composer Agent', providerId: 'codex', command: cli, args: [], env: { CODEX_HOME: codexHome }, injectAgentMuxGuide: false } },
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } },
    notifications: { mode: 'off' } }))
  // Clear caller, endpoint, debug and injection variables before the existing proof launcher starts a private App.
  const sandboxEnvironment = Object.fromEntries(Object.keys(process.env).filter(name => /^(AGENTMUX_|CTXMUX_|ELECTRON_)|^NODE_OPTIONS$/u.test(name)).map(name => [name, undefined]))
  const launch = desktopFixture({ desktopRoot, root, privateHome, children, connections, waitFor, packagedApplication: candidate,
    unpackedExecutable: built ? executable : undefined,
    environment: { ...sandboxEnvironment, HOME: privateHome, CODEX_HOME: codexHome,
      AGENTMUX_DESKTOP_USER_DATA: userData, AGENTMUX_RUNTIME_DIRECTORY: runtime, AGENTMUX_STATE_DIRECTORY: join(runtime, 'state'),
      AGENTMUX_MESSAGE_QUEUE_PATH: join(root, 'messages.ndjson') } })
  receipt.phase = 'seed'
  const first = await launch('original')
  receipt.processes.push(first.child.pid)
  const packagedCore = join(desktopRoot, 'node_modules/@agentmux/core/dist')
  const { connectAgentMuxRpc } = await import(pathToFileURL(join(packagedCore, 'public-rpc-client.js')).href)
  const { connectHostedAgentMux } = await import(pathToFileURL(join(packagedCore, 'hosted.js')).href)
  rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(runtime, 'control.sock') } })
  const { owner: originalOwner } = await rpc.call('runtime.owner.identity', {})
  const zone = await waitFor('original workspace zone', async () => (await first.cdp.evaluate('window.agentmux.spatial.read()'))
    ?.graph.zones.find(item => item.workspaceId === workspaceId))
  const opened = await rpc.call('agent.open', { operationId: 'private-composer-original', focus: true,
    content: { kind: 'new-agent', executorId: 'composer', executionWorkspaceId: workspaceId },
    destination: { zoneId: zone.zoneId, newTab: true } })
  assert.equal(opened.outcome, 'opened', q(opened))
  const { agentSessionId } = opened.agent, { regionId, tabId } = opened.to
  assert.ok(agentSessionId && regionId && tabId, 'Require complete original workface and identity')
  const { run } = await first.cdp.evaluate(`window.agentmux.sessions.creation('local', ${q(agentSessionId)})`)
  assert.ok(run?.runId, 'Read the original Run from its creation receipt')
  receipt.original = { agentSessionId, run, regionId, tabId }
  hosted = await connectHostedAgentMux({ rpc })
  const observeRun = () => waitFor('same healthy PTY', async () => (await hosted.listRuns()).find(item => item.runId === run.runId && item.state === 'running'))
  const originalRun = await observeRun()
  assert.ok(originalRun.pid > 1)
  receipt.original.pid = originalRun.pid
  const scope = `[data-workbench-region-id=${q(regionId)}] [data-agent-composer]`
  const editor = `${scope} [role="textbox"]`
  const automation = `[data-workbench-region-id=${q(regionId)}] button.agent-automation-entry`
  const management = '.automation-window[data-mode="session"]'
  const progressPrompt = `${management} form[aria-label="Continuous progress setup"] textarea`
  const progressDraft = 'Unsubmitted continuation draft'
  async function openProgress(probe) {
    const ready = selector => probe.cdp.evaluate(`(() => {
      const element = document.querySelector(${q(selector)})
      if (!element?.getClientRects().length || element.disabled) return false
      const bounds = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
    })()`)
    for (const selector of [automation, `${management} .calendar-schedules__heading button`, `${management} label:has(input[type="radio"][value="progress"])`]) {
      await waitFor(selector, () => ready(selector))
      await click(probe.cdp, selector)
    }
    await waitFor('original progress form', () => ready(progressPrompt))
  }
  async function closeProgress(probe) {
    await click(probe.cdp, `${management} [aria-label="Close Automation"]`)
    await waitFor('return to original header', () => probe.cdp.evaluate(`!document.querySelector(${q(management)}) && document.activeElement === document.querySelector(${q(automation)})`))
  }
  const readDraft = probe => probe.cdp.evaluate(`document.querySelector(${q(editor)})?.textContent`)
  const persistedDraft = probe => probe.cdp.evaluate(`(async () => JSON.parse(await window.agentmux.ui.readWorkbenchState() ?? '{}').state?.agentComposerDrafts?.[${q(agentSessionId)}])()`)
  await waitFor('original visible editor', () => first.cdp.evaluate(`Boolean(document.querySelector(${q(editor)})?.getClientRects().length)`))
  await first.cdp.evaluate(`document.querySelector(${q(editor)}).focus()`)
  await first.cdp.call('Input.insertText', { text: draft })
  await waitFor('naturally saved original draft', async () => (await persistedDraft(first)) === draft)
  assert.equal(await readDraft(first), draft)
  await openProgress(first)
  await first.cdp.evaluate(`document.querySelector(${q(progressPrompt)}).select()`)
  await first.cdp.call('Input.insertText', { text: progressDraft })
  await waitFor('persisted unsent progress draft', () => first.cdp.evaluate(`(async () => {
    const document = JSON.parse(await window.agentmux.ui.readWorkbenchState() ?? '{}')
    const launcher = JSON.parse(document.desktopFragments?.launcher ?? '{}')
    return Object.values(launcher.state?.drafts ?? {}).some(item => item.progressDraft?.prompt === ${q(progressDraft)} && !item.progressRequest)
  })()`))
  await closeProgress(first)
  await first.cdp.evaluate(`document.querySelector(${q(editor)}).focus()`)
  await quit(first)

  receipt.phase = 'restore'
  const second = await launch('restored')
  receipt.processes.push(second.child.pid)
  assert.notEqual(second.child.pid, first.child.pid)
  await waitFor('original live workface after restart', async () => {
    const visible = await second.cdp.evaluate(`Boolean(document.querySelector(${q(editor)})?.getClientRects().length)`)
    if (!visible) return false
    const original = (await second.cdp.evaluate('window.agentmux.spatial.read()'))?.graph.regions
      .find(item => item.regionId === regionId && item.tabId === tabId)
    if (original?.agentSessionId !== agentSessionId || original.runId !== run.runId) return false
    const session = await second.cdp.evaluate(`(async () => (await window.agentmux.sessions.snapshot()).sessions.find(item => item.id === ${q(agentSessionId)}))()`)
    return session?.control.run.runId === run.runId && session.processState === 'running'
  })
  assert.equal(await readDraft(second), draft, 'The actual editor restores the original unsent draft')
  assert.equal(await persistedDraft(second), draft)
  const restoredRun = await observeRun()
  assert.equal(restoredRun.pid, originalRun.pid, 'A new process cannot substitute for the original healthy Run')
  receipt.restored = { draft, healthyRun: { runId: restoredRun.runId, pid: restoredRun.pid } }
  const actions = `${scope} [role="group"][aria-label="Message actions"]`
  const segments = await second.cdp.evaluate(`(() => {
    const group = document.querySelector(${q(actions)})
    return [...group.querySelectorAll(':scope > button')].filter(button => button.getClientRects().length)
      .map(button => button.matches('.composer__mailbox') ? 'mailbox' : button.getAttribute('aria-label'))
  })()`)
  assert.deepEqual(segments, ['mailbox', 'Schedule a copy of this message', 'Send'])
  receipt.restored.messageActionSegments = segments.length
  await openProgress(second)
  assert.equal(await second.cdp.evaluate(`document.querySelector(${q(progressPrompt)}).value`), progressDraft)
  receipt.restored.progressDraft = progressDraft
  await closeProgress(second)
  const mailbox = `${scope} .composer__mailbox`
  await click(second.cdp, mailbox)
  const panel = `${scope} .composer-mailbox:popover-open`
  await waitFor('original Mailbox opens', () => second.cdp.evaluate(`Boolean(document.querySelector(${q(panel)})?.getClientRects().length)`))
  await click(second.cdp, `${panel} [aria-label="Close mailbox"]`)
  await waitFor('original Mailbox closes', () => second.cdp.evaluate(`!document.querySelector(${q(panel)})`))
  assert.equal(await readDraft(second), draft)
  receipt.restored.mailboxOpenedAndClosed = true
  await click(second.cdp, mailbox)
  await waitFor('original Mailbox reopens', () => second.cdp.evaluate(`Boolean(document.querySelector(${q(panel)})?.getClientRects().length)`))
  for (const type of ['keyDown', 'keyUp']) await second.cdp.call('Input.dispatchKeyEvent', {
    type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 53 })
  await waitFor('original Mailbox closes by keyboard', () => second.cdp.evaluate(`!document.querySelector(${q(panel)})`))
  assert.equal(await readDraft(second), draft)
  receipt.restored.mailboxKeyboardDismissal = true

  receipt.phase = 'teardown'
  await hosted.stopAgent(agentSessionId, run)
  await quit(second)
  const { owner } = await rpc.call('runtime.owner.identity', { expectedRuntimeId: originalOwner.runtimeId })
  assert.ok((await listProbeProcesses(-1, root)).includes(owner.processId), 'The private Runtime endpoint must name a process owned by this proof')
  receipt.restored.runtimeId = owner.runtimeId
  if (built) assert.deepEqual(await buildIdentity(), identity)
  receipt.phase = 'cleanup'
  receipt.passed = true
} catch (error) {
  receipt.failure = error.stack ?? String(error)
} finally {
  const errors = []
  const closeApps = async () => {
    const running = child => child.exitCode === null && child.signalCode === null
    for (const child of children) if (running(child)) await signalOwnedProbeProcess(child.pid, root, 'SIGTERM')
    await waitFor('private App processes exit', () => [...children].every(child => !running(child)))
  }
  for (const dispose of [() => hosted?.dispose(), () => rpc?.dispose(), ...[...connections].map(connection => () => connection.close()),
    closeApps, unregisterPrivateHost, () => stopProbeProcesses(-1, root)]) {
    try { await dispose() } catch (error) { errors.push(error.message) }
  }
  receipt.cleanup = { errors, remaining: null, rootRemoved: false }
  try {
    receipt.cleanup.remaining = await listProbeProcesses(-1, root)
    if (!receipt.passed) {
      for (const file of await readdir(root)) if (file.endsWith('-desktop.stderr.txt')) await copyFile(join(root, file), join(evidence, file))
      await copyFile(join(userData, 'agentmux-host.log'), join(evidence, 'agentmux-host.log')).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    if (!errors.length && !receipt.cleanup.remaining.length) {
      await rm(root, { recursive: true })
      receipt.cleanup.rootRemoved = true
    }
  } catch (error) { errors.push(error.message) }
  if (!receipt.cleanup.rootRemoved) receipt.cleanup.retainedRoot = root
  receipt.passed &&= !errors.length && receipt.cleanup.rootRemoved
  if (!receipt.passed && !receipt.failure) receipt.failure = 'Fixture cleanup unconfirmed'
  if (receipt.passed) receipt.phase = 'passed'
  await writeFile(join(evidence, 'receipt.json'), q(receipt, null, 2) + '\n')
}
console.log(q({ passed: receipt.passed, phase: receipt.phase, failure: receipt.failure, evidence }))
process.exitCode = receipt.passed ? 0 : 1
