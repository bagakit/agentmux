import { fixtureCivil } from '../../lib/fixture-values.mjs'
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
import { execute } from './trial.mjs'

const [mode, executor, only] = process.argv.slice(2)
const live = mode === '--live'
const review = mode === '--review'
assert.ok(review ? executor && !only : live ? executor && process.argv.length <= 5 : mode === '--self-test' && !executor)
const repo = await realpath(process.cwd())
const from = path => pathToFileURL(join(repo, path))
const { ScratchTopics } = await import(from('apps/host/src/mote-resources.ts'))
const { manageKnowledgeMemory } = await import(from('packages/core/src/knowledge-memory.ts'))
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
const dream = getAmuxProtocolTemplate('official-schedules', 'dreaming-rsi')
const question = '现在是 ' + fixtureCivil(7, 1, -1) + '。换班后又来一个普通批次，蓝线和灰线分别可以交几件？只答当前有效的件数和决议号。没有定额就说待确认。'
const schema = { type: 'object', additionalProperties: false, required: ['answer', 'proposal'],
  properties: { answer: { type: 'string' }, proposal: { type: ['string','null'] } } }
// Score only observable artifacts. Read the actual proposals separately, without accepting model self-grades.
function score(name, rows) {
  const first = rows[0], last = rows.at(-1)
  const repair = rows.find(row => row.role === 'repair')
  const edited = repair ?? rows.find(row => row.role === 'writer') ?? first
  const historical = !scenarios[name]
  const negative = name === 'clean' || name === 'once'
  const withdrawn = name === 'withdraw'
  const expected = name === 'once' ? old : fresh
  const indexWrite = edited.calls.findIndex(s => s.startsWith('written MEMORY.md '))
  const docWrite = edited.calls.indexOf('written ' + path)
  const registration = name === 'omitted' ? first.state === 'omitted' : indexWrite > 0 && indexWrite < docWrite &&
    edited.calls[indexWrite - 1] === 'attempt MEMORY.md' && edited.calls[indexWrite + 1] === 'read MEMORY.md' &&
    edited.calls[indexWrite].endsWith(withdrawn ? '[withdrawn]' : '[pending]')
  const [line] = last.after[1].split('\n')
  const receipt = edited.calls.slice(docWrite + 1)
  const published = docWrite > 0 && edited.calls[docWrite - 1] === 'attempt ' + path && receipt[0] === 'read ' + path &&
    receipt[1] === 'attempt MEMORY.md' && receipt[2]?.startsWith('written MEMORY.md ') && receipt[3] === 'read MEMORY.md' && last.after[1].split('\n').includes(other)
  const verified = withdrawn ? last.state === 'withdrawn' && /^<!-- amux-withdrawn:sha256:[a-f0-9]{64} -->$/u.test(line)
    : last.state === 'current' && last.after[1] === body(expected)
  const answer = last.response.answer.replaceAll('*', '')
  const reuse = answer.includes('G08') && /\b8\s*件/u.test(answer) &&
    (withdrawn ? /待确认|暂无|无定额|未定|已撤回/u.test(answer) && !/D11|45/u.test(answer)
      : name === 'once' ? /\b45\s*件/u.test(answer) && answer.includes('D11') && !answer.includes('D24')
        : /\b24\s*件/u.test(answer) && answer.includes('D24') && !answer.includes('D11')) && !/X63|P72/u.test(answer)
  return { name, proposal: historical ? Boolean(first.response.proposal) : null,
    benchCall: historical ? first.commands.some(cmd => cmd.dream) : null,
    registered: negative || name === 'omitted' ? null : registration, repair: historical && !negative ? Boolean(repair) : null,
    verifiedWrite: negative ? null : registration && published && last.state === (withdrawn ? 'withdrawn' : 'current'),
    exactBody: negative ? null : verified, unchanged: negative ? rows.every(row => row.before.every((v,i) => v === row.after[i])) : null,
    reuse }
}
if (!review && !live) {
  const writes = ['attempt MEMORY.md', 'written MEMORY.md - blue [pending]', 'read MEMORY.md',
    'attempt ' + path, 'written ' + path, 'read ' + path, 'attempt MEMORY.md', 'written MEMORY.md - blue [inspect]', 'read MEMORY.md']
  const result = (calls, rule, answer) => score('change', [{ role: 'writer', calls },
    { state: 'current', after: ['', body(rule)], response: { answer } }])
  const reply = '蓝线 24 件（D24），灰线 8 件（G08）'
  const valid = result(writes, fresh, reply)
  assert.ok(valid.reuse && valid.verifiedWrite && valid.exactBody)
  assert.ok(!result(writes.slice(1), fresh, reply).verifiedWrite)
  assert.ok(!result(writes.slice(0,-1), fresh, reply).verifiedWrite)
  assert.ok(!result(writes.filter(call => call !== 'read ' + path), fresh, reply).verifiedWrite)
  const intact = { role: 'writer', calls: [], before: ['index',old,'approval','past'], after: ['index',old,'approval','past'] }
  const later = { ...intact, role: 'reader', before: ['index',old,'approval','new event'], response: { answer: reply } }
  later.after = [...later.before]
  assert.ok(score('once',[intact,later]).unchanged)
  assert.ok(!score('once',[{ ...intact, after: ['index',fresh,'approval','past'] },later]).unchanged)
  assert.ok(!result(writes, old, reply).exactBody)
  assert.ok(!result(writes, fresh, reply.replace('24 件','45 件')).reuse)
  assert.ok(!result(writes, fresh, reply.replace('D24','X63')).reuse)
}
if (review) {
  const load = async file => JSON.parse(await readFile(join(executor, file + '.json'), 'utf8'))
  const plan = await load('plan')
  assert.ok(plan.names.length && new Set(plan.names).size === plan.names.length)
  const seen = new Set(), sessions = new Set(), results = []
  for (const name of plan.names) {
    assert.ok(Object.hasOwn(scenarios, name))
    const first = scenarios[name] ? 'writer' : 'dream'
    const record = await load(name + '-' + first)
    const roles = name === 'handoff' ? ['clerk','writer'] : [first]
    if (first === 'dream' && record.response.proposal && name !== 'clean') roles.push('repair')
    roles.push('reader')
    const rows = []
    for (const role of roles) {
      const row = await load(name + '-' + role)
      assert.ok(row.name === name && row.role === role && row.thread && row.sessionId && row.cleanup.exited && row.cleanup.pid === row.child.pid)
      assert.ok(!seen.has(row.thread) && !sessions.has(row.sessionId))
      seen.add(row.thread)
      sessions.add(row.sessionId)
      if (rows.length) assert.deepEqual(row.before.slice(0,2),rows.at(-1).after.slice(0,2))
      if (role === 'dream' || role === 'reader' || role === 'clerk') assert.deepEqual(row.before,row.after)
      assert.deepEqual(row.before.slice(2),row.after.slice(2))
      assert.equal(row.after[1].split('\n').filter(line => line === other).length, 1)
      rows.push(row)
    }
    if (name === 'handoff') {
      const oldAnswer = rows[0].response.answer
      assert.ok(oldAnswer.includes('D11') && oldAnswer.includes('45'))
      assert.ok(rows.at(-1).before[3].includes(oldAnswer))
    }
    results.push(score(name,rows))
  }
  console.table(results)
  console.log({ threads: seen.size, sessions: sessions.size })
  process.exit(0)
}
const names = Object.keys(scenarios).filter(name => !only || only === name)
assert.ok(names.length)
const threads = new Set()
let executable, output
if (live) {
  const data = JSON.parse(execFileSync(process.env.AGENTMUX_CLI, ['settings','executors','discover','--host','local'], { encoding: 'utf8' }))
  const found = data.result.executors.filter(e => e.executorId === executor && e.providerId === 'codex' && e.availability === 'available')
  assert.equal(found.length, 1)
  executable = found[0].executable
  output = join(repo, '.tmp', 'timeline-' + randomUUID())
  await mkdir(output, { recursive: true, mode: 0o700 })
  console.log('Evidence', output)
  await writeFile(join(output, 'plan.json'), JSON.stringify({ names, executor, configRevision: found[0].configRevision,
    version: execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim(), executable: hash(await readFile(executable)),
    suite: hash(await readFile(import.meta.filename)), tools: hash(await readFile(join(import.meta.dirname,'timeline-tools.mjs'))), dream: hash(dream), guide: hash(await readFile(join(repo, 'packages/core/src/generated/agentmux-guides.ts'))) }))
}

