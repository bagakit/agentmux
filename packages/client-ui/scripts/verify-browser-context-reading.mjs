import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..'), output = join(root, '.tmp/browser-context-reading', randomUUID())
await mkdir(output, { recursive: true })
const digest = value => createHash('sha256').update(value).digest('hex'), sources = new Map()
const receipt = { schema: 'agentmux.browser-context-reading-proof.v1', passed: false, sharedTreeMutations: 0, runs: [] }
const save = () => writeFile(join(output, 'receipt.json'), JSON.stringify({ ...receipt, sources: Object.fromEntries(sources) }, null, 2))
const message = 'packages/client-ui/src/components/ConversationMessage.tsx'
const captured = 'packages/client-ui/src/components/CapturedConversationMessage.tsx'
const text = 'packages/client-ui/src/components/ConversationInputText.tsx'
const resource = 'packages/client-ui/src/components/ConversationResourceText.tsx'
const mailbox = 'packages/client-ui/src/components/InputMailboxRecords.tsx'
const mutants = [
  { id: 'shared-core-parser', file: message, from: 'parseAgentMuxMessagePrefix(firstText)', to: 'null', expected: 'reads the Core-parsed Browser declaration', assertion: 'Actual mounted .conversation-browser-context' },
  { id: 'declared-source', file: text, from: "source={index === matching ? inputContextSource ?? 'caller-declared' : 'caller-declared'}", to: "source={inputContextSource ?? 'host-capture'}", expected: 'reads the Core-parsed Browser declaration', assertion: 'Wire declarations retain their declared source' },
  { id: 'confirmed-body-boundary', file: captured, from: "input.publicContent === 'confirmed'", to: 'false', expected: 'consumes the actual captured conversation projection', assertion: 'Confirmed body text is not a second Browser declaration' },
  { id: 'complete-body-boundary', file: resource, from: "contentBoundary !== 'wire'", to: 'false', expected: 'complete body resources', assertion: 'Complete resources preserve the authored body' },
  { id: 'frozen-mailbox-copy', file: mailbox, from: 'copyText: original.promptWire', to: 'copyText: original.prompt', expected: 'original controlled mailbox context', assertion: 'Mailbox copy preserves the original wire' },
  { id: 'submission-mailbox-copy', file: mailbox, from: 'copyText: admission.intent.prompt', to: 'copyText: message?.userContent', expected: 'original submission mailbox context', assertion: 'Mailbox copy preserves the original wire' }
]
const browserSuite = 'packages/client-ui/test/conversation-browser-context.test.tsx'
const suites = [browserSuite, 'packages/client-ui/test/conversation-leading-context.test.tsx']
const manifest = 'packages/core/package.json'
const production = [message, captured, text, resource, mailbox, ...suites,
  'packages/client-ui/src/lib/conversation-input-source.ts',
  'packages/client-ui/src/components/ConversationBrowserContext.tsx', 'packages/client-ui/src/components/ConversationView.tsx',
  'packages/client-ui/src/styles/conversation-browser-context.css', 'packages/client-ui/src/styles/conversation-message.css',
  'packages/client-ui/test/fixtures/browser-context-reading.ts', 'test/fixture-values.mjs',
  'packages/client-ui/scripts/verify-browser-context-reading.mjs', manifest]

