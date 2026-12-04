import assert from 'node:assert/strict'
import { mutate, mutations } from '../test/helpers/arrangement-input-cut.mjs'
import { spawn,execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile,writeFile,mkdir,chmod } from 'node:fs/promises'
import { dirname,join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..')
const common=resolve(root,execFileSync('git',['rev-parse','--git-common-dir'],{cwd:root,encoding:'utf8'}).trim())
const evidence=join(dirname(common),'.local/reliability-fixes/core/arrangement-input-cut',new Date().toISOString().replaceAll(/[:.]/gu,'-')+'-'+process.pid)
await mkdir(evidence,{recursive:true,mode:0o700})
const digest=v=>createHash('sha256').update(v).digest('hex')
const paths=[
  "packages/core/test/helpers/arrangement-input-cut.mjs",
  "packages/core/src/continuous-progress-scheduler.ts",
  "packages/core/src/continuous-progress.ts",
  "packages/core/src/agent-progress.ts",
  "packages/core/src/public-rpc-schedules.ts",
  "packages/core/src/public-rpc-service.ts",
  "packages/core/src/schedule-cli.ts",
  "packages/core/src/agentmux-cli-commands.ts",
  "packages/core/src/agent-session-store.ts",
  "packages/core/src/agent-input-epoch.ts",
  "packages/core/src/agent-prompt-condition.ts",
  "packages/core/src/client.ts",
  "packages/core/src/control-codec.ts",
  "packages/core/src/storage-recovery.ts",
  "packages/identity/dist/runtime-source.js",
  "apps/host/src/automation-owner.ts",
  "apps/host/src/continuous-progress-loop-manager.ts",
  "apps/host/src/continuous-progress-loop-store.ts",
  "apps/host/src/goal-runtime.ts",
  "apps/host/src/mote-presence.ts",
  "apps/desktop/src/main/ipc.ts",
  "apps/desktop/src/main/runtime-controller.ts",
  "apps/desktop/src/preload/index.ts",
  "apps/desktop/src/renderer/src/lib/api.ts",
  "apps/desktop/src/shared/contracts.ts",
  "apps/desktop/src/shared/continuous-progress.ts",
  "apps/desktop/src/renderer/src/components/ContinuousProgressControl.tsx",
  "apps/desktop/src/renderer/src/lib/schedule-controller.ts",
  "apps/desktop/test/arrangement-ipc-input-cut.test.ts",
  "apps/desktop/test/arrangement-input-cut.test.tsx",
  "apps/host/test/arrangement-input-cut.test.ts",
  "apps/host/test/continuous-progress-manual-check.test.ts",
  "apps/host/test/agent-automation-boundaries.test.ts",
  "apps/host/test/vitest.arrangement-input-cut.config.mts",
  "apps/host/test/tsconfig.arrangement-input-cut.json",
  "apps/desktop/test/vitest.arrangement-input-cut.config.mts",
  "packages/core/scripts/verify-arrangement-input-cut.mjs"
]
const sources=new Map(await Promise.all(paths.map(async p=>[p,await readFile(join(root,p),'utf8')])))
const receipt={schema:'agentmux.arrangement-input-cut-verification.v1',root,head:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),startedAt:new Date().toISOString(),sourceSHA256:Object.fromEntries([...sources].map(([p,s])=>[p,digest(s)])),scope:'Isolated Core/Host source plus mounted Desktop/preload/registered IPC/Main. Native Runtime, Electron and unrelated Browser leaves controlled; real SQLite, public Unix RPC, source CLI and cold prompt reader. No production namespace, model or live Native.',tests:[],mutations:[]}
async function save(name,s){const p=join(evidence,name);await writeFile(p,s,{mode:0o600});await chmod(p,0o600);return p}
async function run(label,args,overrides={}){
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(AGENTMUX_|CTXMUX_|ARRANGEMENT_TEST_)/u.test(k)))
 const result=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd:root,env:{...env,...overrides},stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);const timer=setTimeout(()=>child.kill('SIGKILL'),90_000);child.on('error',e=>{clearTimeout(timer);reject(e)});child.on('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,output})})})
 await save(label+'.log',result.output);return result
}

