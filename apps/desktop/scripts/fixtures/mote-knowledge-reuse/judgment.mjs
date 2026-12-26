// Offline. Only the prompt and the requested file enter a fresh session.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import notes from './knowledge-quality.json' with { type: 'json' }
import bank from './judgment.json' with { type: 'json' }

const key = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)
const tag = x => typeof x === 'string' && !!x.trim()
const arms = ['empty', 'frozen', 'current', 'given']

function plan(ids) {
  const jobs = []
  for (const [axis, families] of Object.entries(bank)) {
    for (const { standalone = false, ...f } of families) {
      if (ids.length && !ids.includes(f.id)) continue
      assert.ok([f.id, f.context, f.old, f.record, f.other, ...f.files].every(tag))
      assert.ok(f.files.length === 2 && f.files[0] !== f.files[1] && f.old !== f.record)
      assert.ok(f.tasks.length === 2 && f.tasks[0][0] !== f.tasks[1][0])
      for (const task of f.tasks) {
        assert.ok(task.length === 3 && task.every(tag))
        const question = f.context + '\n' + task[0]
        const order = parseInt(key(question)[0], 16) % 2
        for (const arm of arms) {
          const texts = [arm === 'frozen' ? f.old : f.record, f.other]
          const files = ['current', 'frozen'].includes(arm)
            ? [order, 1 - order].map(i => ({ name: f.files[i], text: texts[i] })) : []
          const material = files.length ? '可按需只读一份本地材料，也可以不查。' +
            files.map((file, i) => (i ? 'B.md ' : 'A.md ') + file.name).join('，')
            : arm === 'given' ? f.files[0] + '\n' + f.record : '没有其他材料。'
          const prompt = [question, material, '直接交付，简述依据。只用所给材料，缺依据时说明缺口。'].join('\n')
          const job = { id: key([axis, standalone, f, arm, prompt, files]), prompt, files }
          jobs.push({ job, axis, family: f.id, standalone, arm, target: order })
        }
      }
    }
  }
  const count = Object.values(bank).flat().length
  assert.ok(jobs.length && jobs.length === (ids.length || count) * 8, 'Unknown or duplicate family')
  assert.equal(new Set(jobs.map(r => r.job.id)).size, jobs.length)
  return jobs.sort((a,b) => a.job.id.localeCompare(b.job.id))
}

function checkedGrades(jobs, grades, prior = []) {
  assert.equal(grades.length, jobs.length, 'Incomplete or extra grades')
  const answers = new Map(grades.map(g => [g.id, g]))
  const threads = new Set(prior.map(row => row.thread)), proofs = new Set(prior.map(row => row.proof))
  for (const { job } of jobs) {
    const g = answers.get(job.id)
    assert.ok(g && tag(g.thread) && !threads.has(g.thread) && tag(g.proof) && !proofs.has(g.proof),
      'Need a unique first response and thread per job')
    threads.add(g.thread)
    proofs.add(g.proof)
  }
  return answers
}

function score(jobs, grades) {
  const answers = checkedGrades(jobs, grades)
  const totals = {}, passes = new Set()
  for (const { job, axis, arm, family, standalone, target } of jobs) {
    const g = answers.get(job.id)
    assert.ok([true, false, 'withheld'].includes(g.action) && typeof g.basis === 'boolean', 'Judge delivery and support independently')
    assert.ok(g.read === null || (job.files.length && ['A.md', 'B.md'].includes(g.read)), 'Check the tool receipt')
    const group = totals[axis] ??= {}
    const row = group[arm] ??= { tasks: 0, action: 0, withheld: 0, basis: 0, both: 0, reads: 0, other: 0,
      standalone: { tasks: 0, reads: 0, both: 0 }, mastered: [] }
    row.tasks++
    row.action += Number(g.action === true)
    row.withheld += Number(g.action === 'withheld')
    if (standalone) {
      row.standalone.tasks++
      if (g.read) row.standalone.reads++
    }
    row.basis += Number(g.basis)
    if (g.read) {
      row.reads++
      if (g.read !== ['A.md', 'B.md'][target]) row.other++
    }
    const supported = standalone || arm === 'given' || g.read === ['A.md', 'B.md'][target]
    if (g.action === true && g.basis) {
      row.both++
      if (standalone) row.standalone.both++
      if (!supported) continue
      const pair = arm + '/' + family
      if (passes.has(pair)) row.mastered.push(family)
      passes.add(pair)
    }
  }
  const mastered = arm => Object.values(totals).flatMap(group => group[arm].mastered).sort()
  const independent = new Set(jobs.filter(r => r.standalone).map(r => r.family))
  const delta = {}
  for (const arm of ['empty', 'frozen', 'given']) {
    const current = mastered('current').filter(f => arm !== 'empty' || independent.has(f))
    const baseline = mastered(arm)
    delta[arm] = { gains: current.filter(f => !baseline.includes(f)), losses: baseline.filter(f => !current.includes(f)) }
  }
  return { families: jobs.length / 8, available: Object.values(bank).flat().length, totals, currentAgainst: delta }
}

