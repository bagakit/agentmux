import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, relative } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const evidence = resolve(root, '.artifacts/survey-agent-return/verification', randomUUID())
mkdirSync(evidence, { recursive: true })
const stage = 'apps/desktop/src/renderer/src/components/BrowserPresentationStage.tsx'
const hash = file => createHash('sha256').update(readFileSync(resolve(root, file))).digest('hex')
const main = 'apps/desktop/src/main/browser-view-manager.ts'
const shield = 'apps/desktop/src/main/browser-native-input-shield.ts'
const contracts = 'apps/desktop/src/shared/contracts.ts'
const sources = Object.fromEntries([stage, main, shield, contracts].map(file => [file, hash(file)]))
const cases = [
  ['lose-original-revocation', stage, 'armingRevocations.current?.set(event.captureId, event.reason)', 'void event.captureId'],
  ['confirm-before-first-frame', stage, "if (media.captureId) media.receivedFrame(media.captureId)", 'void media.captureId'],
  ['lose-current-reader', stage, "media.capturePhase !== 'idle' || !current", 'true || !current'],
  ['close-before-frame', main, "if (ack.outcome !== 'ready') this.finishPresentationCapturePreparation(capture)", 'this.finishPresentationCapturePreparation(capture)'],
  ['use-logical-shield-parent', main, 'new BrowserNativeInputShield(page, () => this.nativeParentForView(page)', 'new BrowserNativeInputShield(page, () => this.windowForView(page)'],
  ['mask-missing-page', shield, "if (pageIndex < 0) throw new Error('The original Browser native parent is not attached')", 'void pageIndex'],
  ['reuse-index-before-reorder', shield, 'host.contentView.addChildView(this.view, index + 1)', 'host.contentView.addChildView(this.view, pageIndex + 1)'],
  ['skip-drawable-native-sync', main, 'this.synchronizeDrawablePage(lease.entry, capture.source)', 'void capture.source'],
  ['resize-first-agent-page', main, 'this.agentOwnsInput(lease.entry) ? capture.source.getBounds() : { ...lease.geometry.bounds }', '{ ...lease.geometry.bounds }'],
  ['resize-agent-layout-host', main, 'if (entry.visible || entry.inputLeaseId || this.agentOwnsInput(entry)) return', 'if (entry.visible || entry.inputLeaseId) return']
]
const presentationFiles = ['apps/desktop/test/browser-presentation-resource.test.ts', 'apps/desktop/test/browser-presentation-selection.test.tsx']
const executionPattern = 'synchronizes the original policy once|synchronizes after initial document readiness|retains the original program and reports a native synchronization'
const units = [
  { name: 'green', file: stage, files: presentationFiles },
  { name: 'execution-policy', file: main, files: ['apps/desktop/test/browser-initial-document.test.ts'], pattern: executionPattern },
  ...cases.map(([name, file, before, after]) => ({ name, file, mutation: { file, before, after }, files: presentationFiles,
    pattern: 'hide revokes capture before|playable first frame|former reader revocation|prepares a never-selected|physical capture parent|passive drawable source|first passive Agent page|explicit layout host only' })),
  { name: 'lose-native-sync-warning', file: main, files: ['apps/desktop/test/browser-initial-document.test.ts'], pattern: executionPattern,
    mutation: { file: main, before: 'operation.warning = appendWarning(operation.warning, nativePolicyWarning)', after: 'void nativePolicyWarning' } }
]
const receipt = { passed: false, sources, tests: [], native: null, agentFirstNative: null, executionSyncMutation: null }
try {
  for (const entry of units) {
    const { name, mutation } = entry, report = resolve(evidence, name + '.json'), loaded = resolve(evidence, name + '.loaded.jsonl')
    const env = { ...process.env, SURVEY_RETURN_LOADED: loaded }
    delete env.SURVEY_RETURN_MUTATION
    if (mutation) env.SURVEY_RETURN_MUTATION = JSON.stringify(mutation)
    const args = ['node_modules/vitest/vitest.mjs', 'run', '--config', 'apps/desktop/scripts/fixtures/survey-agent-return/vitest.config.mts', ...entry.files, '--reporter=json', '--outputFile=' + report]
    if (entry.pattern) args.push('-t', entry.pattern)
    const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
    writeFileSync(resolve(evidence, name + '.log'), (result.stdout ?? '') + (result.stderr ?? ''))
    assert.ifError(result.error)
    const tests = JSON.parse(readFileSync(report, 'utf8'))
    const assertions = tests.testResults.flatMap(suite => suite.assertionResults).filter(test => test.status === 'passed' || test.status === 'failed')
    assert.ok(assertions.length >= 3 && tests.testResults.every(suite => suite.assertionResults.length > 0), 'Actual consumers must collect and run')
    const bindings = readFileSync(loaded, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.ok(bindings.some(binding => binding.file === entry.file && binding.original === sources[entry.file] && binding.mutated === Boolean(mutation)), 'Exact production Source must actually load')
    if (mutation) {
      assert.notEqual(result.status, 0)
      assert.ok(assertions.some(test => test.status === 'failed' && test.failureMessages.some(message => message.includes('AssertionError'))), 'A behavior assertion must bear this mutation')
    } else {
      assert.equal(result.status, 0)
      assert.equal(tests.numFailedTests, 0)
    }
    receipt.tests.push({ name, passed: tests.numPassedTests, failed: tests.numFailedTests, report: relative(root, report), reportHash: hash(report) })
  }
  // The private Native producer reuses Main, preload and the original Stage.
  // Its packet states the pixel/protocol boundary; it does not certify the installed App.
  for (const variant of [{ key: 'native', args: [] }, { key: 'agentFirstNative', args: ['--agent-first'] },
    { key: 'executionSyncMutation', args: ['--agent-first', '--http-only'], mutation: {
      file: main, before: 'observingView.webContents.setBackgroundThrottling(observingView.webContents.getBackgroundThrottling())', after: 'void observingView'
    } }]) {
    const env = { ...process.env }
    delete env.SURVEY_RETURN_MUTATION
    if (variant.mutation) env.SURVEY_RETURN_MUTATION = JSON.stringify(variant.mutation)
    const native = spawnSync(process.execPath, ['apps/desktop/scripts/fixtures/survey-agent-return/probe.mjs', '--arm-response-race', ...variant.args], { cwd: root, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
    writeFileSync(resolve(evidence, variant.key + '.log'), (native.stdout ?? '') + (native.stderr ?? ''))
    assert.ifError(native.error)
    const summary = JSON.parse(native.stdout.trim().split('\n').at(-1))
    receipt[variant.key] = summary
    const proof = JSON.parse(readFileSync(resolve(summary.evidence, 'receipt.json'), 'utf8'))
    if (variant.mutation) {
      assert.notEqual(native.status, 0)
      assert.equal(proof.sources[main], sources[main])
      assert.notEqual(proof.loadedSources[main], sources[main], 'The actual Native consumer loads the changed production owner')
      assert.ok(proof.native.protocols.some(row => row.failure?.message.includes('original CSS viewport, draft and caret') &&
        row.failure.stack.includes('AssertionError')), 'Removing execution synchronization must break the real CSS viewport assertion')
    } else {
      assert.equal(native.status, 0)
      assert.equal(proof.passed, true)
    }
  }
  assert.deepEqual(Object.fromEntries(Object.keys(sources).map(file => [file, hash(file)])), sources, 'Verification never edits production Source')
  receipt.passed = true
} catch (error) { receipt.failure = { name: error.name, message: error.message }; process.exitCode = 1 }
writeFileSync(resolve(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
console.log(JSON.stringify({ evidence: relative(root, evidence), passed: receipt.passed, failure: receipt.failure }))