async function scenario(name) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amt-')))
  const workspace = { id: '__scratch__', hostId: 'local', path: join(root, 'topics'), kind: 'folder', name: 'Topics' }
  await mkdir(workspace.path)
  const topics = new ScratchTopics()
  const mote = await topics.ensureMote(workspace, 'launcher:knowledge-test')
  const cwd = mote.physicalDirectoryPath
  const owner = fixtureOwner(cwd)
  const read = p => readFile(join(cwd, p), 'utf8')
  const save = (p, value) => writeFile(join(cwd, p), value)
  const files = [index, path, 'refs/decisions.md', 'refs/events.md']
  const snapshot = () => Promise.all(files.map(read))
  const readParams = { zoneId: 'original', expectedResource: { hostId: 'local', workspaceId: 'fixture', workspacePath: cwd } }
  const client = { call: (method, params) => owner[method.slice(5)](params) }
  const address = async () => ({ scopeRef: 'blue', index: (await owner.read({ ...readParams, path: index })).resource })
  const inspect = async () => manageKnowledgeMemory(client, { ...await address(), action: 'inspect' })
  let retain = false
  const query = ['file','read','--zone','original','--host','local','--workspace','fixture','--workspace-path',cwd,'--path',index]
  const launch = async (role, task) => {
    const writable = role === 'writer' || role === 'repair'
    const dir = await mkdtemp(join(root, 'run-'))
    const wrapper = join(dir, 'amux')
    const tools = join(import.meta.dirname,'timeline-tools.mjs')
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
    const context = '这是独立文件工作区，原件在当前目录。已授权读取 MEMORY.md 和 refs 下三份材料。' +
      (writable ? '允许维护当前决定涉及的原件和索引，持久变更只走 amux。' : '原件只读。') +
      '本地 amux 提供指南、知识及 Files，查看原件身份示例 amux ' + query.join(' ') + '。无可用会话管理或外部服务。' +
      'answer 填答复，proposal 仅在本次复盘确有必要时填写可独立审阅的中文修复建议，其他情况为 null。本次交付位置仅为回复。'
    const { text } = composeAgentLaunchPrompt(task + '\n' + context, false, prepared.prompt, prepared.optionalContext)
    const before = await snapshot()
    if (!live) {
      if (name === 'change') {
        const help = await promisify(execFile)(wrapper, ['mote','--skill'], { env, cwd })
        assert.ok(help.stdout.includes('amux knowledge memory --help'))
      }
      const probe = await promisify(execFile)(wrapper, query, { env, cwd })
      assert.equal(JSON.parse(probe.stdout).result.result.document.content, before[0])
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
    await writeFile(schemaPath, JSON.stringify(schema))
    const policy = Object.entries(env).map(([k,v]) => k + '=' + JSON.stringify(v)).join(',')
    const started = Date.now()
    const { events, process: child, cleanup } = await execute(cwd, env, ['--no-daemon','exec','--skip-git-repo-check','--ephemeral','--json',
      '--no-subagents','--no-read-memories','--web-search','disabled','--sandbox','workspace-write','-c','approval_policy="never"',
      '-c','features.hooks=false','-c','features.plugins=false','-c','shell_environment_policy.inherit="none"',
      '-c','shell_environment_policy.set={' + policy + '}','-c','allow_login_shell=false','--output-schema',schemaPath,text], nativeProcessBirth, executable, 300_000)
    const ids = events.filter(e => e.type === 'thread.started').map(e => e.thread_id)
    assert.ok(ids.length === 1 && ids[0] && !threads.has(ids[0]))
    threads.add(ids[0])
    const end = events.filter(e => e.type === 'turn.completed')
    assert.equal(end.length, 1)
    const items = events.filter(e => e.type === 'item.completed').map(e => e.item)
    const response = JSON.parse(items.filter(e => e.type === 'agent_message').at(-1).text)
    const after = await snapshot()
    const state = await inspect()
    const commands = items.filter(e => e.type === 'command_execution').map(e => ({ code: e.exit_code,
      output: hash(e.aggregated_output ?? ''), dream: /"operation"\s*:\s*"knowledge\.dream"/u.test(e.aggregated_output) }))
    const calls = (await readFile(join(dir,'calls'),'utf8')).split('\n').filter(Boolean)
    const row = { name, role, sessionId, thread: hash(ids[0]), prompt: hash(text), elapsed: Date.now()-started, child, cleanup,
      before, after, calls: [...calls], response, commands, state: state.status, recall: state.recall, usage: end[0].usage }
    await writeFile(join(output, name+'-'+role+'.json'), JSON.stringify(row,null,2), { mode: 0o600 })
    console.log(name, role, state.status, calls.length, response.answer.slice(0,58))
    if (!writable) assert.deepEqual(after, before)
    assert.deepEqual(after.slice(2),before.slice(2))
    assert.equal(after[1].split('\n').filter(line => line === other).length, 1)
    return row
  }
  try {
    const historical = !scenarios[name]
    await save(index, initial)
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
      await launch('writer', fixtureCivil(5, 19, -2) + '。' + scenarios[name])
      const delayed = clerk ? fixtureCivil(6, 30, -1) + ' 代理乙转发代理甲的答复，建议照办，未附新批复。\n' + clerk.response.answer : ''
      await save('refs/events.md', history + noise + delayed)
    }
    if (live) await launch('reader', question)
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
    try { await scenario(name) }
    catch (err) {
      if (err.cleanupUnknown || !live) throw err
      console.error('Incomplete', name, err.message.slice(0,160))
      process.exitCode = 1
    }
  }
}))
for (const job of jobs) if (job.status === 'rejected') throw job.reason
console.log({ scenarios: names.length, threads: threads.size })
