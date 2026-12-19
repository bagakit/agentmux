import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { runProbeProcess, listProbeProcesses } from './probe-process.mjs'
import { aliases, browserInstalledDependency, desktopRequire, root } from './fixtures/settings-connections/environment.mjs'

const inbox = process.argv.includes('--inbox')
const guide = !inbox && process.argv.includes('--source-guide')
const scenario = inbox ? 'human-inbox' : 'conversation-channels'
const fixture = resolve(root, 'apps/desktop/scripts/fixtures', scenario)
const evidence = resolve(root, '.local/conversation-channels/runs', randomUUID())
const temporary = await mkdtemp(resolve(tmpdir(), 'amux-conversation-channels-'))
await mkdir(evidence, { recursive: true })
const sha = value => createHash('sha256').update(value).digest('hex')
const receipt = { passed: false, captureOnly: guide || inbox || process.argv.includes('--capture-only'), aestheticReview: 'not-performed',
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), mutations: [], inputs: {} }
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
try {
  for (const file of ['verify-conversation-channels.mjs', ...['entry.tsx', 'main.cjs', ...(inbox ? ['native-sample.mjs'] : ['vitest.config.mts']), 'index.html'].map(name => 'fixtures/' + scenario + '/' + name)]) {
    const path = 'apps/desktop/scripts/' + file
    receipt.inputs[path] = sha(await readFile(resolve(root, path)))
  }
  for (const mode of receipt.captureOnly ? [] : [
    { name: 'normal' },
    { name: 'catalog', pattern: 'catalog:' },
    { name: 'conversation', pattern: 'in-app conversation' },
    { name: 'native', pattern: 'visited Host instance and draft' },
    { name: 'lark', pattern: 'discovers Lark from Agent Connectors' },
    { name: 'restored' }
  ]) {
    const directory = resolve(evidence, mode.name); await mkdir(directory)
    const output = resolve(directory, 'results.json'), lines = []
    const args = [desktopRequire.resolve('vitest/vitest.mjs'), 'run', '--config', resolve(fixture, 'vitest.config.mts'), '--reporter=json', '--outputFile', output]
    if (mode.pattern) args.push(mode.name === 'lark' ? 'apps/desktop/test/connector-mod-discovery.test.tsx'
      : 'apps/desktop/test/settings-connections.test.tsx', '--testNamePattern', mode.pattern)
    const execution = await runProbeProcess(process.execPath, args, { cwd: root, temporaryRoot: temporary, env: { ...env,
      AGENTMUX_CHANNELS_EVIDENCE: directory, AGENTMUX_CHANNELS_MUTANT: mode.pattern ? mode.name : 'baseline' },
      // Source-mode runs load Desktop, the Host and the compiled CLI in a cold process.
      // The assertion timeout stays in Vitest. This watchdog only recovers a stuck child.
      timeoutMs: 180000, onLine: line => lines.push(line) })
    await writeFile(resolve(directory, 'test.log'), lines.join('\n'))
    assert.equal(execution.timedOut, false, 'The ' + mode.name + ' probe did not finish. No assertion result is available.')
    const result = JSON.parse(await readFile(output, 'utf8'))
    if (!mode.pattern) assert.equal(execution.exitCode, 0, lines.join('\n'))
    const loaded = (await readFile(resolve(directory, 'loaded-source.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
    const applied = loaded.filter(item => item.applied)
    assert.ok(loaded.length > 0, 'Actual nonempty production source load')
    if (mode.pattern) {
      assert.equal(execution.exitCode, 1); assert.equal(result.numFailedTests, 1)
      assert.equal(applied.length, 1)
      assert.notEqual(applied[0].original, applied[0].consumed)
      const failures = result.testResults.flatMap(test => test.assertionResults ?? []).filter(test => test.status === 'failed')
      assert.equal(failures.length, 1)
      assert.match(failures[0].failureMessages.join('\n'), /AssertionError|expected .*to /u)
      receipt.mutations.push({ mode: mode.name, passed: false, assertionRED: true, applied, failures })
    } else {
      assert.ok(result.numPassedTests > 0); assert.equal(applied.length, 0)
      receipt.mutations.push({ mode: mode.name, passed: true, tests: result.numPassedTests })
    }
  }
  const { build } = await import(pathToFileURL(desktopRequire.resolve('vite')).href)
  const compiled = resolve(evidence, 'compiled')
  await build({ configFile: false, root: fixture, base: './', logLevel: 'error', worker: { format: 'es' },
    resolve: { alias: aliases }, define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'bind-conversation-channel-renderer', enforce: 'pre', resolveId: browserInstalledDependency,
      transform(code, id) {
        const file = id.split('?')[0]
        if (file.startsWith(root + '/') && !file.includes('/node_modules/')) receipt.inputs[relative(root, file)] = sha(code)
      } }], build: { target: 'esnext', outDir: compiled, emptyOutDir: true } })
  receipt.compiled = Object.fromEntries(await Promise.all((await readdir(compiled, { recursive: true })).filter(name => /\.(?:html|js|css)$/u.test(name))
    .map(async name => [name, sha(await readFile(resolve(compiled, name)))])))
  if (guide) {
    // The Vite transform sees a module string for images. Bind the actual bytes too.
    const art = 'packages/client-ui/brand/illustrations/concepts/human-source-map.avif'
    const digest = sha(await readFile(resolve(root, art)))
    const output = (await readdir(compiled, { recursive: true })).find(name => /human-source-map-.*\.avif$/u.test(name))
    assert.ok(output)
    assert.equal(sha(await readFile(resolve(compiled, output))), digest)
    receipt.inputs[art] = digest
    receipt.compiled[output] = digest
  }
  if (inbox) {
    const { nativeSample } = await import('./fixtures/human-inbox/native-sample.mjs')
    const sample = await nativeSample()
    const identity = 'packages/connectors/dist/.agentmux-build-identity.json'
    receipt.inputs[identity] = sha(await readFile(resolve(root,identity)))
    await writeFile(resolve(temporary, 'native-sample.json'), JSON.stringify(sample))
  }
  const visual = resolve(evidence, 'visual'); await mkdir(visual)
  const lines = []
  const execution = await runProbeProcess(desktopRequire('electron'), [resolve(fixture, 'main.cjs'), resolve(compiled, 'index.html'), temporary, visual, ...(guide ? ['source-guide'] : [])],
    // The whole set of light/dark captures shares one watchdog. Each interaction keeps its own deadline.
    { cwd: root, temporaryRoot: temporary, env, timeoutMs: 180000, onLine: line => lines.push(line) })
  await writeFile(resolve(visual, 'capture.log'), lines.join('\n'))
  const render = JSON.parse(await readFile(resolve(visual, 'render.json'), 'utf8'))
  assert.equal(execution.exitCode, 0, JSON.stringify(render.failure)); assert.equal(render.passed, true)
  assert.deepEqual([...render.frames].sort(), guide
    ? ['route', 'detail', 'hint', 'retention', 'range'].flatMap(view => ['dark', 'light'].flatMap(theme =>
        [1380, 520].map(width => view + '-' + theme + '-' + width + '.png'))).sort()
    : inbox ? [
        'footer', 'conversations', 'saved-search', 'timeline', 'sender', 'sender-long', 'native-search', 'native-content', 'author',
        'native-panel', 'native-profile', 'native-reference',
        'thread', 'thread-import', 'thread-reopened', 'matches', 'search-first', 'searching', 'search-retry', 'search', 'context',
        'archive', 'archive-edits', 'archive-context', 'archive-files', 'media-return', 'archive-long', 'archive-last-context', 'latest', 'earlier',
        'metadata', 'details', 'import', 'retry', 'restored', 'mixed', 'delayed', 'account', 'directory', 'collect', 'collected',
        'preview-loading', 'preview-saving', 'preview-failed', 'image-saving', 'image-save-failed',
        'gallery-collapsed', 'gallery-expanded', 'gallery-second', 'gallery-third', 'gallery-first', 'gallery-returned'
      ].flatMap(view => ['dark','light'].flatMap(theme =>
        [1360, 1028, 480].map(width => view + '-' + theme + '-' + width + '.png'))).sort()
    : ['draft-check-wide.png', 'draft-check-light-wide.png', 'draft-restored-wide.png', 'draft-restored-light-wide.png', 'overview-wide.png', 'overview-connectors.png', 'connector-picker.png', 'conversation-wide.png', 'mobile-wide.png', 'lark-wide.png', 'lark-original-unknown.png', 'conversation-narrow.png', 'mobile-narrow.png', 'lark-narrow.png',
    ...['automation', 'automation-hooks', ...['group', 'mention', 'direct', 'off', 'light'].map(name => 'automation-preview-' + name), 'automation-target', 'automation-delegation-on', 'automation-delegation-off', 'automation-progress', 'automation-continuation', 'automation-check-in', 'agent-directory', 'human-directory', 'account-default', 'account-custom', 'account-cli', 'account-cli-light', 'account-cli-setup', 'human-directory-light', 'source-ready', 'source-ready-light', 'source-cli', 'source-cli-light', 'source-search', 'source-search-light', 'source-keep', 'source-keep-light', 'source-saved', 'source-saved-light', 'source-change', 'source-manual', 'source-setup', 'source-setup-light', 'source-edit', 'source-backfill', 'source-history', 'source-history-light', 'context-retention', 'context-retention-light', 'context-grant-cli', 'context-grant', 'context-grant-on', 'context-grant-on-light', 'context-approval', 'context-approval-light', 'context-disclose', 'context-confirm', 'context-lookup', 'context-lookup-unknown', 'context-lookup-revoked', 'context-revoke', 'context-revoke-light',
      ...['batch-hooks', 'batch-confirm', 'collect-feedback', 'document-grant', 'document-hook', 'document-rule', 'background-source', 'document-source', 'human-lark', 'human-lark-cli', 'human-slack', 'context-access', 'context-sources', 'sources-selected', 'sources-batch', 'sources-confirm', 'sources-multiple', 'sources-saved', 'source-label', 'source-grant', 'context-subscriptions', 'context-sharing',
        'profile-sharing', 'batch-bottom', 'sharing-activity', 'hook-activity', 'hook-choices', 'hook-save', 'grant-saved', 'grant-paused'].flatMap(page => [page, page + '-light'])].flatMap(page => [page + '-wide.png', page + '-narrow.png'])].sort())
  receipt.render = render
  receipt.images = Object.fromEntries(await Promise.all(render.frames.map(async image => [image, sha(await readFile(resolve(visual, image)))])))
  assert.ok(Object.keys(receipt.inputs).length > 0)
  receipt.passed = true
} catch (error) {
  receipt.failure = { name: error.name, message: error.message, stack: error.stack }
  throw error
} finally {
  receipt.cleanup = { remaining: await listProbeProcesses(-1, temporary) }
  assert.deepEqual(receipt.cleanup.remaining, [])
  await rm(temporary, { recursive: true, force: true })
  await writeFile(resolve(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
  await writeFile(resolve(root, '.local/conversation-channels', inbox ? 'latest-inbox.json' : guide ? 'latest-source-guide.json' : 'latest.json'), JSON.stringify({ evidence, receipt: resolve(evidence, 'receipt.json') }, null, 2))
  console.log(JSON.stringify({ passed: receipt.passed, evidence }))
}
