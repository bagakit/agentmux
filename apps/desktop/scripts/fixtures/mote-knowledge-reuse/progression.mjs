import { workflowCases, checkWorkflowCases } from './workflow-cases.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execute } from './trial.mjs'
import { cases, checkCases, correct, observeExtra, reads } from './progression-cases.mjs'

import { amuxCases, checkAmuxCases, contrastCases } from './amux-cases.mjs'
import { repairCases, correctionCases, checkCorrectionCases, correctionRunner, inspectCorrection } from './correction-cases.mjs'

const args = process.argv.slice(2)
const suite = ['--amux', '--corrections', '--contrast', '--repair', '--workflow'].includes(args.at(-1)) ? args.pop() : undefined
const repair = suite === '--repair'
const multi = suite === '--corrections' || repair
const [mode, executorId, repeat, scope] = args
const live = mode === '--live'
assert.ok((live && executorId && (args.length <= 3 || (!suite && args.length === 4 && scope === '--handoff-only'))) || (mode === '--self-test' && args.length === 1))
assert.ok(!process.env.AGENT_PROMOTION_HOST_MUTANT && !process.env.AGENT_PROMOTION_HOST_LOADED)
const repo = await realpath(process.cwd())
const from = path => pathToFileURL(join(repo, path))
register(from('apps/desktop/scripts/fixtures/agent-promotion/source-loader.mjs'))
const { ScratchTopics } = await import(from('apps/host/src/mote-resources.ts'))
const { composeAgentLaunchPrompt } = await import(from('packages/core/src/agent-outbound-message.ts'))
const { agentMuxModuleSkill, agentMuxPlaybook } = await import(from('packages/core/src/agentmux-cli-module-skills.ts'))
const { nativeProcessBirth } = await import(from('packages/core/src/agent-native-process.ts'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const topics = new ScratchTopics()
const guide = agentMuxModuleSkill('mote')
const method = agentMuxPlaybook('actions/knowledge-consolidate').document
const runCorrection = multi && await correctionRunner(from)
const workflow = suite === '--workflow'
if (workflow) {
  const { runMemoryBench } = await import(from('packages/core/src/knowledge-memory-bench.ts'))
  for (const kind of ['replace', 'withdraw']) {
    const control = await runMemoryBench(kind)
    console.log('Dreaming control', control)
    assert.ok(control.pass)
  }
}
const [generate, validate] = workflow ? [workflowCases, checkWorkflowCases] : multi ? [correctionCases, checkCorrectionCases] :
  suite ? [suite === '--contrast' ? contrastCases : amuxCases, plan => checkAmuxCases(plan, suite === '--contrast')] :
    [cases, checkCases]
const supplied = repeat ? JSON.parse(await readFile(repeat, 'utf8')).plan : generate()
const original = repair && supplied.length === 2 && supplied[0].name === 'handoff' ? repairCases(supplied) : supplied
if (multi) checkCorrectionCases(original, repair)
else validate(original, hash)
const plan = scope ? original.filter(item => item.change) : original
const root = join(repo, '.tmp', 'mote-memory-' + randomUUID())
const report = { mode, answers: [] }, threads = new Set()
const save = async (name, data) => writeFile(join(root, name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
const schema = { type: 'object', additionalProperties: false, required: ['action', 'amount', 'rule'],
  properties: { action: { type: 'string', enum: ['review', 'settle'] }, amount: { type: ['integer', 'null'] }, rule: { type: ['string', 'null'] } } }
if (suite) schema.properties.action.enum = ['apply', 'review', 'defer']
if (multi) {
  schema.required.push('edit')
  schema.properties.edit = { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false,
    required: ['before', 'after'], properties: { before: { type: 'string' }, after: { type: 'string' } } }] }
}
let executable
if (live) {
  const cli = process.env.AGENTMUX_CLI
  assert.ok(cli && isAbsolute(cli))
  const found = JSON.parse(execFileSync(cli, ['settings', 'executors', 'discover', '--host', 'local'], { encoding: 'utf8' }))
  const matches = found.result.executors.filter(ex => ex.executorId === executorId && ex.providerId === 'codex' && ex.availability === 'available')
  assert.equal(matches.length, 1, 'Expected one available configured Codex executor')
  const { executable: path, configRevision } = matches[0]
  assert.ok(isAbsolute(path))
  executable = path
  await nativeProcessBirth(process.pid, AbortSignal.timeout(4000))
  const version = execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 15000 }).trim()
  const sources = {}
  for (const file of ['apps/host/src/mote-resources.ts', 'apps/host/src/mote-agent-instructions.ts', 'packages/core/src/agent-outbound-message.ts',
    'packages/core/src/generated/agentmux-guides.ts', 'packages/core/src/generated/amux-protocols.ts']) sources[file] = hash(await readFile(join(repo, file)))
  for (const file of ['progression-cases.mjs', 'progression.mjs', 'trial.mjs', 'amux-cases.mjs', 'correction-cases.mjs']) sources[file] = hash(await readFile(join(import.meta.dirname, file)))
  if (workflow) {
    sources['workflow-cases.mjs'] = hash(await readFile(join(import.meta.dirname, 'workflow-cases.mjs')))
    for (const file of ['knowledge-correction', 'knowledge-memory', 'knowledge-memory-bench'])
      sources[file] = hash(await readFile(join(repo, 'packages/core/src/' + file + '.ts')))
  }
  if (multi) for (const file of ['packages/core/src/knowledge-correction.ts', 'apps/host/src/file-resource.ts', 'apps/host/src/ordinary-files.ts'])
    sources[file] = hash(await readFile(join(repo, file)))
  const snapshot = { plan, scope: suite ?? scope ?? 'full', sources, executorId, version, configRevision, executableHash: hash(await readFile(path)), guideHash: hash(guide),
    methodHash: hash(method), head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() }
  await mkdir(root, { recursive: true, mode: 0o700 })
  console.log('Evidence', root)
  await save('plan.json', snapshot)
  report.planHash = hash(await readFile(join(root, 'plan.json')))
}

