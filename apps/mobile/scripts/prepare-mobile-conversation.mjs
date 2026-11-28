#!/usr/bin/env node
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  'delivery-correction': { type: 'boolean' },
  'mutation-and-callers': { type: 'boolean' },
  help: { type: 'boolean' }
} })
if (values.help) {
  console.log('Usage: node apps/mobile/scripts/prepare-mobile-conversation.mjs [--mutation-and-callers] [--delivery-correction]\nPrepares local Mobile conversation evidence. Physical-phone acceptance is separate.')
  process.exit(0)
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const mobile = join(root, 'apps/mobile')
const correction = values['delivery-correction']
const evidenceRoot = join(root, '.tmp/agentmux-private-mobile-client/mobile-conversation', ...(correction ? ['delivery-correction'] : []))
const ts = createRequire(import.meta.url)(join(root, 'node_modules/typescript/lib/typescript.js'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const coreSource = join(root, 'packages/core/src')
const coreEntries = ['agent-prompt-condition.ts', 'session-user-messages.ts']
async function copyableCoreInputs() {
  const inputs = new Map()
  const options = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true }
  async function visit(path) {
    if (inputs.has(path)) return
    const source = await readFile(path, 'utf8')
    if (path.startsWith(coreSource + '/')) inputs.set(path, source)
    if (path.endsWith('.json')) return
    // Keep the runtime dependency closure of the tested Core leaves and the mounted fixture.
    const { outputText } = ts.transpileModule(source, { fileName: path, compilerOptions: options })
    for (const { fileName } of ts.preProcessFile(outputText, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue
      const target = ts.resolveModuleName(fileName, path, options, ts.sys).resolvedModule?.resolvedFileName
      if (target?.startsWith(coreSource + '/')) await visit(target)
    }
  }
  for (const name of coreEntries) await visit(join(coreSource, name))
  await visit(join(mobile, 'test/conversation-fixture.tsx'))
  return inputs
}
async function files(directory) {
  const result = []
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name)
    if (item.isDirectory()) result.push(...await files(path))
    else if (item.isFile()) result.push(path)
  }
  return result.sort()
}
async function bindings(coreInputs) {
  const paths = [
    ...await files(join(mobile, 'src/conversation')), join(mobile, 'src/platform/browser.tsx'),
    ...['conversation-fixture.tsx', 'conversation-surface.test.tsx', 'conversation-browser.test.tsx'].map(path => join(mobile, 'test', path)),
    ...await files(join(root, 'packages/client-ui/src')),
    ...['package.json', 'vitest.config.ts', 'vite.config.ts', 'tsconfig.json'].map(path => join(mobile, path)),
    fileURLToPath(import.meta.url), join(root, 'test/fixture-values.mjs'),
    join(root, 'packages/client-ui/package.json'), join(root, 'packages/core/package.json'),
    ...coreInputs.keys(),
    ...['hosted', 'hosted-client', 'hosted-client-contract', 'hosted-value', 'client-event-publisher', 'errors',
      'agent-prompt-condition', 'session-user-messages', 'agent-message-render'].flatMap(name => [
        join(root, `packages/core/src/${name}.ts`), join(root, `packages/core/dist/${name}.js`)
      ]),
    ...(correction ? ['prompt-submission', 'client', 'agent-session-store'].map(name => join(root, `packages/core/src/${name}.ts`)) : [])
  ]
  return Object.fromEntries(await Promise.all(paths.map(async path => [relative(root, path), hash(await readFile(path))])))
}
function parse(path, bytes) { return ts.createSourceFile(path, bytes, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) }
function functionBody(path, bytes, name, replacement) {
  const source = parse(path, bytes)
  const declarations = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name && node.body)
  assert.equal(declarations.length, 1, `${name} mutation has one exact body`)
  const body = declarations[0].body
  return bytes.slice(0, body.getStart(source)) + replacement + bytes.slice(body.end)
}
function replaceOne(bytes, from, to) {
  const start = bytes.indexOf(from)
  assert(start >= 0 && bytes.indexOf(from, start + from.length) === -1, 'Mutation block is present once and nonempty')
  return bytes.slice(0, start) + to + bytes.slice(start + from.length)
}
const coreInputs = await copyableCoreInputs()
const before = await bindings(coreInputs)
await mkdir(evidenceRoot, { recursive: true })
const output = await mkdtemp(join(evidenceRoot, 'run-'))
const candidate = join(output, 'candidate')
console.log(`Local preparation evidence directory: ${relative(root, output)}`)
let result
try {
  // Only small owned source/config copies. Dependency and compiled-Core paths are readonly links;
  // no mutation writes into the active worktree, including during failure cleanup.
  await mkdir(join(candidate, 'apps/mobile'), { recursive: true })
  await mkdir(join(candidate, 'packages/client-ui'), { recursive: true })
  await mkdir(join(candidate, 'packages/core/src'), { recursive: true })
  await mkdir(join(candidate, 'test'), { recursive: true })
  await cp(join(root, 'test/fixture-values.mjs'), join(candidate, 'test/fixture-values.mjs'))
  await cp(join(mobile, 'src'), join(candidate, 'apps/mobile/src'), { recursive: true })
  await cp(join(mobile, 'test'), join(candidate, 'apps/mobile/test'), { recursive: true })
  await cp(join(root, 'packages/client-ui/src'), join(candidate, 'packages/client-ui/src'), { recursive: true })
  await cp(join(root, 'packages/client-ui/package.json'), join(candidate, 'packages/client-ui/package.json'))
  await cp(join(root, 'packages/core/package.json'), join(candidate, 'packages/core/package.json'))
  await cp(join(mobile, 'package.json'), join(candidate, 'apps/mobile/package.json'))
  await cp(join(mobile, 'vitest.config.ts'), join(candidate, 'apps/mobile/vitest.base.config.ts'))
  for (const [path, source] of coreInputs) {
    const input = relative(root, path)
    assert.equal(hash(source), before[input], `Copied source matches its bound bytes: ${input}`)
    const target = join(candidate, input)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, source)
  }
  for (const path of ['node_modules', 'apps/mobile/node_modules', 'packages/client-ui/node_modules', 'packages/core/node_modules', 'packages/core/dist']) {
    await symlink(join(root, path), join(candidate, path), 'dir')
  }
  const aliases = ['prompt-condition', 'session-user-messages'].map(name => ({ find: `@agentmux/core/${name}`,
    replacement: join(candidate, `packages/core/src/${name === 'prompt-condition' ? 'agent-prompt-condition' : name}.ts`) }))
  const resolveSource = join(root, 'packages/core/test/helpers/workspace-source-export.mjs')
  const config = join(candidate, 'apps/mobile/vitest.config.ts'), sourceProof = join(candidate, 'transformed.json')
  await writeFile(config, `import base from './vitest.base.config'\nimport { writeFileSync, readFileSync } from 'node:fs'\nimport { createHash } from 'node:crypto'\nimport { workspaceSourceExport } from ${JSON.stringify(resolveSource)}\nconst seen = new Map()\nexport default { ...base, resolve: { ...base.resolve, alias: ${JSON.stringify(aliases)} }, plugins: [...base.plugins, { name: 'mobile-source-proof', enforce: 'pre', resolveId(specifier) { if (specifier.startsWith('@agentmux/client-ui/')) return workspaceSourceExport(${JSON.stringify(candidate)}, specifier) }, transform(code,id) { const path=id.split('?')[0]; if(path.startsWith(${JSON.stringify(candidate + '/')}) && /\\.(ts|tsx)$/.test(path)) { seen.set(path.slice(${candidate.length + 1}),createHash('sha256').update(readFileSync(path)).digest('hex')); writeFileSync(${JSON.stringify(sourceProof)}, JSON.stringify(Object.fromEntries(seen))) } } }] }\n`)
  const baselineSuites = ['conversation-surface.test.tsx', 'conversation-browser.test.tsx']
  const run = async (name, pattern) => {
    const report = join(output, `${name}.json`)
    const args = [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config,
      ...baselineSuites.map(file => 'test/' + file), '--reporter=json', `--outputFile=${report}`]
    if (pattern) args.push(`--testNamePattern=${pattern}`)
    const child = spawnSync(process.execPath, args, { cwd: join(candidate, 'apps/mobile'), encoding: 'utf8', maxBuffer: 1024 * 1024 })
    await writeFile(join(output, `${name}.log`), (child.stdout ?? '') + (child.stderr ?? ''))
    if (child.error) throw child.error
    const value = JSON.parse(await readFile(report, 'utf8'))
    return { exit: child.status, value }
  }
  const selectedPattern = correction ? 'authoritative rejection|accepted payload|entirely unapplied|authoritative nonapplication' : undefined
  const baseline = await run('isolated-baseline', selectedPattern)
  assert.equal(baseline.exit, 0, 'Actual mounted baseline collected and passed')
  const requiredSuites = correction ? ['conversation-surface.test.tsx'] : baselineSuites
  for (const file of requiredSuites) {
    const path = join(candidate, 'apps/mobile/test', file)
    const suite = baseline.value.testResults.find(result => result.name === path)
    assert.ok(suite?.assertionResults.some(test => test.status === 'passed'), file + ' has passing mounted behavior')
  }
  const actualSource = JSON.parse(await readFile(sourceProof, 'utf8'))
  for (const [path, digest] of Object.entries(actualSource)) {
    if (Object.hasOwn(before, path)) assert.equal(digest, before[path], `${path} transformed from bound source bytes`)
  }
  const mutations = []
  let restored
  if (values['mutation-and-callers']) {
    const cases = correction ? [
      { name: 'prompt-phase-not-applied-is-not-whole-intent', path: 'apps/mobile/src/conversation/delivery.ts', pattern: 'accepted payload when only',
        mutate: (_path, bytes) => replaceOne(bytes,
          "if (detail === 'not_applied' && operation === 'interaction') return 'rejected'",
          "if (detail === 'not_applied' && (operation === 'interaction' || code === 'AGENT_PROMPT_INPUT_NOT_APPLIED')) return 'rejected'") },
      { name: 'pending-interaction-is-not-whole-intent', path: 'apps/mobile/src/conversation/delivery.ts', pattern: 'accepted payload when a pending interaction',
        mutate: (_path, bytes) => replaceOne(bytes,
          "? ['INVALID_AGENT_PROMPT', 'AGENT_PROMPT_CANCELLED', 'AGENT_PROMPT_SUBMISSION_BUSY', 'AGENT_TURN_END_UNCONFIRMED']",
          "? ['INVALID_AGENT_PROMPT', 'AGENT_PROMPT_CANCELLED', 'AGENT_PROMPT_SUBMISSION_BUSY', 'AGENT_TURN_END_UNCONFIRMED', 'AGENT_INTERACTION_PENDING']") }
    ] : [
      { name: 'unknown-is-not-rejection', path: 'apps/mobile/src/conversation/delivery.ts', pattern: 'sends one captured condition|accepted payload',
        mutate: (path, bytes) => functionBody(path, bytes, 'deliveryOutcome', "{ return 'rejected' }") },
      { name: 'late-receipt-original-draft', path: 'apps/mobile/src/conversation/use-mobile-prompt-controller.ts', pattern: 'binds a late .* receipt',
        mutate: (_path, bytes) => replaceOne(bytes, 'clearOriginalText(original)\n    local.save()',
          "drafts.current.set(JSON.stringify(['draft', current.current.agentSessionId]), '')\n    local.save()") },
      { name: 'native-window-nonempty', path: 'apps/mobile/src/conversation/MobileConversationSurface.tsx', pattern: 'retains native source order',
        mutate: (_path, bytes) => replaceOne(bytes, 'records={reading.projection?.records ?? []} originalRecords={reading.projection?.originalRecords ?? []}', 'records={[]} originalRecords={[]}') },
      { name: 'semantic-reference-source-leaf', path: 'packages/client-ui/src/lib/composer-semantic-reference.ts', pattern: 'sends one captured condition',
        mutate: (path, bytes) => functionBody(path, bytes, 'expandSemanticReferences', '{ return draft }') },
      { name: 'original-sdk-condition-source', path: 'packages/core/src/agent-prompt-condition.ts', pattern: 'sends one captured condition',
        mutate: (path, bytes) => functionBody(path, bytes, 'agentPromptCondition', '{ return { expectedRun: { ...session.run }, afterSubmissionId: null } }') },
      { name: 'cold-draft-and-intent-hydration', path: 'apps/mobile/src/conversation/local-drafts.ts', pattern: 'durable draft|unconfirmed original permission',
        mutate: (_path, bytes) => replaceOne(bytes,
          'const savedDrafts = value.drafts, savedAttempts = value.attempts, savedResponses = value.responses',
          'const savedDrafts = [], savedAttempts = [], savedResponses = []') },
      { name: 'unreadable-draft-byte-preservation', path: 'apps/mobile/src/conversation/local-drafts.ts', pattern: 'unreadable original draft bytes',
        mutate: (_path, bytes) => "import { DEVICE_WORKFACE_KEY } from '../recovery/device-storage-lock'\n" +
          replaceOne(bytes, 'if (snapshot.issue) {', 'if (snapshot.issue) { localStorage.removeItem(DEVICE_WORKFACE_KEY)\n') },
      { name: 'unmounted-original-receipt', path: 'apps/mobile/src/conversation/use-mobile-prompt-controller.ts', pattern: 'durable draft',
        mutate: (_path, bytes) => replaceOne(bytes, 'const confirmPrompt = (key: string, original: PromptAttempt) => {\n    if (!mounted.current || attempts.current.get(key) !== original) return',
          'const confirmPrompt = (key: string, original: PromptAttempt) => {\n    if (attempts.current.get(key) !== original) return') },
      { name: 'remove-mounted-conversation', path: 'apps/mobile/src/conversation/MobileConversationSurface.tsx', pattern: 'preserves an editable draft',
        mutate: (path, bytes) => functionBody(path, bytes, 'MobileConversationSurface', '{ return null }') }
    ]
    for (const item of cases) {
      const path = join(candidate, item.path), original = await readFile(path, 'utf8')
      await writeFile(path, item.mutate(item.path, original))
      const red = await run(`mutation-${item.name}`, item.pattern)
      const failures = red.value.testResults.flatMap(suite => suite.assertionResults
        .filter(test => test.status === 'failed' && test.failureMessages.some(message => message.includes('AssertionError')))
        .map(test => ({ suite: relative(candidate, suite.name), scenario: test.fullName })))
      assert(red.exit !== 0 && failures.length > 0 && failures.length === red.value.numFailedTests,
        `${item.name} must fail a behavior assertion (${red.value.numPassedTests} passed, ${red.value.numFailedTests} failed). See the corresponding mutation log and report.`)
      const transformed = JSON.parse(await readFile(sourceProof, 'utf8'))
      assert.equal(transformed[item.path], hash(await readFile(path)), `${item.name} mutation actually consumed`)
      await writeFile(path, original)
      mutations.push({ name: item.name, path: item.path, redAssertions: failures })
    }
    const green = await run('restored', selectedPattern)
    assert.equal(green.exit, 0, 'Restored mounted behavior passed')
    const passed = new Set(green.value.testResults.flatMap(suite => suite.assertionResults
      .filter(test => test.status === 'passed')
      .map(test => JSON.stringify([relative(candidate, suite.name), test.fullName]))))
    for (const mutation of mutations) {
      for (const { suite, scenario } of mutation.redAssertions) {
        assert(passed.has(JSON.stringify([suite, scenario])), `${mutation.name} restored behavior: ${scenario}`)
      }
    }
    restored = { passed: green.value.numPassedTests }
  }
  assert.deepEqual(await bindings(coreInputs), before, 'Owned source and SDK/UI dependency bindings remain byte-identical; concurrent drift invalidates preparation')
  result = { schema: correction ? 'agentmux.mobile-conversation-delivery-correction.v1' : 'agentmux.mobile-conversation-preparation.v1',
    scope: correction ? 'Mobile prompt phase classification' : 'Mounted Mobile conversation and platform behavior',
    prepared: true, taskDone: false, authenticatedPhoneGate: 'separate acceptance required',
    baseline: { selectedPattern, suites: requiredSuites, tests: baseline.value.numTotalTests,
      passed: baseline.value.numPassedTests, skipped: baseline.value.numPendingTests },
    bindings: before, transformedSource: actualSource, mutations, restored,
    limits: ['SDK fakes are test-only; no authenticated RPC/device bootstrap is fabricated.',
      'happy-dom proves mounted behavior, not physical-phone IME, touch, keyboard or permissions.',
      'Native history and captured inputs retain independent authoritative sources; no cross-source deduplication is invented.'] }
  await writeFile(join(output, correction ? 'delivery-correction-receipt.json' : 'preparation-receipt.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(`Prepared ${result.baseline.passed} mounted/platform behaviors with ${mutations.length} isolated mutation proofs. Physical-phone acceptance is separate.`)
} finally { await rm(candidate, { recursive: true, force: true }) }
