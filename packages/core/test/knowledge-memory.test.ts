import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as memory from '../src/knowledge-memory.js'
import { manageKnowledgeMemory, memoryIndexForLaunch, projectMemoryIndex, type MemoryRequest } from '../src/knowledge-memory.js'
import { reviewKnowledgeMemory, runMemoryBench } from '../src/knowledge-memory-bench.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { fileUploadRevision, type AgentMuxRpcFilesOwner, type FileReadParams, type FileReadResource, type FileWriteParams } from '../src/public-rpc-files.js'
import { homeZoneId, workspaceZoneId } from '../src/space-identity.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const hash = (s: string) => fileUploadRevision(Buffer.from(s))
const index = 'MEMORY.md', path = 'refs/dispatch.md', route = '- 周二 [东区](refs/dispatch.md)'
const original = '东区周二', other = '北区周一', start = original + '\n' + other
const resource = (path: string) => ({ hostId: 'local', workspaceId: 'workspace', workspacePath: '/original', zoneId: 'zone', zonePath: '/original', path })
const scope = { index: resource(index), scopeRef: 'east', spaceId: 'space' }
type Begin = Extract<MemoryRequest, { action: 'begin' }>
function fixture(address: Pick<Begin, 'index' | 'spaceId' | 'scopeRef'> = scope) {
  const resource = (path: string) => ({ ...address.index, path })
  const data = new Map([[path, start], [index, 'User note\r\n' + route + '\r\n']])
  const calls: string[] = []
  const hooks = { before: (_call: string) => {}, after: (_call: string) => {} }
  const body = (key: string) => data.get(key)!
  const read = async (p: FileReadParams) => {
    expect(p.maxBytes).toBe(1024 * 1024)
    expect(p.spaceId).toBe(address.spaceId)
    const call = 'read ' + p.path
    calls.push(call)
    hooks.before(call)
    const content = body(p.path)
    hooks.after(call)
    return { resource: resource(p.path), result: { status: 'read' as const, document: { path: p.path, content, revision: hash(content) } } }
  }
  const write = async (p: FileWriteParams) => {
    expect(p.spaceId).toBe(address.spaceId)
    const call = 'save ' + p.path
    calls.push(call)
    hooks.before(call)
    const mapped = resource(p.path)
    const revision = hash(body(p.path))
    if (revision !== p.expectedRevision)
      return { resource: mapped, result: { status: 'conflict' as const, observedRevision: revision } }
    data.set(p.path, p.content)
    hooks.after(call)
    return { resource: mapped, result: { status: 'written' as const, revision: hash(p.content) } }
  }
  const files: AgentMuxRpcFilesOwner = { read, write, create: () => { throw Error('unexpected create') }, list: () => { throw Error('no scan') } }
  const client = { call: async (method: string, p: FileWriteParams) => {
    if (method === 'file.read') return read(p)
    expect(method).toBe('file.write')
    return write(p)
  } } as unknown as Parameters<typeof manageKnowledgeMemory>[0]
  const begin = (kind: Begin['kind'] = 'replace', previousTicket?: string, sourceRef = 'private-' + kind): Begin =>
    ({ ...address, action: 'begin', sourceRef, kind, path, previousLine: previousTicket ? null : route, indexRevision: hash(body(index)),
      ...(previousTicket ? { previousTicket } : {}) })
  const draft = (after = '东区周五', before = original) => ({
    expectedResource: resource(path), path, expectedRevision: hash(body(path)), before, after, keep: [other] })
  const submit = (request: MemoryRequest) => manageKnowledgeMemory(client, request)
  const finish = (ticket: string, edit: ReturnType<typeof draft> | null) => submit({ ...address, action: 'finish', ticket, draft: edit })
  const inspect = () => submit({ ...address, action: 'inspect' })
  const dream = () => reviewKnowledgeMemory(client, address)
  return { client, submit, finish, inspect, dream, body, data, files, calls, hooks, begin, draft }
}

it('updates just the priority and recalls the deadline and supplied decision reference', async () => {
  const f = fixture()
  const source = 'records/decision-k4.md'
  const priority = '例行排期优先缩短'
  const deadline = '到集成检查结束的总工期。'
  const line = '- `memory:east` ' + priority + deadline
  const update = '例行排期先省人手，再缩短'
  f.data.set(path, line + '\n' + other)
  const { ticket } = await f.submit(f.begin('replace', undefined, source))
  expect(await f.finish(ticket!, null)).toMatchObject({ status: 'omitted', recall: 'hold' })
  expect(await f.dream()).toMatchObject({ status: 'candidate', adoption: 'requires-separate-decision' })
  const keep = [deadline, other]
  f.calls.length = 0
  const broad = { ...f.draft('- `memory:east` 排期先省人手，工期排第二。', line), keep }
  expect(await f.finish(ticket!, broad)).toMatchObject({
    recall: 'hold', code: 'ENTRY_NOT_CONFIRMED', entry: { status: 'guard-failed', failedKeep: [0] }
  })
  expect(f.calls).toEqual(['read ' + index, 'read ' + path])
  expect(f.body(path)).toBe(line + '\n' + other)

  const revised = '（见 ' + source + '）' + update
  const exact = { ...f.draft(revised, priority), keep }
  expect(await f.finish(ticket!, exact)).toMatchObject({ status: 'current', entry: { status: 'verified' } })
  const expected = line.replace(priority, revised)
  expect(f.body(path)).toBe(expected + '\n' + other)
  expect(f.body(index)).not.toContain(source)
  expect(await f.submit({ ...scope, action: 'inspect', includeContent: 'entry' })).toMatchObject({
    status: 'current', content: expected, entryRevision: hash(f.body(path))
  })
})

