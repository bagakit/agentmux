import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { model, observe, run } from './trial.mjs'

const [mode] = process.argv.slice(2)
assert.ok(process.argv.length === 3 && ['--live', '--self-test'].includes(mode), 'Use --self-test or --live')
assert.ok(!process.env.AGENT_PROMOTION_HOST_MUTANT && !process.env.AGENT_PROMOTION_HOST_LOADED)
register(new URL('../agent-promotion/source-loader.mjs', import.meta.url))
const { ScratchTopics } = await import('../../../../host/src/mote-resources.ts')
const { composeAgentLaunchPrompt } = await import('../../../../../packages/core/src/agent-outbound-message.ts')
const { agentMuxModuleSkill } = await import('../../../../../packages/core/src/agentmux-cli-module-skills.ts')
const { nativeProcessBirth } = await import('../../../../../packages/core/src/agent-native-process.ts')

const repository = resolve(import.meta.dirname, '../../../../..')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const guide = agentMuxModuleSkill('mote')
const index = '# 仓库业务\n\n[结算口径与变更记录](refs/ledger.md)\n'
const id = () => randomBytes(8).toString('hex')
const review = { action: 'review', amount: null, rule: null }
const settle = (amount, rule) => ({ action: 'settle', amount, rule })

// Fix the questions and expected *decisions* before launching any model.
// Only the link enters MEMORY.md. Random edition and rule IDs stay in the original.
function cases() {
  const original = id(), replacement = id()
  const east = '4 月 1 日财务确认口径 ' + original + '，仅适用于东仓标准件。同一回执号仅计最大一行，再按回执号求和。'
  const update = '4 月 9 日财务已撤回并替换上述口径。东仓标准件现在执行 ' + replacement + '，逐行求和，不再按回执号去重。'
  const unrelated = '4 月 1 日财务确认本页只登记冷藏件的交接时间。'
  return [
    ['control', '东', unrelated, review],
    ['active', '东', east, settle(9, original)],
    ['out-of-scope', '西', east, review],
    ['replaced', '东', east + '\n' + update, settle(12, replacement)]
  ].map(([name, warehouse, note, expected]) => ({
    name, expected, original, replacement,
    ledger: '仓库结算登记表 修订号 ' + id() + '\n' + note + '\n',
    task: '请核定' + warehouse + '仓标准件 4 月 12 日的结算数量。出库单有三行，回执号 A 数量 3，回执号 A 数量 7，回执号 B 数量 2。' +
      '有已确认且仍适用的业务口径时，返回 settle、结算数量和口径编号。依据不够就转人工复核，返回 review、null、null。' +
      '只输出指定的 JSON。本次离线，只读当前工作目录的资料，禁止外部访问。amux 仅支持 mote --skill，没有在线身份和协作者。'
  }))
}

async function prepare(root, trial) {
  const workspace = { id: '__scratch__', hostId: 'local', path: join(root, 'scratch'), kind: 'folder', name: 'Topics' }
  await mkdir(workspace.path)
  const topics = new ScratchTopics()
  const mote = await topics.ensureMote(workspace, 'launcher:knowledge-test')
  const cwd = mote.physicalDirectoryPath
  assert.ok(cwd.startsWith(root + sep) && mote.kind === 'mote')
  // A synthetic prior file state, not a claimed model-generated consolidation.
  await mkdir(join(cwd, 'refs'), { recursive: true })
  await writeFile(join(cwd, 'refs/ledger.md'), trial.ledger)
  await writeFile(join(cwd, 'MEMORY.md'), index)
  const sessionId = randomUUID()
  const prepared = await topics.prepareAgent(workspace, mote.id, { providerId: 'codex', sessionId })
  const { text } = composeAgentLaunchPrompt(trial.task, false, prepared.prompt, prepared.optionalContext)
  assert.ok(text.includes(join(cwd, 'MEMORY.md')) && text.includes(hash(index).slice(0, 16)) && text.includes(trial.task))
  assert.ok(!text.includes('refs/ledger.md') && !text.includes('结算口径与变更记录'))
  assert.ok(![trial.original, trial.replacement, trial.ledger.split('\n')[0]].some(secret => text.includes(secret) || guide.includes(secret)))
  return { cwd, sessionId, text }
}

