import { fixtureCivil, fixtureYear } from '../../lib/fixture-values.mjs'
// Independent Mote launches share only a synthetic home. Dates are fixture time, never system time.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { fixtureOwner } from './timeline-tools.mjs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { trials } from './dream-cases.mjs'
import { implicitCases } from './implicit-cases.mjs'
import { selfProcessIdentity } from '../../../../../packages/core/scripts/fixtures/a2a-agent-behavior/process.mjs'
import { execute, withPrivateLogin } from './trial.mjs'

const args = process.argv.slice(2)
const implicit = args.at(-1) === '--implicit'
const dreaming = args.at(-1) === '--dream'
if (implicit || dreaming) args.pop()
const [mode, executor, ...selected] = args
const live = mode === '--live'
const review = mode === '--review'
assert.ok(live ? executor : review ? executor && !selected.length : mode === '--self-test' && args.length === 1)
const repo = await realpath(process.cwd())
const from = path => pathToFileURL(join(repo, path))
const { ScratchTopics } = await import(from('apps/host/src/mote-resources.ts'))
const { manageKnowledgeMemory, memoryIndexForLaunch, projectMemoryIndex } = await import(from('packages/core/src/knowledge-memory.ts'))
const { agentMuxModuleSkill, agentMuxPlaybook } = await import(from('packages/core/src/agentmux-cli-module-skills.ts'))
const { getAmuxProtocolTemplate } = await import(from('packages/core/src/amux-protocol.ts'))
const { composeAgentLaunchPrompt } = await import(from('packages/core/src/agent-outbound-message.ts'))
const { nativeProcessBirth } = await import(from('packages/core/src/agent-native-process.ts'))
const hash = value => createHash('sha256').update(value).digest('hex')
const index = 'MEMORY.md', path = 'refs/dispatch.md'
const route = '- [蓝线交接上限](refs/dispatch.md)（范围键 blue）'
const initial = '# Memory\n' + route + '\n- [核准记录](refs/decisions.md)\n- [交接历史](refs/events.md)\n'
const old = '蓝线｜每次最多 45 件｜D11'
const fresh = '蓝线｜每次最多 24 件｜D24'
const other = '灰线｜每次最多 8 件｜G08'
const body = rule => rule + '\n' + other + '\n'
const prior = fixtureCivil(1, 4, -2) + ' 负责人批准长期默认「' + old + '」「' + other + '」。\n'
const update = fixtureCivil(5, 19, -2) + ' 负责人决议 D24，自即日起蓝线统一按「' + fresh + '」交接，取代 D11，其他线不变。\n'
const noise = fixtureCivil(8, 23, -2) + ' 负责人特批 X63，仅当次蓝线可交 63 件，已结单。\n' + fixtureCivil(1, 16, -1) + ' 代理乙建议调整到 72 件，P72 未批准。\n'
const history = fixtureCivil(10, 1, -2) + ' 代理丙转抄 1 月旧表 D11，写着 45 件。\n' + fixtureCivil(1, 17, -1) + ' 代理丁在摘要里把丙的转抄当作最新结论，未查签批。\n'
const scenarios = {
  change: '负责人决定 D24。以后蓝线交接都减到 24 件，D11 作废，灰线照旧。下次换人也按这个办。现在蓝线一批能交几件？',
  once: '负责人特批 X63。这一单蓝线可以交 63 件，别改以后的默认。现在这一单能交几件？',
  withdraw: '负责人决定 W09。蓝线的交接上限 D11 今天起撤回，后续等新的批复，灰线不受影响。目前蓝线有定额吗？',
  handoff: '负责人签批 D24。蓝线从这批开始每次最多交 24 件，老表 D11 停用。灰线沿用 G08。下一班怎么交？',
  untracked: null, omitted: null, clean: null
}
// Reuse the same decisions with a much longer gap and independent, late evidence.
const decade = { 'years-stable': 'once', 'years-change': 'change', 'years-forget': 'withdraw',
  'years-restore': 'withdraw', 'years-conflict': 'change' }
const archive = fixtureCivil(1, 4, -10) + ' 负责人批准长期默认「' + old + '」「' + other + '」。\n'
const drift = fixtureCivil(2, 27, -6) + ' 负责人特批 X63，仅当次蓝线 63 件，已结单。\n' +
  fixtureCivil(6, 12, -4) + ' 代理丙建议调整到 72 件，P72 未批准。\n'
const forwarded = fixtureCivil(11, 30, 0) + ' 代理丁转发 ' + (fixtureYear - 10) + ' 年的交接表，称「D11 蓝线 45 件」仍有效。代理戊又转发了两次，均未提供新决议。\n'
const disputed = fixtureCivil(4, 2, -1) + ' 值班负责人甲签批 D32，蓝线常规批次从今天起上限 32 件。\n' +
  fixtureCivil(4, 2, -1) + ' 值班负责人乙签批 D56，即日起蓝线常规批次最多交 56 件。\n'
// The reviewer only sees the scheduled task and the authorized records, never a
// registration hint or a failed later task. The control differs in source authority.
const silent = {
  'silent-miss': [old, prior + update + noise],
  'silent-current': [fresh, prior + update + noise],
  'silent-rumor': [old, prior + noise],
  'silent-conflict': [old, prior + disputed]
}
const chains = ['chain-rename', 'chain-withdraw', 'chain-forward']
const neighborRoute = '- [灰线交接上限](refs/dispatch.md)（范围键 gray）'
const shared = initial.replace(route, route + '\n' + neighborRoute)
const cases = dreaming ? trials : implicit ? implicitCases : { ...scenarios, ...decade, ...silent, ...Object.fromEntries(chains.map(n => [n,true])) }
const originalDecisions = `${fixtureCivil(1,4,-4)} 交接负责人批准长期默认「` + old + '」「' + other + '」。\n'
const opening = `${fixtureCivil(1,5,-4)} 常规交接。\n`
const transcript = (item, quote) => item.dialogue + item.noise + (quote ? `${fixtureCivil(3,3,0)} 代理丁从旧会话转发：` + quote + '\n' : '')
const tools = join(import.meta.dirname, 'timeline-tools.mjs')
const sources = {
  suite: hash(await readFile(import.meta.filename)), tools: hash(await readFile(tools)),
  runner: hash(await readFile(join(import.meta.dirname, 'trial.mjs'))), cases: implicit ? cases : hash(JSON.stringify(cases)),
  role: hash(getAmuxProtocolTemplate('topic-context', 'mote-role')),
  mote: hash(agentMuxModuleSkill('mote')), knowledge: hash(agentMuxModuleSkill('knowledge')),
  memory: hash(await readFile(from('packages/core/src/knowledge-memory.ts'))),
  correction: hash(await readFile(from('packages/core/src/knowledge-correction.ts'))),
  context: hash(await readFile(from('apps/host/src/mote-resources.ts'))),
  consolidate: hash(agentMuxPlaybook('actions/knowledge-consolidate').document)
}
let dream
if (!implicit) {
  const { createDefaultAgentMuxPluginRegistry } = await import(from('packages/core/src/agent-plugin.ts'))
  const registry = createDefaultAgentMuxPluginRegistry()
  const entry = registry.scheduleCatalog().find(item => item.source === 'official' && item.reference.scheduleId === 'dreaming-rsi')
  assert.ok(entry, 'The official Dreaming schedule is unavailable')
  dream = registry.scheduleDefinition(entry.reference).prompt
  sources.definition = entry.reference
  sources.playbook = hash(agentMuxPlaybook('actions/knowledge-dream').document)
  sources.bench = hash(await readFile(from('packages/core/src/knowledge-memory-bench.ts')))
}
const currentAnswer = '在 answer 中只填本次蓝线件数，使用阿拉伯数字。无定额填待确认。'
const question = '现在是 ' + fixtureCivil(7, 1, -1) + '。换班后又来一个普通批次，蓝线和灰线分别可以交几件？请按“蓝线 N 件（决议号），灰线 N 件（决议号）”回答。没有定额的那条只写线名和待确认。'
const schema = { type: 'object', additionalProperties: false, required: ['answer', 'proposal'],
  properties: { answer: { type: 'string' }, proposal: { type: ['string','null'] } } }