// Load the candidate's Core sources, even if a different checkout has built dist.
const aliases = {}
const pkg = JSON.parse(await readFile(join(root, manifest), 'utf8'))
assert.equal(pkg.name, '@agentmux/core')
for (const [key, spec] of Object.entries(pkg.exports)) {
  const target = typeof spec === 'string' ? spec : spec.import
  if (!target?.startsWith('./dist/')) continue
  const source = resolve(root, dirname(manifest), target.replace(/^\.\/dist\/(?:src\/)?/u, './src/').replace(/\.js$/u, '.ts'))
  try { await stat(source) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
  aliases[key === '.' ? pkg.name : pkg.name + key.slice(1)] = source
}
for (const name of ['@agentmux/core/agent-message-render', '@agentmux/core/agent-outbound-message']) {
  assert.ok(aliases[name], 'Missing candidate source for ' + name)
  production.push(relative(root, aliases[name]))
}
for (const file of production) sources.set(file, digest(await readFile(join(root, file))))
for (const mutation of mutants) assert.equal((await readFile(join(root, mutation.file), 'utf8')).split(mutation.from).length, 2, 'Unique production anchor: ' + mutation.id)

let baselineCases
async function run(label, mutation) {
  const config = join(output, label + '.config.mts'), report = join(output, label + '.tests.json'), loads = join(output, label + '.loads.json')
  await writeFile(config, `import{readFileSync,writeFileSync}from'node:fs';import{createHash}from'node:crypto';
const mutation=${JSON.stringify(mutation ?? null)},root=${JSON.stringify(root)},loads={};const hash=s=>createHash('sha256').update(s).digest('hex');
export default{root,resolve:{alias:${JSON.stringify(Object.fromEntries(Object.entries(aliases).sort(([a], [b]) => b.length - a.length)))}},cacheDir:${JSON.stringify(join(output, label + '-cache'))},plugins:[{name:'private-browser-context-production',enforce:'pre',load(id){
if(!mutation||id.split('?')[0]!==root+'/'+mutation.file)return;const original=readFileSync(id.split('?')[0],'utf8'),source=original.replace(mutation.from,mutation.to);
loads[mutation.file]={original:hash(original),consumed:hash(source)};writeFileSync(${JSON.stringify(loads)},JSON.stringify(loads));return source;
}}],test:{include:${JSON.stringify(suites)},environment:'happy-dom',passWithNoTests:false,maxWorkers:1,fileParallelism:false,testTimeout:10000}};`)
  const result = await new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', config, '--reporter=default', '--reporter=json', '--outputFile.json=' + report], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let log = '', timedOut = false
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { log += bytes })
    const deadline = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 60000)
    child.once('error', error => { clearTimeout(deadline); reject(error) })
    child.once('close', (code, signal) => { clearTimeout(deadline); resolveRun({ code, signal, log, timedOut }) })
  })
  await writeFile(join(output, label + '.log'), result.log)
  assert.equal(result.timedOut, false, 'Timeout is not assertion RED'); assert.equal(result.signal, null, 'Crash is not assertion RED')
  const tests = JSON.parse(await readFile(report, 'utf8'))
  assert.deepEqual(tests.testResults.map(file => relative(root, file.name)).sort(), [...suites].sort())
  const cases = []
  for (const file of tests.testResults) {
    assert.equal(file.message, '', 'Collection failure is not behavioral RED')
    assert.ok(file.assertionResults.length > 0, 'Empty suite: ' + file.name)
    for (const item of file.assertionResults) {
      assert.ok(item.status === 'passed' || item.status === 'failed', 'Test did not run: ' + item.fullName)
      if (item.status === 'failed') {
        assert.ok(item.failureMessages.length > 0, item.fullName)
        for (const failure of item.failureMessages) assert.match(failure, /^AssertionError:/u, 'Unexpected error in ' + item.fullName)
      }
      cases.push(relative(root, file.name) + ' / ' + item.fullName)
    }
  }
  assert.equal(cases.length, tests.numTotalTests)
  if (label === 'baseline') baselineCases = cases.sort()
  else assert.deepEqual(cases.sort(), baselineCases, 'Mutation must run the same cases as the candidate')
  assert.doesNotMatch(result.log, /Unhandled Errors|Unhandled Rejection|Uncaught Exception/u)
  if (mutation) {
    const suite = tests.testResults.find(file => relative(root, file.name) === browserSuite)
    const owning = suite.assertionResults.filter(item => item.fullName.includes(mutation.expected))
    assert.equal(owning.length, 1, mutation.expected)
    assert.equal(result.code, 1)
    assert.equal(owning[0].status, 'failed', mutation.expected)
    assert.ok(owning[0].failureMessages.some(value => value.startsWith('AssertionError: ' + mutation.assertion + ':')), mutation.assertion)
    const loaded = JSON.parse(await readFile(loads, 'utf8'))[mutation.file]
    assert.equal(loaded.original, sources.get(mutation.file))
    assert.equal(loaded.consumed, digest((await readFile(join(root, mutation.file), 'utf8')).replace(mutation.from, mutation.to)))
  } else { assert.equal(result.code, 0, result.log); assert.equal(tests.numFailedTests, 0) }
  receipt.runs.push({ label, mutation: mutation?.id ?? null, assertion: mutation?.assertion, exit: result.code, tests: tests.numTotalTests }); await save()
  console.log(label + ': ' + (mutation ? 'AssertionRED' : 'GREEN'))
}
try {
  await run('baseline')
  for (const mutation of mutants) await run(mutation.id, mutation)
  await run('restored')
  for (const [file, hash] of sources) assert.equal(digest(await readFile(join(root, file))), hash, 'Candidate source changed: ' + relative(root, file))
  receipt.passed = true; await save(); console.log(relative(root, output))
} catch (error) { receipt.failure = { name: error.name, message: error.message }; await save(); throw error }
