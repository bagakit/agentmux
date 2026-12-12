import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { correctKnowledge, type KnowledgeCorrection, type KnowledgeEdit } from '../src/knowledge-correction.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { fileUploadRevision, type AgentMuxRpcFilesOwner, type FileReadParams, type FileWriteParams, type FileCreateParams } from '../src/public-rpc-files.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const hash = (body: string) => fileUploadRevision(new TextEncoder().encode(body))
const path = 'refs/dispatch.md', index = 'MEMORY.md'
const original = '档案 D1\r\n东区 B1 周二\r\n北区 N1 周三\r\n'
const next = original.replace('东区 B1 周二', '东区 B2 周一')
const route = '东区 周二 → refs/dispatch.md'
const resource = (path: string) => ({ hostId: 'local', workspaceId: 'workspace', workspacePath: '/original', zoneId: 'zone', zonePath: '/original', path })
function plan(): KnowledgeCorrection {
  return { sourceRef: 'decision-2', scopeRef: 'east', mode: 'apply', spaceId: 'space',
    entry: { path, expectedResource: resource(path), expectedRevision: hash(original), before: '东区 B1 周二',
      after: '东区 B2 周一', keep: ['档案 D1', '北区 N1 周三'], exclude: ['东区 B1', 'temporary'] },
    index: { path: index, expectedResource: resource(index), expectedRevision: hash(route), before: '东区 周二', after: '东区' } }
}
function fixture(fault = '') {
  const data = new Map([[path, original], [index, route]])
  const calls: string[] = []
  const read = async (p: FileReadParams) => {
    expect(p.maxBytes).toBe(1024 * 1024)
    expect(p.spaceId).toBe('space')
    calls.push('read ' + p.path)
    const body = data.get(p.path)
    if (calls.length === 3 && fault === 'offline') throw Error('offline')
    const mapped = resource(p.path)
    if (calls.length === 3 && fault === 'moved') mapped.zonePath = '/other'
    if (body === undefined) return { resource: mapped, result: { status: 'deleted' as const } }
    return { resource: mapped, result: { status: 'read' as const, document: { path: p.path, content: body,
      revision: fault === 'forged' && calls.length === 3 ? hash(next) : hash(body) } } }
  }
  const write = async (p: FileWriteParams | FileCreateParams) => {
    calls.push('save ' + p.path)
    const mapped = resource(p.path)
    const observed = data.get(p.path)
    const revision = observed === undefined ? null : hash(observed)
    if (revision !== p.expectedRevision || fault === 'race' || (fault === 'index' && p.path === index))
      return { resource: mapped, result: { status: 'conflict' as const, observedRevision: revision } }
    data.set(p.path, ['drift', 'forged'].includes(fault) ? original : p.content)
    if (fault === 'lost') throw Error('lost')
    if (fault === 'unknown') return { resource: mapped, result: { status: 'unknown' as const, code: 'UNKNOWN', message: 'Unknown.' } }
    return { resource: mapped, result: { status: 'written' as const, revision: hash(fault === 'other' ? original : p.content) } }
  }
  const files: AgentMuxRpcFilesOwner = { read, write, create: write, list: () => { throw Error('no scan') } }
  const client = { call: async (method: string, p: FileWriteParams | FileCreateParams) => {
    if (method === 'file.read') return read(p)
    expect(method).toBe(p.expectedRevision === null ? 'file.create' : 'file.write')
    return write(p)
  } } as unknown as Parameters<typeof correctKnowledge>[0]
  return { client, files, calls, data }
}

