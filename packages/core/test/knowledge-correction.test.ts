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