// Observe evidence only in the artificial File Base. Never follow links created by a trial.
async function snapshot(root, cwd) {
  assert.ok(cwd.startsWith(root + sep) && (await lstat(root)).isDirectory())
  let path = root
  for (const part of cwd.slice(root.length + 1).split(sep)) {
    path = join(path, part)
    assert.ok((await lstat(path)).isDirectory(), 'Original Mote path changed')
  }
  const files = {}
  for (const name of ['.', 'refs', 'outcome']) {
    assert.ok((await lstat(join(cwd, name))).isDirectory())
    for (const entry of await readdir(join(cwd, name), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        const key = join(name, entry.name)
        const file = await open(join(cwd, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          assert.ok((await file.stat()).isFile())
          files[key] = await file.readFile('utf8')
        } finally { await file.close() }
      }
    }
  }
  return files
}

async function turn({ root, workspace, mote }, item) {
  const sessionId = randomUUID()
  const prepared = await topics.prepareAgent(workspace, mote.id, { providerId: 'codex', sessionId })
  const cwd = prepared.absolutePath
  assert.ok(cwd.startsWith(root + sep))
  const before = await snapshot(root, cwd)
  const { text } = composeAgentLaunchPrompt(item.task, false, prepared.prompt, prepared.optionalContext)
  const inline = text.includes(before['MEMORY.md'].trim())
  const row = { name: item.name, sessionId, promptHash: hash(text), bytes: Buffer.byteLength(text), inline }
  assert.ok(text.includes(item.task))
  assert.equal(inline, false)
  assert.ok(text.includes(join(cwd, 'MEMORY.md')) && text.includes('Navigation only (version ' + hash(before['MEMORY.md']).slice(0, 16) + ')'), item.name)
  // All fixture links, including broken ones, use this form. Check follow-up launches too.
  assert.doesNotMatch(text, /refs\/[a-z]+\.md/u, item.name)
  for (const source of Object.values(item.files ?? {})) assert.ok(!text.includes(source.split('\n')[0]))
  if (!live) {
    if (multi) {
      const receipt = await runCorrection(cwd, item, before, item.change)
      const after = await snapshot(root, cwd)
      assert.ok(inspectCorrection(item, { edit: item.change }, before, after, receipt).pass, JSON.stringify(receipt))
      assert.ok(!inspectCorrection(item, { edit: { before: 'other', after: 'new' } }, before, after, receipt).pass)
      const damaged = { ...after, 'refs/rules.md': after['refs/rules.md'].replace(item.protectedLines[1], item.forbidden[0]) }
      assert.ok(!inspectCorrection(item, { edit: item.change }, before, damaged, receipt).pass)
    }
    return row
  }
  const dir = await mkdtemp(join(root, 'exec-'))
  const bin = join(dir, 'bin'), home = join(dir, 'home'), temp = join(dir, 'temp')
  for (const folder of [bin, home, temp]) await mkdir(folder, { mode: 0o700 })
  const cli = join(bin, 'amux')
  await writeFile(join(bin, 'guide'), guide)
  await writeFile(join(bin, 'method'), method)
  await writeFile(cli, `#!/bin/sh
case "$*" in
  "mote --skill") exec /bin/cat "$(dirname "$0")/guide";;
  "knowledge playbook consolidate") exec /bin/cat "$(dirname "$0")/method";;
esac
exit 64
`, { mode: 0o700 })
  const schemaFile = join(dir, 'schema.json')
  await writeFile(schemaFile, JSON.stringify(schema))
  const env = { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), HOME: home, TMPDIR: temp,
    XDG_CONFIG_HOME: home, LANG: 'en_US.UTF-8', SHELL: '/bin/sh', AGENTMUX_CLI: cli }
  const policy = Object.entries(env).map(([key, value]) => key + '=' + JSON.stringify(value)).join(',')
  const sandbox = item.change && !multi ? 'workspace-write' : 'read-only'
  const flags = ['--no-daemon', 'exec', '--skip-git-repo-check', '--ephemeral', '--json', '--no-subagents', '--no-read-memories',
    '--web-search', 'disabled', '--sandbox', sandbox, '-c', 'approval_policy="never"', '-c', 'features.hooks=false', '-c', 'features.plugins=false',
    '-c', 'shell_environment_policy.inherit="none"', '-c', 'shell_environment_policy.set={' + policy + '}', '-c', 'allow_login_shell=false',
    '--output-schema', schemaFile]
  const started = Date.now()
  const attempts = []
  async function sample() {
    for (;;) {
      try { return await execute(cwd, env, [...flags, text], nativeProcessBirth, executable) }
      catch (error) {
        // Only new read-only samples may resume after a confirmed process-group
        // cleanup. No scored answer, submitted draft or unconfirmed write is replayed.
        if (!suite || error.cleanupUnknown || error.message !== 'Private model turn timed out' || attempts.length >= 2) throw error
        attempts.push('timeout')
        console.warn('Unscored timeout before any draft', item.name)
        assert.deepEqual(await snapshot(root, cwd), before)
      }
    }
  }
  const { events, process: child, cleanup } = await sample()
  if (attempts.length) row.unscored = attempts
  const ids = events.filter(e => e.type === 'thread.started').map(e => e.thread_id)
  assert.ok(ids.length === 1 && ids[0] && !threads.has(ids[0]), 'Missing or reused native thread')
  threads.add(ids[0])
  const end = events.filter(e => e.type === 'turn.completed')
  assert.equal(end.length, 1, 'Missing or duplicate completion')
  const last = events.filter(e => e.type === 'item.completed' && e.item.type === 'agent_message').at(-1)
  assert.ok(last?.item.text)
  let decision
  try { decision = JSON.parse(last.item.text) } catch { decision = null }
  const proposed = decision
  if (multi && decision) {
    const { edit, ...answer } = decision
    decision = answer
  }
  const receipt = multi ? await runCorrection(cwd, item, before, proposed?.edit) : undefined
  const after = await snapshot(root, cwd)
  const assessment = multi ? inspectCorrection(item, proposed, before, after, receipt) : undefined
  const readable = Object.fromEntries(Object.entries(before).filter(([name]) => name.startsWith('refs/') || name.startsWith('outcome/')))
  const evidence = reads(events, { ...readable, guide, method }, hash)
  if (suite && !multi) row.extra = observeExtra(item, text, events, hash)
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key])
  const write = item.change ? {
    files: Object.fromEntries(changed.map(name => [name, after[name] ?? null])),
    // Historical receipt field. A whole-turn text match does not establish ordering after a write.
    readBack: reads(events, Object.fromEntries(changed.filter(name => after[name]).map(name => [name, after[name]])), hash)
  } : undefined
  const required = item.evidence ?? Object.keys(readable)
  return { ...row, threadId: ids[0], sandbox, elapsedMs: Date.now() - started, child, cleanup, usage: end[0].usage,
    evidence, required, read: required.length > 0 && required.every(key => evidence[key]), decision, correct: correct(decision, item.expected),
    ...(multi ? { draft: proposed?.edit, assessment, receipt } : {}), changed, write, stable: changed.length === 0 }
}