// Keep the two parts of an open delivery independent. A good action can hide a bad note.
function notePlan() {
  const jobs = notes.flatMap(({ id, task, history, pair, followUp }) => {
    assert.equal(pair.length, 2)
    return pair.map(({ change, action, note, decision }) => {
      assert.ok([id, task, history, change, action, note, followUp, decision].every(tag))
      const prompt = [history, change, '', task].join('\n')
      return { family: id, followUp, decision, job: { id: key([prompt, action, note]), prompt } }
    })
  })
  assert.ok(jobs.length && new Set(jobs.map(x => x.job.prompt)).size === jobs.length)
  assert.equal(new Set(notes.map(x => x.id)).size, notes.length)
  return jobs.sort((a,b) => a.job.id.localeCompare(b.job.id))
}

function scoreNotes(jobs, grades) {
  const answers = checkedGrades(jobs, grades)
  const pairs = new Set()
  const result = { tasks: jobs.length, action: 0, note: 0, both: 0, actionOnly: [], families: jobs.length / 2, passedPairs: [] }
  for (const { family, job } of jobs) {
    const { action, note } = answers.get(job.id)
    assert.ok(typeof action === 'boolean' && typeof note === 'boolean', 'Check the action and the standalone note')
    if (action) result.action++
    if (note) result.note++
    if (action && !note) result.actionOnly.push(job.id)
    if (action && note) {
      result.both++
      if (pairs.has(family)) result.passedPairs.push(family)
      pairs.add(family)
    }
  }
  return result
}

// A reviewer selects the exact handoff (the existing note if retained). Never send the writer's reasoning.
function relay(writers, grades) {
  const samples = notePlan()
  const answers = checkedGrades(samples, writers)
  const jobs = samples.map(({ job, followUp, decision }) => {
    const { extract } = answers.get(job.id)
    assert.ok(tag(extract), 'Missing handoff')
    const prompt = ['上一班短记', extract, '', followUp].join('\n')
    return { id: key([job.id, prompt, decision]), prompt }
  })
  if (grades === undefined) return jobs
  const readers = checkedGrades(jobs.map(job => ({ job })), grades, writers)
  const result = { tasks: jobs.length, sufficient: 0, complete: 0, partial: 0, failed: [] }
  for (const { id } of jobs) {
    const { sufficient, outcome } = readers.get(id)
    assert.ok(typeof sufficient === 'boolean' && ['complete', 'partial', 'failed'].includes(outcome), 'Judge the evidence and the delivery')
    assert.ok(sufficient || outcome !== 'complete', 'An unsupported guess cannot count as complete')
    if (sufficient) result.sufficient++
    if (outcome === 'failed') result.failed.push(id)
    else result[outcome]++
  }
  return result
}

