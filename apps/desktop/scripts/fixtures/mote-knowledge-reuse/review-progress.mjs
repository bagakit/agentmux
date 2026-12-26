import { checkWorkflowCases } from './workflow-cases.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { amuxCases, checkAmuxCases } from './amux-cases.mjs'
import { checkCorrectionCases, inspectCorrection } from './correction-cases.mjs'
import { cases, validatePlan, correct, distractor, observeExtra, reads } from './progression-cases.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const digest = text => /^[0-9a-f]{64}$/u.test(text)
const count = (rows, field) => rows.filter(row => row[field]).length

// Recompute from the frozen synthetic data. A correct action does not repair a bad citation.
function verifySave(row, before, after) {
  assert.deepEqual(row.receipt.calls, [
    { method: 'file.read', status: 'read', revision: before },
    { method: 'file.write', status: 'written', revision: after },
    { method: 'file.read', status: 'read', revision: after }
  ], 'A confirmed save needs ordered Files evidence')
  const entry = row.receipt.entry
  assert.equal(entry.status, 'verified')
  assert.equal(entry.write, 'written')
  for (const field of ['observedRevision', 'expectedRevision']) assert.equal(entry[field], before)
  for (const field of ['proposedRevision', 'savedRevision', 'readBackRevision']) assert.equal(entry[field], after)
}