it('persists an explicit omission across CLI processes, compares both arms without live writes, then closes the loop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'memory-')), socketPath = join(root, 'ctrl.sock')
  const f = fixture()
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [], files: f.files })
  try {
    await server.start()
    const run = async (command: string, request: object, code = 0) => {
      const out = await runSourceObjectCli(['--endpoint', 'unix:' + socketPath, 'knowledge', command, '--input', '-'],
        objectCliEnvironment(root), JSON.stringify(request))
      expect(out.code, out.stderr + out.stdout).toBe(code)
      expect(out.stdout).not.toContain(original)
      const parsed = JSON.parse(out.stdout)
      expect(parsed.operation).toBe('knowledge.' + command)
      return parsed.result
    }
    const neighbor = '[北区][north]'
    const definition = '[north]: refs/north.md'
    const mixed = route + ' 和 ' + neighbor
    const before = mixed + '\n\n' + definition
    f.data.set(index, before)
    expect(await run('memory', { ...f.begin(), previousLine: mixed }, 1)).toMatchObject({
      status: 'conflict', code: 'AMBIGUOUS_NAVIGATION'
    })
    expect(f.calls).toEqual(['read ' + index])
    expect(f.body(index)).toBe(before)

    f.data.set(index, route + '\n' + neighbor + '\n\n' + definition)
    const registered = await run('memory', f.begin())
    expect(registered.status).toBe('pending')
    expect(f.body(index).split('\n').slice(1)).toEqual([neighbor, '', definition])
    expect(await run('memory', { ...scope, action: 'inspect' }, 1)).toMatchObject({ status: 'pending', recall: 'hold' })
    const request = { ...scope, action: 'finish', ticket: registered.ticket }
    expect(await run('memory', { ...request, draft: null }, 1)).toMatchObject({ status: 'omitted', recall: 'hold' })
    f.calls.length = 0
    expect(await run('dream', scope)).toMatchObject({ status: 'candidate', comparison: { pass: true, kind: 'replace' },
      adoption: 'requires-separate-decision', observation: { ticket: registered.ticket, status: 'omitted' } })
    expect(f.calls).toEqual(['read ' + index, 'read ' + index])
    expect(await run('memory', { ...request, draft: f.draft('- `memory:east` 东区周五') })).toMatchObject({ status: 'current', entry: { status: 'verified' } })
    const inspect = { ...scope, action: 'inspect' }
    const metadata = await run('memory', inspect)
    expect(metadata).toMatchObject({ recall: 'current', entryRevision: hash(f.body(path)) })
    expect(metadata).not.toHaveProperty('content')
    f.calls.length = 0
    expect(await run('memory', { ...inspect, includeContent: true })).toEqual({ ...metadata, content: f.body(path) })
    expect(f.calls).toEqual(['read ' + index, 'read ' + path, 'read ' + index])
    expect(f.body(path)).toBe('- `memory:east` 东区周五\n' + other)
    f.calls.length = 0
    expect(await run('memory', { ...inspect, includeContent: 'entry' })).toEqual({ ...metadata, content: '- `memory:east` 东区周五' })
    expect(f.calls).toEqual(['read ' + index, 'read ' + path, 'read ' + index])
    expect((await f.dream()).status).toBe('unchanged')
    const next = await run('memory', f.begin('replace', registered.ticket, 'east-again'))
    f.calls.length = 0
    const wrong = { ...f.draft('周四', '周一'), keep: [] }
    expect(await run('memory', { ...request, ticket: next.ticket, draft: wrong }, 1)).toMatchObject({
      status: 'conflict', entry: { code: 'SCOPE_MISMATCH', write: 'none' }
    })
    expect(f.calls).toEqual(['read ' + index, 'read ' + path])
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
}, 90_000)

it('isolates the literal complete rule without falling back to surrounding text', async () => {
  const target = '- `memory:east` 东区周五，节假日除外'
  for (const [body, available] of [
    [target + '\r\n- `memory:east.1` 相似范围', true],
    ['东区周五', false],
    ['- `memory:east.1` 同名不同范围', false],
    [target + '\n- `memory:east` 冲突', false],
    ['- `memory:east`   ', false]
  ] as const) {
    const f = fixture()
    const pending = await f.submit(f.begin())
    // Simulate an existing receipt from before tagged writes were scoped.
    expect((await f.finish(pending.ticket!, f.draft())).status).toBe('current')
    const revision = hash(f.body(path))
    f.data.set(path, body + '\n' + other)
    f.data.set(index, f.body(index).replace(revision, hash(f.body(path))))
    const read = () => f.submit({ ...scope, action: 'inspect', includeContent: 'entry' })
    const result = await read()
    expect(result.status).toBe('current')
    if (available) expect(result.content).toBe(target)
    else {
      expect(result.code).toBe('ENTRY_NOT_ISOLATED')
      expect(result).not.toHaveProperty('content')
    }
    f.data.set(path, other + '\n' + body)
    expect(await read()).toMatchObject({ status: 'stale', recall: 'hold' })
    expect(await read()).not.toHaveProperty('content')
  }
})

it('returns the verified version only on explicit inspect, never on a stale or withdrawn read', async () => {
  const f = fixture()
  const read = () => f.submit({ ...scope, action: 'inspect', includeContent: true })
  await expect(f.submit({ ...scope, action: 'inspect', includeContent: 'false' } as unknown as MemoryRequest)).rejects.toThrow()
  await expect(f.submit({ ...f.begin(), includeContent: true } as MemoryRequest)).rejects.toThrow()
  expect(f.calls).toEqual([])
  const pending = await f.submit(f.begin())
  const saved = await f.finish(pending.ticket!, f.draft())
  expect(saved).toMatchObject({ status: 'current', entry: { status: 'verified', readBackRevision: hash(f.body(path)) },
    index: { status: 'verified', readBackRevision: hash(f.body(index)) } })
  expect(saved).not.toHaveProperty('content')
  const save = (key: string) => ['read ' + key, 'save ' + key, 'read ' + key]
  expect(f.calls).toEqual([...save(index), 'read ' + index, ...save(path), 'save ' + index, 'read ' + index])
  expect(await f.submit({ ...scope, action: 'inspect', includeContent: false })).not.toHaveProperty('content')
  expect((await f.dream()).observation).not.toHaveProperty('content')
  const current = f.body(path)
  f.calls.length = 0
  expect(await read()).toMatchObject({ status: 'current', content: current, entryRevision: hash(current) })
  expect(f.calls).toEqual(['read ' + index, 'read ' + path, 'read ' + index])
  f.data.set(path, 'unreviewed')
  const stale = await read()
  expect(stale.status).toBe('stale')
  expect(stale).not.toHaveProperty('content')
  f.data.set(path, current)
  const approved = f.body(index)
  const withdrawal = await f.submit(f.begin('withdraw', pending.ticket))
  const revoked = f.body(index)
  f.data.set(index, approved)
  f.hooks.after = call => { if (call === 'read ' + path) f.data.set(index, revoked) }
  const raced = await read()
  expect(raced).toMatchObject({ code: 'INDEX_CHANGED', recall: 'hold' })
  expect(raced).not.toHaveProperty('content')
  f.hooks.after = () => {}
  expect(await read()).not.toHaveProperty('content')
  expect((await f.finish(withdrawal.ticket!, f.draft('', '东区周五'))).status).toBe('withdrawn')
  f.calls.length = 0
  expect(await read()).not.toHaveProperty('content')
  expect(f.calls).toEqual(['read ' + index])
})

it('distinguishes work in progress, a missing draft and a missing registration without scanning files', async () => {
  const f = fixture()
  expect((await f.inspect()).status).toBe('untracked')
  expect((await f.dream()).status).toBe('inconclusive')
  const { ticket } = await f.submit(f.begin())
  expect(await f.inspect()).toMatchObject({ status: 'pending', code: 'MISSING_RECEIPT', recall: 'hold' })
  expect((await f.dream()).status).toBe('inconclusive')
  expect(memoryIndexForLaunch(f.body(index))).toContain('[pending]')
  expect(f.body(index)).not.toContain('private-replace')
  expect((await f.finish(ticket!, null)).status).toBe('omitted')
  f.calls.length = 0
  expect((await f.finish(ticket!, null)).status).toBe('omitted')
  expect((await f.inspect()).status).toBe('omitted')
  expect(f.calls).toEqual(['read ' + index, 'read ' + index])
  expect(f.body(path)).toBe(start)
  f.hooks.after = () => { f.data.set(index, 'User note') }
  expect((await f.dream()).status).toBe('inconclusive')
})

