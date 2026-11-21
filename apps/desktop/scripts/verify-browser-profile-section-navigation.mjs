import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'agentmux-profile-sections-'))
const config = 'apps/desktop/test/browser-profile-section-navigation.config.mts'
const title = 'keeps every Profile tool reachable through local section navigation'

function run(mutant) {
  const label = mutant ?? 'baseline'
  const reportPath = join(output, `${label}.json`)
  const loadedPath = join(output, `${label}.loaded.ndjson`)
  const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', config, '--reporter=json', `--outputFile=${reportPath}`], {
    cwd: root, encoding: 'utf8', env: { ...process.env,
      AGENTMUX_PROFILE_SECTION_LOADED: loadedPath,
      ...(mutant ? { AGENTMUX_PROFILE_SECTION_MUTANT: mutant } : {}) }
  })
  assert.ok(!result.error && !result.signal, `${label} completes\n${result.stdout}\n${result.stderr}`)
  assert.ok(existsSync(reportPath), `${label} writes its report\n${result.stdout}\n${result.stderr}`)
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  assert.equal(report.numPassedTests + report.numFailedTests, 1, `${label} executes only the navigation test\n${result.stdout}\n${result.stderr}`)
  const assertions = report.testResults.flatMap(file => file.assertionResults).filter(test => test.status !== 'skipped')
  assert.equal(assertions.length, 1)
  assert.equal(assertions[0].title, title)
  const loaded = readFileSync(loadedPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(loaded.length, 1, `${label} loads the production owner once`)
  if (!mutant) {
    assert.equal(result.status, 0, `baseline passes\n${result.stdout}\n${result.stderr}`)
    assert.equal(report.numFailedTests, 0)
    assert.equal(assertions[0].status, 'passed')
    assert.equal(loaded[0].mutation, null)
  } else {
    assert.notEqual(result.status, 0, `mutation fails semantically\n${result.stdout}\n${result.stderr}`)
    assert.equal(report.numFailedTests, 1)
    assert.equal(assertions[0].status, 'failed')
    assert.equal(loaded[0].mutation, mutant)
    assert.notEqual(loaded[0].source, loaded[0].loaded)
  }
  return { label, exit: result.status, total: assertions.length, failed: report.numFailedTests }
}

function runAdjacent() {
  const reportPath = join(output, 'adjacent.json')
  const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', config,
    'apps/desktop/test/browser-profiles-settings.test.tsx', 'apps/desktop/test/browser-profile-bookmarks-ui.test.tsx', 'apps/desktop/test/browser-profile-cookie-files-ui.test.tsx',
    '--testNamePattern', '^(?!.*(?:deletion|delete confirmation)).*', '--reporter=json', `--outputFile=${reportPath}`], { cwd: root, encoding: 'utf8' })
  assert.ok(!result.error && !result.signal, `adjacent suite completes\n${result.stdout}\n${result.stderr}`)
  assert.ok(existsSync(reportPath), `adjacent suite writes its report\n${result.stdout}\n${result.stderr}`)
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  assert.equal(result.status, 0, `adjacent suite passes\n${result.stdout}\n${result.stderr}`)
  assert.equal(report.numTotalTests, 80)
  assert.equal(report.numPassedTests, 75)
  assert.equal(report.numPendingTests, 5, 'Only the five stale Delete Profile deletion cases are excluded')
  assert.equal(report.numFailedTests, 0)
  return { total: report.numTotalTests, passed: report.numPassedTests, excludedStaleDeletion: report.numPendingTests, failed: 0 }
}

try {
  const receipt = { schema: 'agentmux.browser-profile-section-navigation.v1', baseline: run(), wrongTarget: run('wrong-target'), adjacent: runAdjacent() }
  console.log(JSON.stringify(receipt, null, 2))
} finally {
  rmSync(output, { recursive: true, force: true })
}
