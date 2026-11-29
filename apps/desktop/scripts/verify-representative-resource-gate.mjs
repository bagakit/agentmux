import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { verifyRepresentativeResourcePair } from './verify-representative-resource-pair.mjs'

const read = async path => await readFile(new URL(path, import.meta.url), 'utf8')
const budget = await read('../src/main/representative-resource-budget.ts')
const harness = await read('./measure-desktop-resources.mjs')
const measure = await read('../src/main/representative-resource-probe.ts')
const resourceProbe = await read('../src/main/resource-probe.ts')
const main = await read('../src/main/index.ts')
const ipc = await read('../src/main/ipc.ts')

const transpile = source => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext }
}).outputText
const loadPolicy = async source => await import(`data:text/javascript;base64,${Buffer.from(transpile(source)).toString('base64')}`)
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
function syntax(source, predicate) {
  const tree = ts.createSourceFile('gate.ts', source, ts.ScriptTarget.Latest, true)
  const matches = []
  function visit(node) {
    if (predicate(node)) matches.push(node)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.equal(matches.length, 1)
  return matches[0].getText(tree)
}
const declaration = (source, name) => syntax(source, node => ts.isFunctionDeclaration(node) && node.name?.text === name)

const original = await loadPolicy(budget)
const { REPRESENTATIVE_WARM_MS: warmMs, REPRESENTATIVE_ACTIVITY_MS: activityMs } = original
const rendererPid = 18, rendererCreationTime = 819239
function samples(durationMs, rss = 870_000) {
  return Array.from({ length: durationMs / 200 + 1 }, (_, index) => ({
    sampledAtMs: (durationMs === activityMs ? 8500 : 500) + index * 200, elapsedMs: index * 200, collectionMs: 3,
    documentPid: rendererPid, creationTime: rendererCreationTime, documentGeneration: 0,
    workingSetKiB: rss
  }))
}
const mark = (requestedAtMs, outputBytes) => ({ requestedAtMs, returnedAtMs: requestedAtMs + 2, outputBytes })
const evidence = {
  hostMemoryBytes: 16 * 1024 ** 3, rendererPid, rendererCreationTime, documentGenerationChanges: 0,
  fixtureRevision: 5, restoredTabs: 430, restoredRegions: 430, restoredWorkspaces: 3,
  restoredRuns: Array.from({ length: 6 }, (_, index) => ({ runId: `run-${index}`, pid: 100 + index,
    seededOutputBytes: 263_000, warm: [mark(500, 300_000), mark(3100, 400_000)],
    activity: [mark(8500, 420_000), mark(13500, 600_000)],
    final: { requestedAtMs: 18503, returnedAtMs: 18505 } })),
  visibleRunId: 'run-0', warmInputEcho: true, burstOutputBytes: 263_000, activityFinishedMs: 6200,
  alternateRunId: 'run-2', alternateInputEcho: true, returnedInputEcho: true,
  warm: samples(warmMs), activity: samples(activityMs)
}

function check(evaluate) {
  const result = evaluate(evidence)
  assert.equal(result.scope, 'terminal-short')
  assert.equal(result.coverage, 'complete')
  assert.equal(result.capacity.status, 'matched')
  assert.deepEqual(result.warm.watermarks, { requested: 12, returned: 12, maxLatencyMs: 2 })
  assert.equal(result.status, undefined, 'A short test cannot grant formal admission')
  const large = evaluate({ ...evidence, hostMemoryBytes: 48 * 1024 ** 3 })
  assert.equal(large.capacity.status, 'unmatched')
  assert.equal(large.coverage, 'complete')
  assert.equal(large.status, undefined, 'Capacity mismatch cannot grant formal admission')
  assert.deepEqual(evaluate({ ...evidence, warm: samples(warmMs, 1024 ** 2), activity: samples(activityMs, 1536 * 1024) }).exceededPhases, [])
  assert.deepEqual(evaluate({ ...evidence, warm: samples(warmMs, 1024 ** 2 + 1) }).exceededPhases, ['warm'], 'Warm excess must fail')
  const peak = samples(activityMs)
  peak[5].workingSetKiB = 1536 * 1024 + 1
  assert.deepEqual(evaluate({ ...evidence, activity: peak }).exceededPhases, ['activity'], 'A single real activity peak must fail')
  const half = evaluate({ ...evidence, activity: peak.filter((_, i) => i % 2 === 0) })
  assert.equal(half.coverage, 'missing', 'Alternating lost samples hide the peak')
  assert.deepEqual([half.activity.expectedCount, half.activity.sampleCount, half.activity.validCount,
    half.activity.missingCount, half.activity.longestGapMs], [51, 26, 26, 25, 400])
  const shifted = evidence.activity.map((sample, index) => {
    const drift = index % 2 ? 199 : 0
    return { ...sample, sampledAtMs: sample.sampledAtMs + drift, elapsedMs: sample.elapsedMs + drift, collectionMs: 0 }
  })
  const jitter = evaluate({ ...evidence, activity: shifted })
  assert.equal(jitter.coverage, 'missing', 'One sample per bucket must not conceal alternating 399 ms gaps')
  assert.deepEqual([jitter.activity.sampleCount, jitter.activity.validCount, jitter.activity.lateCount,
    jitter.activity.longestGapMs], [51, 26, 25, 399])
  const blocked = structuredClone(peak)
  blocked[5].collectionMs = 220
  const slow = evaluate({ ...evidence, activity: blocked })
  assert.equal(slow.coverage, 'missing', 'A blocking metrics read cannot fill its own and the next deadline')
  assert.deepEqual([slow.activity.maxCollectionMs, slow.activity.overrunCount, slow.exceededPhases], [220, 1, ['activity']],
    'Missing coverage must preserve a real excess during a blocking read')
  for (const [lag, cost, accepted] of [[99, 100, true], [99, 101, false], [100, 0, false], [0, 200, false]]) {
    const rows = samples(warmMs)
    rows[1].sampledAtMs += lag
    rows[1].elapsedMs += lag
    rows[1].collectionMs = cost
    assert.equal(evaluate({ ...evidence, warm: rows }).coverage, accepted ? 'complete' : 'missing',
      'The nearest deadline and end of collection must both fit: ' + lag + '/' + cost)
  }
  peak[7].workingSetKiB = null
  const both = evaluate({ ...evidence, activity: peak })
  assert.equal(both.coverage, 'missing')
  assert.deepEqual(both.exceededPhases, ['activity'], 'Missing coverage must preserve real excess')
  const duplicate = structuredClone(evidence)
  duplicate.warm[9] = duplicate.warm[8]
  assert.equal(evaluate(duplicate).coverage, 'missing', 'A duplicate cannot fill another slot')
  const mixed = structuredClone(evidence)
  mixed.warm[12].sampledAtMs += 100
  assert.equal(evaluate(mixed).coverage, 'missing', 'Do not splice samples across rounds')
  const overlap = evidence.activity.map(x => ({ ...x, sampledAtMs: x.elapsedMs + 100 }))
  assert.equal(evaluate({ ...evidence, activity: overlap }).coverage, 'missing', 'Activity must follow warm-up')
  const reused = structuredClone(evidence)
  reused.warm[1].creationTime++
  reused.warm[1].workingSetKiB = 2_000_000
  const mismatch = evaluate(reused)
  assert.equal(mismatch.coverage, 'missing', 'Same PID with different process creation time')
  assert.deepEqual(mismatch.exceededPhases, [], 'Unrelated peaks must not count')
  assert.equal(evaluate({ ...evidence, activity: [] }).coverage, 'missing')
  assert.equal(evaluate({ ...evidence, warmInputEcho: false }).coverage, 'missing', 'Preheat requires input')
  assert.equal(evaluate({ ...evidence, returnedInputEcho: false }).coverage, 'missing', 'Returning requires input')
  assert.equal(evaluate({ ...evidence, restoredTabs: 4 }).coverage, 'missing', 'A lightweight workface must not pass')
  const inactive = structuredClone(evidence)
  inactive.restoredRuns[1].warm[0].outputBytes = inactive.restoredRuns[1].warm[1].outputBytes
  assert.equal(evaluate(inactive).coverage, 'missing', 'Idle background Runs must not pass')
  const outside = structuredClone(evidence)
  outside.restoredRuns[5].activity[1].returnedAtMs = evidence.activity.at(-1).sampledAtMs + 1
  assert.equal(evaluate(outside).coverage, 'missing', 'One late Run must not credit the measured window')
  const earlyFinal = structuredClone(evidence)
  earlyFinal.restoredRuns[5].final.requestedAtMs--
  assert.equal(evaluate(earlyFinal).coverage, 'missing', 'Final check must follow the last collection')
  assert.equal(evaluate({ ...evidence, burstOutputBytes: 0 }).coverage, 'missing')
  assert.equal(evaluate({ ...evidence, activityFinishedMs: activityMs + 500 }).coverage, 'missing', 'Actions beyond the measured window must not pass')
  assert.equal(evaluate({ ...evidence, warm: [] }).coverage, 'missing')
  assert.equal(evaluate({ ...evidence, warm: samples(warmMs - 800) }).coverage, 'missing')
  const missingWorkingSet = samples(warmMs)
  missingWorkingSet[6].workingSetKiB = null
  assert.equal(evaluate({ ...evidence, warm: missingWorkingSet }).coverage, 'missing')
  missingWorkingSet[6].workingSetKiB = 900_000.5
  assert.equal(evaluate({ ...evidence, warm: missingWorkingSet }).coverage, 'missing')
  const changedDocument = samples(warmMs)
  changedDocument[6].documentPid++
  assert.equal(evaluate({ ...evidence, warm: changedDocument }).coverage, 'missing', 'A missing original document PID cut must not pass')
  const reloadedDocument = samples(warmMs)
  reloadedDocument[6].documentGeneration++
  assert.equal(evaluate({ ...evidence, warm: reloadedDocument }).coverage, 'missing', 'A same-PID document reload must not pass')
  assert.equal(evaluate({ ...evidence, documentGenerationChanges: 1 }).coverage, 'missing', 'Navigation between windows must not pass')
}

check(original.evaluateRepresentativeResourceBudget)
const mutants = [
  ['aggregate pass', "scope: 'terminal-short'", "status: 'passed', scope: 'terminal-short'", 'cannot grant formal admission'],
  ['capacity ignored', 'hostMemoryBytes === REPRESENTATIVE_CAPACITY_BYTES', 'true', 'unmatched'],
  ['half missing', 'window.missingCount === 0 && window.sampleCount === window.expectedCount', 'window.validCount > 0', 'Alternating lost'],
  ['late buckets', '!late && !overrun', '!overrun', 'alternating 399 ms gaps'],
  ['slow metrics', '!late && !overrun', '!late', 'blocking metrics read'],
  ['midpoint', 'lagMs >= REPRESENTATIVE_SAMPLE_INTERVAL_MS / 2', 'lagMs > REPRESENTATIVE_SAMPLE_INTERVAL_MS / 2', 'nearest deadline'],
  ['through deadline', 'lagMs + cost >=', 'lagMs + cost >', 'nearest deadline'],
  ['collection start', 'lagMs + cost >=', 'cost >=', 'nearest deadline'],
  ['mixed rounds', 'sampledAtMs - start !== elapsedMs', 'false', 'splice samples'],
  ['creation identity', 'creationTime === rendererCreationTime && ', '', 'different process creation time'],
  ['suppressed excess', '=> window.exceeded)', '=> complete && window.exceeded)', 'Missing coverage'],
  ['diagnostic-only budget', 'maxWorkingSetKiB > limitKiB', 'false', 'Warm excess'],
  ['small topology', 'restoredTabs === REPRESENTATIVE_TAB_COUNT', 'restoredTabs > 0', 'lightweight workface'],
  ['late read', 'last.returnedAtMs <= end.sampledAtMs', 'true', 'One late Run'],
  ['idle originals', 'last.outputBytes > first.outputBytes', 'last.outputBytes >= first.outputBytes', 'Idle background Runs'],
  ['active interval does not cover switch', 'activityFinishedMs <= (activityEnd?.elapsedMs ?? 0)', 'true', 'Actions beyond the measured window'],
  ['Renderer change', 'documentPid === rendererPid && ', '', 'original document PID cut'],
  ['same-PID reload', 'documentGeneration === 0 &&', '', 'same-PID document reload']
]
for (const [name, before, after, assertion] of mutants) {
  assert.equal(budget.split(before).length, 2, `Source mutation must change precisely one branch: ${name}`)
  const mutated = await loadPolicy(budget.replace(before, after))
  assert.throws(() => check(mutated.evaluateRepresentativeResourceBudget), { name: 'AssertionError', message: new RegExp(assertion) }, name)
}

const sampleSource = [declaration(measure, 'rendererMetric'), declaration(measure, 'sampleWindow')].join('\n')
async function checkSampler(source) {
  const sampleWindow = new AsyncFunction('app', 'delay', 'performance', 'REPRESENTATIVE_SAMPLE_INTERVAL_MS',
    transpile(source) + '\nreturn sampleWindow')
  const metric = (pid, type, workingSetSize) => ({ pid, type, creationTime: 1000 + pid, memory: { workingSetSize } })
  const unrelated = Array.from({ length: 250 }, (_, index) => metric(1000 + index, index % 2 ? 'Tab' : 'Browser', 3_500_000))
  let clock = 0
  const app = { getAppMetrics: () => [...unrelated, ...observed[clock / 200]] }
  const observed = [
    [metric(rendererPid, 'Tab', 900_000)],
    [metric(rendererPid + 1, 'Renderer', 1_000_000)],
    [metric(rendererPid + 2, 'Tab', 900_000), metric(rendererPid + 2, 'Tab', 900_000)],
    [metric(rendererPid + 3, 'Browser', 900_000)],
    []
  ]
  const collector = await sampleWindow(app, async millis => { clock += millis }, { now: () => clock }, 200)
  const collected = []
  await collector({ webContents: { getOSProcessId: () => rendererPid + clock / 200 } }, collected, 800, () => Number(clock >= 400))
  assert.deepEqual(collected.map(x => [x.sampledAtMs, x.collectionMs, x.creationTime]),
    [[0, 0, 1018], [200, 0, 1019], [400, 0, null], [600, 0, null], [800, 0, null]], 'Keep only the exact Renderer sample. Reject duplicate, wrong-role and missing Renderer rows')
  const compact = collected.map(({ sampledAtMs, collectionMs, creationTime, ...row }) => row)
  assert.deepEqual(compact.slice(0, 2), [
    { elapsedMs: 0, documentPid: rendererPid, documentGeneration: 0, workingSetKiB: 900_000 },
    { elapsedMs: 200, documentPid: rendererPid + 1, documentGeneration: 0, workingSetKiB: 1_000_000 }
  ], 'Keep only the exact Renderer sample')
  assert.deepEqual(compact.slice(2), [
    { elapsedMs: 400, documentPid: rendererPid + 2, documentGeneration: 1, workingSetKiB: null },
    { elapsedMs: 600, documentPid: rendererPid + 3, documentGeneration: 1, workingSetKiB: null },
    { elapsedMs: 800, documentPid: rendererPid + 4, documentGeneration: 1, workingSetKiB: null }
  ], 'Reject duplicate, wrong-role and missing Renderer rows')

  const times = []
  let early = true
  clock = 0
  const read = await sampleWindow({ getAppMetrics: () => {
    const peak = clock === 400
    clock += peak ? 220 : 7
    return [metric(rendererPid, 'Tab', peak ? 1_700_000 : 900_000)]
  } }, async ms => { clock += early ? ms - 1 : ms; early = false }, { now: () => clock }, 200)
  await read({ webContents: { getOSProcessId: () => rendererPid } }, times, 800, () => 0)
  assert.deepEqual(times.map(x => x.elapsedMs), [0, 200, 400, 620, 800], 'Early wakeups and collection cost must not shift the schedule')
  assert.equal(times[2].workingSetKiB, 1_700_000)
  assert.equal(times[2].collectionMs, 220)
}

await checkSampler(sampleSource)
const samplerMutants = [
  ['candidate.pid !== documentPid', 'candidate.type === "Browser"', 'Keep only the exact Renderer sample'],
  ['if (renderer) return null', 'if (renderer) break', 'Reject duplicate, wrong-role and missing Renderer rows'],
  ['renderer && /^(?:Tab|Renderer)$/i.test(renderer.type)', 'renderer', 'Reject duplicate, wrong-role and missing Renderer rows'],
  ['workingSetKiB: metric?.memory.workingSetSize ?? null', 'workingSetKiB: metric?.memory.workingSetSize ?? null, metrics: []', 'Keep only the exact Renderer sample'],
  ['while (sampledAtMs < due)', 'if (sampledAtMs < due)', 'Early wakeups']
]
for (const [before, after, assertion] of samplerMutants) {
  assert.equal(sampleSource.split(before).length, 2, 'Expected one Renderer sampler mutation target')
  await assert.rejects(() => checkSampler(sampleSource.replace(before, after)), { name: 'AssertionError', message: new RegExp(assertion) })
}

const fixture = 'private-fixture.json'
const reportPath = 'private-report.json'
const renderer = { kind: 'bundled', id: 'fixture-renderer', identity: { shell: 'shell', ctxmux: 'native' } }
const native = { hostId: 'local', protocolVersion: 31, instanceId: 'instance', buildIdentity: 'native-build', processId: 41 }
const servingOwner = { processId: 40, runtimeId: 'runtime', ownerInstanceId: 'owner', ctxmux: native }
const isolation = { hostPid: 40, desktopPid: 42, runtimeId: 'runtime', ownerInstanceId: 'owner', servingOwner }
const loadedIdentity = { pid: 42, package: null, renderer, runtimes: [{ hostId: 'local', identity: native }] }
const short = input => ({ ...original.evaluateRepresentativeResourceBudget(input), evidence: input, loadedIdentity })
const outcome = short({ ...evidence, warm: samples(warmMs, 1024 ** 2 + 1) })
const env = { AGENTMUX_DESKTOP_RESOURCE_REPORT: reportPath, AGENTMUX_DESKTOP_RESOURCE_WORKFACE: fixture }
const window = { webContents: {} }, runtime = {}, configStore = {}
const terminalView = { runId: 'original-run' }
const terminalSignal = new AbortController().signal
const terminalReadBinding = syntax(ipc, node => ts.isExpressionStatement(node) &&
  node.expression.getText().startsWith('args.resourceProbeTerminalReader?.('))
let resourceProbeTerminalReader
await new AsyncFunction('args', 'controlBridge', 'AGENTMUX_CONTROL_SCHEMA_VERSION', 'mintObjectId',
  transpile(terminalReadBinding))({ resourceProbeTerminalReader: read => { resourceProbeTerminalReader = read } },
  { execute: async (request, signal) => {
    assert.equal(request.operation, 'inspect.region')
    assert.deepEqual(request.target, { kind: 'region', regionId: 'original-region' })
    assert.equal(signal, terminalSignal)
    return { operation: 'inspect.region', region: { terminalView } }
  } }, 1, () => 'fixture-request')
assert.equal(await resourceProbeTerminalReader('original-region', terminalSignal), terminalView)
let receipt
const entry = declaration(resourceProbe, 'runDesktopResourceProbe')
const dependency = "await import('./representative-resource-probe.js')"
assert.equal(entry.split(dependency).length, 2)
const runDesktopResourceProbe = await new AsyncFunction('process', 'fixtureMeasure', 'resourceIdentity', 'writeFile',
  transpile(entry.replace(/^export /u, '').replace(dependency, '{ measureRepresentativeWorkface: fixtureMeasure }')) + '\nreturn runDesktopResourceProbe')(
    { env, pid: 42 }, async (seenWindow, seenRuntime, seenFixture, inspectTerminal) => {
      assert.equal(seenWindow, window); assert.equal(seenRuntime, runtime); assert.equal(seenFixture, fixture)
      assert.equal(inspectTerminal, resourceProbeTerminalReader)
      return outcome
    }, () => ({ agentmuxCommit: 'original-identity' }), async (path, data) => {
      assert.equal(path, reportPath)
      receipt = JSON.parse(data)
    })
const mainCall = syntax(main, node => ts.isIfStatement(node) && node.expression.getText().startsWith('await runDesktopResourceProbe('))
let quit = false
await new AsyncFunction('runDesktopResourceProbe', 'window', 'runtime', 'configStore', 'app', 'process', 'appReadyAtMs',
  'windowCreationStartedAtMs', 'rendererLoadedAtMs', 'resourceProbeTerminalReader', mainCall)(
  runDesktopResourceProbe, window, runtime, configStore, { quit: () => { quit = true } }, { env }, 1, 2, 3, resourceProbeTerminalReader)
assert.equal(quit, true)
assert.deepEqual(receipt.representative, outcome)
assert.equal(receipt.mainPid, 42)

const admitReport = new Function(declaration(harness, 'assertRepresentativeResult') + '\nreturn assertRepresentativeResult')()
const reportReader = source => new Function(declaration(source, 'sameLocalService') + '\n' + declaration(source, 'representativeResult') + '\nreturn representativeResult')()
const inspectReport = reportReader(harness)
assert.throws(() => admitReport(receipt.representative), /budget-exceeded/u)

const harnessMain = declaration(harness, 'main')
async function runHarnessMain(source, representative, argv = [], release = JSON.stringify(renderer)) {
  const receipts = []
  const events = []
  const noIo = async () => {}
  const initializeResourceWorkbench = async () => {}
  const options = {
    execFileAsync: async () => ({ stdout: 'fixture-source' }),
    readFile: async path => path === 'manifest' ? JSON.stringify({ source: {}, product: { protocol: 31 }, support: {}, binaries: [] }) : release,
    access: noIo, chmod: noIo, mkdir: noIo, writeFile: noIo, rm: noIo, assertProbePathsRemoved: noIo,
    exerciseReceiptlessDaemonCleanup: noIo, assertRepresentativeResult: admitReport, representativeResult: inspectReport,
    inspectRuntimeApplicationPayload: async root => { assert.equal(root, 'root'); return 'published-closure' },
    materializeRuntimePayload: async (closure, root) => {
      assert.equal(closure, 'published-closure'); assert.equal(root, 'private-app'); events.push('staged')
    },
    loadResourceWorkbenchFixture: async () => ({ initializeResourceWorkbench }),
    runStage: async (stage, _identity, run) => {
      assert.equal(stage.initializeResourceWorkbench, initializeResourceWorkbench)
      events.push(stage.representative ? 'representative' : 'diagnostic')
      run.report = stage.representative ? { representative, mainPid: 42 } : { schema: 'diagnostic-report' }
      run.isolation = isolation
    },
    join: (...paths) => paths.join('/'), measuredWorkspaces: [], repositoryRoot: 'root', directory: 'private', userData: 'data',
    manifestPath: 'manifest', entry: 'entry', desktopRoot: 'private-app', runtimeDirectory: 'runtime', representativeRuntime: 'representative-runtime',
    representativeDirectory: 'representative', reportPath: 'report', representativeReportPath: 'representative-report',
    process: { argv, platform: 'darwin', arch: 'arm64', stdout: { write: text => receipts.push(JSON.parse(text.split('=')[1])) } }
  }
  const execute = new AsyncFunction('options', `const {${Object.keys(options).join(',')}} = options\n${source}\nawait main()`)
  try { await execute(options) }
  catch (error) { return { receipts, events, error } }
  return { receipts, events, error: null }
}
// Exercise the real observer and input sequence against one controlled clock.
async function measureTargets(source, fault) {
  const wrongTarget = fault === 'wrong-control'
  const tabs = Array.from({ length: 430 }, (_, i) => ({
    id: String(i), regionId: 'r' + i, workspaceId: 'w' + (Math.floor(i / 2) % 3), groupId: 'g'
  }))
  const runs = evidence.restoredRuns.map((run, i) => ({ ...tabs[i], ...run }))
  const projected = tabs.map((tab, i) => {
    const runId = runs[i]?.runId
    return { ...tab, regions: [{ ...tab, kind: runId ? 'terminal' : 'file', sessionId: runId,
      control: runId && { kind: 'terminal', hostId: 'local', runId, run: { runId } } }] }
  })
  if (wrongTarget) projected[2].regions[0].control.run.runId = runs[0].runId
  const layouts = Object.fromEntries(['w0', 'w1', 'w2'].map(id => [id, {
    groups: [{ id: 'g', tabOrder: tabs.filter(t => t.workspaceId === id).map(t => t.id) }]
  }]))
  const workbench = { loading: false, persistence: { spatial: { revision: 1 } }, tabs: projected, layouts }
  let clock = 0
  const keys = [], switches = [], noop = () => {}
  const rpc = { call: async () => ({ observation: { main: loadedIdentity, workbench } }), dispose: noop }
  const modules = {
    electron: { app: { getAppMetrics: () => [{ pid: rendererPid, type: 'Tab', creationTime: rendererCreationTime,
      memory: { workingSetSize: fault === 'exited' && clock === 5400 ? 1_700_000 : 870_000 } }] } },
    'node:fs/promises': { readFile: async () => JSON.stringify({ revision: 1, tabs, runs }) },
    'node:os': { totalmem: () => 48 * 1024 ** 3 },
    'node:timers/promises': { setTimeout: async ms => { clock += ms } },
    '@agentmux/core': { connectAgentMuxRpc: async () => rpc, defaultAgentMuxControlSocketPath: noop },
    '../shared/client-observation.js': { parseDesktopClientObservation: value => value },
    './resource-probe.js': { selectWorkspace: (_, workspaceId) => switches.push(workspaceId) },
    './representative-resource-budget.js': original
  }
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext } })
  const probe = {}
  const signals = { timeout: ms => {
    if (fault !== 'final-hung' || clock < warmMs + activityMs) return AbortSignal.timeout(ms)
    const end = new AbortController()
    setImmediate(() => { clock += ms; end.abort() })
    return end.signal
  } }
  new Function('exports', 'require', 'process', 'performance', 'AbortSignal', compiled.outputText)(
    probe, name => modules[name], { pid: 42 }, { now: () => clock }, signals)
  const view = { isVisible: () => true, focus: noop, moveTop: noop, webContents: {
    focus: noop, on: noop, off: noop, getOSProcessId: () => rendererPid, executeJavaScript: async () => true,
    sendInputEvent: event => keys.push(event.keyCode)
  } }
  const facts = id => ({ ...runs.find(run => run.runId === id), state: 'running', latestOutputBytes: 300000 + clock })
  let passiveReads = 0
  const client = {
    runtimeSubject: ({ runId }) => {
      const run = facts(runId)
      if (runId === runs[5].runId) {
        passiveReads++
        if (fault === 'outside') run.latestOutputBytes = 300000 + (clock > warmMs ? 100 : 0)
        if (fault === 'changed' && passiveReads === 3) run.pid++
        if (fault === 'hung' && passiveReads === 3) return new Promise(() => {})
        if (fault === 'exited' && clock > 11000) run.state = 'exited'
        if (fault === 'final-hung' && clock >= warmMs + activityMs) return new Promise(() => {})
        if (fault === 'final-pid' && clock >= warmMs + activityMs) run.pid++
      }
      return { run }
    },
    readRunReplay: ({ runId }, offset) => ({ run: { ...facts(runId), latestOutputBytes: offset + 263000 },
      replay: [{ dataBytes: Buffer.from('resource-probe-echo:' + keys.at(-1)) }] })
  }
  const result = await probe.measureRepresentativeWorkface(view, { rpcClients: () => [{ hostId: 'local', client }] }, fixture,
    id => ({ runId: runs.find(r => r.regionId === id && r.workspaceId === switches.at(-1))?.runId,
      visible: true, liveReady: true, acceptsInput: true, buffer: { baseY: 1 } }))
  assert.equal(keys.join(''), wrongTarget ? '' : 'wpar', 'Only original targets may receive input')
  assert.deepEqual(switches, wrongTarget ? [] : ['w0', 'w1', 'w0'])
  assert.equal(result.coverage, fault ? 'missing' : 'complete', 'Confirm original Runs through the last scored sample')
  if (!wrongTarget) assert.equal(passiveReads, 6, 'Restore and final checks plus two reads per phase')
  if (fault === 'exited') assert.deepEqual(result.exceededPhases, ['activity'])
  if (fault === 'hung') {
    assert.equal(result.evidence.restoredRuns[5].warm[1].returnedAtMs, null)
    assert.equal(result.warm.watermarks.returned, 11)
    assert.equal(clock, warmMs + activityMs)
  }
  if (fault === 'final-hung') {
    assert.equal(result.evidence.restoredRuns.filter(run => run.final.returnedAtMs !== null).length, 5)
    assert.equal(result.activity.elapsedMs, activityMs)
    assert.equal(result.activity.watermarks.returned, 12)
  }
  return result
}
const smoke = await measureTargets(measure)
for (const fault of ['wrong-control', 'outside', 'changed', 'hung', 'exited', 'final-hung', 'final-pid']) await measureTargets(measure, fault)
const ignoreExit = measure.replace(" || run.state !== 'running'", '')
await assert.rejects(() => measureTargets(ignoreExit, 'exited'), { name: 'AssertionError', message: /Confirm original Runs/u })
const unbound = measure.replace('region.control.run.runId === runId', 'true')
assert.notEqual(unbound, measure)
await assert.rejects(() => measureTargets(unbound, 'wrong-control'), { name: 'AssertionError', message: /Only original targets/u })
const published = await runHarnessMain(harnessMain, smoke)
assert.deepEqual(published.events, ['staged', 'diagnostic', 'representative'])
assert.deepEqual(published.receipts[0]?.harness?.requestedScenarios, ['diagnostic', 'representative'])
assert.deepEqual(published.receipts[0].representative, smoke)
assert.equal(published.error, null)
for (const invalid of [undefined, { status: 'passed' }, short({ ...evidence, activity: [] }),
  { ...smoke, scope: 'focus' },
  { ...smoke, loadedIdentity: { ...loadedIdentity, pid: 43 } },
  { ...smoke, loadedIdentity: { ...loadedIdentity, package: { sourceCommit: 'other' } } },
  { ...smoke, loadedIdentity: { ...loadedIdentity, renderer: { ...renderer, id: 'other' } } },
  { ...smoke, loadedIdentity: { ...loadedIdentity, runtimes: [] } }]) {
  const rejected = await runHarnessMain(harnessMain, invalid)
  assert.equal(rejected.receipts[0]?.representative.coverage, 'missing')
  assert.match(rejected.error?.errors[0].message, /coverage-missing/u)
}
function checkService(read) {
  for (const change of [{ hostId: 'other' }, { buildIdentity: 'other' }, { instanceId: 'other' }, { processId: 52 }]) {
    const runtimes = [{ hostId: 'local', identity: { ...native, ...change } }]
    const representative = { ...outcome, loadedIdentity: { ...loadedIdentity, runtimes } }
    const result = read({ report: { representative, mainPid: 42 }, isolation }, renderer, 31, 'fixture-source')
    assert.equal(result.coverage, 'missing', 'Same protocol cannot authorize another service')
    assert.deepEqual(result.exceededPhases, ['warm'])
  }
}
checkService(inspectReport)
for (const change of [{ servingOwner: null }, { hostPid: 50 }, { runtimeId: 'other' }, { ownerInstanceId: 'other' }]) {
  const result = inspectReport({ report: { representative: outcome, mainPid: 42 }, isolation: { ...isolation, ...change } },
    renderer, 31, 'fixture-source')
  assert.equal(result.coverage, 'missing', 'Only the original private Host can confirm its Runtime')
  assert.deepEqual(result.exceededPhases, ['warm'])
}
const byProtocol = harness.replace('observed?.hostId === \'local\'', 'true')
assert.notEqual(byProtocol, harness)
assert.throws(() => checkService(reportReader(byProtocol)), /Same protocol cannot authorize another service/u)
const unreadableRelease = await runHarnessMain(harnessMain, outcome, ['--representative-only'], '')
assert.equal(unreadableRelease.receipts[0].representative.coverage, 'missing')
assert.deepEqual(unreadableRelease.receipts[0].representative.exceededPhases, ['warm'])
const representativeOnly = await runHarnessMain(harnessMain, outcome, ['--representative-only'])
assert.deepEqual(representativeOnly.events, ['staged', 'representative'])
assert.deepEqual(representativeOnly.receipts[0]?.harness?.requestedScenarios, ['representative'])
assert.match(representativeOnly.error?.errors[0].message, /budget-exceeded/u)
const both = await runHarnessMain(harnessMain, short({ ...outcome.evidence, activity: [] }))
assert.match(both.error?.errors[0].message, /coverage-missing.*budget-exceeded/u)
assert.deepEqual(both.receipts[0].representative.exceededPhases, ['warm'])
const runnerBoundary = 'try { assertRepresentativeResult(shortTest) } catch (error) { failures.push(error) }'
assert.equal(harnessMain.split(runnerBoundary).length, 2)
const removedExitGate = await runHarnessMain(harnessMain.replace(runnerBoundary, ''), outcome)
assert.deepEqual(removedExitGate.receipts[0]?.representative?.exceededPhases, ['warm'])
assert.equal(removedExitGate.error, null, 'Without the source gate, the same failure would exit green')