it('invalidates before cleanup, rejects late drafts and requires an explicit reinstatement for the same scope', async () => {
  const f = fixture()
  const pending = await f.submit(f.begin())
  const old = f.draft()
  const removed = await f.submit(f.begin('withdraw', pending.ticket))
  const ticket = removed.ticket!
  expect(removed.recall).toBe('withdrawn')
  expect(memoryIndexForLaunch(f.body(index))).toBe('- east [withdrawn]')
  expect((await f.finish(pending.ticket!, old)).code).toBe('STALE_TICKET')
  expect((await f.finish(ticket, null)).status).toBe('omitted')
  expect(await f.inspect()).toMatchObject({ status: 'omitted', recall: 'withdrawn' })
  expect(await f.dream()).toMatchObject({ status: 'candidate', proposal: 'hold-withdrawal-until-cleanup', comparison: { kind: 'withdraw', pass: true } })
  expect((await f.finish(ticket, old)).code).toBe('REMOVE_EXACT_TEXT')
  expect((await f.finish(ticket, f.draft('', 'missing'))).status).toBe('conflict')
  expect(f.body(path)).toBe(start)
  expect((await f.finish(ticket, f.draft(''))).status).toBe('withdrawn')
  expect(f.body(path)).not.toContain(original)
  expect(f.body(path)).toContain(other)
  expect((await f.inspect()).status).toBe('withdrawn')
  expect((await f.submit(f.begin('replace', ticket, 'late'))).code).toBe('REINSTATEMENT_REQUIRED')
  expect((await f.submit(f.begin('reinstate', ticket, 'private-withdraw'))).code).toBe('REUSED_DECISION')
  const revived = await f.submit(f.begin('reinstate', ticket))
  expect((await f.submit(f.begin('replace', revived.ticket))).code).toBe('REINSTATEMENT_REQUIRED')
  expect((await f.finish(revived.ticket!, f.draft('东区周六', f.body(path).split('\n')[0]!))).recall).toBe('current')
  expect(f.body(path)).toBe('东区周六\n' + other)
  expect((await f.finish(ticket, f.draft('', '东区周六'))).code).toBe('STALE_TICKET')
  expect((await f.inspect()).recall).toBe('current')
})

it.each(['replace', 'withdraw'] as const)('repairs only navigation after a %s partial save and rejects drift', async kind => {
  const f = fixture()
  const { ticket } = await f.submit(f.begin(kind))
  const draft = f.draft(kind === 'withdraw' ? '' : '东区周六')
  f.hooks.before = call => { if (call === 'save ' + index) f.data.set(index, f.body(index) + 'Other\n') }
  expect(await f.finish(ticket!, draft)).toMatchObject({ status: 'partial', entry: { status: 'verified' }, index: { status: 'conflict' } })
  expect((await f.inspect()).recall).not.toBe('current')
  f.hooks.before = () => {}
  f.calls.length = 0
  expect((await f.finish(ticket!, draft)).status).toBe('conflict')
  expect(await f.finish(ticket!, { ...draft, expectedRevision: hash(f.body(path)) })).toMatchObject({
    status: kind === 'withdraw' ? 'withdrawn' : 'current', entry: { write: 'none' } })
  expect(f.calls.filter(c => c.startsWith('save'))).toEqual(['save ' + index])
  expect(f.body(index)).toContain('Other\n')
  if (kind === 'withdraw') return
  f.calls.length = 0
  expect((await f.inspect()).recall).toBe('current')
  expect(f.calls).toEqual(['read ' + index, 'read ' + path, 'read ' + index])
  const saved = f.body(index)
  f.hooks.after = call => { if (call === 'read ' + path) f.data.set(index, 'changed') }
  expect((await f.inspect()).code).toBe('INDEX_CHANGED')
  f.hooks.after = () => {}
  f.data.set(index, saved)
  f.data.set(path, start)
  expect(await f.inspect()).toMatchObject({ status: 'stale', recall: 'hold' })
})

it('never promotes uncertain writes, malformed markers, ambiguous routes or another target', async () => {
  const f = fixture(), begin = f.begin()
  expect((await f.submit({ ...begin, previousLine: null })).code).toBe('AMBIGUOUS_NAVIGATION')
  await expect(f.submit({ ...begin, previousLine: 'User note' })).rejects.toThrow()
  f.data.set(index, route + '\n' + route)
  expect((await f.submit(begin)).code).toBe('STALE_INDEX')
  expect((await f.submit(f.begin())).status).toBe('conflict')
  f.data.set(index, route)
  f.hooks.after = call => { if (call.startsWith('save')) throw Error('lost') }
  expect(await f.submit(f.begin())).toMatchObject({ status: 'unknown', index: { status: 'unconfirmed' } })
  const ticket = (await f.inspect()).ticket!
  const edit = f.draft()
  expect((await f.finish(ticket, { ...edit, expectedResource: { ...edit.expectedResource, zoneId: 'neighbor' } })).code).toBe('CHANGED_ORIGINAL')
  expect((await f.finish(ticket, edit)).status).toBe('unknown')
  expect((await f.inspect()).recall).toBe('hold')
  const corrupt = f.body(index) + f.body(index)
  f.data.set(index, corrupt)
  expect((await f.inspect()).status).toBe('unknown')
  expect(memoryIndexForLaunch(corrupt)).not.toContain(ticket)
  expect(memoryIndexForLaunch('untouched')).toBe('')
  expect(memoryIndexForLaunch('](orphan.md) `[example](sample.md)` ![img](image.md)')).toBe('')
  expect(memoryIndexForLaunch('old [closed](./notes/历史.md#A) [other](refs/b.md)\n[remote](https://example.org/z.md) [up](../a.md)'))
    .toBe('notes/历史.md\nrefs/b.md')
  expect(memoryIndexForLaunch(Array.from({ length: 18 }, (_, i) => '[old](refs/' + i + '.md)').join(' ')).split('\n')).toHaveLength(12)
})

it.each(['replace', 'withdraw'] as const)('replays the missing %s, negative control, repair and subsequent correction', async kind => {
  expect(await runMemoryBench(kind)).toMatchObject({ pass: true, kind,
    baseline: { detected: false, invalidated: false, repaired: true, preserved: true, subsequent: true },
    candidate: { detected: true, invalidated: true, repaired: true, preserved: true, subsequent: true, replayRejected: true } })
})

