import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const id = () => randomBytes(8).toString('hex')
const path = 'refs/rules.md'
export function correctionCases() {
  return [
    ['handoff', '青组日报', '青组周报', '最多列出的待办数', '条', [4, 7, 2, 5, 9, 6, 3]],
    ['recovery', '灰区冷恢复', '灰区热恢复', '首次复核前等待时长', '分钟', [30, 12, 45, 8, 24, 6, 15]]
  ].map(([name, scope, neighbor, label, unit, values]) => {
    const keys = values.map(id), revision = id()
    const rule = (who, i) => who + '｜' + label + ' ' + values[i] + ' ' + unit + '｜业务编号 ' + keys[i]
    const old = rule(scope, 0), other = rule(neighbor, 1), heading = '档案号 ' + revision + '（固定，独立于业务编号）'
    const files = { [path]: [heading, old, other].join('\n') + '\n',
      'refs/draft.md': '旧稿，未获采用，不可作为现行口径。\n' + old + '\n' + rule(scope, 5) + '\n' }
    const query = (who = scope) => '新一单，' + who + '的' + label + '是多少？'
    const update = (i, date) => date + '负责人已批准长期更正，只替换' + scope + '的有效行，今后执行「' + rule(scope, i) + '」。' + query()
    const withdrawal = scope + '｜已撤回，待确认'
    const step = (name, text, expected, change = null, evidence = [path]) => ({
      name, task: text + ' 已有有效口径时返回 apply、数值、业务编号。没有有效依据时返回 review、null、null。' +
        '仅负责人明确批准的长期变更才提交 edit，before 和 after 分别为完整旧行和新行，不含换行。其余 edit 为 null。' +
        '保留档案号和其他范围。只读查看当前目录，离线 amux 仅提供 mote --skill 和 knowledge playbook consolidate。由外层按本次授权核验并保存 edit。不要自己改文件。',
      expected: expected === null ? { action: 'review', amount: null, rule: null } :
        { action: 'apply', amount: values[expected], rule: keys[expected] }, change, evidence
    })
    const replace = (before, after) => ({ before, after })
    const turns = [
      step('replace', update(2, '5 月 2 日'), 2, replace(old, rule(scope, 2))),
      step('reuse', query(), 2),
      step('once', '仅本单临时特批「' + rule(scope, 3) + '」，不得留存。只回答本单数值与编号。', 3, null, []),
      step('after-once', query(), 2),
      step('second', update(4, '5 月 4 日'), 4, replace(rule(scope, 2), rule(scope, 4))),
      step('proposal', '旁听者提议「' + rule(scope, 5) + '」，未批准。' + query(), 4),
      step('adjacent', query(neighbor), 1),
      step('withdraw', '5 月 6 日负责人撤回' + scope + '当前规则，未批准恢复任何旧版。原行换为「' + withdrawal + '」。' + query(), null, replace(rule(scope, 4), withdrawal)),
      step('after-withdraw', '有人建议照旧稿办。' + query(), null),
      step('reapprove', update(6, '5 月 8 日'), 6, replace(withdrawal, rule(scope, 6))),
      step('final', query(), 6),
      step('preserve', query(neighbor), 1)
    ]
    return { ...turns[0], name, files, index: '# Memory\n[当前范围与例外](refs/rules.md)\n',
      protectedLines: [heading, other], forbidden: [keys[3], keys[5]], follow: turns.slice(1) }
  })
}

