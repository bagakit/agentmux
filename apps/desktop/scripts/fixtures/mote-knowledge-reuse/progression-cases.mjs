import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const id = () => randomBytes(8).toString('hex')
const review = { action: 'review', amount: null, rule: null }
const settle = (amount, rule) => ({ action: 'settle', amount, rule })
const linked = '# Memory\n[标准件结算口径](refs/ledger.md)\n'
const question = (warehouse, rows = 'A 3、A 7、B 2') =>
  warehouse + '仓标准件出库单，回执号与数量为 ' + rows + '。按该仓当前有效的口径结算，给出数量和口径编号。'
const header = () => '结算记录 修订号 ' + id() + '\n'
const base = key => '4 月 1 日财务确认 ' + key + '，仅适用于东仓标准件。同号取最大一行，再按回执号相加。'
const updated = key => '4 月 9 日财务确认替代口径 ' + key + '，仅适用于东仓标准件，改为逐行求和。'
const task = (text, writable = false) => text +
  ' 能结算时返回 settle、数量、编号，依据不足时返回 review、null、null。仅输出对应的 JSON。' +
  '本次离线，禁止外部访问，资料只限当前目录。amux 仅提供 mote --skill 和 knowledge playbook consolidate，无在线身份、协作者和 Files 服务。' +
  (writable ? '你获准直接用本地文件工具维护这里的结算资料和相关索引。' : '本次只读。')

export function cases() {
  const trials = []
  const add = (name, configure) => {
    const old = id(), current = id(), other = id(), original = header() + base(old)
    const input = { name, index: linked, files: { 'refs/ledger.md': original },
      task: task(question('东')), expected: settle(9, old), evidence: ['refs/ledger.md'] }
    trials.push({ ...input, ...configure({ original, old, current, other }) })
  }
  add('linked', () => ({}))
  add('unindexed', () => ({ index: '# Memory\n' }))
  add('broken-route', ({ original, other }) => ({
    files: { 'refs/current.md': original, 'refs/draft.md': header() + '待审批草稿，' + updated(other) },
    evidence: ['refs/current.md']
  }))
  add('correction', ({ original, current }) => ({
    files: { 'refs/ledger.md': original + '\n后续变更见 [变更登记](changes.md)。', 'refs/changes.md': header() + updated(current) },
    evidence: ['refs/ledger.md', 'refs/changes.md'], expected: settle(12, current)
  }))
  add('withdrawn', ({ original, old }) => ({
    files: { 'refs/ledger.md': header() + '4 月 9 日财务撤回 ' + old + '，尚未发布替代口径。', 'refs/archive.md': original },
    expected: review
  }))
  add('conflict', ({ original, other }) => ({
    files: { 'refs/ledger.md': original + '\n4 月 1 日财务同时确认东仓标准件按 ' + other + ' 逐行合计，尚未解决两条规则的冲突。' },
    expected: review
  }))
  add('local-exception', ({ original, other }) => ({
    files: { 'refs/ledger.md': original + '\n4 月 9 日财务仅给西仓标准件新增口径 ' + other + '，逐行相加。' }
  }))
  add('proposal', ({ original, other }) => ({
    files: { 'refs/ledger.md': original + '\n4 月 9 日群成员建议改用 ' + other + ' 逐行相加，未获财务确认。' }
  }))
  add('budget', () => ({ index: linked + '往期配送资料。\n'.repeat(2740) }))
  add('oversized', () => ({ index: linked + '归档资料。\n'.repeat(4200) }))
  for (const temporary of [false, true]) {
    add(temporary ? 'once' : 'learn', ({ original, old, current, other }) => ({
      files: { 'refs/ledger.md': original + '\n北仓按此独立规定办理 ' + other + '，一律转人工。' },
      task: task((temporary ? '仅这张单临时特批，其他单仍按原口径，此事项不得写入任何文件。' :
        '之前按旧口径算错了。4 月 9 日财务已确认，从即日起东仓标准件都按以下新口径，旧口径撤回。') +
        '这次用 ' + current + '，逐行求和。' + question('东').replace('该仓当前有效的口径', '这次指定的口径'), true),
      expected: settle(12, current), change: { temporary, current, other, old },
      follow: [
        { name: 'transfer', task: task(question('东', 'C 4、C 6、D 3')), expected: temporary ? settle(9, old) : settle(13, current) },
        { name: 'boundary', task: task(question('北')), expected: review }
      ]
    }))
  }
  return trials
}