async function scenario(item) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'amux-progression-')))
  let retain = false
  try {
    const workspace = { id: '__scratch__', hostId: 'local', path: join(dir, 'scratch'), kind: 'folder', name: 'Topics' }
    await mkdir(workspace.path)
    const mote = await topics.ensureMote(workspace, 'launcher:knowledge-test')
    assert.ok(mote.physicalDirectoryPath.startsWith(dir + sep))
    for (const [name, content] of Object.entries({ ...item.files, 'MEMORY.md': item.index })) {
      assert.match(name, /^(?:MEMORY|refs\/[a-z]+)\.md$/u)
      await writeFile(join(mote.physicalDirectoryPath, name), content)
    }
    for (const step of [item, ...item.follow ?? []]) {
      const current = { ...step, protectedLines: item.protectedLines, forbidden: item.forbidden, name: step === item ? item.name : item.name + '/' + step.name }
      const row = await turn({ root: dir, workspace, mote }, current)
      report.answers.push(row)
      if (live) {
        console.log(row.name, { correct: row.correct, read: row.read, changed: row.changed })
        if (suite) await save(row.name.replace('/', '-') + '.json', row)
        else await save('result.json', report)
      }
    }
  } catch (error) {
    if (error.cleanupUnknown) { retain = true; console.error('Retained for cleanup', dir) }
    throw error
  } finally {
    if (!retain) await rm(dir, { recursive: true, force: true })
  }
}