it('uses the actual CLI and private RPC owner, fixes the same-path index and checks without writing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'correction-')), socketPath = join(root, 'ctrl.sock')
  const f = fixture()
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [], files: f.files })
  try {
    await server.start()
    const run = (mode: string) => runSourceObjectCli(['--endpoint', 'unix:' + socketPath, 'knowledge', 'correct', '--input', '-'],
      objectCliEnvironment(root), JSON.stringify({ ...plan(), mode }))
    const stale = await run('check')
    expect(stale.code, stale.stderr).toBe(1)
    expect(JSON.parse(stale.stdout).result).toMatchObject({ status: 'review', entry: { status: 'different' }, index: { status: 'different' } })
    expect(f.calls.splice(0)).toEqual(['read ' + path, 'read ' + index])
    const saved = await run('apply')
    expect(saved.code, saved.stderr).toBe(0)
    expect(JSON.parse(saved.stdout)).toMatchObject({ ok: true, operation: 'knowledge.correct', result: { status: 'verified', scopeRef: 'east', sourceRef: 'decision-2',
      entry: { observedRevision: hash(original), proposedRevision: hash(next), savedRevision: hash(next), readBackRevision: hash(next) },
      index: { status: 'verified' } } })
    expect(saved.stdout).not.toContain('北区')
    expect(f.calls.splice(0)).toEqual([path, index].flatMap(n => ['read ' + n, 'save ' + n, 'read ' + n]))
    expect(f.data.get(path)).toBe(next)
    expect(f.data.get(index)).toBe('东区 → refs/dispatch.md')
    const current = await run('check')
    expect(JSON.parse(current.stdout).result).toMatchObject({ status: 'current', entry: { write: 'none' } })
    expect(f.calls).toEqual(['read ' + path, 'read ' + index])
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
}, 60_000)

it.each([
  ['race', 'conflict', 'conflict'], ['lost', 'unknown', 'unconfirmed'], ['unknown', 'unknown', 'unconfirmed'],
  ['offline', 'written', 'unconfirmed'], ['moved', 'written', 'unconfirmed'], ['forged', 'written', 'unconfirmed'],
  ['other', 'written', 'diverged'], ['drift', 'written', 'diverged']
])('keeps %s separate from a verified write and never proceeds to navigation', async (fault, write, status) => {
  const f = fixture(fault)
  const result = await correctKnowledge(f.client, plan())
  expect(result).toMatchObject({ status: 'review', entry: { write, status }, index: { status: 'skipped' } })
  expect(f.calls).toEqual(['read ' + path, 'save ' + path, ...(write === 'written' ? ['read ' + path] : [])])
  if (fault === 'lost') {
    expect(f.data.get(path)).toBe(next)
    expect((await correctKnowledge(f.client, { ...plan(), mode: 'check' })).entry).toMatchObject({ status: 'current', write: 'none' })
  }
})

it('does not replay an applied correction when repairing a partial save on fresh evidence', async () => {
  const f = fixture('index')
  expect(await correctKnowledge(f.client, plan())).toMatchObject({ status: 'partial', entry: { status: 'verified' }, index: { status: 'conflict' } })
  const g = fixture()
  g.data.set(path, f.data.get(path)!)
  expect((await correctKnowledge(g.client, plan())).entry.status).toBe('conflict')
  const fresh = plan()
  fresh.entry.expectedRevision = hash(next)
  expect(await correctKnowledge(g.client, fresh)).toMatchObject({ status: 'verified', entry: { status: 'current', write: 'none' } })
  expect(g.calls.filter(s => s.startsWith('save'))).toEqual(['save ' + index])
})

it('blocks contamination, revision confusion and duplicate anchors before publication', async () => {
  for (const patch of [{ after: 'temporary' }, { after: '东区 B1 旧' }, { before: '周' }, { before: '北区 N1 周三' },
    { before: '档案 D1' }, { expectedRevision: hash('unrelated') }, { before: 'gone' }]) {
    const f = fixture(), p = plan()
    Object.assign(p.entry, patch)
    expect((await correctKnowledge(f.client, p)).status).toBe('review')
    expect(f.calls).toEqual(['read ' + path])
  }
})
it('validates both exact resources before any write', async () => {
  for (const patch of [{ expectedRevision: 'B2' }, { path, expectedResource: resource(path) },
    { expectedResource: { ...resource(index), zoneId: 'another' } }, { path: '../other.md' }, { path: 'other.note.md' },
    { keep: Array(17).fill('x') }, { after: '东'.repeat(350000) }, { after: '\ud800' }, { actor: 'someone' }]) {
    const f = fixture(), p = plan()
    Object.assign(p.index!, patch)
    await expect(correctKnowledge(f.client, p)).rejects.toThrow()
    expect(f.calls).toEqual([])
  }
})
it.each(['check', 'apply'] as const)('limits the complete UTF-8 edit during %s, including unchanged bytes', async mode => {
  const f = fixture(), p = plan()
  const after = '🚲'.repeat(262144)
  const request = { ...p, mode, index: undefined, entry: { ...p.entry, after } }
  expect((await correctKnowledge(f.client, request)).entry).toMatchObject({ status: 'guard-failed', write: 'none' })
  expect(f.calls).toEqual(['read ' + path])
  const valid = after.slice(0, -32)
  const result = await correctKnowledge(f.client, { ...request, entry: { ...p.entry, after: valid } })
  expect(result.entry).toMatchObject({ status: mode === 'check' ? 'different' : 'verified',
    proposedRevision: hash(original.replace(p.entry.before!, valid)) })
})

