import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), mode = process.argv[2]
const expectedCount = mode === '--restore' ? 28 : 95, testConfig = mode === '--restore' ? 'storage-restore.config.mts' : 'storage-recovery-capture.config.mts'
assert.ok(['--capture', '--restore'].includes(mode), 'Select one exact backup owner gate')
if (process.argv.includes('--verify-existing-proof')) {
  const { readdir } = await import('node:fs/promises')
  const base = join(root, '.local/reliability-fixes/backup')
  let proof
  for (const name of (await readdir(base)).sort().reverse()) {
    try { const value = JSON.parse(await readFile(join(base, name, 'verification.private.json'), 'utf8')); if (value.verdict === 'pass' && value.scope === mode) { proof = value; break } } catch {}
  }
  assert.ok(proof && Object.keys(proof.sourceHashes ?? {}).length > 20 && Object.keys(proof.verificationHashes ?? {}).length >= 8, 'A complete actual-source proof is required')
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  for (const [path, hash] of Object.entries({ ...proof.sourceHashes, ...proof.verificationHashes })) assert.equal(digest(await readFile(isAbsolutePath(path) ? path : join(root, path))), hash, 'Loaded bearing bytes changed: ' + path)
  assert.equal(proof.nodeVersion, process.version); console.log('Exact existing ' + mode + ' actual-source proof verified'); process.exit(0)
}
function isAbsolutePath(path) { return path.startsWith('/') }
process.umask(0o077)
const evidence = join(root, '.local/reliability-fixes/backup', new Date().toISOString().replaceAll(/[:.]/gu, '-') + '-' + process.pid)
await mkdir(evidence, { recursive: true, mode: 0o700 })
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_')))
const receipt = { verdict: 'running', scope: mode, startedAt: new Date().toISOString(), phases: [], sourceHashes: {}, verificationHashes: {}, nodeVersion: process.version }
function run(args, overrides = {}) {
  const result = spawnSync(process.execPath, args, { cwd: root, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 180_000, maxBuffer: 4 * 1024 * 1024 })
  assert.equal(result.error, undefined, 'The selected gate must actually finish')
  return result
}
async function tests(label, mutation, pattern, config = testConfig, focusedCount) {
  const output = join(evidence, label + '.private.json'), loads = join(evidence, label + '.loads.private.ndjson'), dependencies = join(evidence, label + '.dependencies.private.ndjson'), cold = join(evidence, label + '.cold.private.ndjson')
  for (const path of [loads, dependencies, cold]) await writeFile(path, '', { mode: 0o600 })
  const selected = mutation && mode === '--capture' && config === testConfig
    ? [pattern === 'idle journal databases' ? 'storage-recovery-idle.test.ts' : 'storage-recovery-capture.test.ts'] : []
  const result = run(['node_modules/vitest/vitest.mjs', 'run', ...selected, '--configLoader', 'runner', '--config', 'packages/core/test/' + config,
    '--reporter=json', '--outputFile', output, ...(pattern ? ['-t', pattern] : [])], { AGENTMUX_BACKUP_MUTATION: mutation ?? '', AGENTMUX_BACKUP_SOURCE_LOADS: loads, AGENTMUX_TEST_RECEIPT_SOURCE_LOADS: cold, AGENTMUX_BACKUP_DEPENDENCY_LOADS: dependencies, NODE_OPTIONS: [env.NODE_OPTIONS ?? '', '--import=' + pathToFileURL(join(root, 'packages/core/scripts/helpers/recovery-dependency-proof.mjs')).href].join(' ').trim() })
  await writeFile(join(evidence, label + '.log'), result.stdout + result.stderr, { mode: 0o600 })
  const report = JSON.parse(await readFile(output, 'utf8')), failures = report.testResults.flatMap(suite => suite.assertionResults ?? []).filter(test => test.status === 'failed')
  const sources = (await readFile(loads, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  for (const source of sources) {
    assert.ok(['packages/core/src/', 'packages/providers/src/'].some(directory => source.path.startsWith(join(root, directory))), 'Actual current owner source only')
    assert.equal(sha(await readFile(source.path)), source.diskSHA256, 'A loaded owner must not change under the proof')
    receipt.sourceHashes[source.path.slice(root.length + 1)] = source.diskSHA256
  }
  for (const path of [dependencies, cold]) for (const row of (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line))) {
    if (!row.path.startsWith(root + '/') || row.path.includes('/.vite-temp/')) continue
    assert.equal(sha(await readFile(row.path)), row.sha256, 'An actual cold/dependency source changed under the proof')
    receipt.sourceHashes[row.path.slice(root.length + 1)] = row.sha256
  }
  for (const name of ['agent-session-store.ts', 'storage-recovery.ts', 'storage-snapshot.ts', 'storage-recovery-sources.ts']) assert.ok(sources.some(source => source.path === join(root, 'packages/core/src', name)), 'The actual owner must be consumed: ' + name)
  const nativeIdentity = ['reread-native-identities', 'reuse-rewritten-native-identity', 'accept-unqualified-native-cut'].includes(mutation)
  if (mode === '--capture' && ((!mutation && config === testConfig) || nativeIdentity)) {
    for (const path of ['core/src/providers/native-session-catalog-files.ts', 'core/src/native-jsonl-history-reader.ts',
      'providers/src/codex/native-catalog.ts', 'providers/src/claude/native-catalog.ts'])
      assert.ok(sources.some(source => source.path === join(root, 'packages', path)), 'Native owner source was not loaded: ' + path)
  }
  if (mutation) {
    if (nativeIdentity) assert.equal(failures.length, 2, 'Both native identity cases must reject this mutation')
    assert.equal(result.status, 1)
    assert.ok(failures.length > 0 && !(report.numRuntimeErrorTestSuites ?? 0), 'A nonempty business assertion kills the mutant')
    assert.ok(failures.every(failure => failure.failureMessages.some(message => /AssertionError|promise resolved|expected /isu.test(message)) &&
      !failure.failureMessages.some(message => /timed out|Failed to resolve|mutation anchor changed/isu.test(message))), 'No setup failure may masquerade as a causal rejection')
    assert.ok(sources.some(source => source.mutation === mutation), 'The bearing source mutation actually executed')
  } else {
    assert.equal(result.status, 0, result.stdout + result.stderr)
    if (focusedCount === undefined) assert.equal(report.numTotalTests, expectedCount)
    assert.equal(report.numPassedTests, focusedCount ?? expectedCount)
    assert.equal(report.numFailedTests, 0); assert.equal(report.success, true)
  }
  receipt.phases.push({ label, mutation: mutation ?? null, exitCode: result.status, passed: report.numPassedTests, failed: report.numFailedTests, output, loads, dependencies, cold })
  const count = focusedCount ?? expectedCount
  console.log(label + ': ' + (mutation ? 'business mutation rejected' : count + '/' + count + ' passed'))
  return report
}
try {
  const baseline = await tests('baseline')
  const variants = mode === '--restore' ? [
    ['reorder-original-receipt', 'imports exact offline SQLite'],
    ['restore-trust-preflight', 'keeps historical source grants inert'], ['restore-trust-publication', 'keeps historical source grants inert'],
    ['republish-lost-point', 'keeps a lost publication ACK unknown'], ['spatial-default-after-loss', 'missing primary topology unknown'],
    ['spatial-ignore-newer-point', 'refuses an old topology point'], ['spatial-owner-unenrolled', 'two cold SDK Unix CLI'], ['headless-empty-after-recovery', 'refuses Headless empty initialization'],
    ['read-unrelated-artifacts', 'without reading an unrelated native artifact'], ['same-path-no-sync', 'lost target directory ACK'], ['operation-rebind', 'rejects another generation'],
    ['discard-input-hold', 'restores only prepared held bytes'], ['omit-operation-pin', 'pins an admitted operation'],
    ['skip-input-settlement', 'imports exact offline SQLite'], ['accept-changed-manifest', 'pins an admitted operation'],
    ['restore-permission-bypass', 'serves real typed Unix SDK'], ['operation-without-lock', 'serializes two original owners']
  ] : [
    ['accept-unqualified-native-cut', 'rejects a foreign native snapshot'],
    ['lose-registration-cleanup', 'switch back to manual mode during registration'],
    ['default-automatic-capture', 'independent of timers'], ['arm-source-change', 'independent of timers'],
    ['arm-manual-capture', 'independent of timers'], ['republish-on-maintenance-error', 'does not republish a healthy'],
    ['recopy-idle-journals', 'idle journal databases'], ['journal-observation-as-version', 'idle journal databases'],
    ['ignore-journal-sidecars', 'idle journal databases'],
    ['lose-first-notification', 'first dirty notification'], ['frequent-stall-retry', 'backs off repeatedly stalled'],
    ['repeat-subscription-gap', 'bounds subscription gaps'], ['hide-member-gap', 'bounds subscription gaps'],
    ['miss-reattached-source', 'bounds subscription gaps'],
    ['reopen-live-watches', 'keeps asynchronous journal watch'], ['repeat-async-watch-failure', 'keeps asynchronous journal watch'],
    ['miss-partial-watch-recovery', 'rechecks a recovered journal root'],
    ['ignore-native-digest-work', 'charges every completed digest'], ['pending-replaces-native-binding', 'coalesces repeated native'],
    ['ignore-session-digest-work', 'coalesces large Session'], ['skip-session-pending', 'coalesces large Session'],
    ['ignore-message-digest-work', 'coalesces message journal'], ['join-unrelated-journal', 'paces a dirty message journal'],
    ['prune-published-receipt', 'keeps the published receipt'],
    ['pending-replaces-session-cut', 'racing Session receipt'], ['alternate-pending-cuts', 'joins staggered dirty cuts'],
    ['ignore-partial-digest-work', 'limits native digest deferral'],
    ['repeat-multigib-cuts', 'paces multi-GiB'], ['hasten-multigib-join', 'joins staggered dirty cuts'],
    ['ignore-failed-publication-reads', 'charges completed reads when generation'],
    ['cap-paid-read-at-retry', 'keeps paid multi-GiB'], ['delay-unrelated-source', 'keeps paid multi-GiB'],
    ['omit-post-check-headroom', 'rechecks space after SQLite verification'],
    ['ignore-automatic-reserve', 'rechecks space after SQLite verification'],
    ['propagate-automatic-space-error', 'rechecks space after SQLite verification'],
    ['drop-online-reserve', 'reclaims abandoned preparations on the affected SQLite retry'],
    ['ignore-rechecked-bytes', 'charges every completed digest'], ['drop-racing-cohort', 'retries a changed native cohort'],
    ['publish-idle-cut', 'keeps the previous cut on a notification'], ['repeat-slow-source', 'paces expensive successful sources'],
    ['read-manifests-twice', 'charges retention object checks'], ['sqlite-default-steps', 'bounds synchronous volume checks'],
    ['rehash-shared-references', 'shared recovery object'], ['ignore-object-size', 'shared recovery object'],
    ['probe-repeated-references', 'charges retention object checks'], ['ignore-concurrent-disk-use', 'yields SQLite staging'],
    ['invalidate-verified-session-cut', 'original automatic Session snapshot'],
    ['lose-concurrent-session-write', 'original automatic Session snapshot'],
    ['check-automatic-as-explicit', 'original automatic Session snapshot'],
    ['hash-large-on-host', 'hashes a large cut'], ['partial-database', 'full original physical database'], ['hold-save-lock', 'ordinary saving continues'],
    ['recopy-unrelated', 'only changed owners'], ['expire-only-member', 'unrelated permanent gap'],
    ['weak-manifest-ack', 'strict manifest directory'], ['accept-corrupt-object', 'never becomes a verified member'],
    ['format-rebind', 'cannot select file-format'], ['native-subject-rebind', 'native backup qualification'],
    ['forget-cohort-frontier', 'Grok retains the whole'], ['scan-application-data', 'scan only the composing owner'],
    ['forget-missing-native-stream', 'Grok resolves the original'], ['rescan-native-members', 'Grok retains the whole'],
    ['use-ambient-grok-profile', 'Grok resolves the original'],
    ['skip-staging-reclamation', 'reclaims a killed capture'], ['staging-without-lock', 'reclaims a killed capture'],
    ['backup-consumes-reserve', 'before backup yields to low headroom'], ['retain-source-staging-until-publication', 'before starting the next'],
    ['forget-capacity-gapped-source', 'resumes a capacity-gapped original source'],
    ['reclaim-selected-import', 'offline original selected through an alias'], ['follow-replaced-staging-root', 'substituted staging root'],
    ['defer-interrupted-reclamation', 'reclaims a killed capture'],
    ['skip-cold-recovery-maintenance', 'cold automatic maintenance'], ['sweep-every-notification', 'cold automatic maintenance'],
    ['forget-deferred-cleanup', 'cold automatic maintenance'],
    ['leak-failed-source-links', 'reclaims new links'], ['sweep-failed-source-collisions', 'reclaims new links'],
    ['skip-empty-inventory-sync', 'empty generation directory'],
    ['skip-unpublished-object-reclamation', 'reclaims an unpublished object'], ['prune-without-restore-references', 'reclaims an unpublished object'],
    ['sweep-on-watch-limit', 'a failed source watch stays visible'],
    ['ignore-source-space-gap', 'reclaims abandoned preparations on the affected SQLite retry'],
    ['sweep-on-unrelated-retry', 'reclaims abandoned preparations on the affected SQLite retry'],
    ['prune-before-manifest-sync', 'reclaims an unpublished object'],
    ['keep-interrupted-preparation', 'reclaims only unadmitted restore preparations'], ['keep-failed-preparation', 'reclaims only unadmitted restore preparations'],
    ['retain-complete-stage', 'completed restore preparation'], ['drop-stage-before-receipt-sync', 'completed restore preparation'],
    ['drop-unrelated-stage', 'completed restore preparation'], ['drop-stage-before-final-save', 'completed restore preparation'],
    ['reclaim-preparation-with-receipt', 'reclaims only unadmitted restore preparations'], ['clog-backup-with-abandoned-preparation', 'reclaims only unadmitted restore preparations']
  ]
  if (mode === '--capture') {
    const results = baseline.testResults.flatMap(suite => suite.assertionResults)
    const identities = [2, 8].map(count => results.find(test => test.meta?.benchmark?.['nativeIdentity-' + count])?.meta.benchmark['nativeIdentity-' + count])
    assert.ok(identities.every(sample => sample), 'Both native identity costs must be reported')
    if (identities.every(sample => sample.qualified)) variants.push(
      ['reread-native-identities', 'reuses native transcript identities'],
      ['reuse-rewritten-native-identity', 'reuses native transcript identities']
    )
    const snapshot = results
      .find(test => test.meta?.benchmark?.sessionSnapshot)?.meta.benchmark.sessionSnapshot
    assert.ok(snapshot, 'Session snapshot costs must be reported')
    if (snapshot.qualified) variants.push(
      ['recopy-automatic-session', 'original automatic Session snapshot'],
      ['race-private-split', 'pending extent split'],
      ['leave-live-extents-shared', 'original automatic Session snapshot'],
      ['rewrite-session-clone', 'original automatic Session snapshot'],
      ['invalidate-separated-cut', 'during private extent separation'],
      ['hold-session-clone-lock', 'admits a second Store write after'],
      ['ignore-session-clone-generation', 'admits a second Store write before'],
      ['abandon-interrupted-session-lock', 'admits a second Store write after']
    )
  }
  if (mode === '--capture') {
    const coverage = 'storage-recovery-coverage.config.mts'
    const reuse = 'storage-recovery-session-reuse.config.mts'
    const retention = 'storage-recovery-retention.config.mts'
    await tests('ordinary-retention', null, 'keeps only the newest ordinary point|retires the former default', retention, 2)
    await tests('recovery-status', null, 'most recent complete point|preserves missing native history|offline import visible', retention, 4)
    variants.push(['keep-removed-status', 'most recent complete point', retention],
      ['reuse-offline-import', 'offline import visible', retention],
      ['hide-import-on-observation', 'offline import visible', retention],
      ['backup-default-two', 'keeps only the newest ordinary point', retention],
      ['backup-break-rollback', 'keeps only the newest ordinary point', retention],
      ['backup-retain-second', 'retires the former default', retention],
      ['backup-shrink-confirmed', 'retires the former default', retention])
    await tests('verification-costs', null,
      'charges actual Session object reads|charges cold retirement|paces a rechecked source|recovers after an unselected Session|keeps the pending Session retry deadline', reuse, 9)
    variants.push(['lose-fallback-retry', 'recovers after an unselected Session.*RECOVERY_SPACE_UNAVAILABLE', reuse],
      ['move-pending-retry', 'keeps the pending Session retry deadline', reuse],
      ['permanent-cooldown', 'recovers after an unselected Session.*EIO', reuse],
      ['skip-carry-cost', 'charges actual Session object reads during carry', reuse],
      ['skip-publication-cost', 'charges actual Session object reads during .*publication', reuse],
      ['misattribute-retirement', 'charges cold retirement', reuse],
      ['skip-verification-delay', 'paces a rechecked source', reuse],
      ['slide-verification-delay', 'paces a rechecked source', reuse],
      ['wake-unselected', 'paces a rechecked source', reuse])
    variants.push(['forget-overdue-history', 'keeps an expired maintenance deadline', coverage],
      ['reject-replaced-object', 'rechecks the replacement inode once', coverage],
      ['capture-after-disposal', 'runs a queued full capture only', coverage])
    if (process.platform === 'darwin') await tests('native-optimization', null, 'explicit native optimization', coverage, 9)
    if (process.platform === 'darwin') variants.push(
      ['rescan-optimization-catalog', 'bounds metadata probes', coverage],
      ['skip-optimization-donor', 'joins independent retained versions', coverage],
      ['lose-cold-history', 'rediscovers older private history', coverage],
      ['ignore-older-database', 'superseded private Session database', coverage],
      ['starve-history', 'advances retained history before', coverage],
      ['skip-archived-prefix', 'shares only a verified archived prefix after append', coverage],
      ['trust-archive-growth', 'shares only a verified archived prefix after rewrite', coverage],
      ['trust-unproven-sharing', 'requires physical sharing after truncation', coverage],
      ['freeze-prefix-miss', 'reconsiders a prefix mismatch', coverage],
      ['unbounded-failed-prefix', 'bounds a failed prefix proof', coverage],
      ['freeze-sharing-status', 'rechecks transient sharing', coverage],
      ['retry-useless-compression', 'avoids repeating a no-gain', coverage],
      ['skip-history-sharing', 'shares a reused original on APFS', coverage],
      ['trust-cached-history-path', 'without reopening a previously reused Provider path', coverage],
      ['leave-history-backlog', 'drains retained objects without new captures', coverage])
    variants.push(['no-independent-coverage', 'keeps a whole independent source', retention],
      ['split-coupled-source', 'keeps a whole independent source', retention],
      ['rehash-cold-inventory', 'limits cold automatic retirement', coverage],
      ['trust-cold-replacement', 'limits cold automatic retirement', coverage],
      ['renew-unbound-consent', 'does not renew one-off consent', coverage],
      ['lose-gap-carrier', 'observation tied with a complete source', coverage],
      ['trust-retiring-cohort', 'checks only the replacing cohort', coverage],
      ['rehash-unrelated-groups', 'checks only the replacing cohort', coverage],
      ['trust-joint-coverage', 'limits cold automatic retirement', coverage],
      ['drop-legacy-selection', 'requires an explicit legacy selection', coverage],
      ['ignore-legacy-intent', 'through Unix retention with a missing or mismatched Session database.*missing-proof', coverage])
    variants.push(['latest-point-gaps-only', 'across an offline Session import|source gap through omissions', retention])
    variants.push(['retain-covered-peer', 'narrows a published supplement', coverage],
      ['drop-native-binding-proof', 'original native bindings through Unix.*match\\)', coverage],
      ['ignore-native-cut-rebind', 'original native bindings through Unix.*newer-native', coverage],
      ['skip-retention-witness-binding', 'original native bindings through Unix.*between-sources', coverage])
  }
  for (const [mutation, pattern, config] of variants) await tests('mutation-' + mutation, mutation, pattern, config)
  await tests('restored')
  const paths = ['native-file-clone.ts', 'storage-recovery.ts', 'storage-recovery-compression.ts', 'storage-snapshot.ts', 'storage-backup-scheduler.ts', 'storage-recovery-check-worker.ts', 'storage-recovery-sources.ts', 'agent-session-store.ts', 'agent-creation-authority.ts',
    'headless-runtime.ts', 'client.ts', 'agent-provider.ts', 'native-creation-admission.ts',
    'native-jsonl-history-reader.ts', 'providers/native-session-catalog-files.ts', 'providers/codex.ts', 'providers/claude-native-sources.ts',
    'providers/execution-environment.ts', 'providers/grok-history.ts']
  for (const path of paths) receipt.sourceHashes['packages/core/src/' + path] = sha(await readFile(join(root, 'packages/core/src', path)))
  for (const path of ['packages/providers/src/native-catalog-services.ts', 'packages/providers/src/claude/native-catalog.ts', 'packages/providers/src/codex/native-catalog.ts',
    'packages/providers/src/grok/native-history.ts', 'packages/providers/src/grok/home.ts']) {
    receipt.sourceHashes[path] = sha(await readFile(join(root, path)))
  }
  const verificationPaths = ['packages/core/scripts/helpers/recovery-dependency-proof.mjs','packages/core/scripts/verify-recovery-backup.mjs', 'packages/core/test/storage-recovery-capture.config.mts', 'packages/core/test/storage-restore.config.mts', 'packages/core/test/storage-recovery-capture.test.ts', 'packages/core/test/storage-recovery-idle.test.ts', 'packages/core/test/storage-restore.test.ts', 'packages/core/test/helpers/prompt-receipt-source-loader.mjs', 'packages/core/test/helpers/storage-recovery-source-cli.ts', 'packages/core/test/helpers/storage-recovery-staging-writer.mjs', 'packages/core/test/helpers/prompt-receipt-reader.mjs', 'packages/core/test/helpers/prompt-receipt-process.ts', 'packages/core/test/helpers/storage-spatial-reader.mjs', process.execPath]
  if (mode === '--capture') verificationPaths.push('packages/core/test/storage-recovery-session-reuse.config.mts', 'packages/core/test/storage-recovery-session-reuse.test.ts',
    'packages/core/test/storage-recovery-coverage.config.mts', 'packages/core/test/storage-recovery-coverage.test.ts',
    'packages/core/test/storage-recovery-compaction-lifecycle.test.ts', 'packages/core/test/storage-recovery-session-witness.test.ts')
  if (mode === '--capture') verificationPaths.push('packages/core/test/storage-recovery-retention.config.mts', 'packages/core/test/storage-recovery-retention.test.ts')
  for (const path of verificationPaths) receipt.verificationHashes[path] = sha(await readFile(isAbsolutePath(path) ? path : join(root, path)))
  receipt.verdict = 'pass'
} catch (error) { receipt.verdict = 'fail'; receipt.failure = error.stack ?? String(error); process.exitCode = 1 }
finally {
  receipt.endedAt = new Date().toISOString()
  const output = join(evidence, 'verification.private.json'); await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
  console.log('evidence: ' + output)
  if (receipt.failure) console.error(receipt.failure)
}