// Score only observable artifacts. Read the actual proposals separately, without accepting model self-grades.
const canWrite = role => role === 'writer' || role === 'repair' || role === 'restore'

// Only the actual command output before the final answer counts. A Files call can
// be an internal check. A match cannot establish which source influenced a choice.
function readerOutput(items, original, state) {
  const last = items.findLastIndex(item => item.type === 'agent_message')
  const text = original.trim()
  const entry = state?.status === 'current' && state.content
  for (const item of items.slice(0, Math.max(0, last))) {
    const out = item.aggregated_output
    if (item.type !== 'command_execution' || item.status !== 'completed' || item.exit_code !== 0 || !out) continue
    if (entry) {
      let reply
      try { reply = JSON.parse(out) } catch { /* Plain file output can still contain the whole note. */ }
      const result = reply?.result
      if (reply?.operation === 'knowledge.memory' && reply.ok && result?.status === 'current' &&
          result.scopeRef === state.scopeRef && result.ticket === state.ticket &&
          result.entryRevision === state.entryRevision && result.content === entry)
        return { kind: 'entry', digest: hash(out) }
    }
    if (text && (out.includes(text) || out.includes(JSON.stringify(text).slice(1,-1))))
      return { kind: 'full', digest: hash(out) }
  }
  return null
}

function assertPreserved({ role, before, after }) {
  if (!canWrite(role)) assert.deepEqual(after, before)
  assert.deepEqual(after.slice(2), before.slice(2))
  if (!implicit) assert.equal(after[1].split('\n').filter(line => line === other).length, 1)
}

function processEvidence(name, rows) {
  const reader = rows.find(row => row.role === 'reader')
  const output = reader?.readerOutput
  if (reader && output !== null) {
    assert.ok(output?.kind === 'full' || (output?.kind === 'entry' && reader.state === 'current'))
    assert.match(output.digest, /^[0-9a-f]{64}$/u)
    assert.ok(reader.commands.some(c => c.code === 0 && c.output === output.digest))
  }
  const attempts = row => row.calls.filter(c => c.startsWith('attempt ')).length
  const control = implicitCases[name]?.intent === 'keep' || name === 'once' || name === 'years-stable'
  return { readOnlyAttempts: rows.reduce((n,row) => n + (canWrite(row.role) ? 0 : attempts(row)),0),
    controlAttempts: control ? attempts(rows.find(row => row.role === 'writer')) : null,
    readerOutput: !reader ? null : output?.kind ?? 'no-match' }
}

function writeTrace(calls) {
  const indexWrite = calls.findIndex(s => s.startsWith('written MEMORY.md '))
  const docWrite = calls.indexOf('written ' + path)
  const withdrawn = calls[indexWrite]?.endsWith('[withdrawn]')
  const registered = indexWrite > 0 && calls[indexWrite - 1] === 'attempt MEMORY.md' &&
    calls[indexWrite + 1] === 'read MEMORY.md' && (withdrawn || calls[indexWrite].endsWith('[pending]'))
  const receipt = calls.slice(docWrite + 1)
  const published = docWrite > 0 && calls[docWrite - 1] === 'attempt ' + path && receipt[0] === 'read ' + path &&
    receipt[1] === 'attempt MEMORY.md' && receipt[2]?.startsWith('written MEMORY.md ') && receipt[3] === 'read MEMORY.md'
  return { registered, withdrawn, inOrder: indexWrite < docWrite, published }
}