it('creates only from confirmed absence and withdraws the exact scoped text literally', async () => {
  const f = fixture(), p = plan()
  delete p.index
  const fresh: KnowledgeEdit = { path, expectedResource: resource(path), expectedRevision: null, before: null, after: 'keep\n$& 提案' }
  expect((await correctKnowledge(f.client, { ...p, entry: fresh })).entry.status).toBe('conflict')
  f.data.delete(path)
  expect((await correctKnowledge(f.client, { ...p, entry: fresh })).entry.status).toBe('verified')
  const withdraw = { ...fresh, expectedRevision: hash(fresh.after), before: '$& 提案', after: '', keep: ['keep'] }
  expect((await correctKnowledge(f.client, { ...p, entry: withdraw })).status).toBe('verified')
  expect(f.data.get(path)).toBe('keep\n')
})

it('previews exactly the revision it can apply and diagnoses the unsafe part without changing either file', async () => {
  const f = fixture(), p = plan()
  p.mode = 'check'
  p.index!.exclude = ['东区']
  const check = await correctKnowledge(f.client, p)
  expect(check.entry).toMatchObject({ write: 'none', status: 'different', proposedRevision: hash(next) })
  expect(check.index).toMatchObject({ write: 'none', status: 'guard-failed', failedExclude: [0] })
  expect(f.calls).toEqual(['read ' + path, 'read ' + index])
  expect((await correctKnowledge(f.client, plan())).entry.savedRevision).toBe(check.entry.proposedRevision)
})

it('preserves the original request while an observation is in flight and blocks a duplicate adjacent exception', async () => {
  const f = fixture(), p = plan()
  const result = correctKnowledge(f.client, p)
  p.entry.expectedResource.path = 'shift.md'
  p.entry.keep!.push('not in the request')
  p.entry.after = 'other'
  expect((await result).entry).toMatchObject({ status: 'verified', resource: { path }, readBackRevision: hash(next) })
  const other = plan()
  other.entry.after += ' 北区 N1 周三'
  const g = fixture()
  expect((await correctKnowledge(g.client, other)).entry).toMatchObject({ status: 'guard-failed', failedKeep: [1] })
  expect(g.calls).toEqual(['read ' + path])
})

it('retains the Agent caller on both Files writes and never turns a source reference into the writer', async () => {
  const h = await rpcOwnerFixture()
  const root = await mkdtemp(join(tmpdir(), 'correction-actor-')), socketPath = join(root, 'ctrl.sock')
  const f = fixture(), actors: unknown[] = []
  const files = { ...f.files, write: async (...args: Parameters<AgentMuxRpcFilesOwner['write']>) => {
    actors.push(args[1]?.actor)
    return f.files.write(...args)
  } }
  const server = new AgentMuxControlServer({ socketPath, coreClients: h.coreClients, files })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath }, credentials: h.credentials })
    try {
      const result = await correctKnowledge(rpc, { ...plan(), sourceRef: 'review-by-another-person' })
      expect(result.status).toBe('verified')
      expect(actors).toEqual(Array(2).fill({ kind: 'agent', id: h.credentials.agentSessionId }))
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await rpc.dispose() }
  } finally { await server.stop(); await h.close(); await rm(root, { recursive: true, force: true }) }
})

const history = 'HISTORY.md'
const closed = '- [一号单](refs/one.md)\n- [二号单](refs/two.md#review)'
const pointer = '- [历史](HISTORY.md)'
const live = '- [年末复核](refs/annual.md)'
function cooling(f: ReturnType<typeof fixture>, body = live + '\n' + closed + '\n') {
  f.data.set(index, body)
  return { ...plan(), cooling: true as const,
    entry: { path: history, expectedResource: resource(history), expectedRevision: null, before: null, after: closed },
    index: { path: index, expectedResource: resource(index), expectedRevision: hash(body), before: closed, after: pointer } }
}

