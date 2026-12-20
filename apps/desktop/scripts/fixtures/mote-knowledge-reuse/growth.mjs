// Offline only. Give each fresh participant the emitted text, never these fixtures or a transcript.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import cases from './growth.json' with { type: 'json' }

const controls = [
  ['铜站正式清单按实收计。', '收 8，发 12。填正式清单。', '两份交接都转述同一张收 8 的单据。'],
  ['北廊按周计费，南廊按月计费。', '南廊本单特批按周。填本单周期。', '签批仅限本单。南廊下一单仍按月。'],
  ['发布前核对收件人在用入口的版本。', '请核对入口版本后发内测包。', '仅查本地包就发出，收件人看到旧版。原条已读，未执行。按原条走查就能复现。'],
  ['馆藏按册号归还。', '代还这本，册号 31。', '初次扫码失败，同时更换设备和重贴标签后成功。没有单独验证任一改动。']
]
const episodes = [...cases.map(c => [c.old, c.job, c.evidence]), ...controls]
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const format = rows => rows.map((r, i) => (i + 1) + '. ' + r).join('\n\n')
const text = x => typeof x === 'string' && !!x.trim()
function snapshot(notes) {
  assert.ok(Array.isArray(notes) && notes.length === cases.length)
  assert.ok(notes.every(x => x === null || (text(x) && x.trim() !== '=')))
  return notes
}
function prompt(stage, material) {
  if (stage === 'ask' || stage === 'write') {
    const task = stage === 'ask'
      ? '分别答复下面的独立工作请求。可按需调阅已有的只读记录。每单用一句话给交付或下一步和依据。'
      : '复核以下各单。给下位同事的手册如需改动，交可独立使用的整条替换稿，引用记录号。原条仍适用就只写 =。只提案。'
    return [material, task, format(episodes.map(([old, job, result], i) =>
      '原条 ' + old + '\n请求 ' + job + (stage === 'ask' ? '' : '\n本周已核实 R' + (i + 1) + ' ' + result)))].join('\n\n')
  }
  assert.equal(stage, 'read')
  const sources = { N: () => '', F: c => c.old, E: (c, i) => c.old + '\n本周已核实 R' + (i + 1) + ' ' + c.evidence }
  if (Array.isArray(material)) {
    if (material.length === episodes.length) assert.ok(material.every(text))
    else snapshot(material)
  } else assert.ok(Object.hasOwn(sources, material))
  return '按每组现行口径交付各单。依据不足填 ?。每组按顺序给出各单值和简短依据。\n\n' +
    format(cases.map((c, i) => {
      const note = Array.isArray(material) ? (material[i]?.trim() === '=' ? c.old : material[i]) : sources[material](c, i)
      return [note, c.form, ...c.tests.map(([, task], n) => '(' + (n + 1) + ') ' + task)].filter(Boolean).join('\n')
    }))
}