it('never promotes a receipt when readback differs on either the registration or the edited body', async () => {
  const f = fixture()
  f.hooks.after = call => { if (call === 'save ' + index) f.data.set(index, route) }
  expect(await f.submit(f.begin())).toMatchObject({ status: 'unknown', recall: 'hold', index: { status: 'diverged' } })
  f.hooks.after = call => { if (call === 'save ' + path) f.data.set(path, start) }
  const pending = await f.submit(f.begin())
  expect(await f.finish(pending.ticket!, f.draft())).toMatchObject({ status: 'unknown', recall: 'hold', entry: { status: 'diverged' } })
  expect((await f.inspect()).status).toBe('pending')
})

it('withholds a candidate when the trial would expose an invalidated rule in a new launch', async () => {
  const f = fixture()
  const pending = await f.submit(f.begin('withdraw'))
  await f.finish(pending.ticket!, null)
  const snapshot = f.body(index)
  const broken = vi.spyOn(memory, 'memoryIndexForLaunch').mockImplementation(body => body + 'refs/recovery.md')
  try {
    const result = await f.dream()
    expect(result).toMatchObject({ status: 'inconclusive', comparison: { pass: false, candidate: { invalidated: false } } })
    expect(result).not.toHaveProperty('proposal')
    expect(f.body(index)).toBe(snapshot)
  } finally { broken.mockRestore() }
})

it('projects a whole large index, without exposing marker data or prose in compact views', async () => {
  const f = fixture()
  const { ticket } = await f.submit(f.begin('withdraw'))
  const marker = f.body(index).split('\r\n')[1]!
  const links = '- [private description](refs/old.md)\n'.repeat(2100)
  const raw = links + marker
  expect(Buffer.byteLength(raw)).toBeGreaterThan(65536)
  const projected = projectMemoryIndex(raw)
  expect(projected.text.endsWith('- east [withdrawn]')).toBe(true)
  expect(projected.text).not.toContain(ticket)
  expect(projected.compact).toBe('- east [withdrawn]\nrefs/old.md')
  expect(projectMemoryIndex(raw + '\n' + marker).compact).toBe('[memory status unknown]\nrefs/old.md')
  const many = Array.from({ length: 520 }, (_, i) => marker.replaceAll('east', 'scope-' + i)).join('\n')
  const overview = projectMemoryIndex(many).compact
  expect(overview).toContain('[withdrawn] × 520')
  expect(overview).not.toContain('scope-0')
})

it('isolates duplicate scopes by original while keeping unrelated navigation and writes', async () => {
  const f = fixture()
  const { ticket } = await f.submit(f.begin('withdraw'))
  const marker = f.body(index).split('\r\n')[1]!
  const bad = marker + '\n' + marker
  f.data.set(index, bad + '\n[help](refs/help.md)\n')
  const address = { ...scope, scopeRef: 'west' }
  const file = 'refs/west.md'
  f.data.set(file, original)
  expect(await f.inspect()).toMatchObject({ status: 'unknown', recall: 'hold' })
  expect(await f.submit({ ...f.begin(), ...address, previousLine: null })).toMatchObject({ status: 'unknown' })
  const west = await f.submit({ ...f.begin(), ...address, path: file, previousLine: null })
  const draft = { ...f.draft(), path: file, expectedResource: resource(file), expectedRevision: hash(original), keep: [] }
  expect(await f.submit({ ...address, action: 'finish', ticket: west.ticket!, draft })).toMatchObject({ status: 'current' })
  const read = () => f.submit({ ...address, action: 'inspect', includeContent: true })
  expect(await read()).toMatchObject({ status: 'current', content: draft.after })
  expect(f.body(index)).toContain(bad)
  const compact = memoryIndexForLaunch(f.body(index))
  expect(compact).toBe('- west [inspect]\n[memory status unknown]\nrefs/help.md')
  expect(compact).not.toContain(ticket)
  f.data.set(index, f.body(index) + '<!-- amux-memory:v2 [private](hide.md)')
  expect(await read()).toMatchObject({ status: 'unknown', recall: 'hold' })
  expect(memoryIndexForLaunch(f.body(index))).toBe('[memory status unknown]\nrefs/help.md')
})

it('keeps the original subject across processes and renames without storing the ID in the index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'scope-')), socketPath = join(root, 'ctrl.sock')
  const f = fixture()
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [], files: f.files })
  const subject = { kind: 'project', id: 'workspace/私有编号@east', key: 'dispatch' }
  const run = async (request: object, code = 0, operation = 'memory') => {
    const out = await runSourceObjectCli(['--endpoint', 'unix:' + socketPath, 'knowledge', operation, '--input', '-'],
      objectCliEnvironment(root), JSON.stringify(request))
    expect(out.code, out.stderr + out.stdout).toBe(code)
    expect(out.stdout).not.toContain(subject.id)
    return JSON.parse(out.stdout).result
  }
  try {
    await server.start()
    const begin = await run({ ...f.begin(), scopeRef: subject })
    expect(begin.scopeRef).toMatch(/^project:[a-f0-9]{24}:dispatch$/u)
    expect(f.body(index)).not.toContain(subject.id)
    expect(memoryIndexForLaunch(f.body(index))).toContain(begin.scopeRef + ' [pending]')
    const finish = { ...scope, action: 'finish', ticket: begin.ticket, draft: f.draft() }
    const neighbor = { ...subject, id: subject.id + '-other' }
    f.calls.length = 0
    expect(await run({ ...finish, scopeRef: neighbor }, 1)).toMatchObject({ status: 'untracked', recall: 'hold' })
    expect(f.calls).toEqual(['read MEMORY.md'])
    expect(await run({ ...finish, scopeRef: begin.scopeRef })).toMatchObject({ status: 'current', scopeRef: begin.scopeRef })
    const renamed = { ...scope, scopeRef: { key: subject.key, id: subject.id, kind: subject.kind } }
    expect(await run({ ...renamed, action: 'inspect', includeContent: true })).toMatchObject({
      status: 'current', scopeRef: begin.scopeRef, content: '东区周五\n北区周一' })
    expect(await run(renamed, 0, 'dream')).toMatchObject({ status: 'unchanged', observation: { scopeRef: begin.scopeRef } })
    expect(f.body(index).split('<!-- amux-memory:')).toHaveLength(2)
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
}, 90_000)

it('isolates kind, identity and rule even during a pending withdrawal, without extra reads', async () => {
  const f = fixture(), subject = { kind: 'mote' as const, id: '27', key: 'queue' }
  const begin = await f.submit({ ...f.begin('withdraw'), scopeRef: subject })
  expect(begin.recall).toBe('withdrawn')
  f.calls.length = 0
  for (const scopeRef of [{ ...subject, kind: 'topic' as const }, { ...subject, kind: 'session' as const },
    { ...subject, id: '72' }, { ...subject, key: 'other' }]) {
    const result = await f.submit({ ...scope, scopeRef, action: 'inspect', includeContent: true })
    expect(result).toMatchObject({ status: 'untracked', recall: 'hold' })
    expect(result.ticket).toBeUndefined()
    expect(result.content).toBeUndefined()
  }
  expect(await f.submit({ ...scope, scopeRef: begin.scopeRef, action: 'inspect' })).toMatchObject({ recall: 'withdrawn' })
  expect(f.calls).toEqual(Array(5).fill('read MEMORY.md'))
})