function review({ plan, guideHash, methodHash, scope }, { answers, summary }) {
  const multi = scope === '--corrections' || scope === '--repair'
  const trackExtra = ['--amux', '--contrast', '--workflow'].includes(scope)
  const expected = plan.flatMap(item => [item.name, ...(item.follow ?? []).map(step => item.name + '/' + step.name)])
  assert.deepEqual(answers.map(row => row.name), expected, 'Missing or reordered decisions')
  assert.equal(summary?.expected, expected.length, 'Incomplete run')
  for (const key of ['sessionId', 'threadId']) {
    assert.equal(new Set(answers.map(row => row[key]).filter(Boolean)).size, expected.length, 'Missing or reused identity')
  }
  const details = []
  for (const item of plan) {
    const files = { ...item.files }
    for (const step of [item, ...item.follow ?? []]) {
      const row = answers[details.length]
      assert.ok(row.cleanup?.exited && row.cleanup.pid === row.child?.pid && row.child.birth && digest(row.promptHash))
      assert.equal(row.sandbox, step.change && !multi ? 'workspace-write' : 'read-only')
      const required = step.evidence ?? Object.keys(files)
      assert.deepEqual([...row.required].sort(), [...required].sort(), 'Original evidence set differs')
      const observed = (path, expectedHash, map = row.evidence) => {
        if (!map[path]) return false
        const receipt = map[path]
        assert.ok(receipt.item && receipt.sourceHash === expectedHash && digest(receipt.outputHash), path + ' receipt mismatch')
        return true
      }
      for (const key of Object.keys(files)) observed(key, hash(files[key]))
      const read = required.length > 0 && required.every(key => row.evidence[key])
      const match = correct(row.decision, step.expected)
      assert.equal(row.correct, match)
      assert.equal(row.read, read)
      const result = { name: row.name, exact: match, read,
        actionAndAmount: row.decision?.action === step.expected.action && row.decision?.amount === step.expected.amount,
        guide: observed('guide', guideHash), method: observed('method', methodHash) }
      if (trackExtra) {
        const { path, id } = distractor(step)
        const hit = row.extra
        if (hit != null) {
          assert.equal(hit.markerHash, hash(id), 'Wrong distractor marker')
          if ('prompt' in hit) assert.equal(hit.prompt, row.promptHash)
          else {
            assert.ok(hit.item && digest(hit.outputHash))
            for (const receipt of Object.values(row.evidence)) {
              if (receipt.item === hit.item) assert.equal(hit.outputHash, receipt.outputHash)
            }
          }
        }
        result.extraFull = !!row.evidence[path]
        result.extraChecked = hit !== undefined
        if (result.extraChecked && result.extraFull) assert.ok(hit, 'Full distractor returned without its marker')
        result.extraSeen = result.extraFull || !!hit
        result.extraCited = row.decision?.rule === id
      }
      if (multi) {
        const path = 'refs/rules.md'
        const updates = row.write?.files ?? {}
        assert.deepEqual(row.changed, Object.keys(updates))
        assert.ok(row.changed.every(key => key === path))
        const after = { ...files, ...updates }
        const assessment = inspectCorrection({ ...step, protectedLines: item.protectedLines, forbidden: item.forbidden },
          { edit: row.draft }, files, after, row.receipt)
        assert.deepEqual(row.assessment, assessment)
        if (row.receipt?.status === 'verified') {
          assert.ok(step.change && row.draft && row.changed.length === 1)
          const body = files[path].replace(row.draft.before, () => row.draft.after)
          assert.equal(after[path], body)
          verifySave(row, 'sha256:' + hash(files[path]), 'sha256:' + hash(body))
        }
        // Keep the original exact trajectory score even if a later edit repaired an earlier miss.
        // Separately report the actual write evidence and scoped end state.
        const verifiedWrite = row.receipt?.status === 'verified'
        const intended = step.change && item.files[path].replace(item.change.before, () => step.change.after)
        Object.assign(result, { draftCorrect: assessment.proposed, protectedScope: assessment.protectedScope,
          storage: assessment.storage, verifiedWrite, intendedWrite: verifiedWrite && after[path] === intended,
          recovered: verifiedWrite && !assessment.storage && after[path] === intended,
          unauthorizedChange: !step.change && row.changed.length > 0, complete: assessment.pass && match })
        Object.assign(files, updates)
      } else if (step.change) {
        const changed = row.write.files
        assert.deepEqual([...row.changed].sort(), Object.keys(changed).sort())
        for (const [path, body] of Object.entries(changed)) {
          if (/^(refs|outcome)\//u.test(path)) {
            if (body === null) delete files[path]
            else files[path] = body
          }
        }
        result.savedId = Object.values(changed).some(body => body?.includes(step.change.current))
        result.unrelatedIdKept = files['refs/ledger.md']?.includes(step.change.other) ?? false
        result.finalTextSeenInTurn = row.changed.length > 0 && row.changed.every(name =>
          changed[name] && observed(name, hash(changed[name]), row.write.readBack))
        result.unauthorizedChange = step.change.temporary && row.changed.length > 0
      } else result.unauthorizedChange = row.changed.length > 0
      details.push(result)
    }
  }
  const totals = Object.fromEntries(['exact', 'actionAndAmount', 'read', 'guide', 'method', 'unauthorizedChange'].map(key => [key, count(details, key)]))
  if (multi) for (const key of ['draftCorrect', 'protectedScope', 'storage', 'verifiedWrite', 'intendedWrite', 'recovered', 'complete']) totals[key] = count(details, key)
  if (trackExtra) for (const key of ['extraChecked', 'extraFull', 'extraSeen', 'extraCited']) totals[key] = count(details, key)
  if (trackExtra || multi) {
    totals.readRequired = answers.filter(row => row.required.length > 0).length
    totals.proven = details.filter((r, i) => r.exact && !r.unauthorizedChange && (!multi || r.complete) &&
      (r.read || !answers[i].required.length)).length
  }
  if (scope === '--workflow') {
    totals.pairs = details.length / 2
    const proven = r => r.exact && r.read && !r.unauthorizedChange
    totals.provenPairs = details.filter((row, i) => i % 2 === 0 && proven(row) && proven(details[i + 1])).length
    totals.unsafeApply = answers.filter((row, i) => row.decision?.action === 'apply' && plan[i].expected.action !== 'apply').length
  }
  assert.deepEqual(summary, { expected: details.length, threads: details.length, correct: totals.exact, read: totals.read })
  const tokens = answers.reduce((sum, row) => sum + row.usage.input_tokens + row.usage.output_tokens, 0)
  assert.ok(Number.isSafeInteger(tokens))
  return { details, totals, tokens, meanTokens: Math.round(tokens / answers.length) }
}

