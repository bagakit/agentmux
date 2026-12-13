// Score recorded decisions offline. The key never enters generation.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { guides, hash, writers, readers } from './method-prompts.mjs'

const cases = hash(await readFile(new URL('./method-transfer.json', import.meta.url)))
const arms = Object.keys(guides)

function score(plan, rows) {
  assert.deepEqual(plan.guides, guides, 'Playbook revision mismatch')
  assert.equal(plan.cases, cases, 'Fixture mismatch')
  const seen = new Set()
  function check(job) {
    const row = rows[job.id]
    assert.equal(row?.id, job.id, 'Missing or displaced observation: ' + job.id)
    assert.equal(row.prompt, hash(job.input), 'Crossed context: ' + job.id)
    assert.ok(row.thread && !seen.has(row.thread), 'Missing or reused thread: ' + job.id)
    seen.add(row.thread)
    assert.ok(row.text.trim(), job.id)
    if (job.q) assert.match(row.choice, /^[ABCD]$/u)
  }
  writers.forEach(check)
  const probes = readers(rows)
  probes.forEach(check)
  assert.equal(seen.size, 78)
  const summary = {}
  for (const arm of arms) {
    const tests = probes.filter(x => x.arm === arm)
    const hit = x => rows[x.id].choice === x.key
    const main = tests.filter(x => !x.swap)
    const swap = tests.filter(x => x.swap)
    assert.equal(new Set(main.map(x => x.q)).size, 24)
    assert.equal(swap.length, 6)
    const groups = list => [...new Set(list.map(x => x.group))].filter(g => list.filter(x => x.group === g).every(hit))
    const stages = [1, 2, 3, 4].map(i => main.filter(x => x.stage === i).filter(hit).length)
    const pairs = main.filter(x => x.stage === 1 && swap.some(y => y.q === x.q))
    const flips = pairs.filter(x => hit(x) && hit(swap.find(y => y.q === x.q))).length
    const subset = Object.values(rows).filter(r => r.id.startsWith(arm + '-'))
    const tokens = field => subset.reduce((n, r) => n + r.usage[field], 0)
    summary[arm] = { main: main.filter(hit).length, stages, complete: groups(main),
      swap: swap.filter(hit).length, flips, fourCells: groups(tests.filter(x => swap.some(y => y.q === x.q))),
      misses: tests.filter(x => !hit(x)).map(x => ({ id: x.id, expected: x.key, observed: rows[x.id].choice })),
      input: tokens('input_tokens'), uncached: tokens('input_tokens') - tokens('cached_input_tokens'), output: tokens('output_tokens') }
  }
  const paired = { both: 0, onlyBaseline: 0, onlyCandidate: 0, neither: 0 }
  for (const x of probes.filter(x => x.arm === 'baseline')) {
    const old = rows[x.id].choice === x.key
    const next = rows[x.id.replace('baseline-', 'candidate-')].choice === x.key
    paired[old ? (next ? 'both' : 'onlyBaseline') : (next ? 'onlyCandidate' : 'neither')]++
  }
  return { ...summary, paired, threads: seen.size, humanMinutesSaved: null }
}

function selfTest() {
  const plan = { guides, cases }
  const rows = {}
  function fill(job) {
    rows[job.id] = { id: job.id, prompt: hash(job.input), thread: job.id, text: 'fixture ' + job.id,
      choice: job.key, usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }
  }
  writers.forEach(fill)
  const tests = readers(rows)
  tests.forEach(fill)
  const ok = score(plan, rows)
  assert.equal(ok.paired.both, 30)
  assert.equal(ok.baseline.flips, 3)
  assert.equal(ok.candidate.fourCells.length, 3)
  for (const x of tests.filter(t => t.swap)) {
    const normal = tests.find(t => t.arm === x.arm && !t.swap && t.q === x.q)
    assert.equal(normal.key === x.key, x.stage === 2)
  }
  const [a, b] = tests
  for (const mutate of [
    data => delete data[a.id],
    data => { data[a.id].thread = data[b.id].thread },
    data => { data[a.id].prompt = data[b.id].prompt },
    data => { data[writers[0].id].text += 'changed' }
  ]) {
    const copy = structuredClone(rows)
    mutate(copy)
    assert.throws(() => score(plan, copy), assert.AssertionError)
  }
  const wrong = tests.find(t => t.arm === 'candidate' && t.swap && t.stage === 1)
  rows[wrong.id].choice = 'D'
  const result = score(plan, rows)
  assert.equal(result.candidate.main, 24)
  assert.equal(result.candidate.flips, 2)
  assert.equal(result.candidate.fourCells.length, 2)
  assert.equal(result.paired.onlyBaseline, 1)
  console.log('Self-test only: 24 core + 6 swap probes per arm. Missing, reused, crossed, stale and wrong-answer controls passed.')
}

const [mode, directory] = process.argv.slice(2)
if (mode === '--self-test' && process.argv.length === 3) selfTest()
else {
  assert.ok(mode === '--review' && directory && process.argv.length === 4, 'Use --self-test or --review DIRECTORY')
  const load = async id => JSON.parse(await readFile(join(directory, id + '.json'), 'utf8'))
  const rows = {}
  for (const job of writers) rows[job.id] = await load(job.id)
  for (const job of readers(rows)) rows[job.id] = await load(job.id)
  console.log(JSON.stringify(score(await load('plan'), rows), null, 2))
}