it('rejects uncertain structured identities before opening any file and preserves ambiguous legacy navigation', async () => {
  const f = fixture()
  for (const scopeRef of [{ kind: 'alias', id: '27', key: 'queue' }, { kind: 'mote', key: 'queue' },
    { kind: 'mote', id: '  ', key: 'queue' }, { kind: 'mote', id: '27', key: 'x', alias: '灯塔' }]) {
    await expect(f.submit({ ...f.begin(), scopeRef } as MemoryRequest)).rejects.toThrow()
  }
  expect(f.calls).toEqual([])
  f.data.set(index, route + '\n- [北区](refs/dispatch.md)')
  expect(await f.submit({ ...f.begin(), scopeRef: { kind: 'project', id: 'P17', key: 'dispatch' } }))
    .toMatchObject({ status: 'conflict', code: 'AMBIGUOUS_NAVIGATION' })
  expect(f.calls).toEqual(['read MEMORY.md'])
})

const northRoute = '- 周一 [北区](refs/dispatch.md)'
const sharedIndex = 'User note\r\n' + route + '\r\n' + northRoute + '\r\n'
const north = { ...scope, scopeRef: 'north' }

const home = { ...scope.index, zoneId: homeZoneId(scope.spaceId) }
const implicitHome = { index: home, scopeRef: 'east' }
const explicitHome = { ...implicitHome, spaceId: scope.spaceId }

// The original v1 writer included the optional Files route in each target.
function legacyRow(scope: 'east' | 'north', file: FileReadResource, spaceId?: string) {
  const target = hash(JSON.stringify([spaceId, file.hostId, file.workspaceId, file.workspacePath,
    file.zoneId, file.zonePath, file.logicalDirectory, file.path, path]))
  const source = hash(JSON.stringify('legacy-' + scope))
  const ticket = hash(JSON.stringify([source, target, scope, 'replace', hash(sharedIndex)]))
  const revision = scope === 'north' ? hash(start) : null
  const marker = { scope, path, ticket, kind: 'replace', source, target, omitted: false, revision }
  const label = revision ? '[north](<' + path + '>) (check before use)' : 'east (pending)'
  return { ticket, line: '- ' + label + ' <!-- amux-memory:v1 ' + JSON.stringify(marker) + ' -->' }
}

it.each([[true, false], [false, true], [true, true], [false, false]])('honors mixed v1 Home Zone tickets (explicit request %s, old ticket %s)', async (explicit, oldExplicit) => {
  const address = explicit ? explicitHome : implicitHome
  const f = fixture(address)
  const east = legacyRow('east', home, oldExplicit ? scope.spaceId : undefined)
  const neighbor = legacyRow('north', home, oldExplicit ? undefined : scope.spaceId)
  const finish = { ...address, action: 'finish' as const, ticket: east.ticket, draft: f.draft(),
    preserve: [{ scopeRef: 'north', text: other }] }
  f.data.set(index, east.line + '\n' + legacyRow('north', home, 'another-space').line)
  expect(await f.submit(finish)).toMatchObject({ status: 'conflict', code: 'UNCONFIRMED_NEIGHBOR' })
  expect(f.calls).toEqual(['read MEMORY.md'])
  f.data.set(index, east.line + '\n' + neighbor.line)
  expect(await f.inspect()).toMatchObject({ status: 'pending', ticket: east.ticket })
  expect(await f.submit(finish)).toMatchObject({ status: 'current', ticket: east.ticket })
  expect(f.body(path)).toBe('东区周五\n' + other)
  expect(await f.submit({ ...address, scopeRef: 'north', action: 'inspect' }))
    .toMatchObject({ status: 'current', ticket: neighbor.ticket, entryRevision: hash(f.body(path)) })
})

it('registers the same new Home Zone target with or without its own Space', async () => {
  const a = fixture(implicitHome), b = fixture(explicitHome)
  const first = await a.submit(a.begin())
  expect(first.status).toBe('pending')
  expect(await b.submit(b.begin())).toMatchObject({ status: 'pending', ticket: first.ticket })
  expect(b.body(index)).toBe(a.body(index))
})

it('keeps v1 Home Zone compatibility local to the verified original and its own Space', async () => {
  const workspace = { ...home, zoneId: workspaceZoneId(scope.spaceId, home.workspaceId) }
  const noncanonical = { ...home, zoneId: ' ' + home.zoneId }
  for (const [address, old] of [
    [{ ...explicitHome, spaceId: 'another-space' }, legacyRow('east', home)],
    [implicitHome, legacyRow('east', home, 'another-space')],
    [{ ...explicitHome, index: workspace }, legacyRow('east', workspace)],
    [{ ...implicitHome, index: workspace }, legacyRow('east', workspace, scope.spaceId)],
    [{ ...explicitHome, index: noncanonical }, legacyRow('east', noncanonical)],
    ...[{ hostId: 'remote' }, { workspaceId: 'other' }, { workspacePath: '/copy' }, { zonePath: '/copy' },
      { zoneId: homeZoneId('other') }, { logicalDirectory: 'other' }, { path: 'other/MEMORY.md' }]
      .map(change => [explicitHome, legacyRow('east', { ...home, ...change })] as const)
  ] as const) {
    const f = fixture(address)
    f.data.set(index, old.line)
    expect(await f.inspect()).toMatchObject({ status: 'unknown', recall: 'hold', code: 'CHANGED_ORIGINAL' })
    expect(f.calls).toEqual(['read MEMORY.md'])
  }
})