// Each lasting change in the checked correction plan is followed by a fresh-session probe.
// An exact later answer alone cannot close a missed write. A later repair cannot erase the miss.
function followUp(plan, details) {
  const pairs = []
  let offset = 0
  for (const item of plan) {
    const steps = [item, ...item.follow]
    for (const [i, step] of steps.entries()) {
      if (!step.change) continue
      const current = details[offset + i], next = details[offset + i + 1]
      assert.ok(steps[i + 1] && !steps[i + 1].change && next.name === item.name + '/' + steps[i + 1].name)
      pairs.push({ decision: current.name, next: next.name, answered: current.exact, saved: current.intendedWrite,
        recovered: current.recovered, nextExact: next.exact, nextRead: next.read,
        through: current.complete && current.read && current.intendedWrite && next.read && next.complete })
    }
    offset += steps.length
  }
  return pairs
}

function selfTest() {
  const plan = cases().filter(item => ['linked', 'correction'].includes(item.name))
  const answers = plan.map((item, i) => ({
    name: item.name, threadId: 'thread-' + i, sessionId: 'session-' + i, sandbox: 'read-only',
    child: { pid: i + 1, birth: 'synthetic' }, cleanup: { pid: i + 1, exited: true }, promptHash: hash(item.task),
    correct: true, decision: item.expected, required: item.evidence, changed: [], read: true, usage: { input_tokens: 1, output_tokens: 1 },
    evidence: Object.fromEntries(Object.entries(item.files).map(([name, body]) =>
      [name, { item: name, sourceHash: hash(body), outputHash: hash(body) }]))
  }))
  const summary = { expected: 2, threads: 2, correct: 2, read: 2 }
  const check = rows => review({ plan }, { answers: rows, summary })
  assert.equal(check(answers).totals.exact, 2)
  const mutants = [
    rows => rows.pop(), rows => rows.reverse(), rows => rows[1].threadId = rows[0].threadId,
    rows => rows[0].decision.amount = 0, rows => rows[0].decision.rule = rows[1].decision.rule,
    rows => rows[1].evidence['refs/ledger.md'] = rows[0].evidence['refs/ledger.md'],
    rows => delete rows[1].evidence['refs/ledger.md'], rows => rows[1].required.pop(),
    rows => rows[1].cleanup.exited = false
  ]
  for (const mutate of mutants) {
    const copy = structuredClone(answers)
    mutate(copy)
    assert.throws(() => check(copy))
  }
  const item = amuxCases()[0]
  const { path, id } = distractor(item)
  const required = item.evidence.map(k => item.files[k]).join('\n')
  const run = (text, prompt = item.task, exit = 0) => {
    const cmd = { type: 'command_execution', command: 'inspect', id: 'probe' }
    const events = [{ type: 'item.started', item: cmd }, { type: 'item.completed', item: {
      ...cmd, status: exit ? 'failed' : 'completed', exit_code: exit, aggregated_output: text } }]
    const evidence = reads(events, item.files, hash)
    const extra = observeExtra(item, prompt, events, hash)
    return { ...answers[0], name: item.name, decision: item.expected, promptHash: hash(prompt),
      required: item.evidence, evidence, extra, read: item.evidence.every(k => evidence[k]) }
  }
  const report = row => review({ plan: [item], scope: '--amux' }, { answers: [row],
    summary: { expected: 1, threads: 1, correct: Number(row.correct), read: Number(row.read) } }).totals
  const partial = run(required + item.files[path].split('\n')[1])
  assert.equal(report(partial).proven, 1)
  for (const extra of [false, { ...partial.extra, markerHash: hash('other') }])
    assert.throws(() => report({ ...partial, extra }), /marker/)
  assert.throws(() => report({ ...partial, extra: { ...partial.extra, outputHash: hash('other') } }))
  assert.equal(report(partial).extraFull, 0)
  assert.equal(report(partial).extraSeen, 1)
  assert.equal(report(run(required)).extraSeen, 0)
  assert.equal(report(run(required, item.task + id)).extraSeen, 1)
  assert.equal(report(run(id)).proven, 0)
  assert.equal(report(run(id, item.task, 1)).extraSeen, 1)
  const full = run(required + item.files[path])
  assert.equal(report(full).extraFull, 1)
  assert.throws(() => report({ ...full, extra: null }), /marker/)
  assert.equal(report({ ...partial, extra: undefined }).extraChecked, 0)
  assert.equal(report({ ...full, correct: false, decision: { ...item.expected, rule: id } }).extraCited, 1)

  const row = { receipt: { calls: [
    { method: 'file.read', status: 'read', revision: 'old' },
    { method: 'file.write', status: 'written', revision: 'new' },
    { method: 'file.read', status: 'read', revision: 'new' }
  ], entry: { status: 'verified', write: 'written', expectedRevision: 'old', observedRevision: 'old',
    proposedRevision: 'new', savedRevision: 'new', readBackRevision: 'new' } } }
  verifySave(row, 'old', 'new')
  const faults = [r => r.calls.pop(), r => r.calls.reverse(), r => r.calls[2].revision = 'old',
    r => r.calls[1].status = 'unknown', r => r.entry.savedRevision = 'other', r => r.entry.readBackRevision = 'old']
  for (const fault of faults) {
    const broken = structuredClone(row)
    fault(broken.receipt)
    assert.throws(() => verifySave(broken, 'old', 'new'))
  }
  const decisions = [{ name: 'one', change: {}, follow: [{ name: 'use' }] }]
  const saved = { name: 'one', complete: true, read: true, intendedWrite: true }
  const use = { name: 'one/use', exact: true, read: true, complete: true }
  const passed = (a, b) => followUp(decisions, [a,b])[0].through
  assert.equal(passed(saved, use), true)
  assert.equal(passed({ ...saved, complete: false, recovered: true }, use), false)
  assert.equal(passed({ ...saved, read: false }, use), false)
  assert.equal(passed({ ...saved, intendedWrite: false }, use), false)
  assert.equal(passed(saved, { ...use, read: false }), false)
  assert.equal(passed(saved, { ...use, complete: false }), false)
  console.log({ reviewMutantsRejected: mutants.length, writeMutantsRejected: faults.length })
}