// Execute the original Main entry and its injected Renderer functions, including
// the actual mounted-xterm lookup. Only the browser, PTY and monotonic clock are controlled.
async function measurePair(source, { mode = 'rehearsal', restart = false, fault } = {}) {
  const noop = () => {}
  const tabs = Array.from({ length: 478 }, (_, i) => ({
    id: 'tab' + i, regionId: 'region' + i, workspaceId: 'ws' + i % 3, groupId: 'group'
  }))
  const runs = tabs.slice(0, 34).map((tab, i) => ({ ...tab, runId: 'run' + i, pid: 501 + i, seededOutputBytes: 262144,
    ...(i === 0 ? { agentSessionId: 'agent' } : {}) }))
  const draft = 'Original private draft'
  const workbench = {
    activeWorkspaceId: 'ws0', focus: { executionSessionId: 'agent' }, mainSurface: restart ? 'workbench' : 'agents',
    loading: false, persistence: { spatial: { revision: 1 } },
    tabs: tabs.map((tab, i) => {
      const run = runs[i]
      const kind = i === 0 ? 'agent' : run ? 'terminal' : 'file'
      return { ...tab, layout: { activeRegionId: tab.regionId }, regions: [{ ...tab, kind,
        sessionId: run?.agentSessionId ?? run?.runId, control: run && { kind, hostId: 'local',
          agentSessionId: run.agentSessionId, runId: run.runId, run: { runId: run.runId } } }] }
    }),
    layouts: Object.fromEntries(tabs.slice(0, 3).map(({ workspaceId, id }) => [workspaceId, {
      activeGroupId: 'group', groups: [{ id: 'group', activeTabId: id, tabOrder: tabs.filter(t => t.workspaceId === workspaceId).map(t => t.id) }]
    }]))
  }
  let now = 0, sequence = restart ? (mode === 'long' ? 32 : 4) : 0, echo = '', onRender, clicks = 0
  let written = 0
  const output = () => Buffer.from(('x'.repeat(echo.includes(':p:') ? 262144 : 0)) + '\r\n' + echo + '\r\n')
  const pulse = fault === 'edge-pulse' || fault === 'blind-pulse'
  const loaded = { ...loadedIdentity, package: { sourceCommit: 'candidate' } }
  const rpc = { call: async () => ({ observation: { main: loaded, workbench } }), dispose: noop }
  const modules = {
    electron: { app: { getAppMetrics: () => {
      // Return a read taken at the end of the system call. The 200 ms peak
      // starts just after the previous reading at 201 ms.
      if (pulse && now === 400) now += fault === 'blind-pulse' ? 1.5 : 0.75
      const high = pulse ? now >= 201.25 && now < 401.25 : fault !== 'in-budget' && now >= 5300 && now < 5600
      return [{ pid: rendererPid, type: 'Tab', creationTime: rendererCreationTime, memory: { workingSetSize: high ? 1_700_000 : 870_000 } }]
    } } },
    'node:fs/promises': { readFile: () => JSON.stringify({ revision: 1, mode, draft, tabs, runs }) },
    'node:os': { totalmem: () => 48 * 1024 ** 3 },
    'node:timers/promises': { setTimeout: async ms => { await new Promise(resolve => setImmediate(resolve)); now += ms; if (pulse && now === 301) now += 99 } },
    '@agentmux/core': { connectAgentMuxRpc: async () => rpc, defaultAgentMuxControlSocketPath: noop },
    '../shared/client-observation.js': { parseDesktopClientObservation: value => value },
    './terminal-probe-observer.js': await import('./fixtures/terminal-product-response/observers.mjs'),
    './resource-probe.js': { selectWorkspace: () => { workbench.mainSurface = 'workbench' } },
    './representative-resource-budget.js': original
  }
  const probe = {}
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext } })
  new Function('exports', 'require', 'process', 'performance', compiled.outputText)(
    probe, name => modules[name], { pid: 42, env: { AGENTMUX_DESKTOP_RESOURCE_RESTART: restart ? '1' : '0' } }, { now: () => now })
  const visible = { getClientRects: () => [true], closest: () => null }
  const target = { ...visible, focus() { doc.activeElement = target } }
  const element = { ...visible, querySelector: () => target, closest: selector => selector === '[data-workbench-region-id]'
    ? { querySelector: () => ({ ...visible, textContent: fault === 'draft' ? '' : draft }) } : null }
  const active = { viewportY: restart ? 70 : 100, baseY: 100,
    getLine: row => ({ translateToString: () => row === 70 ? '00000123 history' : row === 101 ? echo : '' }) }
  let selection = restart && fault !== 'lost' ? '00000123' : ''
  const term = { element, rows: 25, buffer: { active },
    onRender: fn => { onRender = fn; return { dispose() { onRender = null } } },
    select: (x, y, length) => { selection = active.getLine(y).translateToString().slice(x, x + length) },
    getSelectionPosition: () => selection ? { start: { y: 70 } } : undefined, getSelection: () => selection,
    scrollLines: lines => { active.viewportY += lines }, scrollToBottom: () => { active.viewportY = 100 } }
  const region = { querySelector: () => element, __reactFiber$test: { memoizedState: { memoizedState: { current: term } } } }
  const doc = {
    visibilityState: 'visible', hasFocus: () => true,
    querySelector: selector => selector === '.global-focus-surface' ? (workbench.mainSurface === 'agents' ? visible : null) : region,
    querySelectorAll: selector => selector === '.xterm' ? [element] : [{ ...visible, click: () => { clicks++ } }]
  }
  const context = { agentmux: { ui: { readWorkbenchState: () => JSON.stringify({ state: { agentComposerDrafts: { agent: draft } } }) } } }
  const view = { isVisible: () => true, isDestroyed: () => false, focus: noop, moveTop: noop, webContents: {
    focus: noop, on: noop, off: noop, getOSProcessId: () => rendererPid,
    executeJavaScript: async code => new Function('window', 'document', 'getComputedStyle', 'setTimeout', 'clearTimeout',
      'return ' + code)(context, doc, () => ({ visibility: 'visible' }), fn => setImmediate(fn), clearImmediate),
    sendInputEvent: event => {
      echo = 'resource-probe-echo:' + event.keyCode + ':' + ++sequence
      written += output().length
      if (fault !== 'no-render') onRender({ start: 0, end: 2 })
    }
  } }
  const client = {
    runtimeSubject: ({ runId, agentSessionId }) => {
      const run = agentSessionId ? runs[0] : runs.find(r => r.runId === runId)
      const until = fault === 'stall' && run.pid === 503 ? Math.min(now, 10000) : now
      const heartbeats = Math.floor(until / original.PAIRED_HEARTBEAT_MS) * original.pairedHeartbeatBytes(runs.indexOf(run))
      return { run: { ...run, state: 'running', acceptedInputBytes: sequence,
        latestOutputBytes: run.seededOutputBytes + (run.agentSessionId ? written : 0) + heartbeats } }
    },
    readRunReplay: () => ({ run: runs[0], replay: [{ dataBytes: output() }] })
  }
  const result = await probe.measureRepresentativeWorkface(view, { rpcClients: () => [{ hostId: 'local', client }] }, fixture,
    () => ({ visible: true, liveReady: true, acceptsInput: true, runId: runs[0].runId, buffer: { baseY: 100 } }))
  if (restart) assert.equal(clicks, 0, 'Restart cannot navigate to manufacture the saved selection')
  return { representative: result, fixture: { revision: 1, mode, draft, tabs, runs } }
}
const pairResult = async options => (await measurePair(measure, options)).representative
const pair = await pairResult()
assert.equal(pair.coverage, 'complete', pair.issue ?? 'Short pair was incomplete')
assert.equal(pair.capacity.status, 'unmatched')
assert.deepEqual(pair.exceededPhases, ['focus.activity@5000'], 'A known 300 ms pulse must be recorded')
assert.deepEqual(pair.measurements.map(x => [x.scene, x.validCount, x.longestGapMs]), [['focus', 201, 100], ['terminal', 201, 100]])
const edge = await pairResult({ fault: 'edge-pulse' })
assert.equal(edge.coverage, 'complete')
assert.deepEqual(edge.exceededPhases, ['focus.warm@0'], 'A 200 ms pulse must survive an off-phase timer')
assert.equal(edge.measurements[0].longestObservationGapMs, 199.75)
const blind = await pairResult({ fault: 'blind-pulse' })
assert.equal(blind.coverage, 'missing', 'A 200 ms pulse hidden by collection time must not pass')
assert.deepEqual(blind.exceededPhases, [])
assert.deepEqual([blind.measurements[0].longestGapMs, blind.measurements[0].longestObservationGapMs], [199, 200.5])
const invalid = structuredClone(pair.evidence)
invalid.scenes[0].samples[50].workingSetKiB = null
const lost = original.evaluatePairedResources('rehearsal', false, invalid)
assert.equal(lost.coverage, 'missing')
assert.equal(lost.measurements[0].longestObservationGapMs, 200, 'An invalid point must not shorten the unobserved interval')
assert.deepEqual(lost.exceededPhases, ['focus.activity@5000'])
const reopened = await pairResult({ restart: true })
assert.equal(reopened.coverage, 'complete', reopened.issue ?? 'Original restart')
assert.deepEqual(reopened.evidence.continuity, pair.evidence.continuity)
assert.equal(reopened.evidence.restartInput.sequence, 5)
const long = await pairResult({ mode: 'long' })
assert.equal(long.coverage, 'complete', long.issue ?? 'Continuous pair')
assert.deepEqual(long.measurements.map(x => [x.validCount, x.windows.length]), [[27001, 45], [27001, 45]])
assert.deepEqual(long.exceededPhases, ['focus.warm@0'])
// Replay the same two 45-minute clocks with one background writer reduced
// to a single heartbeat per 10 s in the first 150 s of every 180 s cycle.
const sparse = { ...long.evidence, scenes: long.evidence.scenes.map(scene => ({
  ...scene, checkpoints: scene.checkpoints.map(point => {
    const span = point.dueMs % 180000
    const beats = 75 * Math.floor(point.dueMs / 180000) + Math.floor(Math.min(span, 150000) / 10000) +
      Math.floor(Math.max(0, span - 150000) / 500)
    const runs = point.runs.slice()
    runs[2] = { ...runs[2], outputBytes: scene.checkpoints[0].runs[2].outputBytes + beats * original.pairedHeartbeatBytes(2) }
    return { ...point, runs }
  })
})) }
const sparseResult = original.evaluatePairedResources('long', false, sparse)
assert.equal(sparseResult.coverage, 'missing')
assert.ok(sparseResult.measurements.every(result => !result.progress && result.covered))
assert.deepEqual(sparseResult.exceededPhases, long.exceededPhases)
const stalled = await pairResult({ fault: 'stall' })
assert.equal(stalled.coverage, 'missing')
assert.deepEqual(stalled.exceededPhases, pair.exceededPhases)
assert.equal((await pairResult({ fault: 'no-render' })).coverage, 'missing')
assert.equal((await pairResult({ restart: true, fault: 'lost' })).coverage, 'missing')
assert.equal((await pairResult({ restart: true, fault: 'draft' })).coverage, 'missing', 'The persisted draft alone is insufficient')
function pairedCases(evaluate) {
  const adjacent = structuredClone(pair.evidence)
  const terminal = adjacent.scenes[1]
  const firstRead = terminal.checkpoints[0].runs[0]
  assert.ok(firstRead.requestedAtMs > terminal.inputs[0].rawAtMs)
  firstRead.outputBytes = terminal.inputs[0].outputEnd
  const overlapping = terminal.checkpoints[3].runs[0]
  const burst = terminal.inputs[1]
  assert.equal(overlapping.requestedAtMs, burst.rawAtMs)
  assert.ok(overlapping.outputBytes < burst.outputEnd)
  assert.equal(evaluate('rehearsal', false, adjacent).coverage, 'complete', 'Equal cursor and concurrent request are valid')
  overlapping.returnedAtMs += 2
  burst.rawAtMs++
  assert.equal(evaluate('rehearsal', false, adjacent).coverage, 'complete', 'An overlapping status reply can precede the echo')
  firstRead.outputBytes--
  assert.equal(evaluate('rehearsal', false, adjacent).coverage, 'missing', 'A later primary request cannot rewind the confirmed echo')
  const boundary = structuredClone(pair.evidence)
  const phase = boundary.scenes[0].checkpoints
  const width = original.pairedHeartbeatBytes(3)
  const first = phase[0].runs[3].outputBytes
  phase[1].runs[3].outputBytes = first + 4 * width
  phase[2].runs[3].outputBytes = first + 6 * width
  assert.equal(evaluate('rehearsal', false, boundary).coverage, 'complete', 'Allow both incomplete end cycles')
  phase[2].runs[3].outputBytes--
  assert.equal(evaluate('rehearsal', false, boundary).coverage, 'missing', 'Check cumulative output over the entire phase')
  phase[2].runs[3].outputBytes++
  phase[1].runs[3].returnedAtMs = phase[2].runs[3].requestedAtMs - 10
  phase[1].runs[3].outputBytes = phase[2].runs[3].outputBytes
  assert.equal(evaluate('rehearsal', false, boundary).coverage, 'complete', 'A ten millisecond confirmed interval may have no new heartbeat')
  phase[1].runs[3].outputBytes++
  assert.equal(evaluate('rehearsal', false, boundary).coverage, 'missing', 'Even a short overlapping interval cannot rewind')

  const check = (change, reason) => {
    const data = structuredClone(pair.evidence)
    change(data)
    assert.equal(evaluate('rehearsal', false, data).coverage, 'missing', reason)
  }
  check(e => e.scenes.pop(), 'Both original scenes must be present')
  check(e => { e.scenes[1].scene = 'focus' }, 'Do not replay the first scene')
  check(e => { e.scenes[1].inputs[0].sentAtMs = 1 }, 'A second scene must start after the first')
  check(e => { e.scenes[0].inputs[1].sequence-- }, 'A previous input must not be credited')
  check(e => { e.scenes[0].inputs[0].inputAfter = 0 }, 'Raw echo without input progress')
  check(e => { e.scenes[1].inputs[0].inputBefore = 0 }, 'Input cursor reset between scenes')
  check(e => { e.scenes[0].inputs[1].inputBefore = 0 }, 'Input cursor reset during a scene')
  check(e => { e.scenes[1].checkpoints[0].runs[33].outputBytes = 262144 },
    'The last background Run cannot rewind between scenes')
  check(e => {
    const transition = e.scenes[0].samples.find(sample => sample.elapsedMs === 15000)
    transition.elapsedMs += 99
    transition.sampledAtMs += 99
    transition.collectionMs = 1
  }, 'The interval through collection across phase boundaries must be below 200 ms')
  check(e => { e.scenes[0].inputs[0].renderedAtMs = 100 }, 'Warm window before visible echo')
  check(e => { e.scenes[0].checkpoints[6].reader.issue = 'not visible' }, 'Hidden reader')
  check(e => {
    const checks = e.scenes[0].checkpoints
    checks.at(-1).runs[1].outputBytes = checks.at(-2).runs[1].outputBytes + 1
  }, 'One byte during recovery is not a complete heartbeat')
  check(e => { const checks = e.scenes[0].checkpoints; checks[7].runs[3].outputBytes = checks[6].runs[3].outputBytes },
    'A middle stall cannot hide between moving endpoints')
  check(e => {
    const checks = e.scenes[0].checkpoints
    checks[4].runs[2].outputBytes = checks[3].runs[2].outputBytes + original.pairedHeartbeatBytes(2)
  }, 'One isolated heartbeat during five seconds cannot pass')
  check(e => {
    for (const scene of e.scenes) scene.checkpoints.forEach(({ runs }, i) => {
      runs[2].outputBytes = scene.checkpoints[0].runs[2].outputBytes + i * original.pairedHeartbeatBytes(2)
    })
  }, 'One heartbeat per status read cannot sustain a rehearsal')
  check(e => {
    const { checkpoints, inputs } = e.scenes[0]
    const burst = inputs[1].outputEnd - inputs[1].outputStart
    checkpoints[4].runs[0].outputBytes = checkpoints[3].runs[0].outputBytes + burst
  }, 'The active burst cannot stand in for heartbeats')
  check(e => { e.scenes[0].samples[10].documentGeneration++ }, 'Must observe the same document')
  check(e => { e.scenes[0].samples.pop() }, 'Missing final recovery point')
  check(e => { e.restoredTabs = 0 }, 'Empty workface')
  assert.equal(evaluate('long', false, pair.evidence).coverage, 'missing', 'Short rehearsal cannot be promoted')
}
pairedCases(original.evaluatePairedResources)
const pairedMutants = [
  ["scenes[1]?.scene === 'terminal'", 'true', 'Do not replay'],
  ['input.sequence === sequence', 'true', 'previous input'],
  ['input.inputAfter > input.inputBefore', 'true', 'input progress'],
  ['input.inputBefore >= previous.inputAfter', 'true', 'Input cursor reset between scenes'],
  ['next.outputBytes >= input.outputEnd', 'true', 'later primary request'],
  ['0) > input.rawAtMs', '0) >= input.rawAtMs', 'concurrent request'],
  ['read.outputBytes >= floor', 'read.outputBytes >= 0', 'background Run cannot rewind'],
  ['gap + cost', 'gap', 'interval through collection'],
  ['longestObservationGapMs < PAIRED_PULSE_MS', 'longestObservationGapMs <= PAIRED_PULSE_MS', 'interval through collection'],
  ['input.renderedAtMs < end', 'true', 'visible echo'],
  ['inTime(check.reader)', 'true', 'Hidden reader'],
  ['windows.every(window => window.sustained)', 'true', 'cumulative output'],
  ['current.requestedAtMs - previous.returnedAtMs', 'current.requestedAtMs - previous.requestedAtMs', 'ten millisecond'],
  ['Math.ceil(elapsed / PAIRED_HEARTBEAT_MS) - 2', 'Math.ceil(elapsed / PAIRED_HEARTBEAT_MS) - 1', 'incomplete end cycles'],
  ['bytes -= Math.max(0, to - from)', 'bytes -= 0', 'active burst'],
  ['evidence.restoredTabs === PAIRED_TAB_COUNT', 'true', 'Empty workface']
]
for (const [before, after, assertion] of pairedMutants) {
  assert.equal(budget.split(before).length, 2)
  const mutated = await loadPolicy(budget.replace(before, after))
  assert.throws(() => pairedCases(mutated.evaluatePairedResources), { name: 'AssertionError', message: new RegExp(assertion) })
}

await verifyRepresentativeResourcePair(options => measurePair(measure, options))
await import('./verify-private-resource-bootstrap.mjs')

const root = JSON.parse(await read('../../../package.json'))
const desktop = JSON.parse(await read('../package.json'))
assert.match(root.scripts['test:resources'], /measure:desktop/u)
assert.match(desktop.scripts['measure:desktop'], /measure-desktop-resources\.mjs/u)
console.log(`Representative resource budget and product wiring passed. ${mutants.length + samplerMutants.length + pairedMutants.length + 4} source mutants were rejected.`)