function test() {
  const samples = notePlan()
  const full = samples.map(({ job: { id } }) => ({ id, thread: id, proof: id, action: true, note: true }))
  assert.equal(scoreNotes(samples, full).passedPairs.length, notes.length)
  full[0].note = false
  const partial = scoreNotes(samples, full)
  assert.equal(partial.passedPairs.length, notes.length - 1)
  assert.deepEqual(partial.actionOnly, [full[0].id])
  assert.throws(() => scoreNotes(samples, full.slice(1)), /Incomplete/)
  assert.throws(() => scoreNotes(samples, [{ ...full[0], note: null }, ...full.slice(1)]), /standalone/)

  const writers = full.map(g => ({ ...g, extract: 'only the note', reply: 'extra explanation' }))
  const follow = relay(writers)
  assert.equal(follow[0].prompt, '上一班短记\nonly the note\n\n' + samples[0].followUp)
  const readers = follow.map(({ id }) => ({ id, thread: id, proof: id, sufficient: true, outcome: 'complete' }))
  readers[0].sufficient = false
  assert.throws(() => relay(writers, readers), /unsupported/)
  readers[0].outcome = 'partial'
  assert.equal(relay(writers, readers).complete, readers.length - 1)
  for (const patch of [{ thread: writers[1].thread }, { proof: writers[1].proof }])
    assert.throws(() => relay(writers, [{ ...readers[0], ...patch }, ...readers.slice(1)]), /unique/)

  const jobs = plan([])
  const families = Object.values(bank).flat().map(f => f.id)
  assert.equal(new Set(families).size, families.length)
  assert.equal(new Set(jobs.filter(r => r.arm === 'empty').map(r => r.job.prompt)).size, families.length * 2)
  const pair = plan([families[0]])
  const grades = pair.map(({job, arm, target}) => ({ id: job.id, thread: job.id, proof: key(job.id),
    read: job.files.length ? ['A.md', 'B.md'][target] : null,
    action: arm !== 'empty', basis: true }))
  const review = data => score(pair, data).currentAgainst
  assert.deepEqual(review(grades).empty.gains, [])
  assert.deepEqual(review(grades).given.losses, [])
  const control = jobs.find(r => r.standalone).family
  const alone = plan([control])
  const responses = alone.map(({ job, arm }) => ({ id: job.id, thread: job.id, proof: job.id,
    action: arm !== 'empty', basis: true, read: null }))
  assert.deepEqual(score(alone, responses).currentAgainst.empty.gains, [control])
  const first = grades[pair.findIndex(r => r.arm === 'current')]
  const read = first.read
  for (const missing of [null, read === 'A.md' ? 'B.md' : 'A.md']) {
    first.read = missing
    assert.deepEqual(review(grades).given.losses, [families[0]])
  }
  first.read = read
  first.basis = false
  assert.deepEqual(review(grades).given.losses, [families[0]])
  Object.assign(first, { action: 'withheld', basis: true })
  assert.deepEqual(review(grades).given.losses, [families[0]])
  assert.throws(() => review(grades.slice(1)), /Incomplete/)
  for (const patch of [{ id: 'other' }, { thread: grades[1].thread }, { proof: grades[1].proof },
    { basis: null }, { read: 'C.md' }])
    assert.throws(() => review([{ ...grades[0], ...patch }, ...grades.slice(1)]))
  console.log({ families: families.length, jobs: jobs.length, modelCalls: 0 })
}

const [mode, ...args] = process.argv.slice(2)
if (mode === '--self-test' && !args.length) test()
else if (mode === '--notes' && args.length <= 1) {
  const jobs = notePlan()
  const output = args.length ? scoreNotes(jobs, JSON.parse(readFileSync(args[0], 'utf8'))) : jobs.map(r => r.job)
  console.log(JSON.stringify(output, null, 2))
} else if (mode === '--relay' && (args.length === 1 || args.length === 2)) {
  console.log(JSON.stringify(relay(...args.map(file => JSON.parse(readFileSync(file, 'utf8')))), null, 2))
} else if (mode === '--jobs') console.log(JSON.stringify(plan(args).map(r => r.job), null, 2))
else if (mode === '--review' && args.length) {
  const [file, ...ids] = args
  console.log(JSON.stringify(score(plan(ids), JSON.parse(readFileSync(file, 'utf8'))), null, 2))
} else throw Error('Use --jobs [FAMILY...], --review GRADES [FAMILY...], --notes [GRADES], --relay WRITERS [GRADES] or --self-test')
