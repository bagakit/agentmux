import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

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
const rendererPid = 18
function samples(durationMs, rss = 870_000) {
  return Array.from({ length: durationMs / 200 + 1 }, (_, index) => ({
    elapsedMs: index * 200, documentPid: rendererPid, documentGeneration: 0,
    workingSetKiB: rss
  }))
}
const evidence = {
  hostMemoryBytes: 16 * 1024 ** 3, rendererPid, documentGenerationChanges: 0,
  fixtureRevision: 5, restoredTabs: 430, restoredRegions: 430, restoredWorkspaces: 3,
  restoredRuns: Array.from({ length: 6 }, (_, index) => ({ runId: `run-${index}`, pid: 100 + index,
    seededOutputBytes: 263_000, warmStartOutputBytes: 300_000, warmOutputBytes: 400_000, finalOutputBytes: 600_000 })),
  visibleRunId: 'run-0', warmInputEcho: true, burstOutputBytes: 263_000, activityFinishedMs: 6200,
  alternateRunId: 'run-2', alternateInputEcho: true, returnedInputEcho: true,
  warm: samples(warmMs), activity: samples(activityMs)
}

function check(evaluate) {
  const result = evaluate(evidence)
  assert.equal(result.status, 'passed')
  assert.equal(result.capacity.status, 'matched')
  assert.equal(evaluate({ ...evidence, hostMemoryBytes: 48 * 1024 ** 3 }).capacity.status, 'unmatched')
  assert.equal(evaluate({ ...evidence, warm: samples(warmMs, 1024 ** 2), activity: samples(activityMs, 1536 * 1024) }).status, 'passed')
  assert.equal(evaluate({ ...evidence, warm: samples(warmMs, 1024 ** 2 + 1) }).status, 'budget-exceeded', 'Warm excess must fail')
  const peak = samples(activityMs)
  peak[5].workingSetKiB = 1536 * 1024 + 1
  assert.equal(evaluate({ ...evidence, activity: peak }).status, 'budget-exceeded', 'A single real activity peak must fail')
  assert.equal(evaluate({ ...evidence, restoredTabs: 4 }).status, 'coverage-missing', 'A lightweight workface must not pass')
  const inactive = structuredClone(evidence)
  inactive.restoredRuns[1].warmStartOutputBytes = inactive.restoredRuns[1].warmOutputBytes
  assert.equal(evaluate(inactive).status, 'coverage-missing', 'Idle background Runs must not pass')
  assert.equal(evaluate({ ...evidence, burstOutputBytes: 0 }).status, 'coverage-missing')
  assert.equal(evaluate({ ...evidence, activityFinishedMs: activityMs + 500 }).status, 'coverage-missing', 'Actions beyond the measured window must not pass')
  assert.equal(evaluate({ ...evidence, warm: [] }).status, 'coverage-missing')
  assert.equal(evaluate({ ...evidence, warm: samples(warmMs - 800) }).status, 'coverage-missing')
  const missingWorkingSet = samples(warmMs)
  missingWorkingSet[6].workingSetKiB = null
  assert.equal(evaluate({ ...evidence, warm: missingWorkingSet }).status, 'coverage-missing')
  missingWorkingSet[6].workingSetKiB = 900_000.5
  assert.equal(evaluate({ ...evidence, warm: missingWorkingSet }).status, 'coverage-missing')
  const changedDocument = samples(warmMs)
  changedDocument[6].documentPid++
  assert.equal(evaluate({ ...evidence, warm: changedDocument }).status, 'coverage-missing', 'A missing original document PID cut must not pass')
  const reloadedDocument = samples(warmMs)
  reloadedDocument[6].documentGeneration++
  assert.equal(evaluate({ ...evidence, warm: reloadedDocument }).status, 'coverage-missing', 'A same-PID document reload must not pass')
  assert.equal(evaluate({ ...evidence, documentGenerationChanges: 1 }).status, 'coverage-missing', 'Navigation between windows must not pass')
}

check(original.evaluateRepresentativeResourceBudget)
const mutants = [
  ['diagnostic-only budget', 'maxWorkingSetKiB > limitKiB', 'false', 'Warm excess'],
  ['small topology', 'restoredTabs === REPRESENTATIVE_TAB_COUNT', 'restoredTabs > 0', 'lightweight workface'],
  ['idle originals', 'run.warmOutputBytes > run.warmStartOutputBytes', 'run.warmOutputBytes >= run.warmStartOutputBytes', 'Idle background Runs'],
  ['active interval does not cover switch', 'activityFinishedMs <= (activity.at(-1)?.elapsedMs ?? 0)', 'true', 'Actions beyond the measured window'],
  ['Renderer change', 'documentPid === rendererPid && ', '', 'original document PID cut'],
  ['same-PID reload', 'documentGeneration === 0 && ', '', 'same-PID document reload']
]
for (const [name, before, after, assertion] of mutants) {
  assert.equal(budget.split(before).length, 2, `Source mutation must change precisely one branch: ${name}`)
  const mutated = await loadPolicy(budget.replace(before, after))
  assert.throws(() => check(mutated.evaluateRepresentativeResourceBudget), { name: 'AssertionError', message: new RegExp(assertion) }, name)
}