const consumers = {
  host: ['apps/host/src/continuous-progress-loop-manager.ts', 'apps/host/src/automation-owner.ts',
    'packages/core/src/agent-session-store.ts', 'packages/core/src/client.ts', 'packages/core/src/agentmux.ts',
    'apps/host/src/goal-runtime.ts', 'apps/host/src/mote-presence.ts'],
  desktop: ['apps/desktop/src/renderer/src/lib/schedule-controller.ts', 'apps/desktop/src/renderer/src/components/ContinuousProgressControl.tsx',
    'apps/desktop/src/main/ipc.ts', 'apps/desktop/src/preload/index.ts', 'apps/desktop/src/main/runtime-controller.ts', 'apps/host/src/goal-runtime.ts']
}
async function tests(label, group, expected, mutation) {
  const results = join(evidence, label + '.private.json'), loads = await save(label + '-loaded.private.ndjson', '')
  const files = expected ? [...new Set(expected.map(test => test.path))] :
    paths.filter(path => path.startsWith('apps/' + group + '/test/') && /\.test\.tsx?$/u.test(path)).map(path => join(root, path))
  const result = await run(label, ['node_modules/vitest/vitest.mjs', 'run', '--no-cache', '--maxWorkers=1',
    '--config', 'apps/' + group + '/test/vitest.arrangement-input-cut.config.mts', '--reporter=json', '--outputFile', results,
    ...files, ...(mutation ? ['-t', mutation.pattern] : [])],
  { ARRANGEMENT_TEST_SOURCE_LOADS: loads, ARRANGEMENT_TEST_MUTATION: mutation?.id })
  assert.equal(result.signal, null, label + ': interrupted run')
  const parsed = JSON.parse(await readFile(results, 'utf8'))
  await chmod(results, 0o600)
  const active = parsed.testResults.flatMap(suite => {
    assert.ok(!suite.message, label + ': ' + suite.message)
    return suite.assertionResults.filter(test => ['passed', 'failed'].includes(test.status))
      .map(test => ({ path: suite.name, name: test.fullName, status: test.status, messages: test.failureMessages }))
  })
  const inventory = active.map(({path, name}) => ({path, name})).sort((a, b) => (a.path + a.name).localeCompare(b.path + b.name))
  assert.ok(active.length, label + ': no behavior tests ran')
  assert.deepEqual(new Set(inventory.map(test => test.path)), new Set(files), label + ': consumer missing')
  if (expected) assert.deepEqual(inventory, expected, label + ': selected tests changed')

  const loaded = (await readFile(loads, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  for (const {path, sha256} of loaded) {
    assert.ok(path.startsWith(root + '/'), 'Loaded owner escaped: ' + path)
    const key = path.slice(root.length + 1)
    receipt.sourceSHA256[key] ??= digest(await readFile(path))
    assert.equal(sha256, receipt.sourceSHA256[key], 'Candidate changed: ' + path)
  }
  const sourceLoads = [...new Set(loaded.map(item => item.path))]
  const changed = loaded.filter(item => item.mutation)
  const failed = active.filter(test => test.status === 'failed')
  const record = { group, sourceLoads, code: result.code, total: active.length, passed: parsed.numPassedTests,
    failed: failed.length, inventory, failures: failed, results, loads }
  if (!mutation) {
    assert.equal(result.code, 0, label + ': ' + JSON.stringify(failed))
    assert.ok(!changed.length && parsed.success && parsed.numPassedTests === parsed.numTotalTests, label + ': incomplete baseline')
    for (const path of consumers[group]) assert.ok(sourceLoads.includes(join(root, path)), 'Real consumer not loaded: ' + path)
    return record
  }
  const mutantSHA256 = digest(mutate(sources.get(mutation.path), mutation))
  assert.ok(changed.length && mutantSHA256 !== receipt.sourceSHA256[mutation.path] && changed.every(item =>
    item.path === join(root, mutation.path) && item.mutation === mutation.id && item.mutantSHA256 === mutantSHA256),
  label + ': exact source mutation did not load')
  assert.ok(result.code === 1 && failed.length && failed.every(test => test.messages.length &&
    test.messages.every(message => /^AssertionError:|\n\s+at _Assertion\.__VITEST_(?:RESOLVES|REJECTS)__/u.test(message))),
  label + ': missing expected assertion failure: ' + JSON.stringify(failed))
  return { id: mutation.id, mutantSHA256, ...record }
}

try {
  assert.ok(mutations.length, 'No mutations selected')
  for (const m of mutations) mutate(sources.get(m.path), m)
  const types = await run('types', ['node_modules/typescript/bin/tsc', '--project', 'apps/host/test/tsconfig.arrangement-input-cut.json', '--pretty', 'false'])
  assert.equal(types.code, 0, 'Narrow source TS failed')
  for (const group of Object.keys(consumers)) {
    const baseline = await tests('baseline-' + group, group)
    receipt.tests.push(baseline)
    console.log('baseline ' + group + ': ' + baseline.passed + '/' + baseline.total)
  }
  for (const m of mutations) {
    const pattern = new RegExp(m.pattern, 'iu')
    const selected = receipt.tests.filter(r => r.inventory.some(test => pattern.test(test.name)))
    assert.equal(selected.length, 1, m.id + ': missing or ambiguous baseline consumer')
    const [{ group, inventory }] = selected
    receipt.mutations.push(await tests('mutation-' + m.id, group, inventory.filter(test => pattern.test(test.name)), m))
    console.log('mutation ' + m.id + ': rejected')
  }
  const baseline = receipt.tests.slice()
  for (const { group, inventory } of baseline) receipt.tests.push(await tests('recheck-' + group, group, inventory))
  for (const [path, hash] of Object.entries(receipt.sourceSHA256)) {
    assert.equal(digest(await readFile(join(root, path))), hash, 'Source changed during verification: ' + path)
  }
  receipt.verdict = 'pass'
  console.log('rechecked: ' + baseline.reduce((sum, r) => sum + r.total, 0) + ' tests; ' + receipt.mutations.length + ' mutations rejected')
} catch (error) {
  receipt.verdict = 'fail'
  receipt.failure = error.stack ?? String(error)
  process.exitCode = 1
  console.error(receipt.failure)
} finally {
  receipt.endedAt = new Date().toISOString()
  console.log('evidence: ' + await save('verification.private.json', JSON.stringify(receipt, null, 2) + '\n'))
}