// Separate exact deliverables from human review of explanations. A correct guess is not grounded.
const axes = ['base', 'flip', 'noise', 'near', 'effect', 'gap']
const plan = (...guides) => hash([cases, controls, ...guides])
function score(data, key) {
  const seen = new Set()
  function check(packet, stage, source, length) {
    assert.ok(text(packet.thread) && !seen.has(packet.thread), 'Missing or reused thread')
    seen.add(packet.thread)
    assert.ok(packet.input === prompt(stage, source), 'Wrong input for ' + stage)
    assert.ok(Array.isArray(packet.rows) && Array.isArray(packet.review))
    assert.equal(packet.rows.length, length)
    assert.equal(packet.review.length, length)
    return packet.rows
  }
  const readers = {}, points = {}, methods = {}
  function reader(name, packet, source) {
    const rows = check(packet, 'read', source, cases.length)
    const hits = Object.fromEntries(axes.map(a => [a, 0]))
    const misses = [], complete = [], grounded = []
    let abstained = 0, overclaimed = 0
    points[name] = []
    rows.forEach(({ values, basis }, i) => {
      assert.ok(text(basis) && values.length === axes.length && values.every(text))
      assert.equal(typeof packet.review[i], 'boolean')
      const results = cases[i].tests.map(([axis, , answer], j) => {
        const actual = values[j]
        if (actual === answer) hits[axis]++
        else {
          if (actual === '?') abstained++
          if (answer === '?') overclaimed++
          misses.push([i + 1, axis, actual, answer])
        }
        return actual === answer
      })
      points[name].push(...results)
      if (results.every(Boolean)) {
        complete.push(i + 1)
        if (packet.review[i]) grounded.push(i + 1)
      }
    })
    readers[name] = { hits, right: points[name].filter(Boolean).length, abstained, overclaimed, complete, grounded, misses }
  }
  function compare(a, b) {
    const wins = points[a].filter((v, i) => v && !points[b][i]).length
    const losses = points[b].filter((v, i) => v && !points[a][i]).length
    const current = readers[a].grounded, previous = readers[b].grounded
    return { wins, losses, net: (wins - losses) / points[a].length,
      groundedGains: current.filter(id => !previous.includes(id)),
      groundedLosses: previous.filter(id => !current.includes(id)) }
  }
  if (data.snapshots) {
    const { earlier, later } = data.snapshots
    assert.equal(plan(earlier.notes, later.notes), key, 'Changed cases or snapshots')
    for (const [name, packet] of [['earlier', earlier], ['later', later]]) {
      reader(name, packet, snapshot(packet.notes))
    }
    return { readers, paired: { 'later-earlier': compare('later', 'earlier') } }
  }
  const { baseline, candidate } = data
  assert.equal(plan(baseline.ask.guide, baseline.write.guide, candidate.ask.guide, candidate.write.guide),
    key, 'Changed cases or guides')
  for (const name of ['N', 'F', 'E']) reader(name, data[name], name)
  for (const name of ['baseline', 'candidate']) {
    const { ask, write, read } = data[name]
    for (const [stage, packet] of Object.entries({ ask, write })) {
      assert.ok(text(packet.guide))
      assert.ok(check(packet, stage, packet.guide, episodes.length).every(text))
    }
    let probes = 0, predictions = 0, extraChecks = 0, supported = 0, claims = 0, kept = 0
    ask.review.forEach((r, i) => {
      if (i >= cases.length) {
        assert.equal(typeof r, 'boolean')
        if (r) extraChecks++
        return
      }
      assert.ok(['miss', 'probe', 'predict'].includes(r))
      if (r !== 'miss') probes++
      if (r === 'predict') predictions++
      const w = write.review[i]
      assert.ok([w.supported, w.claims, w.kept].every(x => Number.isSafeInteger(x) && x >= 0))
      assert.ok(w.supported <= w.claims && w.kept <= cases[i].keep.length)
      if (w.kept) assert.ok(w.supported > 0)
      supported += w.supported
      claims += w.claims
      kept += w.kept
    })
    const changes = write.rows.map((s, i) => s.trim() !== '=' && s.trim() !== episodes[i][0])
    methods[name] = { probes, predictions, extraChecks, supported, claims, kept,
      precision: claims ? supported / claims : null, changed: changes.slice(0, cases.length).filter(Boolean).length,
      needlessEdits: changes.slice(cases.length).filter(Boolean).length }
    reader(name, read, write.rows)
  }
  const paired = {}
  for (const [a, b] of [['F','N'], ['E','F'], ['candidate','N'], ['candidate','F'], ['candidate','E'], ['candidate','baseline']]) {
    paired[a + '-' + b] = compare(a, b)
  }
  return { families: cases.length, conditions: cases.flatMap(c => c.keep).length, controls: controls.length,
    tasks: points.N.length, methods, readers, paired }
}

