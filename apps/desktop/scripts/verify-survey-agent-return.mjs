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
  ['skip-drawable-native-sync', main, 'this.synchronizeDrawablePage(lease.entry, capture.source)', 'void capture.source']
]
const receipt = { passed: false, sources, tests: [], native: null }
try {
  for (const entry of [null, ...cases]) {
    const name = entry?.[0] ?? 'green', report = resolve(evidence, name + '.json'), loaded = resolve(evidence, name + '.loaded.jsonl')
    const env = { ...process.env, SURVEY_RETURN_LOADED: loaded }
    delete env.SURVEY_RETURN_MUTATION
    if (entry) env.SURVEY_RETURN_MUTATION = JSON.stringify({ file: entry[1], before: entry[2], after: entry[3] })
    const args = ['node_modules/vitest/vitest.mjs', 'run', '--config', 'apps/desktop/scripts/fixtures/survey-agent-return/vitest.config.mts', '--reporter=json', '--outputFile=' + report]
    if (entry) args.push('-t', 'hide revokes capture before|playable first frame|former reader revocation|prepares a never-selected|physical capture parent|passive drawable source')
    const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
    writeFileSync(resolve(evidence, name + '.log'), (result.stdout ?? '') + (result.stderr ?? ''))
    assert.ifError(result.error)
    const tests = JSON.parse(readFileSync(report, 'utf8'))
    const assertions = tests.testResults.flatMap(suite => suite.assertionResults).filter(test => test.status !== 'pending')
    assert.ok(assertions.length >= 3 && tests.testResults.every(suite => suite.assertionResults.length > 0), 'Actual consumers must collect and run')
    const bindings = readFileSync(loaded, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.ok(bindings.some(binding => binding.file === (entry?.[1] ?? stage) && binding.original === sources[entry?.[1] ?? stage] && binding.mutated === Boolean(entry)), 'Exact production Source must actually load')
    if (entry) {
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
  const native = spawnSync(process.execPath, ['apps/desktop/scripts/fixtures/survey-agent-return/probe.mjs', '--arm-response-race'], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  writeFileSync(resolve(evidence, 'native.log'), (native.stdout ?? '') + (native.stderr ?? ''))
  assert.ifError(native.error)
  const summary = JSON.parse(native.stdout.trim().split('\n').at(-1))
  receipt.native = summary
  assert.equal(native.status, 0)
  assert.equal(JSON.parse(readFileSync(resolve(summary.evidence, 'receipt.json'), 'utf8')).passed, true)
  assert.deepEqual(Object.fromEntries(Object.keys(sources).map(file => [file, hash(file)])), sources, 'Verification never edits production Source')
  receipt.passed = true
} catch (error) { receipt.failure = { name: error.name, message: error.message }; process.exitCode = 1 }
writeFileSync(resolve(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
console.log(JSON.stringify({ evidence: relative(root, evidence), passed: receipt.passed, failure: receipt.failure }))