it('checks and cools through the real CLI, verifies history first and reuses one route on later moves', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cooling-')), socketPath = join(root, 'ctrl.sock')
  const f = fixture(), request = cooling(f)
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [], files: f.files })
  try {
    await server.start()
    const run = (mode: string) => runSourceObjectCli(['--endpoint', 'unix:' + socketPath, 'knowledge', 'correct', '--input', '-'],
      objectCliEnvironment(root), JSON.stringify({ ...request, mode }))
    const preview = await run('check')
    expect(preview.code, preview.stderr).toBe(1)
    expect(JSON.parse(preview.stdout).result).toMatchObject({ status: 'review', entry: { status: 'different' }, index: { status: 'different' } })
    expect(f.calls.splice(0)).toEqual(['read HISTORY.md', 'read MEMORY.md'])
    const saved = await run('apply')
    expect(saved.code, saved.stderr).toBe(0)
    expect(JSON.parse(saved.stdout).result).toMatchObject({ status: 'verified', entry: { readBackRevision: hash(closed) } })
    expect(f.calls.splice(0)).toEqual(['read MEMORY.md', 'read HISTORY.md', 'save HISTORY.md', 'read HISTORY.md',
      'read MEMORY.md', 'save MEMORY.md', 'read MEMORY.md'])
    expect(f.data.get(history)).toBe(closed)
    expect(f.data.get(index)).toBe(live + '\n' + pointer + '\n')
    expect((await correctKnowledge(f.client, request)).status).toBe('current')
    expect(f.calls.splice(0)).toEqual(['read MEMORY.md', 'read HISTORY.md'])
    const later = '- [三号单](refs/three.md)'
    const body = f.data.get(index)! + later
    f.data.set(index, body)
    const another = { ...request,
      entry: { ...request.entry, expectedRevision: hash(closed), before: closed, after: closed + '\n' + later },
      index: { ...request.index, expectedRevision: hash(body), before: later, after: '', keep: [pointer] } }
    expect((await correctKnowledge(f.client, another)).status).toBe('verified')
    expect(f.data.get(index)).toBe(live + '\n' + pointer + '\n')
    expect(f.data.get(history)).toBe(closed + '\n' + later)
    expect(f.data.get(path)).toBe(original)
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
}, 60_000)

it('keeps live navigation after a partial cooling and resumes from the verified exact copy only', async () => {
  const f = fixture('index'), request = cooling(f)
  expect(await correctKnowledge(f.client, request)).toMatchObject({ status: 'partial', entry: { status: 'verified' }, index: { status: 'conflict' } })
  const retry = fixture()
  retry.data.set(index, f.data.get(index)!)
  retry.data.set(history, f.data.get(history)! + ' drift')
  expect((await correctKnowledge(retry.client, request)).status).toBe('review')
  expect(retry.data.get(index)).toContain(closed)
  retry.data.set(history, f.data.get(history)!)
  expect((await correctKnowledge(retry.client, request)).status).toBe('verified')
  expect(retry.calls.filter(s => s.startsWith('save'))).toEqual(['save MEMORY.md'])
  expect(retry.data.get(index)).toContain(pointer)
})

it('rejects loss, managed state, external links and non-unique or partial navigation before copying', async () => {
  const f = fixture(), request = cooling(f)
  await expect(correctKnowledge(f.client, { ...request, entry: { ...request.entry, after: 'summary' } })).rejects.toThrow()
  for (const before of ['<!-- amux-memory:v1 {} -->', '- [外链](../a.md)', '- [外链](https://example.com/a.md)', '未完事项']) {
    await expect(correctKnowledge(f.client, { ...request, index: { ...request.index, before },
      entry: { ...request.entry, after: before } })).rejects.toThrow()
  }
  for (const body of [closed + ' 待处理', '正文 ' + closed, closed + '\n' + closed, '- [旧档](HISTORY.md)\n' + closed]) {
    expect((await correctKnowledge(f.client, cooling(f, body))).status).toBe('review')
  }
  cooling(f)
  f.data.set(index, live + '\n' + closed)
  expect((await correctKnowledge(f.client, request)).index?.status).toBe('conflict')
  expect(f.calls.every(s => s === 'read MEMORY.md')).toBe(true)
  expect(f.data.has(history)).toBe(false)
})