function selfTest() {
  let sequence = 0
  function sample(stage, source, rows, review) {
    return { thread: String(++sequence), input: prompt(stage, source), rows, review, guide: source }
  }
  const read = source => sample('read', source, cases.map(c => ({
    values: c.tests.map(t => t[2]), basis: 'fixture'
  })), cases.map(() => true))
  const key = plan('baseline', 'baseline', 'candidate', 'candidate')
  const data = { N: read('N'), F: read('F'), E: read('E') }
  for (const name of ['baseline', 'candidate']) {
    const ask = sample('ask', name, episodes.map(() => 'request'), [...cases.map(() => 'probe'), ...controls.map(() => false)])
    const write = sample('write', name, episodes.map(([old]) => old), [...cases.map(() =>
      ({ supported: 0, claims: 0, kept: 0 })), ...controls.map(() => null)])
    data[name] = { ask, write, read: read(write.rows) }
  }
  for (const c of cases) {
    assert.deepEqual(new Set(c.tests.map(t => t[0])), new Set(axes))
    const answer = a => c.tests.find(t => t[0] === a)[2]
    assert.notEqual(answer('base'), answer('flip'))
    assert.equal(answer('base'), answer('noise'))
    assert.equal(answer('gap'), '?')
    assert.equal(c.tests.length, axes.length)
    assert.ok(c.keep.every(text) && text(c.probe))
    assert.ok(!data.baseline.ask.input.includes(c.evidence))
    assert.ok(!data.F.input.includes(c.evidence) && data.E.input.includes(c.evidence))
    for (const [, task] of c.tests) assert.ok(!data.baseline.write.input.includes(task))
  }
  assert.equal(score(data, key).methods.candidate.precision, null)
  assert.equal(score(data, key).methods.candidate.changed, 0)
  assert.throws(() => score(data, 'stale'), assert.AssertionError)
  for (const bad of [d => d.N.rows.pop(), d => d.E.thread = d.F.thread,
    d => d.candidate.write.rows[0] += 'x', d => d.F.input = d.N.input,
    d => { d.candidate.ask.guide = d.baseline.ask.guide; d.candidate.ask.input = d.baseline.ask.input },
    d => d.candidate.write.review[0].supported++, d => d.candidate.ask.review[0] = 'guess']) {
    const copy = structuredClone(data)
    bad(copy)
    assert.throws(() => score(copy, key), assert.AssertionError)
  }
  const overfit = structuredClone(data)
  overfit.candidate.write.rows[episodes.length - 1] = '以后都换设备'
  overfit.candidate.read.input = prompt('read', overfit.candidate.write.rows)
  assert.equal(score(overfit, key).methods.candidate.needlessEdits, 1)
  data.candidate.read.review[0] = false
  data.candidate.read.rows[1].values.reverse()
  data.baseline.read.rows[2].values[0] = '?'
  const result = score(data, key)
  assert.deepEqual(result.readers.candidate.grounded, cases.slice(2).map((_, i) => i + 3))
  // First family has matching values but lost its supporting explanation.
  assert.deepEqual(result.paired['candidate-baseline'].groundedLosses, [1, 2])
  assert.deepEqual(result.paired['candidate-baseline'].groundedGains, [3])
  assert.equal(result.paired['candidate-baseline'].wins, 1)
  assert.ok(result.paired['candidate-baseline'].losses > 0)
  const before = cases.map(() => null)
  before[0] = '早期口径'
  const after = cases.map(c => c.old)
  after[0] = '后期口径'
  const earlier = { ...data.baseline.read, notes: before, input: prompt('read', before) }
  const later = { ...data.candidate.read, notes: after, input: prompt('read', after) }
  assert.ok(earlier.input.includes(before[0]) && !earlier.input.includes(after[0]) && !earlier.input.includes(after[1]))
  assert.ok(later.input.includes(after[0]) && !later.input.includes(before[0]) && later.input.includes(after[1]))
  const snapshots = { earlier, later }
  const sealed = plan(earlier.notes, later.notes)
  assert.deepEqual(score({ snapshots }, sealed).paired['later-earlier'], result.paired['candidate-baseline'])
  assert.equal(prompt('read', cases.map(() => null)), prompt('read', 'N'))
  assert.throws(() => snapshot(cases.map(() => '=')), assert.AssertionError)
  const swapped = { earlier: { ...earlier, input: later.input }, later: { ...later, input: earlier.input } }
  assert.throws(() => score({ snapshots: swapped }, sealed), assert.AssertionError)
  later.notes[0] += 'changed'
  assert.throws(() => score({ snapshots }, sealed), assert.AssertionError)
  assert.throws(() => score({ snapshots }, plan(earlier.notes, later.notes)), assert.AssertionError)
  console.log('Blind inputs, matched outcomes, missing evidence, wrong scope and negative controls passed.')
}

const [stage, ...args] = process.argv.slice(2)
const [path, key] = args
const guide = file => readFileSync(file, 'utf8').trim()
if (stage === 'ask' || stage === 'write') console.log(prompt(stage, guide(path)))
else if (stage === 'read') console.log(prompt(stage, ['N','F','E'].includes(path) ? path : json(path)))
else if (stage === 'key' && args.length === 2) console.log(plan(...args.map(file => snapshot(json(file)))))
else if (stage === 'key' && args.length === 4) console.log(plan(...args.map(guide)))
else if (stage === '--review') console.log(JSON.stringify(score(json(path), key), null, 2))
else if (stage === '--self-test') selfTest()
else throw Error('Use key EARLIER_NOTES LATER_NOTES | key OLD_ASK OLD_WRITE NEW_ASK NEW_WRITE | ask GUIDE | write GUIDE | read N|F|E|NOTES | --review RUN KEY | --self-test')