const sampleSource = [declaration(measure, 'rendererWorkingSetKiB'), declaration(measure, 'sampleWindow')].join('\n')
async function checkSampler(source) {
  const sampleWindow = new AsyncFunction('app', 'delay', 'performance', 'REPRESENTATIVE_SAMPLE_INTERVAL_MS',
    transpile(source) + '\nreturn sampleWindow')
  const metric = (pid, type, workingSetSize) => ({ pid, type, memory: { workingSetSize } })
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
  assert.deepEqual(collected.slice(0, 2), [
    { elapsedMs: 0, documentPid: rendererPid, documentGeneration: 0, workingSetKiB: 900_000 },
    { elapsedMs: 200, documentPid: rendererPid + 1, documentGeneration: 0, workingSetKiB: 1_000_000 }
  ], 'Keep only the exact Renderer sample')
  assert.deepEqual(collected.slice(2), [
    { elapsedMs: 400, documentPid: rendererPid + 2, documentGeneration: 1, workingSetKiB: null },
    { elapsedMs: 600, documentPid: rendererPid + 3, documentGeneration: 1, workingSetKiB: null },
    { elapsedMs: 800, documentPid: rendererPid + 4, documentGeneration: 1, workingSetKiB: null }
  ], 'Reject duplicate, wrong-role and missing Renderer rows')
}

await checkSampler(sampleSource)
const samplerMutants = [
  ['candidate.pid !== documentPid', 'candidate.type === "Browser"', 'Keep only the exact Renderer sample'],
  ['if (renderer) return null', 'if (renderer) break', 'Reject duplicate, wrong-role and missing Renderer rows'],
  ['renderer && /^(?:Tab|Renderer)$/i.test(renderer.type)', 'renderer', 'Reject duplicate, wrong-role and missing Renderer rows'],
  ['workingSetKiB: rendererWorkingSetKiB(documentPid)', 'workingSetKiB: rendererWorkingSetKiB(documentPid), metrics: app.getAppMetrics()', 'Keep only the exact Renderer sample']
]
for (const [before, after, assertion] of samplerMutants) {
  assert.equal(sampleSource.split(before).length, 2, 'Expected one Renderer sampler mutation target')
  await assert.rejects(() => checkSampler(sampleSource.replace(before, after)), { name: 'AssertionError', message: new RegExp(assertion) })
}

const fixture = 'private-fixture.json'
const reportPath = 'private-report.json'
const outcome = { status: 'budget-exceeded', evidence: { rendererPid } }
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
assert.doesNotThrow(() => admitReport({ representative: { status: 'passed' } }))
assert.throws(() => admitReport(receipt), /budget-exceeded/u)
assert.throws(() => admitReport(null), /coverage-missing/u)

const harnessMain = declaration(harness, 'main')
async function runHarnessMain(source, status, argv = []) {
  const receipts = []
  const events = []
  const noIo = async () => {}
  const initializeResourceWorkbench = async () => {}
  const options = {
    execFileAsync: async () => ({ stdout: 'fixture-source' }),
    readFile: async () => JSON.stringify({ source: {}, product: {}, support: {}, binaries: [] }),
    access: noIo, chmod: noIo, mkdir: noIo, writeFile: noIo, rm: noIo, assertProbePathsRemoved: noIo,
    exerciseReceiptlessDaemonCleanup: noIo, assertRepresentativeResult: admitReport,
    inspectRuntimeApplicationPayload: async root => { assert.equal(root, 'root'); return 'published-closure' },
    materializeRuntimePayload: async (closure, root) => {
      assert.equal(closure, 'published-closure'); assert.equal(root, 'private-app'); events.push('staged')
    },
    loadResourceWorkbenchFixture: async () => ({ initializeResourceWorkbench }),
    runStage: async (stage, _identity, run) => {
      assert.equal(stage.initializeResourceWorkbench, initializeResourceWorkbench)
      events.push(stage.representative ? 'representative' : 'diagnostic')
      run.report = stage.representative ? { representative: { status } } : { schema: 'diagnostic-report' }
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
for (const status of ['passed', 'budget-exceeded', 'coverage-missing']) {
  const published = await runHarnessMain(harnessMain, status)
  assert.deepEqual(published.events, ['staged', 'diagnostic', 'representative'])
  assert.deepEqual(published.receipts[0]?.harness?.requestedScenarios, ['diagnostic', 'representative'])
  assert.equal(published.receipts[0]?.representative?.status, status)
  if (status === 'passed') assert.equal(published.error, null)
  else assert.equal(published.error?.errors.length, 1, 'The published gate must fail for ' + status)
}
const representativeOnly = await runHarnessMain(harnessMain, 'budget-exceeded', ['--representative-only'])
assert.deepEqual(representativeOnly.events, ['staged', 'representative'])
assert.deepEqual(representativeOnly.receipts[0]?.harness?.requestedScenarios, ['representative'])
assert.equal(representativeOnly.error?.errors.length, 1, 'A standalone representative scenario must still enforce its budget')
const runnerBoundary = 'try { assertRepresentativeResult(representative.report) } catch (error) { failures.push(error) }'
assert.equal(harnessMain.split(runnerBoundary).length, 2)
const removedExitGate = await runHarnessMain(harnessMain.replace(runnerBoundary, ''), 'budget-exceeded')
assert.equal(removedExitGate.receipts[0]?.representative?.status, 'budget-exceeded')
assert.equal(removedExitGate.error, null, 'Without the source gate, the same failure would exit green')

const root = JSON.parse(await read('../../../package.json'))
const desktop = JSON.parse(await read('../package.json'))
assert.match(root.scripts['test:resources'], /measure:desktop/u)
assert.match(desktop.scripts['measure:desktop'], /measure-desktop-resources\.mjs/u)
console.log(`Representative resource budget and product wiring passed. ${mutants.length + samplerMutants.length + 1} source mutants were rejected.`)