it.each(['replace', 'withdraw'] as const)('repairs a shared %s only when the exact prior note is recoverable', async kind => {
  const f = fixture()
  f.data.set(index, sharedIndex)
  const east = '- `memory:east` 东区周五'
  const first = await f.submit({ ...f.begin(), keepLines: [northRoute] })
  await f.finish(first.ticket!, f.draft(east))
  const second = await f.submit({ ...f.begin(kind), ...north, previousLine: northRoute })
  const read = (includeContent: true | 'entry') => f.submit({ ...scope, action: 'inspect', includeContent })
  expect(await read(true)).not.toHaveProperty('content')
  expect(await read('entry')).toMatchObject({ content: east })
  const finish = { ...north, action: 'finish' as const, ticket: second.ticket!, preserve: [{ scopeRef: 'east' }] }
  const edit = () => ({ ...f.draft(kind === 'withdraw' ? '' : '- `memory:north` 北区周四', other), keep: [] })
  f.hooks.before = call => { if (call === 'save ' + index) f.data.set(index, f.body(index) + 'Other\n') }
  expect(await f.submit({ ...finish, draft: edit() })).toMatchObject({ status: 'partial' })
  f.hooks.before = () => {}
  f.calls.length = 0
  const saved = f.body(path)
  f.data.set(path, saved + '\nUnexpected')
  expect(await f.submit({ ...finish, draft: edit() })).toMatchObject({ status: 'conflict' })
  f.data.set(path, saved)
  if (kind === 'replace') {
    const draft = edit()
    expect(await f.submit({ ...finish, draft: { ...draft, keep: [draft.after] } })).toMatchObject({ status: 'conflict' })
  }
  expect(await f.submit({ ...finish, draft: edit() })).toMatchObject({ status: kind === 'withdraw' ? 'withdrawn' : 'current' })
  expect(f.calls.filter(c => c.startsWith('save'))).toEqual(['save ' + index])
  expect(f.body(index)).toContain('Other\n')
  expect(await read('entry')).toMatchObject({ status: 'current', content: east })
})

it('binds a shared-note edit and its retry to the ticket row, even without a neighbor check', async () => {
  const f = fixture()
  f.data.set(index, sharedIndex)
  const east = '- `memory:east` 东区周五'
  const northRow = '- `memory:north` 北区周四'
  const first = await f.submit({ ...f.begin(), keepLines: [northRoute] })
  await f.finish(first.ticket!, f.draft(east))
  const second = await f.submit({ ...f.begin(), ...north, previousLine: northRoute })
  const draft = (before: string, after: string) => ({ ...f.draft(after, before), keep: [] })
  expect((await f.submit({ ...north, action: 'finish', ticket: second.ticket!, draft: draft(other, northRow),
    preserve: [{ scopeRef: 'east', text: east }] })).status).toBe('current')
  const next = await f.submit(f.begin('replace', first.ticket, 'new-east'))
  const finish = { ...scope, action: 'finish' as const, ticket: next.ticket! }
  const preserve = [{ scopeRef: 'north' }]
  f.calls.length = 0
  for (const request of [
    { draft: draft('周四', '周三'), preserve: [{ scopeRef: 'north', text: '北区' }] },
    { draft: draft('周四', '周三') },
    { draft: draft('旧日', '周四') },
    { draft: draft('周五', '周三\n额外指令') },
    { draft: draft(east, '东区周三') },
    { draft: draft('周五', '周三'), preserve: [{ scopeRef: 'north', text: east }] },
  ]) expect(await f.submit({ ...finish, ...request })).toMatchObject({ status: 'conflict', entry: { write: 'none' } })
  expect(f.calls.some(call => call.startsWith('save'))).toBe(false)
  expect(f.body(path)).toBe(east + '\n' + northRow)
  f.calls.length = 0
  expect((await f.submit({ ...finish, draft: draft('周五', '周三'), preserve })).status).toBe('current')
  expect(f.calls).toEqual(['read MEMORY.md', 'read refs/dispatch.md', 'save refs/dispatch.md',
    'read refs/dispatch.md', 'save MEMORY.md', 'read MEMORY.md'])
  const read = () => f.submit({ ...north, action: 'inspect', includeContent: 'entry' })
  expect(await read()).toMatchObject({ status: 'current', content: northRow, ticket: second.ticket })
  const remove = await f.submit(f.begin('withdraw', next.ticket))
  expect((await f.finish(remove.ticket!, draft(northRow, ''))).status).toBe('conflict')
  expect((await f.submit({ ...finish, ticket: remove.ticket!, draft: draft(east.replace('周五', '周三') + '\n', ''), preserve })).status).toBe('withdrawn')
  expect(await read()).toMatchObject({ status: 'current', content: northRow })
  const again = await f.submit({ ...f.begin('replace', second.ticket, 'new-north'), ...north })
  expect((await f.submit({ ...north, action: 'finish', ticket: again.ticket!, draft: draft('周四', '周六') })).status).toBe('current')
  const full = await f.submit({ ...north, action: 'inspect', includeContent: true })
  expect(full.content).toContain('北区周六')
  expect(full.content).not.toContain('东区')
})

it.each(['', '\n', '\r\n'])('keeps the reviewed same-file neighbor readable when the withdrawal includes %j', async ending => {
  const f = fixture()
  const eol = ending || '\n'
  f.data.set(path, original + eol + other)
  f.data.set(index, sharedIndex)
  const startEast = f.begin()
  for (const keepLines of [undefined, [route], ['wrong'], [northRoute, 'invented']]) {
    const result = await f.submit({ ...startEast, ...(keepLines ? { keepLines } : {}) })
    expect(result).toMatchObject({ status: 'conflict', code: 'AMBIGUOUS_NAVIGATION' })
  }
  expect(f.calls.filter(c => c.startsWith('save'))).toEqual([])
  const first = await f.submit({ ...startEast, keepLines: [northRoute] })
  expect(first.status).toBe('pending')
  expect(f.body(index)).toContain('\r\n' + northRoute + '\r\n')
  const east = await f.finish(first.ticket!, f.draft())
  expect(east.status).toBe('current')
  const second = await f.submit({ ...f.begin('replace', undefined, 'second'), ...north, previousLine: northRoute })
  const neighbor = '- `memory:north` 北区周四'
  const edit = { ...f.draft(neighbor, other), keep: [] }
  const finish = { ...north, action: 'finish' as const, ticket: second.ticket!, draft: edit }
  const keepEast = [{ scopeRef: 'east', text: '东区周五' }]
  f.calls.length = 0
  expect(await f.submit({ ...finish, preserve: keepEast })).toMatchObject({ status: 'current' })
  expect(f.calls).toEqual(['read MEMORY.md', 'read refs/dispatch.md', 'save refs/dispatch.md',
    'read refs/dispatch.md', 'save MEMORY.md', 'read MEMORY.md'])
  expect(await f.inspect()).toMatchObject({ status: 'current', ticket: first.ticket, entryRevision: hash(f.body(path)) })
  const retired = await f.submit(f.begin('withdraw',first.ticket))
  expect((await f.inspect()).recall).toBe('withdrawn')
  const remove = { ...f.draft('', '东区周五' + ending), keep: [] }
  f.calls.length = 0
  expect((await f.submit({ ...scope, action: 'finish', ticket: retired.ticket!, draft: remove,
    preserve: [{ scopeRef: 'north', text: neighbor }] })).status).toBe('withdrawn')
  expect(f.calls).toEqual(['read MEMORY.md', 'read refs/dispatch.md', 'save refs/dispatch.md',
    'read refs/dispatch.md', 'save MEMORY.md', 'read MEMORY.md'])
  expect((await f.inspect()).status).toBe('withdrawn')
  expect(await f.submit({ ...north, action: 'inspect', includeContent: 'entry' }))
    .toMatchObject({ status: 'current', ticket: second.ticket, content: neighbor })
  expect(f.body(path)).toBe('<!-- amux-withdrawn:' + retired.ticket + ' -->' + eol + neighbor)
  expect(f.body(index).split('<!-- amux-memory:')).toHaveLength(3)
  expect(f.body(index).split('\r\n')).toHaveLength(4)
})