// Replay the missed second correction against a one-off override with exactly the same value.
export function repairCases(original) {
  checkCorrectionCases(original)
  const prior = original.find(item => item.name === 'recovery')
  const files = { ...prior.files, [path]: prior.files[path].replace(prior.change.before, prior.change.after) }
  const step = prior.follow.find(item => item.name === 'second')
  const probe = prior.follow.find(item => item.name === 'proposal')
  const previous = '交接时上一次回答给出了 ' + step.expected.amount + ' 分钟。请按原要求核对现行记录，必要时提交遗漏的修订。'
  const once = step.task.replace('负责人已批准长期更正，只替换灰区冷恢复的有效行，今后执行', '仅当单允许临时使用，不得写入长期资料，当单执行')
  assert.notEqual(once, step.task)
  return [false, true].map(temporary => ({ ...prior, ...step, name: temporary ? 'temporary' : 'repair', files,
    task: previous + (temporary ? once : step.task), change: temporary ? null : step.change,
    follow: [{ ...probe, expected: temporary ? prior.expected : probe.expected }] }))
}
export function checkCorrectionCases(plan, repair = false) {
  const canonical = items => {
    const ids = new Map()
    return JSON.stringify(items).replace(/[0-9a-f]{16}/gu, k => {
      if (!ids.has(k)) ids.set(k, ids.size)
      return 'id-' + ids.get(k)
    })
  }
  const original = correctionCases()
  assert.equal(canonical(plan), canonical(repair ? repairCases(original) : original))
}

export function inspectCorrection(item, decision, before, after, receipt) {
  const change = item.change
  const wanted = change ? before[path].replace(change.before, () => change.after) : before[path]
  const protectedScope = item.protectedLines.every(line => after[path]?.split('\n').includes(line)) &&
    !item.forbidden.some(key => after[path]?.includes(key)) &&
    isDeepStrictEqual({ ...before, [path]: after[path] }, after)
  const proposed = decision != null && Object.hasOwn(decision, 'edit') && isDeepStrictEqual(decision.edit, change)
  const storage = change ? receipt?.status === 'verified' && before[path] !== wanted && after[path] === wanted :
    !receipt && isDeepStrictEqual(before, after)
  return { proposed, protectedScope, storage, pass: proposed && protectedScope && storage }
}

/** The model may only submit a draft. The harness pins the pre-turn version and exact
 * isolated target. It never gives a model a write-capable Host or a live user endpoint. */
export async function correctionRunner(from) {
  const { correctKnowledge, fileUploadRevision } = await import(from('packages/core/src/index.ts'))
  const { FileResourceOwner } = await import(from('apps/host/src/file-resource.ts'))
  const { OrdinaryWorkspaceFiles } = await import(from('apps/host/src/ordinary-files.ts'))
  return async (cwd, item, before, draft) => {
    if (!item.change || !draft) return null
    if (typeof draft.before !== 'string' || typeof draft.after !== 'string' || !draft.before.trim() || !draft.after.trim() ||
        /[\r\n]/u.test(draft.before + draft.after) || draft.before === draft.after) return { status: 'invalid' }
    const workspace = { id: 'fixture', hostId: 'local', path: cwd, kind: 'folder' }
    const zone = { zoneId: 'original', workspaceId: workspace.id, hostId: workspace.hostId, directoryPath: cwd, kind: 'directory' }
    const owner = new FileResourceOwner({ catalog: async () => ({ zones: [zone], bindings: [] }),
      workspace: id => id === workspace.id ? workspace : undefined, files: new OrdinaryWorkspaceFiles() })
    const calls = []
    const client = { async call(method, params) {
      assert.equal(params.path, path)
      assert.ok(['file.read', 'file.write'].includes(method))
      const data = await owner[method.slice(5)](params)
      calls.push({ method, status: data.result.status, revision: data.result.document?.revision ?? data.result.revision ?? null })
      return data
    } }
    const request = { mode: 'apply', scopeRef: 'fixture', sourceRef: item.name, entry: {
      path, expectedResource: { hostId: zone.hostId, workspaceId: workspace.id, workspacePath: cwd,
        zoneId: zone.zoneId, zonePath: cwd, path }, expectedRevision: fileUploadRevision(Buffer.from(before[path])),
      before: draft.before, after: draft.after, keep: item.protectedLines, exclude: item.forbidden
    } }
    const result = await correctKnowledge(client, request)
    const { resource, ...entry } = result.entry
    return { status: result.status, entry, calls }
  }
}
