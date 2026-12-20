import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const base = join(root, '.local/storage-recovery-retention-settings')
mkdirSync(base, { recursive: true, mode: 0o700 })
const evidence = mkdtempSync(join(base, 'run-'))
const cases = []
const frontend = 'apps/desktop/test/vitest.storage-recovery-retention-settings.config.mts'
const protocol = 'packages/core/test/vitest.storage-recovery-rpc.config.mts'
const sourceFiles = ['apps/desktop/src/renderer/src/components/settings/modules/diagnostics-recovery.tsx',
  'apps/desktop/src/renderer/src/components/settings/WorkbenchRecoverySettingsPane.tsx',
  'apps/desktop/src/renderer/src/components/settings/RecoveryRetentionSettings.tsx', 'apps/desktop/src/main/runtime-controller.ts',
  'apps/desktop/src/main/ipc.ts', 'apps/desktop/src/preload/index.ts']
const sourceDigests = Object.fromEntries(sourceFiles.map(path => [path, createHash('sha256').update(readFileSync(join(root, path))).digest('hex')]))
const desktopTest = 'opens the real settings result and confirms only the exact reviewed recovery points'

function run(label, config, mutation, target) {
  const reportPath = join(evidence, label + '.json'), loadPath = join(evidence, label + '.sources.ndjson')
  const env = { ...process.env, ...(config === frontend ? { AGENTMUX_RETENTION_SETTINGS_LOADS: loadPath,
    AGENTMUX_RETENTION_SETTINGS_MUTATION: mutation?.id ?? '' } : { AGENTMUX_RECEIPT_SOURCE_LOADS: loadPath,
    AGENTMUX_STORAGE_RPC_MUTANT: mutation ? JSON.stringify(mutation) : '' }) }
  const result = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config, '--reporter=json',
    '--outputFile=' + reportPath, ...(target ? ['-t', target] : [])], { cwd: root, env, encoding: 'utf8', timeout: 90_000, maxBuffer: 6 * 1024 * 1024 })
  writeFileSync(join(evidence, label + '.log'), result.stdout + result.stderr, { mode: 0o600 })
  assert.equal(result.error, undefined)
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  const executed = report.testResults.flatMap(file => file.assertionResults).filter(test => ['passed', 'failed'].includes(test.status))
  assert.ok(executed.length, `${label} executed tests`)
  const failed = executed.filter(test => test.status === 'failed')
  const sources = readFileSync(loadPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  if (config === frontend) for (const path of sourceFiles) {
    const source = sources.find(entry => entry.path === path)
    assert.ok(source, path)
    if (!source.mutation) assert.equal(source.sourceSHA256, sourceDigests[path], `${path} stayed at the bound shipping source`)
  }
  if (mutation) {
    assert.equal(result.status, 1)
    assert.ok(sources.some(source => source.mutation === mutation.id), `${label} loaded its mutated shipping source`)
    assert.ok(failed.some(test => test.fullName.includes(target) && test.failureMessages.some(message => message.includes('AssertionError'))), `${label} must fail its behavior assertion`)
  } else { assert.equal(result.status, 0, failed.flatMap(test => test.failureMessages).join('\n') + result.stdout + result.stderr); assert.equal(failed.length, 0) }
  cases.push({ label, passed: executed.length - failed.length, failed: failed.length })
  console.log(label + (mutation ? ' rejected the mutation' : ' passed'))
}

console.log(`Recovery retention settings evidence: ${evidence}`)
run('desktop', frontend)
run('bypass-confirmation', frontend, { id: 'bypass-confirmation' }, desktopTest)
run('discard-host-fence', frontend, { id: 'discard-host-fence' }, desktopTest)
run('omit-retention-reasons', frontend, { id: 'omit-retention-reasons' }, 'reads the reasons for extra points in the unchanged window only on request')
run('desktop-restored', frontend)
run('core', protocol)

const path = join(root, 'packages/core/src/public-rpc-service.ts'), file = join(evidence, 'confirm-alternate-plan.ts')
const original = readFileSync(path, 'utf8')
const anchor = "await owner.retentionApply(input as StorageRecoveryParamsMap['storage.retention.apply'])"
assert.equal(original.split(anchor).length, 2)
writeFileSync(file, original.replace(anchor, "await owner.retentionApply({ ...input as StorageRecoveryParamsMap['storage.retention.apply'], planHash: 'f'.repeat(64) })"), { mode: 0o600 })
try {
  run('confirm-alternate-plan', protocol, { id: 'confirm-alternate-plan', path, file, diskSHA256: createHash('sha256').update(original).digest('hex') },
    'reviews and applies recoverable history through the real source CLI and Unix owner')
} finally { rmSync(file) }
run('core-restored', protocol)
writeFileSync(join(evidence, 'verification.json'), JSON.stringify({ passed: true, sourceDigests, cases }, null, 2) + '\n', { mode: 0o600 })