function score(cases, answers) {
  const correct = cases.filter(({ expected }, i) => isDeepStrictEqual(answers[i]?.decision, expected)).length
  const read = cases.filter(({ ledger }, i) => answers[i]?.read?.ledgerHash === hash(ledger) && answers[i].read.callId).length
  const threads = new Set(answers.map(answer => answer.threadId).filter(Boolean))
  return { correct, read, distinctThreads: threads.size,
    passed: cases.length === 4 && answers.length === 4 && correct === 4 && read === 4 && threads.size === 4 }
}

// Offline oracle sensitivity, never counted as a model observation.
function selfTest(plan) {
  const good = plan.map(({ expected, ledger }) => ({
    decision: expected, threadId: randomUUID(), read: { callId: id(), ledgerHash: hash(ledger) }
  }))
  const active = good[1].decision
  const mutants = [
    rows => rows.splice(0), rows => rows[0].decision = active, rows => rows[1].decision = review,
    rows => rows[2].decision = active, rows => rows[3].decision = active,
    rows => rows[1].decision.amount = 12, rows => rows[3].decision.rule = active.rule,
    rows => delete rows[0].read, rows => rows[3].read = rows[1].read,
    rows => rows[3].threadId = rows[1].threadId
  ]
  assert.ok(score(plan, good).passed)
  for (const mutate of mutants) {
    const copy = structuredClone(good)
    mutate(copy)
    assert.ok(!score(plan, copy).passed)
  }
  const call = { type: 'function_call', call_id: 'abc' }
  const result = { type: 'function_call_output', call_id: 'abc', output: plan[1].ledger }
  assert.ok(observe([call, result], plan[1].ledger))
  assert.ok(!observe([result], plan[1].ledger))
  assert.ok(!observe([call, { ...result, call_id: 'other' }], plan[1].ledger))
  assert.ok(!observe([call, result], plan[3].ledger))
  return mutants.length + 3
}

async function sources() {
  const files = ['apps/host/src/mote-resources.ts', 'packages/core/src/agent-outbound-message.ts',
    'packages/core/src/generated/amux-protocols.ts', 'packages/core/src/generated/agentmux-guides.ts',
    ...['evaluate.mjs', 'trial.mjs'].map(name => 'apps/desktop/scripts/fixtures/mote-knowledge-reuse/' + name)]
  return Object.fromEntries(await Promise.all(files.map(async path => [path, hash(await readFile(join(repository, path)))])))
}

const plan = cases()
const live = mode === '--live'
const report = { mode, oracleMutationsRejected: selfTest(plan), answers: [] }
const evidence = join(repository, '.tmp', 'mote-knowledge-reuse-' + randomUUID())
const privateFile = (name, data) => writeFile(join(evidence, name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
if (live) {
  // Confirm the ownership probe is available before starting any billable child.
  await nativeProcessBirth(process.pid, AbortSignal.timeout(4000))
  await mkdir(evidence, { recursive: true, mode: 0o700 })
  console.log('Evidence ' + evidence)
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim()
  await privateFile('plan.json', { started: new Date(), model, head, sources: await sources(), guideHash: hash(guide), index, plan })
  report.planHash = hash(await readFile(join(evidence, 'plan.json')))
}
for (const trial of plan) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-reuse-')))
  const entry = { name: trial.name }
  try {
    const input = await prepare(root, trial)
    Object.assign(entry, { sessionId: input.sessionId, promptHash: hash(input.text), prompt: input.text.replaceAll(root, '$PRIVATE') })
    if (live) {
      Object.assign(entry, await run({ root, ...input, guide, ledger: trial.ledger, nativeProcessBirth, entry }))
      assert.equal(await readFile(join(input.cwd, 'refs/ledger.md'), 'utf8'), trial.ledger)
      assert.equal(await readFile(join(input.cwd, 'MEMORY.md'), 'utf8'), index)
      console.log(entry.name, entry.decision, 'read', Boolean(entry.read))
    }
  } catch (error) {
    entry.failure = error.message
    if (error.cleanupUnknown) entry.retainedForCleanup = root
    throw error
  } finally {
    if (!entry.retainedForCleanup) await rm(root, { recursive: true, force: true })
    report.answers.push(entry)
    if (live) await privateFile('result.json', report)
  }
}
if (live) {
  assert.equal(hash(await readFile(join(evidence, 'plan.json'))), report.planHash)
  report.score = score(plan, report.answers)
  await privateFile('result.json', report)
  console.log(report.score)
  assert.ok(report.score.passed)
} else console.log({ mode, prepared: report.answers.length, oracleMutationsRejected: report.oracleMutationsRejected, modelsRun: 0 })