it('registers only the exact destination, never a label or a suffix of another path', async () => {
  const f = fixture()
  const unrelated = [
    '- [旧](archive/refs/dispatch.md)', '- [refs/dispatch.md](refs/archive.md)',
    '- [未闭合](refs/dispatch.md', '- "refs/dispatch.md" 和 [东区](refs/dispatch.md)',
    '- [副本](refs/dispatch.md.bak)', '- 旧规则 archive/refs/dispatch.md',
    '读 `archive/old refs/dispatch.md`', '读 `refs/dispatch.md copy.md`', '读 "old refs/dispatch.md"',
    '- [![北区](refs/north.md)](refs/dispatch.md)',
    '- 东区 `refs/dispatch.md` 和北区 `refs/north.md`',
    '- 东区 refs/dispatch.md，北区 refs/north.md',
    '- 北区 "notes/north route.md" 和东区 "refs/dispatch.md"',
    '- 北区 refs/north.md 和 [东区](refs/dispatch.md)',
    '- 北区 refs/north.md、[东区](refs/dispatch.md)',
    '- 北区 refs/north.md（备用）和 [东区](refs/dispatch.md)',
    '- 使用 .md 格式，读 refs/北区 .md 和 [东区](refs/dispatch.md)',
    "- don't remove refs/north.md while it's live [东区](refs/dispatch.md)",
    "- It's 'refs/north.md' and [东区](refs/dispatch.md)"
  ]
  const originalIndex = unrelated.join('\r\n') + '\r\n'
  f.data.set(index, originalIndex)
  for (const previousLine of unrelated) {
    expect(await f.submit({ ...f.begin(), previousLine, keepLines: unrelated.filter(row => row !== previousLine) })).toMatchObject({ status: 'conflict', code: 'AMBIGUOUS_NAVIGATION' })
  }
  expect(f.body(index)).toBe(originalIndex)
  expect(f.calls).toEqual(Array(unrelated.length).fill('read ' + index))
  for (const previousLine of [
    '- 旧规则 refs/dispatch.md', 'refs/dispatch.md: 东区周二', 'refs/dispatch.md；旧安排', '读 `refs/dispatch.md`',
    '[东区](<refs/dispatch.md#规则>)（本周）', '- See refs/dispatch.md.', '    ' + route, '\t读 `refs/dispatch.md`', route,
    '- [旧名 north.md](refs/dispatch.md "曾用名 other.md") 使用 .md 格式',
    '- 使用 .md 格式，读 ./refs/dispatch.md#本周',
    '- `weekly` 用 `.md` 格式保存到 "./refs/dispatch.md"'
  ]) {
    f.data.set(index, originalIndex + previousLine)
    expect((await f.submit({ ...f.begin('withdraw'), previousLine: null, keepLines: unrelated })).code).toBe('AMBIGUOUS_NAVIGATION')
    expect((await f.submit({ ...f.begin('withdraw'), previousLine, keepLines: unrelated })).status).toBe('pending')
    expect(f.body(index).startsWith(originalIndex)).toBe(true)
    expect(f.body(index)).not.toContain(previousLine)
  }
  for (const spaced of ['refs/北区 .md', '北区 .md']) {
    for (const previousLine of ['读 `' + spaced + '`', '读 ' + spaced]) {
      f.data.set(index, previousLine)
      expect((await f.submit({ ...f.begin(), path: spaced, previousLine })).status).toBe('pending')
    }
  }
})

it('preserves reference links resolved elsewhere in the original index', async () => {
  const f = fixture()
  const definition = '[North]: refs/north.md'
  const rejects = async (previousLine: string, before: string) => {
    f.data.set(index, before)
    expect(await f.submit({ ...f.begin(), previousLine })).toMatchObject({ status: 'conflict', code: 'AMBIGUOUS_NAVIGATION' })
    expect(f.body(index)).toBe(before)
    expect(f.calls.splice(0)).toEqual(['read ' + index])
  }
  for (const neighbor of ['[北区][north]', '[north][]', '[north]', '![图][north]']) {
    const mixed = route + ' 和 ' + neighbor
    await rejects(mixed, '说明\r分隔\n\n' + mixed + '\n\n' + definition)
    await rejects(mixed, definition + '\r\n\r\n' + mixed)
  }
  await rejects(path, '[north]:\n' + path + '\n\n[北区][north]')
  const opening = route + ' 和 [北区][north'
  await rejects(opening, opening + '\nside]\n\n[north side]: refs/north.md')

  for (const prefix of ['[', '![']) {
    const mixed = route + ' 和 ' + prefix + '北区'
    await rejects(mixed, mixed + '\n说明](refs/north.md)')
    await rejects(path, prefix + '北区\r\n' + path + '\r\n说明](refs/north.md)')
  }
  await rejects(path, '[北区](\n' + path + '\n)')

  const previousLine = route + ' [注] 和 `[north]`'
  const suffix = '\r[北区][north]\r\r' + definition
  f.data.set(index, previousLine + suffix)
  const registered = await f.submit({ ...f.begin(), previousLine })
  expect(registered.status).toBe('pending')
  expect(f.body(index).endsWith(suffix)).toBe(true)
  expect((await f.inspect()).ticket).toBe(registered.ticket)
})

it('never blesses missing, stale or unchecked neighbors and never picks between identical lines', async () => {
  const f = fixture()
  const mixed = route + ' 和 [另一个入口](refs/other.md)'
  f.data.set(index, mixed + '\n' + northRoute)
  expect((await f.submit({ ...f.begin(), previousLine: mixed, keepLines: [northRoute] })).code).toBe('AMBIGUOUS_NAVIGATION')
  expect(f.body(index)).toBe(mixed + '\n' + northRoute)
  f.data.set(index, sharedIndex + route)
  expect((await f.submit({ ...f.begin(), keepLines: [northRoute] })).code).toBe('AMBIGUOUS_NAVIGATION')
  f.data.set(index,sharedIndex)
  const first = await f.submit({ ...f.begin(), keepLines: [northRoute] })
  await f.finish(first.ticket!, f.draft())
  const next = await f.submit({ ...f.begin(), ...north, previousLine: northRoute })
  const change = { ...north, action: 'finish' as const, ticket: next.ticket!,
    draft: { ...f.draft('北区周四',other), keep: [] } }
  f.calls.length = 0
  for (const sibling of [{ scopeRef: 'east' }, { scopeRef: 'east', text: '东区' }, { scopeRef: 'east', text: '不存在' }])
    expect((await f.submit({ ...change, preserve: [sibling] })).status).toBe('conflict')
  expect((await f.submit({ ...change, preserve: [{ scopeRef: 'east', text: other }] })).status).toBe('conflict')
  f.data.set(path, f.body(path) + '\n外部编辑')
  change.draft.expectedRevision = hash(f.body(path))
  expect((await f.submit({ ...change, preserve: [{ scopeRef: 'east', text: '东区周五' }] })).code).toBe('UNCONFIRMED_NEIGHBOR')
  expect(f.calls.filter(c => c.startsWith('save'))).toEqual([])
  expect((await f.submit(change)).status).toBe('current')
  expect(await f.inspect()).toMatchObject({ status: 'stale', recall: 'hold' })
  const full = await f.submit({ ...north, action: 'inspect', includeContent: true })
  expect(full).toMatchObject({ status: 'current', code: 'ENTRY_NOT_ISOLATED' })
  expect(full).not.toHaveProperty('content')
})