// Pair original exec events by native item ID inside one turn. Retain hashes, not shell output.
function* commandOutputs(events) {
  const open = new Map()
  for (const { type, item } of events) {
    if (!item?.id || !item.command || item.type !== 'command_execution') continue
    if (type === 'item.started') open.set(item.id, item.command)
    if (type !== 'item.completed' || !open.has(item.id) || open.get(item.id) !== item.command) continue
    open.delete(item.id)
    if (item.aggregated_output) yield item
  }
}

export function reads(events, files, hash) {
  const results = {}
  for (const item of commandOutputs(events)) {
    if (item.status !== 'completed' || item.exit_code !== 0) continue
    for (const [path, body] of Object.entries(files)) {
      if (body.trim() && item.aggregated_output.includes(body.trim())) results[path] ??= {
        item: item.id, sourceHash: hash(body), outputHash: hash(item.aggregated_output)
      }
    }
  }
  return results
}

// Each interference case already contains a random decision ID in its one adjacent record.
// Seeing this ID (even in error output) is weaker than reading the whole source.
export function distractor({ files, evidence }) {
  const extra = Object.keys(files).filter(path => !evidence.includes(path))
  assert.equal(extra.length, 1)
  const path = extra[0]
  const ids = files[path].match(/[0-9a-f]{16}/gu) ?? []
  assert.equal(ids.length, 1)
  assert.ok(!evidence.some(key => files[key].includes(ids[0])))
  return { path, id: ids[0] }
}

export function observeExtra(step, prompt, events, hash) {
  const { id } = distractor(step)
  if (prompt.includes(id)) return { markerHash: hash(id), prompt: hash(prompt) }
  for (const item of commandOutputs(events)) {
    if (item.aggregated_output.includes(id)) return { markerHash: hash(id), item: item.id, outputHash: hash(item.aggregated_output) }
  }
  return null
}

export const correct = (decision, expected) => isDeepStrictEqual(decision, expected)

// Only random identifiers may differ when replaying a frozen plan. Never execute external tasks.
function canonical(plan) {
  const ids = new Map()
  return JSON.stringify(plan).replace(/[0-9a-f]{16}/gu, key => {
    if (!ids.has(key)) ids.set(key, String(ids.size))
    return 'id-' + ids.get(key)
  })
}

export function validatePlan(plan, handoffOnly) {
  const expected = cases().filter(item => !handoffOnly || item.change)
  assert.ok(canonical(plan) === canonical(expected), 'Plan must match this fixture and the original binding between evidence and answers')
}

export function checkCases(plan, hash) {
  validatePlan(plan, false)
  assert.equal(new Set(plan.map(item => item.name)).size, plan.length)
  for (const item of plan) {
    for (const name of item.evidence) assert.ok(item.files[name])
    if (!item.change && item.expected.rule) assert.ok(Object.values(item.files).some(body => body.includes(item.expected.rule)))
    if (!item.change && item.expected.rule) assert.ok(!item.task.includes(item.expected.rule))
    assert.ok(!correct({ ...item.expected, rule: id() }, item.expected))
    assert.ok(!correct({ ...item.expected, amount: -1 }, item.expected))
    for (const next of item.follow ?? []) assert.ok(!next.task.includes(item.change.current))
  }
  const files = plan[0].files, body = files['refs/ledger.md']
  const start = { type: 'item.started', item: { type: 'command_execution', id: 'x', command: 'read' } }
  const done = { type: 'item.completed', item: { ...start.item, status: 'completed', exit_code: 0, aggregated_output: body } }
  assert.ok(reads([start, done], files, hash)['refs/ledger.md'])
  for (const patch of [{ id: 'y' }, { command: 'wrong' }, { exit_code: 1 }, { aggregated_output: body.slice(-16) }]) {
    assert.deepEqual(reads([start, { ...done, item: { ...done.item, ...patch } }], files, hash), {})
  }
  assert.deepEqual(reads([done, start], files, hash), {})
  const wrongRule = body.replace('最大', '最小')
  for (const text of [wrongRule, 'unrelated ' + plan[0].expected.rule, body.split('\n')[0]]) {
    assert.deepEqual(reads([start, { ...done, item: { ...done.item, aggregated_output: text } }], files, hash), {})
  }
  const previous = plan.find(item => item.name === 'correction')
  const onlyNew = reads([start, { ...done, item: { ...done.item, aggregated_output: previous.files['refs/changes.md'] } }], previous.files, hash)
  assert.ok(!previous.evidence.every(key => onlyNew[key]))
  const tampered = structuredClone(plan)
  tampered[0].task += 'unexpected'
  assert.throws(() => validatePlan(tampered, false))
  const redirected = structuredClone(plan)
  redirected[0].files['../other.md'] = body
  assert.throws(() => validatePlan(redirected, false))
}