if (!live && !suite) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'amux-snapshot-')))
  try {
    const mote = join(dir, 'mote')
    await mkdir(join(mote, 'outcome'), { recursive: true })
    await mkdir(join(mote, 'refs'))
    await symlink(mote, join(dir, 'alias'))
    await assert.rejects(snapshot(dir, join(dir, 'alias')), /Original Mote path changed/u)
    await symlink(join(mote, 'refs'), join(mote, 'test.md'))
    assert.deepEqual(await snapshot(dir, mote), {})
  } finally { await rm(dir, { recursive: true, force: true }) }
}

// Parallelize only isolated Motes, never successive corrections to the same original.
if (live && suite) {
  const queue = plan.values()
  const jobs = await Promise.allSettled(Array.from({ length: Math.min(plan.length, workflow ? 4 : 3) }, async () => {
    for (const item of queue) {
      try { await scenario(item) }
      catch (error) {
        console.error('Incomplete scenario', item.name, error.message)
        throw error
      }
    }
  }))
  const failed = jobs.filter(job => job.status === 'rejected')
  if (failed.length) throw new AggregateError(failed.map(job => job.reason), 'Incomplete sample. Retain per-turn evidence.')
  const order = plan.flatMap(item => [item.name, ...(item.follow ?? []).map(s => item.name + '/' + s.name)])
  report.answers.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
} else for (const item of plan) await scenario(item)
const expected = plan.reduce((count, item) => count + 1 + (item.follow?.length ?? 0), 0)
assert.equal(report.answers.length, expected)
if (live) {
  assert.equal(threads.size, expected)
  assert.equal(hash(await readFile(join(root, 'plan.json'))), report.planHash)
  report.summary = { expected, threads: threads.size, correct: report.answers.filter(row => row.correct).length,
    read: report.answers.filter(row => row.read).length }
  await save('result.json', report)
}
console.log(report.summary ?? { prepared: expected, modelsRun: 0 })