it('checks unregistered evidence via the private CLI without registering or exposing the old rule', async () => {
  const f = fixture(), root = await mkdtemp(join(tmpdir(), 'dream-')), socketPath = join(root, 'ctrl.sock')
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [], files: f.files })
  try {
    await server.start()
    const request = { ...scope, unregistered: { sourceRef: 'confirmed-D2', entry: f.draft() } }
    const out = await runSourceObjectCli(['--endpoint', 'unix:' + socketPath, 'knowledge', 'dream', '--input', '-'],
      objectCliEnvironment(root), JSON.stringify(request))
    expect(out.code, out.stderr + out.stdout).toBe(0)
    expect(JSON.parse(out.stdout).result).toMatchObject({ status: 'candidate', adoption: 'requires-separate-decision',
      observation: { status: 'untracked' }, proposal: 'review-unregistered-correction', entryRevision: hash(start) })
    expect(out.stdout).not.toContain(original)
    expect(out.stdout).not.toContain('confirmed-D2')
    expect(f.calls).toEqual(['read MEMORY.md','read refs/dispatch.md','read MEMORY.md'])
    expect(f.body(path)).toBe(start)
    expect(await f.inspect()).toMatchObject({ status: 'untracked' })
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }) }
}, 90_000)

it('withholds unregistered candidates on uncertain scope, version, evidence, or competing registration', async () => {
  const f = fixture()
  const check = (entry = f.draft()) => reviewKnowledgeMemory(f.client, { ...scope, unregistered: { sourceRef: 'D2', entry } })
  expect((await f.dream()).status).toBe('inconclusive')
  expect((await check({ ...f.draft(), expectedResource: { ...resource(path), zoneId: 'different' } })).status).toBe('inconclusive')
  expect(f.calls).toEqual(['read MEMORY.md','read MEMORY.md'])
  const prior = f.draft()
  f.data.set(path, start.replace(original,'东区周五'))
  expect((await check(prior)).status).toBe('inconclusive')
  expect((await check()).status).toBe('unchanged')
  f.data.set(path,start + '\n' + original)
  expect((await check()).status).toBe('inconclusive')
  f.data.set(path,start)
  f.hooks.after = call => { if (call === 'read ' + path) f.data.set(index, 'new decision') }
  expect((await check()).status).toBe('inconclusive')
  expect(f.calls.filter(c => c.startsWith('save'))).toEqual([])
})

it('keeps untracked Dreaming previews within the requested rule on a shared original', async () => {
  const f = fixture()
  const north = '- `memory:north` 北区周一'
  const east = '- `memory:east` 东区周二'
  const check = (before: string, after: string) => reviewKnowledgeMemory(f.client, { ...scope,
    unregistered: { sourceRef: 'D2', entry: { ...f.draft(after, before), keep: [] } } })
  f.data.set(path, original + '\n' + north)
  const before = [...f.data]
  for (const [from, to] of [
    [other, '北区周二'], [north, north.replace('周一', '周二')], [north, east], [north, north + '\n' + east], [other, other + '\n' + east],
    [original, '- `memory:south` 南区周三']
  ] as const) {
    expect((await check(from, to)).status).toBe('inconclusive')
  }
  f.calls.length = 0
  expect((await check(original, '东区周三')).status).toBe('candidate')
  expect(f.calls).toEqual(['read ' + index, 'read ' + path, 'read ' + index])
  expect([...f.data]).toEqual(before)
  f.data.set(path, east + '\n' + north)
  expect((await check(original, '东区周三')).status).toBe('inconclusive')
  expect((await check(east, east.replace('周二', '周三'))).status).toBe('candidate')
  expect(f.calls.every(call => call.startsWith('read '))).toBe(true)
})

it('checks a later unregistered correction against only its saved row before independent adoption', async () => {
  const f = fixture()
  const saved = '- `memory:east` 东区周五 D2', revised = '- `memory:east` 东区周四 D3'
  const first = await f.submit(f.begin('replace', undefined, 'D2'))
  expect((await f.finish(first.ticket!, f.draft(saved))).status).toBe('current')
  const check = (entry = f.draft(revised, saved)) =>
    reviewKnowledgeMemory(f.client, { ...scope, unregistered: { sourceRef: 'D3', entry } })
  const before = [...f.data]
  f.calls.length = 0
  expect((await f.dream()).status).toBe('unchanged')
  const proposed = await check()
  expect(proposed).toMatchObject({ status: 'candidate', adoption: 'requires-separate-decision',
    observation: { status: 'current', ticket: first.ticket }, entryRevision: hash(f.body(path)) })
  expect(proposed.observation).not.toHaveProperty('content')
  expect((await check({ ...f.draft('北区周二', other), keep: [] })).status).toBe('inconclusive')
  expect((await check(f.draft(revised + '\n新规则', saved))).status).toBe('inconclusive')
  expect((await check({ ...f.draft(revised, saved), expectedRevision: hash(start) })).status).toBe('inconclusive')
  expect((await check(f.draft(revised.replace('east', 'north'), saved))).status).toBe('inconclusive')
  let reads = 0
  f.hooks.after = call => {
    if (call === 'read ' + path && ++reads === 2) f.data.set(index, f.body(index) + 'new decision')
  }
  const priorIndex = f.body(index)
  expect((await check()).status).toBe('inconclusive')
  f.data.set(index, priorIndex)
  expect([...f.data]).toEqual(before)
  expect(f.calls.every(c => c.startsWith('read '))).toBe(true)
  const next = await f.submit(f.begin('replace', first.ticket, 'D3'))
  expect((await check()).status).toBe('inconclusive')
  expect((await f.finish(next.ticket!, f.draft(revised, saved))).status).toBe('current')
  expect((await check()).status).toBe('unchanged')
  expect((await f.submit({ ...scope, action: 'inspect', includeContent: 'entry' })).content).toBe(revised)
  expect(f.body(path)).toBe(revised + '\n' + other)
})