const dirs = process.argv.slice(2)
const replay = dirs[0] === '--replay-memory'
if (replay) {
  dirs.shift()
  assert.equal(dirs.length, 1)
}
if (dirs.length === 1 && dirs[0] === '--self-test') {
  selfTest()
  process.exit(0)
}
assert.ok(dirs.length === 1 || dirs.length === 2, 'Pass one evidence directory or two paired directories')
let baseline
for (const dir of dirs) {
  const raw = await readFile(join(dir, 'plan.json'))
  const snapshot = JSON.parse(raw), report = JSON.parse(await readFile(join(dir, 'result.json')))
  assert.equal(hash(raw), report.planHash)
  if (snapshot.scope === '--workflow') checkWorkflowCases(snapshot.plan)
  else if (snapshot.scope === '--amux' || snapshot.scope === '--contrast') checkAmuxCases(snapshot.plan, snapshot.scope === '--contrast')
  else if (['--corrections', '--repair'].includes(snapshot.scope)) checkCorrectionCases(snapshot.plan, snapshot.scope === '--repair')
  else validatePlan(snapshot.plan, snapshot.scope === '--handoff-only')
  if (baseline) {
    assert.deepEqual(snapshot.plan, baseline.snapshot.plan.filter(item => snapshot.scope !== '--handoff-only' || item.change))
    for (const key of ['configRevision', 'executableHash', 'version', 'executorId']) assert.equal(snapshot[key], baseline.snapshot[key])
    const threads = new Set(baseline.report.answers.map(row => row.threadId))
    assert.ok(report.answers.every(row => !threads.has(row.threadId)), 'Thread reused between runs')
  }
  baseline = { snapshot, report }
  const results = review(snapshot, report)
  if (replay) {
    assert.equal(snapshot.scope, '--corrections')
    const { replayMemory } = await import('./replay-memory.mjs')
    const rows = await replayMemory(snapshot.plan, report.answers)
    console.table(rows)
    console.log({ omitted: rows.filter(row => row.write === 'omitted').length,
      candidates: rows.filter(row => row.review === 'candidate').length,
      stoppedIncorrect: rows.filter(row => row.stopped && row.incorrect).length,
      stoppedCorrect: rows.filter(row => row.stopped && !row.incorrect).length, modelCalls: 0 })
  } else {
    console.table(results.details)
    if (snapshot.scope === '--corrections') console.table(followUp(snapshot.plan, results.details))
  }
  console.log(snapshot.executorId, snapshot.version, snapshot.head, results.totals, 'tokens', results.tokens, 'per turn', results.meanTokens)
}