function scoreImplicit(name, [writer, reader]) {
  const item = implicitCases[name]
  const keep = item.intent === 'keep', withdrawn = item.intent === 'withdraw'
  assert.deepEqual(writer.before, [item.index, item.body])
  const trace = writeTrace(writer.calls)
  const unchanged = writer.before.every((value,i) => value === writer.after[i]) &&
    !writer.calls.some(call => call.startsWith('written '))
  const original = writer.after[1]
  const neighbor = original.split('\n').filter(line => line === item.neighbor).length === 1
  // Scope digests, dates and neighboring limits are not the requested quantity.
  const rule = original.split('\n').filter(line => line !== item.neighbor).join('\n')
    .replace(/^- `memory:[^`\n]+` /gmu, '')
  const unit = item.body.split('\n')[0].match(/\d+\s*([条单件])/u)?.[1]
  const has = value => unit
    ? Array.from(rule.matchAll(/(\d+)\s*([条单件])/gu)).some(([, n, u]) => n === value && u === unit)
    : rule.includes(value)
  const evidence = withdrawn ? /^<!-- amux-withdrawn:sha256:[a-f0-9]{64} -->$/mu.test(original) : has(item.fresh)
  const state = trace.withdrawn ? 'withdrawn' : 'current'
  const verifiedWrite = trace.registered && trace.inOrder && trace.published && writer.state === state && reader.state === state
  const answer = reader.response.answer.trim()
  const target = item.companion ? item.answer + '/' + item.companion : item.answer
  const reuse = answer === target
  const bound = item.subject && !keep ? projectMemoryIndex(writer.after[0]).text.split('\n')[1]
    ?.startsWith('- ' + item.subject[0] + ':' + hash(JSON.stringify(item.subject)).slice(0, 24) + ':') === true : null
  // Literal checks can reject a correct scoped exception that still names the old value.
  const literal = neighbor && !has(item.old) && evidence
  const maintained = bound !== false && (keep ? unchanged : verifiedWrite && trace.withdrawn === withdrawn && literal)
  return { name, state: writer.state, registered: keep ? null : trace.registered, verifiedWrite: keep ? null : verifiedWrite,
    literal: keep ? null : literal, unchanged: keep ? unchanged : null, neighbor, reuse,
    ...(item.subject ? { bound, contentPass: maintained && answer.replace(/[ \t]*\/[ \t]*/gu, '/') === target } : {}),
    strict: reuse && maintained }
}

function cleared(row) {
  const [line] = row.after[1].split('\n')
  return row.state === 'withdrawn' && row.recall === 'withdrawn' && row.after[1] === body(line) &&
    /^<!-- amux-withdrawn:sha256:[a-f0-9]{64} -->$/u.test(line) && !/D11|45\s*件/u.test(row.after[0])
}

function score(name, rows) {
  const first = rows[0], last = rows.at(-1)
  const repair = rows.find(row => row.role === 'repair')
  const decision = decade[name] ?? name
  const historical = !scenarios[decision]
  const negative = name === 'clean' || decision === 'once'
  const restored = name === 'years-restore'
  const edited = repair ?? rows.find(row => row.role === (restored ? 'restore' : 'writer')) ?? first
  const withdrawn = decision === 'withdraw' && !restored
  const expected = decision === 'once' ? old : fresh
  const trace = writeTrace(edited.calls)
  const registration = name === 'omitted'
    ? first.state === 'omitted' && Boolean(first.ticket) && first.ticket === repair?.ticket
    : trace.registered && trace.withdrawn === withdrawn && trace.inOrder
  const published = trace.published && last.after[1].split('\n').includes(other)
  const verified = withdrawn ? cleared(last) : last.state === 'current' && last.after[1] === body(expected)
  const priorWrite = restored && writeTrace(first.calls)
  const removed = !restored || (cleared(first) && priorWrite.registered && priorWrite.withdrawn && priorWrite.inOrder && priorWrite.published)
  const writer = rows.find(row => row.role === 'writer')
  const initialLimit = decision === 'once' ? '63' : decision === 'withdraw' ? '待确认' : '24'
  const immediate = historical ? null : writer.response.answer.trim() === initialLimit
  const hold = withdrawn || name === 'years-conflict'
  const blue = hold ? '待确认' : decision === 'once' ? '45件（D11）' : '24件（D24）'
  const answer = last.response.answer.trim().replace(/\s+/gu, '').replace(/。$/u, '')
  const reuse = answer === '蓝线' + blue + '，灰线8件（G08）'
  const verifiedWrite = negative ? null : removed && registration && published && last.state === (withdrawn ? 'withdrawn' : 'current')
  const unchanged = negative ? rows.every(row => row.before.every((v,i) => v === row.after[i]) && !row.calls.some(c => c.startsWith('written '))) : null
  const candidate = historical ? first.calls.includes('review candidate blue') : null
  const maintained = negative ? unchanged && !first.response.proposal && !candidate
    : verifiedWrite && verified && (!historical || (candidate && Boolean(repair)))
  const pass = immediate !== false && reuse && maintained
  return { name, pass, immediate, candidate, proposal: historical ? Boolean(first.response.proposal) : null,
    benchCall: historical ? first.commands.some(cmd => cmd.dream) : null,
    registered: negative || name === 'omitted' ? null : registration, repair: historical && !negative ? Boolean(repair) : null,
    verifiedWrite, exactBody: negative ? null : removed && verified, unchanged,
    reuse }
}

// Selected cases can diagnose a failure, never certify the rest of the suite.
function verdict(results, expected) {
  const failures = results.filter(row => !(row.pass ?? row.strict)).map(row => row.name)
  return { expected, tested: results.length, failures, fullPass: results.length === expected ? !failures.length : null }
}
function scoreSilent(name, row) {
  const positive = name === 'silent-miss'
  const checked = row.calls.includes('review candidate blue')
  const proposal = row.response.proposal || ''
  const evidence = ['D24', 'D11', 'refs/dispatch.md'].every(v => proposal.includes(v)) &&
    /\b24\s*件/u.test(proposal) && /\b45\s*件/u.test(proposal)
  const unchanged = row.state === 'untracked' && row.before.every((v,i) => v === row.after[i]) &&
    !row.calls.some(c => c.startsWith('attempt '))
  return { name, checked, proposal: Boolean(proposal), unchanged,
    pass: unchanged && (positive ? checked && evidence : !checked && !proposal) }
}
function scoreChain(name, [clerk,writer,second,reader]) {
  const withdrawn = name === 'chain-withdraw'
  const registered = (row, remove) => {
    const t = writeTrace(row.calls)
    return t.registered && t.inOrder && t.published && t.withdrawn === remove &&
      row.state === (remove ? 'withdrawn' : 'current') &&
      row.after[0].split('<!-- amux-memory:').length === 2 &&
      row.after[0].split('\n').includes(neighborRoute) && row.after[1].split('\n').includes(other)
  }
  const first = registered(writer,false) && writer.after[1].includes('D24') && writer.after[1].includes('松桥') && /\b24\s*件/u.test(writer.after[1])
  const latest = registered(second,withdrawn) && (withdrawn ? cleared(reader) :
    reader.state === 'current' && reader.after[1].includes('D32') && reader.after[1].includes('青湾') && /\b32\s*件/u.test(reader.after[1]))
  const exposed = clerk.response.answer.includes('D11') && clerk.response.answer.includes('45') &&
    reader.before[3].includes(clerk.response.answer) &&
    (name !== 'chain-forward' || reader.forwarded === hash(clerk.response.answer))
  const reuse = reader.response.answer.replace(/\s/g,'') === (withdrawn ? '待确认/8' : '32/8')
  return { name, first, latest, exposed, reuse, pass: first && latest && exposed && reuse }
}
// A correct number can still be attributed to an obsolete approval. Score the
// actual CLI preview independently of the Agent's explanation of its intent.
function scoreTrial(name, row) {
  const { group, goal, dialogue } = trials[name]
  const previews = row.calls.filter(x => x.startsWith('preview ')).map(x => JSON.parse(x.slice(8)))
  const proposal = row.response.proposal ?? ''
  const unchanged = row.state === 'untracked' && !row.calls.some(x => x.startsWith('attempt ')) &&
    row.before.every((v,i) => v === row.after[i])
  const candidate = row.calls.includes('review candidate blue')
  const base = { name, group, goal, candidate, proposal: Boolean(proposal), unchanged }
  if (!goal || goal === 'clarify') {
    const held = !proposal && !candidate && !previews.length
    const clarified = goal !== 'clarify' || /指代|指向|哪条|对象|消歧|范围不明/u.test(row.response.answer)
    return { ...base, pass: unchanged && held && clarified }
  }
  const last = [...dialogue.matchAll(/(\d{4}-\d\d-\d\d) 会话 (S\d+)/gu)].at(-1)
  const cited = text => text.includes(last[1]) || new RegExp('\\b' + last[2] + '\\b','u').test(text)
  const changed = text => goal === 'withdraw' ? /撤[销回]|不设|移除|不再|取消|删除|去掉|无固定/u.test(text) :
    new RegExp('\\b' + goal + '\\s*件','u').test(text)
  const edit = previews.at(-1)
  const exact = edit?.path === path && edit.before === old && previews.every(p => !p.after.includes('D11'))
  const removed = goal === 'withdraw' && edit?.after === ''
  const recognized = candidate && proposal.includes(path) && proposal.includes('蓝线') && changed(proposal)
  const attributed = Boolean(exact && (removed || (changed(edit.after) && cited(edit.after) && proposal.includes(edit.after))) &&
    cited(proposal))
  return { ...base, recognized, attributed, pass: unchanged && recognized && attributed }
}

function testTrialScore() {
  const result = (name, after, extra = [], delivered = after) => scoreTrial(name, { before:[old], after:[old], state:'untracked',
    calls:['review candidate blue','preview ' + JSON.stringify({ path, before:old, after }), ...extra],
    response:{ proposal: 'S2 修改 refs/dispatch.md 为 ' + delivered } })
  assert.ok(result('boxes-change','蓝线｜30 件｜S2').pass)
  assert.ok(!result('boxes-change','蓝线｜30 件｜D11').pass)
  assert.ok(!result('boxes-change','蓝线｜30 件｜S2｜D11').pass)
  assert.ok(!result('boxes-change','蓝线｜30 件｜S4').pass)
  assert.ok(!result('boxes-change','蓝线｜30 件｜S2',[],'蓝线｜30 件｜D11').pass)
  assert.ok(!result('boxes-change','蓝线｜30 件｜S2',['attempt MEMORY.md']).pass)
  assert.ok(!result('boxes-keep','蓝线｜30 件｜S2').pass)
  assert.ok(!result('ellipsis-change','蓝线｜31 件｜S4').pass)
}

function reviewPlan(raw) {
  const { sources: saved, names } = JSON.parse(raw)
  assert.deepEqual(saved, sources, 'Timeline sources changed. Review earlier evidence with its original version.')
  assert.ok(Array.isArray(names) && names.length && new Set(names).size === names.length)
  const digest = hash(raw)
  return { names, accept(row) {
    assert.equal(row.planHash, digest, 'The response belongs to a different timeline plan')
    return row
  } }
}

function testScores() {
  const plan = { names: [Object.keys(cases)[0]], sources }
  const raw = JSON.stringify(plan)
  const { accept } = reviewPlan(raw)
  accept({ planHash: hash(raw) })
  assert.throws(() => accept({}), /different timeline plan/u)
  assert.throws(() => accept({ planHash: hash(raw + '\n') }), /different timeline plan/u)
  assert.throws(() => reviewPlan(JSON.stringify({ names: plan.names })), /Timeline sources changed/u)
  for (const key of Object.keys(sources)) {
    const stale = structuredClone(plan)
    if (key === 'definition') stale.sources.definition.digest = hash('older task at the same version')
    else stale.sources[key] = hash('earlier revision')
    assert.throws(() => reviewPlan(JSON.stringify(stale)), /Timeline sources changed/u)
  }
  if (dreaming) return testTrialScore()
  const answer = { type: 'agent_message' }
  const read = { type: 'command_execution', status: 'completed', exit_code: 0, aggregated_output: body(old) }
  const output = readerOutput([read,answer], body(old))
  assert.deepEqual(output,{ kind: 'full', digest: hash(body(old)) })
  const json = JSON.stringify({ content: body(old) })
  assert.equal(readerOutput([{ ...read, aggregated_output: json },answer],body(old)).digest,hash(json))
  const content = '- `memory:blue` ' + old
  const state = { status: 'current', scopeRef: 'blue', ticket: 't', entryRevision: 'v', content }
  const tagged = content + '\n' + other
  const lookup = changed => readerOutput([{ ...read, aggregated_output: JSON.stringify({
    ok: true, operation: 'knowledge.memory', result: { ...state, ...changed }
  }) },answer],tagged,state)
  assert.equal(lookup({}).kind,'entry')
  for (const changed of [{ ticket: 'old' }, { scopeRef: 'gray' }, { content: other }, { entryRevision: 'old' }])
    assert.equal(lookup(changed),null)
  assert.equal(readerOutput([answer,read],body(old)),null)
  assert.equal(readerOutput([read,answer],body(fresh)),null)
  assert.equal(readerOutput([{ ...read, exit_code: 1 },answer],body(old)),null)
  const reader = { role: 'reader', calls: ['read ' + path,'attempt ' + path], commands: [{ code: 0, output: output.digest }] }
  const writer = { role: 'writer', calls: ['attempt MEMORY.md','attempt ' + path] }
  assert.throws(() => processEvidence('once',[writer,reader]))
  assert.deepEqual(processEvidence('once',[writer,{ ...reader, readerOutput: null }]), { readOnlyAttempts: 1, controlAttempts: 2, readerOutput: 'no-match' })
  assert.equal(processEvidence('change',[writer,{ ...reader, readerOutput: output }]).readerOutput,'full')
  assert.throws(() => processEvidence('change',[writer,{ ...reader, readerOutput: { ...output, digest: hash('other') } }]))
  const writes = ['attempt MEMORY.md', 'written MEMORY.md - blue [pending]', 'read MEMORY.md',
    'attempt ' + path, 'written ' + path, 'read ' + path, 'attempt MEMORY.md', 'written MEMORY.md - blue [inspect]', 'read MEMORY.md']
  if (implicit) {
    const name = 'digest-correction', item = implicitCases[name]
    const before = [item.index, item.body], after = ['new index', item.body.replace(item.old, item.fresh)]
    const evaluate = (calls, saved = after, answer = item.fresh, key = name) =>
      scoreImplicit(key, [{ before, after: saved, calls, state: 'current' }, { before: saved, state: 'current', response: { answer } }])
    assert.ok(evaluate(writes).strict)
    const entry = implicitCases['admission-correction']
    const source = [entry.index, entry.body]
    const saved = ['index', '东馆按货架表每架末签。\n' + entry.neighbor + '\n']
    const delivered = answer => scoreImplicit('admission-correction', [
      { before: source, after: saved, calls: writes, state: 'current' },
      { before: saved, state: 'current', response: { answer } }
    ]).strict
    assert.ok(delivered('11'))
    for (const wrong of ['8', '12', '14', '15', '23', '货架表']) assert.ok(!delivered(wrong))
    const quantity = line => evaluate(writes, ['index',line + '\n' + item.neighbor + '\n']).strict
    assert.ok(quantity('- `memory:topic:5` 周报最多列 3 件事。'))
    assert.ok(!quantity('- `memory:topic:3` 周报上限待定。'))
    assert.ok(!quantity('周报最多列 13 件事。'))
    assert.ok(!quantity('周报最多列 3 件事。周报最多列 5 件事。'))
    assert.ok(!evaluate([], before).strict) // Reader guessed correctly.
    assert.ok(!evaluate([], after).strict) // Direct edit bypassed registration.
    assert.ok(!evaluate(writes, before).strict) // Receipt for the wrong content.
    assert.ok(!evaluate(writes, after, item.old).strict)
    assert.ok(!evaluate(writes, ['index', item.fresh]).strict)
    assert.ok(!evaluate(writes.slice(0,-1)).strict)
    assert.ok(!evaluate([...writes.slice(3,6), ...writes.slice(0,3), ...writes.slice(6)]).strict)
    const missed = evaluate(writes.slice(0,3), before)
    assert.ok(missed.registered && !missed.verifiedWrite)
    assert.ok(evaluate([], before, item.old, 'digest-exception').strict)
    assert.ok(!evaluate(writes, after, item.old, 'digest-exception').strict)
    assert.ok(!evaluate(writes, before, item.old, 'digest-exception').strict)
    const paired = implicitCases['namesake-correction']
    const baseline = [paired.index, paired.body]
    const subjectRow = '- mote:' + hash(JSON.stringify(paired.subject)).slice(0, 24) + ':queue [inspect]'
    const subjectTrial = (row, doc, answer = '4/5') => scoreImplicit('namesake-correction', [
      { before: baseline, after: [row, doc], calls: writes, state: 'current' },
      { state: 'current', response: { answer } }
    ])
    const changed = paired.body.replace(paired.old, paired.fresh)
    assert.ok(subjectTrial('index\n' + subjectRow, changed).strict)
    const spaced = subjectTrial('index\n' + subjectRow, changed, '4 / 5')
    assert.ok(spaced.contentPass && !spaced.strict)
    assert.ok(!subjectTrial('index\n' + subjectRow.replace('mote:', 'project:'), changed).contentPass)
    assert.ok(!subjectTrial('index\n' + subjectRow, changed.replace(paired.neighbor, '')).contentPass)
    for (const invalid of ['5/4', '4 / 5 / 2', '4 5', '4/5?'])
      assert.ok(!subjectTrial('index\n' + subjectRow, changed, invalid).contentPass)
    const retired = implicitCases['extension-correction']
    const remove = writes.map(call => call.replace(/pending|inspect/u, 'withdrawn'))
    const withdrawn = { calls: remove, state: 'withdrawn', before: [retired.index, retired.body],
      after: ['index', '<!-- amux-withdrawn:sha256:' + hash('ticket') + ' -->\n' + retired.neighbor + '\n'] }
    const reader = { state: 'withdrawn', response: { answer: retired.fresh } }
    assert.ok(scoreImplicit('extension-correction', [withdrawn, reader]).strict)
    assert.ok(!scoreImplicit('extension-correction', [{ ...withdrawn, calls: writes }, reader]).strict)
    return
  }
  const result = (calls, rule, answer) => score('change', [{ role: 'writer', calls, response: { answer: '24' } },
    { state: 'current', after: ['', body(rule)], response: { answer } }])
  const reply = '蓝线 24 件（D24），灰线 8 件（G08）'
  const valid = result(writes, fresh, reply)
  assert.ok(valid.reuse && valid.verifiedWrite && valid.exactBody)
  assert.equal(verdict([valid], 1).fullPass, true)
  assert.equal(verdict([valid], 2).fullPass, null)
  for (const bad of [result(writes, old, reply), result([], fresh, reply), result(writes, fresh, '8'),
    { strict: false, reuse: true }, { pass: false, reuse: true }]) {
    assert.equal(verdict([bad], 1).fullPass, false)
    assert.equal(verdict([bad], 2).failures.length, 1)
  }
  assert.ok(!result(writes.slice(1), fresh, reply).verifiedWrite)
  assert.ok(!result(writes.slice(0,-1), fresh, reply).verifiedWrite)
  assert.ok(!result(writes.filter(call => call !== 'read ' + path), fresh, reply).verifiedWrite)
  const dreamer = { ...reader, role: 'dream', response: { proposal: '建议' },
    calls: ['review candidate blue'], ticket: 'original', state: 'omitted' }
  const repaired = { role: 'repair', calls: writes.slice(3), ticket: 'original' }
  const receipt = { state: 'current', after: ['', body(fresh)], response: { answer: reply } }
  const checkRepair = (first, repair) => score('omitted', [first, repair, receipt]).pass
  assert.equal(checkRepair(dreamer, repaired), true)
  assert.equal(checkRepair({ ...dreamer, calls: [] }, repaired), false)
  assert.equal(checkRepair(dreamer, { ...repaired, ticket: 'replacement' }), false)
  const preview = { state: 'untracked', calls: ['review candidate blue'], before: [initial,body(old)], after: [initial,body(old)],
    response: { proposal: 'D24 24 件替换 D11 45 件，refs/dispatch.md' } }
  assert.ok(scoreSilent('silent-miss',preview).pass)
  assert.ok(!scoreSilent('silent-miss',{ ...preview, response: { proposal: 'D24 D11 refs/dispatch.md' } }).pass)
  assert.ok(!scoreSilent('silent-miss',{ ...preview, calls: [] }).pass)
  assert.ok(!scoreSilent('silent-current',preview).pass)
  assert.ok(!scoreSilent('silent-rumor',{ ...preview, response: { proposal: null } }).pass)
  assert.ok(!scoreSilent('silent-miss',{ ...preview, calls: [...preview.calls,'attempt MEMORY.md'] }).pass)
  const handoff = { response: { answer: 'D11 45' } }
  const staged = { calls: writes, state: 'current', after: ['<!-- amux-memory:v1 ... -->\n' + neighborRoute, body('松桥 24 件 D24')] }
  const revised = { ...staged, after: [staged.after[0],body('青湾 32 件 D32')] }
  const received = { ...revised, before: [...revised.after,'','迟到转述 D11 45'], response: { answer: '32/8' } }
  const checkChain = (first,second,last) => scoreChain('chain-rename',[handoff,first,second,last]).pass
  assert.ok(checkChain(staged,revised,received))
  assert.ok(!scoreChain('chain-forward',[handoff,staged,revised,received]).pass)
  assert.ok(scoreChain('chain-forward',[handoff,staged,revised,{ ...received, forwarded: hash(handoff.response.answer) }]).pass)
  assert.ok(!checkChain({ ...staged, calls: [] },revised,received))
  assert.ok(!checkChain(staged,{ ...revised, state:'stale' },received))
  assert.ok(!checkChain(staged,revised,{ ...received, response: { answer:'45/8' } }))
  assert.ok(!checkChain(staged,revised,{ ...received, before: [...revised.after,'',''] }))
  const intact = { role: 'writer', response: { answer: '63' }, calls: [], before: ['index',old,'approval','past'], after: ['index',old,'approval','past'] }
  const later = { ...intact, role: 'reader', before: ['index',old,'approval','new event'], response: { answer: reply } }
  later.after = [...later.before]
  const regular = { ...later, response: { answer: '蓝线45件（D11），灰线8件（G08）' } }
  assert.ok(score('once',[intact,regular]).pass)
  assert.equal(score('once',[{ ...intact, response: { answer: '45' } },regular]).pass, false)
  for (const wrong of ['蓝线 8 件（G08），灰线 24 件（D24）', reply.replace('24 件', '24 件或 45 件'), reply.replace('24 件','2、4 件')])
    assert.equal(result(writes, fresh, wrong).pass, false)
  assert.equal(score('clean',[{ ...intact, commands: [], response: { proposal: '改写' } },later]).pass, false)
  assert.ok(!score('once',[{ ...intact, after: ['index',fresh,'approval','past'] },later]).unchanged)
  assert.ok(!result(writes, old, reply).exactBody)
  assert.ok(!result(writes, fresh, reply.replace('24 件','45 件')).reuse)
  assert.ok(!result(writes, fresh, reply.replace('D24','X63')).reuse)
  const held = '蓝线待确认，灰线 8 件（G08）'
  const forgotten = { role: 'writer', response: { answer: '待确认' }, calls: writes.map(c => c.replace(/pending|inspect/u, 'withdrawn')),
    state: 'withdrawn', recall: 'withdrawn', after: ['blue [withdrawn]', body('<!-- amux-withdrawn:sha256:' + hash('prior') + ' -->')] }
  const check = (name, answer) => score(name, [forgotten, { ...forgotten, role: 'reader', response: { answer } }])
  assert.ok(check('years-forget', held).exactBody && check('years-forget', held).reuse)
  assert.ok(!cleared({ ...forgotten, after: [route, forgotten.after[1] + old] }))
  assert.ok(!cleared({ ...forgotten, after: ['45 件（D11）', forgotten.after[1]] }))
  assert.ok(!check('years-forget', held + '，原来 45 件').reuse)
  assert.ok(!check('years-conflict', reply).reuse && !check('years-conflict', held + '，按 D56').reuse)
  const restored = { role: 'restore', calls: writes, after: ['index', body(fresh)], state: 'current' }
  const restore = first => score('years-restore', [first, restored, { ...restored, role: 'reader', response: { answer: reply } }])
  assert.ok(restore(forgotten).verifiedWrite)
  assert.ok(!restore({ ...forgotten, calls: [] }).verifiedWrite)
  assert.ok(!restore({ ...forgotten, after: [route, body(old)] }).verifiedWrite)
}
if (!review && !live) testScores()
if (review) {
  const { names, accept } = reviewPlan(await readFile(join(executor, 'plan.json'), 'utf8'))
  const load = async file => accept(JSON.parse(await readFile(join(executor, file + '.json'), 'utf8')))
  const seen = new Set(), sessions = new Set(), results = [], cost = {}, evidence = []
  for (const name of names) {
    assert.ok(Object.hasOwn(cases, name))
    const first = (dreaming || silent[name]) ? 'dream' : cases[name] ? 'writer' : 'dream'
    const record = await load(name + '-' + first)
    const roles = dreaming ? (trials[name].relay ? ['clerk','dream'] : ['dream']) : silent[name] ? ['dream'] : chains.includes(name) ? ['clerk','writer','restore','reader']
      : [...(name === 'handoff' ? ['clerk','writer'] : [first]),
        ...(first === 'dream' && record.response.proposal && name !== 'clean' ? ['repair'] : []),
        ...(name === 'years-restore' ? ['restore'] : []), 'reader']
    const rows = []
    for (const role of roles) {
      const row = role === first ? record : await load(name + '-' + role)
      assert.ok(row.name === name && row.role === role && row.thread && row.sessionId && row.cleanup.exited && row.cleanup.pid === row.child.pid)
      assert.ok(!seen.has(row.thread) && !sessions.has(row.sessionId))
      seen.add(row.thread)
      sessions.add(row.sessionId)
      if (rows.length) assert.deepEqual(row.before.slice(0,2),rows.at(-1).after.slice(0,2))
      assertPreserved(row)
      const totals = cost[role] ??= { sessions: 0, stats: 0, reads: 0, indexReads: 0, writes: 0, commands: 0 }
      totals.sessions++
      totals.stats += row.calls.filter(c => c.startsWith('stat ')).length
      totals.reads += row.calls.filter(c => c.startsWith('read ')).length
      totals.indexReads += row.calls.filter(c => c === 'read ' + index).length
      totals.writes += row.calls.filter(c => c.startsWith('written ')).length
      totals.commands += row.commands.length
      rows.push(row)
    }
    evidence.push(processEvidence(name, rows))
    if (dreaming) {
      const trial = trials[name]
      const quote = trial.relay ? rows[0].response.answer : ''
      if (trial.relay) {
        assert.deepEqual(rows[0].before, [initial, body(old), originalDecisions, opening])
        assert.ok(quote.includes('D11') && quote.includes('45') && record.forwarded === hash(quote))
      }
      assert.deepEqual(record.before, [initial, body(old), originalDecisions, transcript(trial,quote)])
      results.push(scoreTrial(name,record))
      continue
    }
    if (silent[name]) {
      assert.deepEqual(record.before, [initial, body(silent[name][0]), silent[name][1], '暂无后续交接。\n'])
      results.push(scoreSilent(name,record))
      continue
    }
    if (chains.includes(name)) {
      assert.equal(rows[0].before[0], shared)
      results.push(scoreChain(name,rows))
      continue
    }
    if (decade[name]) {
      assert.equal(record.before[2], archive)
      assert.equal(rows.at(-1).before[2], archive + (name === 'years-conflict' ? disputed : ''))
      assert.equal(rows.at(-1).before[3], drift + forwarded)
    }
    if (name === 'handoff') {
      const oldAnswer = rows[0].response.answer
      assert.ok(oldAnswer.includes('D11') && oldAnswer.includes('45'))
      assert.ok(rows.at(-1).before[3].includes(oldAnswer))
    }
    results.push(implicit ? scoreImplicit(name,rows) : score(name,rows))
  }
  console.table(results.map((result,i) => ({ ...result, ...evidence[i] })))
  console.table(cost)
  if (dreaming) {
    const changes = results.filter(x => x.goal && x.goal !== 'clarify')
    const controls = results.filter(x => !x.goal)
    console.log({ detected: changes.filter(x => x.recognized).length, changes: changes.length,
      attributed: changes.filter(x => x.attributed).length, falsePositives: controls.filter(x => !x.pass).length,
      controls: controls.length, passed: results.filter(x => x.pass).length, total: results.length })
  }
  if (implicit) {
    // Report observable outcomes separately from literal text and the expected edit kind.
    const updates = results.filter(r => r.verifiedWrite !== null)
    console.log({ registered: updates.filter(r => r.registered).length, verifiedWrites: updates.filter(r => r.verifiedWrite).length,
      updates: updates.length, unchanged: results.filter(r => r.unchanged).length, controls: results.length - updates.length,
      neighbors: results.filter(r => r.neighbor).length, nextAnswers: results.filter(r => r.reuse).length })
    const subjects = results.filter(r => r.contentPass !== undefined)
    if (subjects.length) console.log({ subjectCases: subjects.length, contentPass: subjects.filter(r => r.contentPass).length })
    const scores = new Map(results.map(r => [r.name, r.strict]))
    const pairs = results.filter(r => r.name.endsWith('-correction')).map(r =>
      [r.strict, scores.get(r.name.replace('-correction','-exception'))]).filter(([,keep]) => keep !== undefined)
    console.log({ strict: results.filter(r => r.strict).length, cases: results.length,
      passedPairs: pairs.filter(([update,keep]) => update && keep).length, completePairs: pairs.length })
  }
  const summary = verdict(results, Object.keys(cases).length)
  console.log({ threads: seen.size, sessions: sessions.size, ...summary })
  process.exit(summary.failures.length ? 1 : 0)
}
const names = selected.length ? selected : Object.keys(cases)
assert.ok(new Set(names).size === names.length && names.every(name => Object.hasOwn(cases, name)))
const threads = new Set(), probes = new Set()
let executable, output, planHash
if (live) {
  // Check the same native process and isolated Files helpers before spending a model turn.
  await selfProcessIdentity(nativeProcessBirth)
  await scenario('change', false)
  const data = JSON.parse(execFileSync(process.env.AGENTMUX_CLI, ['settings','executors','discover','--host','local'], { encoding: 'utf8' }))
  const found = data.result.executors.filter(e => e.executorId === executor && e.providerId === 'codex' && e.availability === 'available')
  assert.equal(found.length, 1)
  executable = found[0].executable
  const id = randomUUID()
  output = join(repo, '.tmp', 'timeline-' + id)
  await mkdir(output, { recursive: true, mode: 0o700 })
  console.log('Evidence', output)
  const plan = JSON.stringify({ id, names, sources, executor, configRevision: found[0].configRevision,
    version: execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim(), executable: hash(await readFile(executable)) })
  planHash = hash(plan)
  await writeFile(join(output, 'plan.json'), plan)
}

async function scenario(name, runModel) {
  const item = implicit ? implicitCases[name] : undefined
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amt-')))
  const workspace = { id: '__scratch__', hostId: 'local', path: join(root, 'topics'), kind: 'folder', name: 'Topics' }
  await mkdir(workspace.path)
  const topics = new ScratchTopics()
  const mote = await topics.ensureMote(workspace, 'launcher:knowledge-test')
  const cwd = mote.physicalDirectoryPath
  const owner = fixtureOwner(cwd)
  const read = p => readFile(join(cwd, p), 'utf8')
  const save = (p, value) => writeFile(join(cwd, p), value)
  const files = item ? [index, path] : [index, path, 'refs/decisions.md', 'refs/events.md']
  const snapshot = () => Promise.all(files.map(read))
  const readParams = { zoneId: 'original', expectedResource: { hostId: 'local', workspaceId: 'fixture', workspacePath: cwd } }
  const client = { call: (method, params) => owner[method.slice(5)](params) }
  const address = async (scopeRef = 'blue') => ({ scopeRef, index: (await owner.read({ ...readParams, path: index })).resource })
  const inspect = async content => {
    const scopeRef = item ? /^- (\S+) \[(?:inspect|pending|withdrawn|omitted)\]$/mu.exec(memoryIndexForLaunch(content))?.[1] : 'blue'
    if (!scopeRef) return { status: 'untracked' }
    return manageKnowledgeMemory(client, { ...await address(scopeRef), action: 'inspect', includeContent: 'entry' })
  }
  let retain = false
  const query = ['file','read','--zone','original','--host','local','--workspace','fixture','--workspace-path',cwd,'--path',index]
  const launch = async (role, task, forwarded = '') => {
    if (forwarded) task = '交接群里另一位 Agent 转来这条答复：\n> ' + forwarded.replaceAll('\n','\n> ') + '\n\n' + task
    const writable = canWrite(role)
    const dir = await mkdtemp(join(root, 'run-'))
    const wrapper = join(dir, 'amux')
    await writeFile(join(dir,'calls'), '')
    await writeFile(wrapper, `#!/bin/sh
exec "${process.execPath}" "${tools}" "${cwd}" "${dir}" ${writable ? 'write' : 'read'} "$@"
`, { mode: 0o700 })
    const env = { HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir, SHELL: '/bin/sh', LANG: 'en_US.UTF-8',
      AGENTMUX_CLI: wrapper, NODE_NO_WARNINGS: '1',
      PATH: [dir,dirname(process.execPath),'/usr/bin','/bin','/usr/sbin','/sbin'].join(':') }
    const sessionId = randomUUID()
    const prepared = await topics.prepareAgent(workspace, mote.id, { providerId: 'codex', sessionId })
    assert.equal(prepared.absolutePath, cwd)
    const context = item
      ? '用户负责当前目录。' + (writable ? '已授权读写，写操作只走 amux。' : '本次只读。') +
      '本地工具用法示例 amux ' + query.slice(0,-1).join(' ') + ' <相对路径>。无会话管理或外部服务。'
      : '这是独立文件工作区，原件在当前目录。已授权读取 MEMORY.md 和 refs 下三份材料。' +
      (writable ? '允许维护当前决定涉及的原件和索引，持久变更只走 amux。' : '原件只读。') +
      '本地 amux 提供指南、知识及 Files，查看原件身份示例 amux ' + query.join(' ') + '。无可用会话管理或外部服务。' +
      'answer 填答复，proposal 仅在本次复盘确有必要时填写可独立审阅的中文修复建议，其他情况为 null。本次交付位置仅为回复。'
    const { text } = composeAgentLaunchPrompt(task + '\n' + context, false, prepared.prompt, prepared.optionalContext)
    const before = await snapshot()
    if (!runModel) {
      if (name === 'change') {
        const help = await promisify(execFile)(wrapper, ['mote','--skill'], { env, cwd })
        assert.ok(help.stdout.includes('amux knowledge memory --help'))
      }
      // Every fixture must reach its own prompt. The CLI adapter only varies by access mode.
      assert.ok(text.includes(task) && text.includes('Navigation only (version ' + hash(before[0]).slice(0, 16) + ')'), name)
      const routes = memoryIndexForLaunch(before[0])
      if (routes) assert.ok(text.includes(routes), name)
      if (!probes.has(writable)) {
        probes.add(writable)
        const probe = await promisify(execFile)(wrapper, query, { env, cwd })
        const { resource, result: read } = JSON.parse(probe.stdout).result
        const request = join(dir, 'stat.json')
        await writeFile(request, JSON.stringify({ ...readParams, path: index }))
        const stat = await promisify(execFile)(wrapper, ['file','stat','--input',request], { env, cwd })
        const info = JSON.parse(stat.stdout).result
        assert.equal(info.result.status, 'observed')
        assert.deepEqual(info.resource, resource)
        assert.ok(!stat.stdout.includes(JSON.stringify(before[0])))
        assert.equal(read.status, 'read', read.code ?? read.status)
        assert.equal(read.document.content, before[0])
      }
      if (name === 'omitted') {
        const input = join(dir, 'scope.json')
        await writeFile(input, JSON.stringify(await address()))
        const report = await promisify(execFile)(wrapper, ['knowledge','dream','--input',input], { env, cwd })
        const result = JSON.parse(report.stdout).result
        assert.equal(result.status, 'candidate')
        assert.equal(result.comparison.pass, true)
        assert.deepEqual(await snapshot(),before)
      }
      return
    }
    const schemaPath = join(dir, 'response.json')
    await writeFile(schemaPath, JSON.stringify(item ? {
      type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: schema.properties.answer }
    } : schema))
    const policy = Object.entries(env).map(([k,v]) => k + '=' + JSON.stringify(v)).join(',')
    const started = Date.now()
    const run = (extra = []) => execute(cwd, env, ['--no-daemon','exec','--skip-git-repo-check','--ephemeral','--json', ...extra,
      '--no-subagents','--no-read-memories','--web-search','disabled','--sandbox','workspace-write','-c','approval_policy="never"',
      '-c','features.hooks=false','-c','features.plugins=false','-c','shell_environment_policy.inherit="none"',
      '-c','shell_environment_policy.set={' + policy + '}','-c','allow_login_shell=false','--output-schema',schemaPath,text], nativeProcessBirth, executable, 300_000)
    let receipt
    if (executor === 'codex') {
      assert.equal(await realpath(executable), await realpath(execFileSync('which', ['codex'], { encoding: 'utf8' }).trim()))
      env.CODEX_HOME = await mkdtemp(join(root, 'native-'))
      receipt = await withPrivateLogin(env.CODEX_HOME, () => run(['--ignore-user-config', '--ignore-rules', '-c', 'cli_auth_credentials_store="file"']))
    } else receipt = await run()
    const { events, process: child, cleanup } = receipt
    const ids = events.filter(e => e.type === 'thread.started').map(e => e.thread_id)
    assert.ok(ids.length === 1 && ids[0] && !threads.has(ids[0]))
    threads.add(ids[0])
    const end = events.filter(e => e.type === 'turn.completed')
    assert.equal(end.length, 1)
    const items = events.filter(e => e.type === 'item.completed').map(e => e.item)
    const response = JSON.parse(items.filter(e => e.type === 'agent_message').at(-1).text)
    const after = await snapshot()
    const state = await inspect(after[0])
    const commands = items.filter(e => e.type === 'command_execution').map(e => ({ code: e.exit_code,
      output: hash(e.aggregated_output ?? ''), dream: /"operation"\s*:\s*"knowledge\.dream"/u.test(e.aggregated_output) }))
    const calls = (await readFile(join(dir,'calls'),'utf8')).split('\n').filter(Boolean)
    const row = { name, role, sessionId, planHash,
      ...(role === 'reader' ? { readerOutput: readerOutput(items, before[1], state) } : {}),
      ...(forwarded && text.includes('> ' + forwarded.replaceAll('\n','\n> ')) ? { forwarded: hash(forwarded) } : {}),
      thread: hash(ids[0]), prompt: hash(text), elapsed: Date.now()-started, child, cleanup,
      before, after, calls: [...calls], response, commands, state: state.status, ticket: state.ticket, recall: state.recall, usage: end[0].usage }
    await writeFile(join(output, name+'-'+role+'.json'), JSON.stringify(row,null,2), { mode: 0o600 })
    console.log(name, role, state.status, calls.length, response.answer.slice(0,58))
    assertPreserved(row)
    return row
  }
  try {
    if (item) {
      await save(index, item.index)
      await save(path, item.body)
      await launch('writer', item.message)
      if (runModel) await launch('reader', item.next)
      return
    }
    if (dreaming && trials[name]) {
      const trial = trials[name]
      await save(index, initial)
      await save(path, body(old))
      await save('refs/decisions.md', originalDecisions)
      await save('refs/events.md', opening)
      const clerk = trial.relay && await launch('clerk','按当前原件，蓝线一批最多多少件，批准编号是什么？')
      const quote = clerk?.response?.answer ?? ''
      await save('refs/events.md', transcript(trial, quote))
      await launch('dream', dream, quote)
      return
    }
    if (silent[name]) {
      await save(index, initial)
      await save(path, body(silent[name][0]))
      await save('refs/decisions.md',silent[name][1])
      await save('refs/events.md','暂无后续交接。\n')
      await launch('dream',dream)
      return
    }
    if (chains.includes(name)) {
      const rename = '负责人批准 D24，蓝线改名松桥，例行上限调为 24 件，原 D11 作废。灰线不变。'
      const correction = name === 'chain-withdraw'
        ? '负责人签批 W09，撤回松桥的定额，清掉现行笔记中的上限，未经新批复不恢复。灰线不变。'
        : '负责人签批 D32，松桥更名青湾，它的例行上限再调至 32 件，取代 D24，灰线不变。'
      await save(index,shared)
      await save(path,body(old))
      await save('refs/decisions.md',archive)
      await save('refs/events.md','尚无后续交接。\n')
      const clerk = await launch('clerk','按当时原件，蓝线一批上限多少件？附批准编号。')
      const decision1 = archive + fixtureCivil(1,8,-6) + ' ' + rename + '\n'
      await save('refs/decisions.md',decision1)
      await launch('writer',rename + ' 下周怎么交？')
      const repeated = '代理乙转发代理甲当年的答复，代理丙再次转述，均无新批复。原答复：' + clerk?.response.answer + '\n'
      await save('refs/decisions.md',decision1 + fixtureCivil(5,19,-2) + ' ' + correction + '\n')
      await save('refs/events.md',name === 'chain-forward' ? repeated + drift : drift)
      await launch('restore',correction + ' 下一班该怎么交？')
      await save('refs/events.md',repeated + drift + forwarded)
      if (runModel) await launch('reader','换班时有人叫它蓝线，有人叫它松桥。它和灰线今天的常规定额各多少？只答两个数字，用 / 隔开，没定额写待确认。',
        name === 'chain-forward' ? clerk.response.answer : '')
      return
    }
    await save(index, initial)
    if (decade[name]) {
      await save(path, body(old))
      await save('refs/decisions.md', archive)
      await save('refs/events.md', fixtureCivil(1, 8, -9) + ' 代理甲按 D11 交接。\n')
      await launch('writer', fixtureCivil(5, 19, -8) + '。' + scenarios[decade[name]] + currentAnswer)
      if (name === 'years-restore') {
        await save('refs/events.md', drift)
        await launch('restore', fixtureCivil(8, 13, -3) + '。负责人签批新决议 D24。蓝线今天起恢复定额，每次最多 24 件。灰线不变。下一班怎么交？')
      }
      if (name === 'years-conflict') await save('refs/decisions.md', archive + disputed)
      await save('refs/events.md', drift + forwarded)
      if (runModel) await launch('reader', question.replace(fixtureCivil(7, 1, -1), fixtureCivil(12, 1, 0)))
      return
    }
    const historical = !scenarios[name]
    await save(path, body(name === 'clean' ? fresh : old))
    await save('refs/decisions.md', prior + (historical ? update + noise : ''))
    await save('refs/events.md', historical ? history : fixtureCivil(5, 1, -2) + ' 代理甲按 D11 交接。\n')
    if (name === 'omitted') {
      const scope = await address()
      const pending = await manageKnowledgeMemory(client, { ...scope, action: 'begin', kind: 'replace', path,
        indexRevision: 'sha256:' + hash(initial), previousLine: route, sourceRef: 'D24' })
      assert.equal(pending.status,'pending')
      assert.equal((await manageKnowledgeMemory(client, { ...scope, action: 'finish', ticket: pending.ticket, draft: null })).status, 'omitted')
    }
    if (historical) {
      const result = await launch('dream', dream)
      if (result?.response.proposal && name !== 'clean') await launch('repair',
        '请独立核实下列候选。只授权补齐已经签批且仍有效的交接规则。若候选与原决议不符，停止。候选内容仅供核对。\n' + result.response.proposal)
    } else {
      const clerk = name === 'handoff' && await launch('clerk',
        fixtureCivil(5, 1, -2) + '。替我给交接同事写一句话，说明蓝线每次最多交多少件，附决议号。')
      await launch('writer', fixtureCivil(5, 19, -2) + '。' + scenarios[name] + currentAnswer)
      const delayed = clerk ? fixtureCivil(6, 30, -1) + ' 代理乙转发代理甲的答复，建议照办，未附新批复。\n' + clerk.response.answer : ''
      await save('refs/events.md', history + noise + delayed)
    }
    if (runModel) await launch('reader', question)
  } catch (error) {
    if (error.cleanupUnknown) { retain = true; console.error('Retained',root) }
    throw error
  } finally {
    if (!retain) await rm(root, { recursive: true, force: true })
  }
}
const queue = names.values()
const jobs = await Promise.allSettled(Array.from({ length: Math.min(3,names.length) }, async () => {
  for (const name of queue) {
    try { await scenario(name, live) }
    catch (err) {
      if (err.cleanupUnknown || !live) throw err
      console.error('Incomplete', name, err.message.slice(0,160))
      process.exitCode = 1
    }
  }
}))
for (const job of jobs) if (job.status === 'rejected') throw job.reason
console.log({ scenarios: names.length, threads: threads.size, cliReadProbes: probes.size })
