import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import type { ContextMessagePart, ContextSignal, UserContextChannel } from '@agentmux/core'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { ContextMux } from '../src/context/amux/index.js'

const historySecond = 19_970 * 86_400
const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
const person = { assertCurrent: async () => {} }
const source = { adapterId: 'archive', accountId: 'local-user', channelId: 'one' }
const settings = { source, enabled: true, retention: 'full' as const }
const event = (id: string, at = 2500): ContextSignal => ({ id, at, senderId: 'author', kind: 'text', text: 'original ' + id })
const page = (cursor: string, events: ContextSignal[], more = false) => ({ events,cursor,more })
function fixture(capabilities: UserContextChannel['capabilities'] = ['account','history','range']) {
  const root = mkdtempSync(join(tmpdir(),'human-'))
  cleanup.push(() => rmSync(root,{ recursive: true, force: true }))
  const path = join(root,'context.sqlite')
  const authorize = vi.fn(async (): Promise<string> => { throw new Error('Unexpected Mote') })
  const collect = vi.fn<UserContextChannel['collect']>()
  const channel: UserContextChannel = {
    adapterId: source.adapterId, account: async () => source.accountId, collect, capabilities,
    openWindow: (_source,cursor,range) => range ? 'frozen' : cursor === null ? 'start' : 'reopen'
  }
  function open(native = false) {
    const owner = new ContextMux({ path, authorize, profile: vi.fn(), ...(!native ? { channels: [channel] } : {}) })
    cleanup.push(() => owner.close())
    return owner
  }
  return { root,path,authorize,collect,channel,open }
}

async function startCli(root: string, userContext: ContextMux) {
  const server = new AgentMuxControlServer({ socketPath: join(root,'c.sock'),coreClients: () => [],userContext })
  await server.start()
  cleanup.push(() => server.stop())
  const cli = async (name: string, input: unknown) => {
    const result = await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context',name,'--input','-'],
      objectCliEnvironment(root),JSON.stringify(input),30000)
    expect(result.code,result.stderr + result.stdout).toBe(0)
    expect(result.stdout).not.toMatch(/xoxp-first-test|private-cursor|test-user-secret/)
    return JSON.parse(result.stdout).result
  }
  return Object.assign(cli, { endpoint: { transport:'unix' as const, path:server.path } })
}

it('real compiled CLI reaches two identity catalogs and a private user archive with zero Homes, Agents, bot bindings or schedules', async () => {
  const f = fixture()
  writeFileSync(join(f.root,'slack-user-token'),'xoxp-first-test',{ mode: 0o600 })
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE',undefined)
  const content = 'private'.repeat(80)
  const requests: string[] = []
  vi.stubGlobal('fetch',vi.fn(async (url: string) => {
    const api = new URL(url)
    expect(api.origin).toBe('https://slack.com')
    if (api.pathname === '/api/auth.test') return Response.json({ ok:true, team_id:'T123',user_id:'U123' })
    if (api.pathname === '/api/users.conversations') return Response.json({ok:true,channels:[{id:'C123',name:'Project'}],response_metadata:{next_cursor:''}})
    expect(api.pathname).toBe('/api/conversations.history')
    expect(api.searchParams.get('channel')).toBe('C123')
    const cursor = api.searchParams.get('cursor') ?? ''
    requests.push(cursor)
    return Response.json({ ok:true,has_more:!cursor, messages:[{type:'message',user:'U234',
      ts:cursor ? `${historySecond}.100001` : `${historySecond}.200002`,text:cursor ? 'second' : content}],
      response_metadata: { next_cursor: cursor ? '' : 'private-cursor' } })
  }))
  const owner = f.open(true)
  const cli = await startCli(f.root,owner)
  const { connectors } = await cli('connectors',{})
  expect(connectors).toEqual(expect.arrayContaining([
    expect.objectContaining({ identity:'agent',adapterId:'slack',capabilities:expect.arrayContaining(['publish']) }),
    expect.objectContaining({ identity:'human',adapterId:'feishu',capabilities:expect.arrayContaining(['send']) }),
    { identity:'human',adapterId:'slack',capabilities:['account','discover','history','range','edits','automation'] }
  ]))
  expect(await cli('sources',{})).toEqual({ sources:[],next:null })
  const account = await cli('account',{adapterId:'slack'})
  expect(account.accountId).toBe('T123:U123')
  expect(await cli('discover',account)).toEqual({...account,conversations:[{channelId:'C123',name:'Project'}],next:null})
  const before = vi.mocked(fetch).mock.calls.length
  await expect(owner.call('context.discover',{...account,directQuery:'Alex'},person)).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  await expect(owner.call('context.discover',{...account,groupQuery:'Project'},person)).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  expect(fetch).toHaveBeenCalledTimes(before)
  const source = { ...account,channelId:'C123' }
  expect(await cli('source',{ source, enabled:true,retention:'full' })).toMatchObject({ source,enabled:true,savedSpan:null })
  const range = { from:historySecond * 1000,to:historySecond * 1000 + 1_000 }
  const pending = await cli('collect',{source,range})
  expect(pending).toMatchObject({range,more:true,issue:null,coverage:'partial',page:{received:1,written:1}})
  expect(pending.savedSpan).toEqual({ earliestAt:range.from+200,latestAt:range.from+200 })
  expect(typeof pending.revision).toBe('string')
  expect(await cli('collect',{source,expectedRevision:pending.revision}))
    .toMatchObject({range,more:false,issue:null,coverage:'unknown',page:{received:1,written:1}})
  const history = await cli('history',{source,range,limit:1})
  expect(history.events[0]).toMatchObject({ text:content.slice(0,240),truncated:true })
  const sequence = history.next
  expect(await cli('item',{source,sequence})).toMatchObject({source,sequence,event:{text:content}})
  const second = (await cli('history',{source,after:sequence})).events[0]
  expect(second.text).toBe('second')
  const preview = await cli('sources',{source,previews:true})
  expect(preview.sources[0].latest).toEqual(second)
  expect(preview.sources[0].savedSpan).toEqual({ earliestAt:range.from+100,latestAt:range.from+200 })
  const recent = await cli('history',{source,recent:true,limit:1})
  expect(recent).toEqual({source,events:[second],next:second.sequence})
  expect(await cli('history',{source,recent:true,after:recent.next})).toEqual({source,events:history.events,next:null})
  const sent = {source,recent:true,bodies:true,order:'sent',limit:1}
  const newest = await cli('history',sent)
  expect(newest).toMatchObject({events:[{text:content,at:range.from+200,sequence}],next:sequence})
  expect((await cli('sources',{source,previews:true,order:'sent'})).sources[0].latest).toEqual(history.events[0])
  expect(await cli('history',{...sent,after:newest.next,beforeAt:newest.events[0].at}))
    .toMatchObject({events:[{text:'second',sequence:second.sequence}],next:null})
  expect(requests).toEqual(['','private-cursor'])
  expect(await cli('source',{source,enabled:true,retention:'full',continuous:true})).toMatchObject({continuous:true})
  expect((await cli('source',{source,enabled:true,retention:'full',continuous:false})).continuous).toBeFalsy()
  expect(f.authorize).not.toHaveBeenCalled()
  const db = new DatabaseSync(f.path,{readOnly:true})
  try { expect(db.prepare('SELECT count(*) AS n FROM subscriptions').get()?.n).toBe(0) } finally { db.close() }
},90000)

it('restores reply context on a full backfill through the CLI without moving regular collection', async () => {
  const f = fixture()
  writeFileSync(join(f.root, 'feishu-user-token'), 'test-user-secret', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  const source = { adapterId: 'feishu', accountId: 'ou_person', channelId: 'oc_room' }
  const at = Date.now() - 4 * 86_400_000
  const windows: URLSearchParams[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const api = new URL(url)
    const ok = (data: unknown) => Response.json({ code: 0, data })
    if (api.pathname.endsWith('/user_info')) return ok({ open_id: source.accountId })
    expect(api.pathname).toBe('/open-apis/im/v1/messages')
    windows.push(api.searchParams)
    const row = { message_id: 'om_reply', chat_id: source.channelId, create_time: String(at),
      sender: { id: 'ou_author' }, parent_id: 'om_parent', root_id: 'om_root',
      msg_type: 'text', body: { content: JSON.stringify({ text: 'restored' }) } }
    return ok({ items: windows.length <= 2 ? [row] : [], has_more: false })
  }))
  const cli = await startCli(f.root, f.open(true))
  const savedSpan = { earliestAt: at, latestAt: at }
  await cli('source', { source, enabled: true, retention: 'metadata' })
  expect(await cli('collect', { source })).toMatchObject({ savedSpan, issue: null })
  const metadata = (await cli('history', { source })).events[0]
  expect(metadata).toMatchObject({ retained: 'metadata', text: '' })
  expect(metadata).not.toHaveProperty('parentId')
  expect(metadata).not.toHaveProperty('threadId')
  const full = await cli('source', { source, enabled: true, retention: 'full' })
  expect(full.savedSpan).toEqual(savedSpan)
  expect((await cli('history', { source })).events).toEqual([metadata])
  const range = { from: at, to: at + 1 }
  expect(await cli('collect', { source, range, expectedRevision: full.revision }))
    .toMatchObject({ range, savedSpan, issue: null, page: { received: 1, written: 1 } })
  const restored = (await cli('history', { source, recent: true })).events
  expect(restored).toHaveLength(1)
  expect(restored[0]).toMatchObject({ id: 'om_reply', text: 'restored', parentId: 'om_parent', threadId: 'om_root' })
  expect(await cli('collect', { source })).toMatchObject({ savedSpan, range: null, issue: null })
  expect(windows).toHaveLength(3)
  const end = Number(windows[0]!.get('end_time'))
  expect(windows.map(q=>q.get('start_time'))).toEqual([end - 7 * 86_400, Math.floor(at / 1000), end - 1].map(String))
  expect(f.authorize).not.toHaveBeenCalled()
}, 60000)

it('checks the exact last observed policy from the compiled CLI and never creates a missing source on conflict', async () => {
  const f = fixture(), owner = f.open()
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'source.sock'), userContext: owner })
  await server.start()
  cleanup.push(() => server.stop())
  const update = { source, enabled: false, retention: 'metadata', expectedPolicy: { enabled: true, retention: 'full' } }
  const run = () => runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'context', 'source', '--input', '-'],
    objectCliEnvironment(f.root), JSON.stringify(update), 30000)
  const missing = await run()
  expect(missing.code).not.toBe(0)
  expect(missing.stderr + missing.stdout).toContain('Refresh personal sources')
  expect(await owner.call('context.sources', {}, person)).toEqual({ sources: [], next: null })
  await owner.call('context.source', settings, person)
  const changed = await run()
  expect(changed.code, changed.stderr + changed.stdout).toBe(0)
  expect(JSON.parse(changed.stdout).result).toMatchObject({ source, enabled: false, retention: 'metadata' })
  expect((await owner.call('context.sources', {}, person)).sources).toMatchObject([{ enabled: false, retention: 'metadata' }])
}, 70000)

it.each([{ enabled: false, retention: 'full' }, { enabled: true, retention: 'metadata' }] as const)(
  'does not cancel a pending backfill or overwrite a concurrent policy change to %o', async changed => {
    const f = fixture(), owner = f.open(), range = { from: 1000, to: 3000 }
    await owner.call('context.source', settings, person)
    f.collect.mockResolvedValueOnce(page('next', [event('saved')], true))
    await owner.call('context.collect', { source, range }, person)
    const current = await owner.call('context.source', { source, ...changed }, person)
    expect(current).toMatchObject({ ...changed, range, coverage: 'partial' })
    const cancel = { ...settings, cancelRange: range, expectedPolicy: { enabled: true, retention: 'full' as const } }
    const observer = new DatabaseSync(f.path, { readOnly: true })
    try {
      const before = observer.prepare('PRAGMA data_version').get()
      await expect(owner.call('context.source', cancel, person)).rejects.toThrow('Refresh personal sources')
      expect(observer.prepare('PRAGMA data_version').get()).toEqual(before)
    } finally { observer.close() }
    expect((await owner.call('context.sources', {}, person)).sources).toEqual([current])
    expect(await owner.call('context.source', { ...cancel, ...changed, expectedPolicy: changed }, person))
      .toMatchObject({ ...changed, range: null, more: false, coverage: 'unknown' })
    expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ id: 'saved' }])
  })

it('pins a page to the observed policy before freezing a window or reading the channel', async () => {
  const f = fixture(), owner = f.open()
  const stale = await owner.call('context.source', { ...settings, retention: 'metadata' }, person)
  const current = await owner.call('context.source', settings, person)
  const range = { from: 1000, to: 3000 }
  for (const options of [{}, { range }]) {
    await expect(owner.call('context.collect', { source, expectedRevision: stale.revision, ...options }, person))
      .rejects.toThrow('Refresh personal sources')
  }
  expect(f.collect).not.toHaveBeenCalled()
  expect((await owner.call('context.sources', {}, person)).sources).toEqual([current])
  expect((await owner.call('context.history', { source }, person)).events).toEqual([])
  f.collect.mockResolvedValueOnce(page('next', [event('saved')]))
  const refreshed = await f.open().call('context.collect', { source, expectedRevision: current.revision }, person)
  expect(refreshed.revision).not.toBe(current.revision)
  expect(f.collect.mock.calls[0]?.[1]).toBe('start')
  await owner.call('context.source', { ...settings, enabled: false }, person)
  await expect(owner.call('context.collect', { source, expectedRevision: refreshed.revision }, person))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.collect).toHaveBeenCalledOnce()
})

it('never substitutes a replay for a live page or cancels a replacement replay with identical dates', async () => {
  const f = fixture(), owner = f.open(), range = { from: 1000, to: 3000 }
  const live = await owner.call('context.source', settings, person)
  f.collect.mockResolvedValueOnce(page('pending', [event('saved')], true))
    .mockResolvedValueOnce(page('pending', [], true)).mockResolvedValueOnce(page('complete', []))
  const first = await owner.call('context.collect', { source, range }, person)
  const collect = (expectedRevision: string) => owner.call('context.collect', { source, expectedRevision }, person)
  const cancel = { ...settings, cancelRange: range, expectedRevision: first.revision }
  await expect(collect(live.revision)).rejects.toThrow('Refresh personal sources')
  await owner.call('context.source', cancel, person)
  const { page: empty, ...second } = await owner.call('context.collect', { source, range }, person)
  expect(empty).toEqual({received:0,written:0})
  await expect(owner.call('context.source', cancel, person)).rejects.toThrow('Refresh personal sources')
  expect((await owner.call('context.sources', {}, person)).sources).toEqual([second])
  expect(await collect(second.revision)).toMatchObject({ range, coverage: 'unknown' })
  await expect(collect(second.revision)).rejects.toThrow('Refresh personal sources')
  expect(f.collect.mock.calls.map(call => call[1])).toEqual(['frozen', 'frozen', 'pending'])
  expect((await owner.call('context.history', { source }, person)).events).toMatchObject([{ id: 'saved' }])
})

it('checks the observed page before sharing a read and again before starting a queued backfill', async () => {
  const f = fixture(), owner = f.open(), range = { from: 1000, to: 3000 }
  const live = await owner.call('context.source', settings, person)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  f.collect.mockImplementationOnce(async () => {
    started.resolve()
    await finish.promise
    return page('done', [event('saved')])
  })
  const active = owner.call('context.collect', { source, range }, person)
  await started.promise
  const frozen = (await owner.call('context.sources', {}, person)).sources[0]!
  const stale = expect(owner.call('context.collect', { source, expectedRevision: live.revision }, person))
    .rejects.toThrow('Refresh personal sources')
  const joined = owner.call('context.collect', { source, expectedRevision: frozen.revision }, person)
  const queued = expect(owner.call('context.collect', { source, range, expectedRevision: frozen.revision }, person))
    .rejects.toThrow('Refresh personal sources')
  finish.resolve()
  await Promise.all([stale, queued])
  const {page: counts, ...status} = await active
  expect(counts).toEqual({received:1,written:1})
  expect(await joined).toEqual(status)
  expect(f.collect).toHaveBeenCalledOnce()
})

it.each(['metadata', 'full'] as const)('reports committed %s versions, old pages and empty checks without counting history', async retention => {
  const f = fixture(), owner = f.open()
  await owner.call('context.source', { ...settings, retention }, person)
  const original = event('message')
  const edit = { ...original, updatedAt: 2700, edited:true as const, text:'Edited' }
  const removed = { ...original, deleted:true as const, text:'' }
  const collect = () => owner.call('context.collect', { source }, person)
  f.collect.mockResolvedValueOnce(page('empty', [], true))
    .mockResolvedValueOnce(page('first', [original,original]))
    .mockResolvedValueOnce(page('second', [edit,original,edit]))
    .mockResolvedValueOnce(page('third', [original,edit]))
    .mockResolvedValueOnce(page('fourth', [removed,original,removed]))
    .mockRejectedValueOnce(new Error('temporary'))
  const all = vi.spyOn(StatementSync.prototype,'all')
  const prepare = vi.spyOn(DatabaseSync.prototype,'prepare')
  try {
    expect(await collect()).toMatchObject({ more:true, page:{ received:0, written:0 } })
    expect((await collect()).page).toEqual({received:2,written:1})
    expect((await collect()).page).toEqual({received:3,written:1})
    expect((await collect()).page).toEqual({received:2,written:0})
    const last = await collect()
    expect(last.page).toEqual({received:3,written:1})
    expect(last.collectedAt).toEqual(expect.any(Number))
    const failed = await collect()
    expect(failed).toMatchObject({collectedAt:last.collectedAt,issue:expect.any(String)})
    expect(failed).not.toHaveProperty('page')
    // Up to two optional reply-index probes per nonempty page. No message rows.
    expect(all.mock.calls.length).toBeLessThanOrEqual(4 * 2)
    for (const statement of all.mock.contexts)
      expect(statement).toHaveProperty('sourceSQL', expect.stringMatching(/^PRAGMA index_list\((?:personal_)?signals\)$/))
    expect(prepare.mock.calls.map(([sql])=>sql).join(' ')).not.toMatch(/count\s*\(/i)
  } finally { all.mockRestore(); prepare.mockRestore() }
  const history = await owner.call('context.history', { source }, person)
  expect(history.events).toMatchObject([{id:'message',deleted:true,text:''}])
})

it('returns the source snapshot that committed the counts even when a second page commits during confirmation', async () => {
  const f = fixture(), owner = f.open()
  await owner.call('context.source', settings, person)
  f.collect.mockResolvedValueOnce(page('one', [event('saved')], true)).mockResolvedValueOnce(page('two', []))
  const finalCheck = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const first = owner.call('context.collect', { source }, { assertCurrent: async () => {
    const { sources } = await owner.call('context.sources', { source }, person)
    if (sources[0]?.more) {
      finalCheck.resolve()
      await resume.promise
    }
  } })
  await finalCheck.promise
  const second = await owner.call('context.collect', {source}, person)
  resume.resolve()
  const prior = await first
  expect(prior).toMatchObject({more:true,page:{received:1,written:1}})
  expect(second).toMatchObject({more:false,page:{received:0,written:0}})
  expect(prior.revision).not.toBe(second.revision)
})

it('retains a frozen first page when interrupted before channel I/O, including across reopen', async () => {
  const f = fixture(), range = { from: 1000, to: 3000 }
  let owner = f.open()
  await owner.call('context.source', settings, person)
  f.collect.mockImplementationOnce(async (_source, _cursor, check) => {
    await check()
    throw new Error('Unexpected channel read')
  })
  const interrupted = { assertCurrent: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Interrupted')) }
  await expect(owner.call('context.collect', { source, range }, interrupted)).rejects.toThrow('Interrupted')
  cleanup.pop()!()
  owner = f.open()
  expect((await owner.call('context.sources', {}, person)).sources)
    .toMatchObject([{ range, coverage: 'partial', issue: null, more: false }])
  expect(await owner.call('context.source', { ...settings, cancelRange: range, enabled: false, retention: 'metadata' }, person))
    .toMatchObject({ enabled: false, retention: 'metadata', range: null, coverage: 'unknown' })
})

it('distinguishes a failed live page from a previously finished backfill in the original database', async () => {
  const f = fixture(), range = { from: 1000, to: 3000 }
  let owner = f.open()
  await owner.call('context.source', settings, person)
  f.collect.mockResolvedValueOnce(page('tail', []))
    .mockResolvedValueOnce(page('done', [event('old')]))
    .mockRejectedValueOnce(new Error('Live page failed'))
    .mockResolvedValueOnce(page('next', [event('new', 5000)]))
  await owner.call('context.collect', { source }, person)
  expect(await owner.call('context.collect', { source, range }, person)).toMatchObject({ range, coverage: 'unknown' })
  const failed = await owner.call('context.collect', { source }, person)
  expect(failed).toMatchObject({ range: null, coverage: 'partial', issue: expect.stringContaining('retry') })
  cleanup.pop()!()
  owner = f.open()
  expect((await owner.call('context.sources', {}, person)).sources).toEqual([failed])
  expect(await owner.call('context.collect', { source }, person)).toMatchObject({ range: null, issue: null })
  expect(f.collect.mock.calls.map(call => call[1])).toEqual(['start', 'frozen', 'tail', 'tail'])
  expect((await owner.call('context.history', { source }, person)).events.map(item => item.id)).toEqual(['old', 'new'])
})

it('keeps a separate live cursor, retries a frozen failed page across reopen and never infers full coverage', async () => {
  const f = fixture(), range = {from:1000,to:3000}
  let owner = f.open()
  await owner.call('context.source',settings,person)
  f.collect.mockResolvedValueOnce(page('tail',[event('now',5000)]))
    .mockResolvedValueOnce(page('next',[event('then')],true))
    .mockRejectedValueOnce(new Error('credential should not leak'))
    .mockResolvedValueOnce(page('finished',[event('then'),event('late',1400)]))
    .mockResolvedValueOnce(page('live',[event('latest',9000)]))
  await owner.call('context.collect',{source},person)
  await owner.call('context.collect',{source,range},person)
  const failed = await owner.call('context.collect',{source},person)
  expect(failed).toMatchObject({ range, coverage:'partial',more:true,issue:expect.stringContaining('retry') })
  expect(failed.issue).not.toContain('should not leak')
  cleanup.pop()!()
  owner = f.open()
  await expect(owner.call('context.collect',{source,range:{from:2000,to:5000}},person)).rejects.toThrow()
  expect(await owner.call('context.collect',{source,restartWindow:true},person)).toMatchObject({more:false,range,issue:null})
  expect(await owner.call('context.collect',{source},person)).toMatchObject({range:null,coverage:'unknown'})
  expect(f.collect.mock.calls.map(call=>call[1])).toEqual(['start','frozen','next','reopen','tail'])
  expect((await owner.call('context.history',{source,range},person)).events.map(e=>e.id)).toEqual(['then','late'])
  expect((await owner.call('context.history',{source},person)).events).toHaveLength(4)
})

it('cancels stale collection authority, keeps prior records and strips payloads before committing metadata', async () => {
  const f = fixture(), owner = f.open()
  const other = { ...source,channelId:'other' }
  const agent = { ...person,agent:{hostId:'local',agentSessionId:'main'} }
  await expect(owner.call('context.source',settings,agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(owner.call('context.collect',{source},person)).rejects.toThrow()
  await owner.call('context.source',settings,person)
  await owner.call('context.source',{ ...settings,source:other },person)
  f.collect.mockResolvedValueOnce(page('1',[event('before')]))
    .mockImplementationOnce(async () => {
      await owner.call('context.source',{ ...settings,enabled:false },person)
      await owner.call('context.source',settings,person)
      return page('2',[event('discard')])
    })
    .mockResolvedValueOnce(page('3',[{...event('minimal'),mentions:['hidden'],resources:['secret']}]))
  await owner.call('context.collect',{source},person)
  await expect(owner.call('context.collect',{source},person)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await owner.call('context.source',{ ...settings,retention:'metadata' },person)
  await owner.call('context.collect',{source},person)
  await owner.call('context.source',{ ...settings,enabled:false },person)
  await expect(owner.call('context.collect',{source},person)).rejects.toThrow()
  await expect(owner.call('context.history',{source},agent)).rejects.toThrow()
  const { events } = await owner.call('context.history',{source},person)
  expect(events).toHaveLength(2)
  expect(events[0]!.text).toBe('original before')
  expect(events[1]).toMatchObject({id:'minimal',retained:'metadata',text:''})
  expect(events[1]).not.toHaveProperty('mentions')
  expect(events[1]).not.toHaveProperty('resources')
  await expect(owner.call('context.item',{source:other,sequence:events[0]!.sequence},person)).rejects.toThrow()
  expect(f.collect).toHaveBeenCalledTimes(3)
})

it('paginates an exact personal source without scanning unrelated channels or writing on a read', async () => {
  const f = fixture(), owner = f.open()
  await owner.call('context.source',settings,person)
  f.collect.mockResolvedValueOnce(page('1',[event('first'),event('second')]))
  await owner.call('context.collect',{source},person)
  const db = new DatabaseSync(f.path)
  try {
    const unrelated = JSON.stringify({ ...source,channelId:'unused' })
    db.prepare('INSERT INTO channels(source) VALUES (?)').run(unrelated)
    db.prepare(`INSERT INTO signals(source,native,data) SELECT ?,value,? FROM json_each(?)`)
      .run(unrelated,JSON.stringify(event('other')),JSON.stringify(Array.from({length:3000},(_,i)=>i)))
    for (let n=0;n<53;n++) await owner.call('context.source',{...settings,source:{...source,channelId:'extra-'+n}},person)
    const saved = db.prepare('PRAGMA data_version').get()
    const listing = await owner.call('context.sources',{},person)
    expect(listing.sources).toHaveLength(50)
    const rest = await owner.call('context.sources',{after:listing.next!},person)
    expect(rest.sources).toHaveLength(4)
    expect(rest.next).toBeNull()
    const trace = vi.spyOn(DatabaseSync.prototype,'prepare')
    const first = await owner.call('context.history',{source,limit:1},person)
    const statements = trace.mock.calls.map(([sql]) => sql)
    trace.mockRestore()
    const query = statements.find(sql => sql.includes('FROM personal_signals) WHERE'))
    expect(query).toBeTruthy()
    const plan = db.prepare('EXPLAIN QUERY PLAN '+query).all(JSON.stringify(source),0,2)
    expect(plan.some(r => String(r.detail).includes('SEARCH signals USING INDEX by_channel'))).toBe(true)
    expect(plan.some(r => String(r.detail).includes('SEARCH personal_signals USING INDEX by_personal'))).toBe(true)
    expect(first.events.map(e=>e.id)).toEqual(['first'])
    expect((await owner.call('context.history',{source,after:first.next!},person)).events.map(e=>e.id)).toEqual(['second'])
    expect(db.prepare('PRAGMA data_version').get()).toEqual(saved)
  } finally { db.close() }
})

it('offers only enabled discovery methods and enforces the same set on calls', async () => {
  const f = fixture()
  const searchGroups = vi.fn(async () => ({ conversations: [], next: null }))
  const channel: UserContextChannel = {
    adapterId: 'test', capabilities: ['account', 'history', 'discover', 'search-direct'],
    account: async () => 'one', collect: f.collect, searchGroups
  }
  const owner = new ContextMux({ path: f.path, authorize: f.authorize, profile: vi.fn(), channels: [channel] })
  cleanup.push(() => owner.close())
  const { connectors } = await owner.call('context.connectors', {}, person)
  expect(connectors.find(c => c.adapterId === 'test')?.capabilities).toEqual(['account', 'history'])
  for (const query of [{}, { directQuery: 'name' }, { groupQuery: 'team' }]) {
    await expect(owner.call('context.discover', { adapterId: 'test', accountId: 'one', ...query }, person))
      .rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  }
  expect(searchGroups).not.toHaveBeenCalled()
})

it('keeps Slack self display local to each original team and never infers it for an unknown adapter', async () => {
  const f = fixture()
  writeFileSync(join(f.root, 'slack-user-token'), 'xoxp-first-test', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE', undefined)
  let team = ''
  const transport = vi.fn(async (url: string) => {
    const api = new URL(url)
    if (api.pathname === '/api/auth.test') return Response.json({ ok:true, team_id:team, user_id:'U123' })
    expect(api.pathname).toBe('/api/conversations.history')
    return Response.json({ ok:true, has_more:false, messages:[{type:'message',user:'U123',
      ts:`${historySecond}.100000`,text:'same'}], response_metadata:{next_cursor:''} })
  })
  vi.stubGlobal('fetch', transport)
  const owner = f.open(true)
  const unknown = { adapterId:'unavailable', accountId:'T1:U123', channelId:'C1' }
  const offline = await owner.call('context.source',{...settings,source:unknown,enabled:false},person)
  expect(offline).not.toHaveProperty('selfSenderId')
  const range = { from:historySecond * 1000, to:historySecond * 1000 + 1000 }
  const sources = ['T1','T2'].map(id=>({adapterId:'slack',accountId:id+':U123',channelId:'C1'}))
  for (const saved of sources) {
    team = saved.accountId.split(':')[0]!
    await owner.call('context.source',{...settings,source:saved},person)
    expect(await owner.call('context.collect',{source:saved,range},person)).toMatchObject({selfSenderId:'U123',issue:null})
    const page = await owner.call('context.sources',{source:saved,previews:true},person)
    expect(page.sources).toMatchObject([{source:saved,selfSenderId:'U123',latest:{senderId:'U123'}}])
  }
  const query = await owner.call('context.query',{sources},person)
  expect(query.items.map(row=>row.ref.source)).toEqual(sources)
  expect(query.sources.every(saved=>!('selfSenderId' in saved))).toBe(true)
  expect(transport).toHaveBeenCalledTimes(4)
  expect(f.authorize).not.toHaveBeenCalled()
})

it('follows one CLI private search hit through collection and scoped reading, keeping OpenAPI independent', async () => {
  const f = fixture()
  const id = 'ou_person'
  const profile = { brand:'feishu',profile:'work',appId:'cli_demo',identity:'user',identitySource:'flag',
    available:true,onBehalfOf:{openId:id} }
  const account = { adapterId:'feishu-cli',accountId:'feishu:work:cli_demo:ou_person' }
  const at = historySecond * 1000
  const range = { from:at, to:at + 1000 }
  const item = { chat_id:'oc_private',message_id:'om_copy',thread_id:'omt_design',create_time:String(at),sender:{id},
    msg_type:'text',body:{content:JSON.stringify({text:'Shared original'})} }
  const reply = { ...item, message_id:'om_replied', parent_id:item.message_id,
    body:{content:JSON.stringify({text:'Imported reply'})} }
  writeFileSync(join(f.root,'config.json'),'fixture')
  writeFileSync(join(f.root,'lark-cli'),`#!${process.execPath}
const [command,method,path] = process.argv.slice(2)
if (command==='profile') console.log('[{"name":"work","appId":"cli_demo","brand":"feishu"}]')
else if (command==='whoami') console.log('${JSON.stringify(profile)}')
else if (command==='im' && method==='+chat-search') {
  const args = process.argv.slice(2)
  if (args[args.indexOf('--query')+1] !== 'sheji' || args.includes('--page-all')) process.exit(1)
  console.log(JSON.stringify({ok:true, identity:'user', data:{chats:[{chat_id:'oc_design',name:'设计'}],has_more:false}}))
} else if (command==='contact' && method==='+search-user') {
  const args = process.argv.slice(2)
  if (!args.includes('--has-chatted') || args[args.indexOf('--query')+1] !== 'Chen') process.exit(1)
  console.log(JSON.stringify({ok:true, identity:'user', data:{users:[
    {open_id:'ou_chen',localized_name:'陈',has_chatted:true,p2p_chat_id:'oc_private',email:'hidden'},
    {has_chatted:true,p2p_chat_id:'',open_id:'ou_wrong'}
  ],has_more:true}}))
} else if (command==='api' && method==='GET') {
  let topic = false
  if (path.endsWith('/messages')) {
    const input = JSON.parse(require('node:fs').readFileSync(0,'utf8'))
    topic = input.container_id_type === 'thread' && input.container_id === 'omt_design'
    if (!topic && (input.container_id_type !== 'chat' || input.container_id !== 'oc_private')) process.exit(1)
  }
  const data = path.endsWith('/user_info') ? {open_id:'ou_person'} :
    path.endsWith('/chats') ? {items:[{chat_id:'oc_team',name:'Team'}],has_more:false} :
    {items:[topic ? ${JSON.stringify(reply)} : ${JSON.stringify(item)}],has_more:false}
  console.log(JSON.stringify({ok:true,identity:'user',data}))
} else process.exit(1)
`,{mode:0o700})
  vi.stubEnv('HOME',f.root)
  vi.stubEnv('PATH',f.root)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR',f.root)
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE',undefined)
  writeFileSync(join(f.root,'feishu-user-token'),'test-user-secret',{mode:0o600})
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const fetch = vi.fn(async (url: string | URL, _options?: RequestInit) => {
    const { pathname } = new URL(url)
    if (pathname === '/static-resource/v1/example')
      return new Response(Buffer.from(image,'base64'), { headers:{'content-type':'image/png'} })
    const data = pathname.endsWith('/user_info') ? {open_id:id}
      : pathname.endsWith('/chats/oc_private') ? {avatar:'https://s1-imfile.feishucdn.com/static-resource/v1/example'}
      : pathname.endsWith('/users/batch') ? {items:[{open_id:id,name:'API author'}]}
      : pathname.endsWith('/reactions/batch_query') ? {success_msg_reaction_details:[{
        message_id:item.message_id,has_more:false,message_reaction_items:[
          {emoji_type:'Fire',reaction_id:'reaction',operator:{operator_id:id,operator_type:'user'}}
        ]
      }]}
      : {items:[item],has_more:false}
    return Response.json({code:0,data})
  })
  vi.stubGlobal('fetch',fetch)
  const owner = f.open(true)
  const cli = await startCli(f.root,owner)
  const catalog = (await cli('connectors',{})).connectors
  expect(catalog).toContainEqual({identity:'human',adapterId:account.adapterId,
    capabilities:['account','discover','search-groups','search-direct','history','topic-history','range','edits','deletions','automation']})
  expect(await cli('accounts',{adapterId:account.adapterId})).toMatchObject({accountIds:[account.accountId]})
  expect(await cli('account',account)).toEqual(account)
  expect(await cli('discover',account)).toMatchObject({conversations:[{channelId:'oc_team',name:'Team'}]})
  const agent = { ...person, agent:{hostId:'local',agentSessionId:'main'} }
  await expect(owner.call('context.discover',{...account,groupQuery:'sheji'},agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  const directSearch = { ...account, directQuery: 'Chen' }
  await expect(owner.call('context.discover',directSearch,agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  const hit = await cli('discover',directSearch)
  expect(hit).toEqual({
    ...account, conversations:[{channelId:'oc_private',name:'陈'}],next:null,refine:true,partial:true
  })
  expect(await cli('discover',{...account,groupQuery:'sheji'})).toEqual({
    ...account, conversations:[{channelId:'oc_design',name:'设计'}],next:null
  })
  const source = { ...account,channelId:hit.conversations[0].channelId }
  const direct = { adapterId:'feishu',accountId:id,channelId:source.channelId }
  const policy = {source,enabled:true,retention:'full' as const}
  const acceptCapabilities = ['scheduled-history']
  const supported = (await cli('connectors', { acceptCapabilities })).connectors
  expect(supported).toContainEqual({ identity: 'human', adapterId: source.adapterId,
    capabilities: expect.arrayContaining(['history', 'automation', 'scheduled-history']) })
  await expect(owner.call('context.source',{...policy,continuous:true},agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect(await cli('sources',{})).toEqual({sources:[],next:null})
  const originalPolicy = await cli('source',{...policy,createOnly:true,displayName:hit.conversations[0].name})
  expect(originalPolicy.backgroundSource).toEqual(direct)
  expect(originalPolicy.selfSenderId).toBe(id)
  expect(await cli('source',{...policy,createOnly:true,continuous:true})).toEqual({ ...originalPolicy, existing:true })
  const described = await cli('sources', { source, includeCapabilities: true, acceptCapabilities })
  expect(described.sources[0].capabilities).toContain('scheduled-history')
  const optedIn = await cli('source',{...policy,continuous:true,expectedRevision:originalPolicy.revision})
  expect(optedIn).toMatchObject({source,continuous:true,displayName:'陈',retention:'full'})
  const paused = await owner.call('context.source',{...policy,continuous:false,expectedRevision:optedIn.revision},person)
  expect(paused.continuous).toBeFalsy()
  expect(await cli('collect',{source,range})).toMatchObject({source,selfSenderId:id,issue:null,more:false,page:{received:1,written:1}})
  expect(fetch).not.toHaveBeenCalled()
  expect(f.authorize).not.toHaveBeenCalled()
  await owner.call('context.source',{...policy,source:direct,displayName:'OpenAPI copy'},person)
  expect((await owner.call('context.collect',{source:direct,range},person)).page).toEqual({received:1,written:1})
  const rich = { recent: true, bodies: true, rich: true } as const
  const withReactions = { ...rich, rich:'structured', reactions:true, order:'sent' } as const
  await vi.waitFor(async () => {
    const page = await owner.call('context.history', { ...withReactions, source:direct }, person)
    expect(page.people).toMatchObject([{ senderId:id, name:'API author' }])
    expect(page.reactions).toMatchObject([{messageId:item.message_id,reactions:[{key:'Fire',count:1,self:true}]}])
  })
  expect((await owner.call('context.history', { ...withReactions, source }, person)).reactions).toBeUndefined()
  // Profile, conversation avatar and manual reaction reads authenticate independently.
  const requests = fetch.mock.calls.map(([url]) => new URL(url))
  expect(requests.slice(0,2).map(url => url.pathname)).toEqual(['/open-apis/authen/v1/user_info','/open-apis/im/v1/messages'])
  expect(requests.slice(2).map(url => url.pathname).sort()).toEqual([
    '/open-apis/authen/v1/user_info','/open-apis/authen/v1/user_info','/open-apis/authen/v1/user_info',
    '/open-apis/contact/v3/users/batch','/open-apis/im/v1/chats/oc_private',
    '/open-apis/im/v1/messages/reactions/batch_query','/static-resource/v1/example'
  ])
  const batch = requests.findIndex(url => url.pathname.endsWith('/reactions/batch_query'))
  expect(requests[batch]?.search).toBe('?user_id_type=open_id')
  const options = fetch.mock.calls[batch]![1]
  expect(options).toMatchObject({ method:'POST', headers:{ authorization:'Bearer test-user-secret' } })
  expect(JSON.parse(String(options?.body))).toEqual({ queries:[{message_id:item.message_id}], page_size_per_message:10 })
  expect(requests.find(url => url.pathname.endsWith('/users/batch'))?.searchParams.getAll('user_ids')).toEqual([id])
  const reopened = f.open(true)
  expect((await cli('history',{...rich,source:direct})).people).toMatchObject([{ senderId:id, name:'API author' }])
  expect((await cli('history',{...rich,source})).people).toEqual([{ senderId:id, observedAt:at }])
  expect((await reopened.call('context.sources',{source},person)).sources[0]).toMatchObject({source,displayName:'陈',selfSenderId:id})
  const previews = await cli('sources', { previews: true })
  expect(previews.sources).toHaveLength(2)
  expect(previews.sources).toContainEqual(expect.objectContaining({source:direct,avatarDataUrl:'data:image/png;base64,'+image}))
  expect(previews.sources).not.toContainEqual(expect.objectContaining({source,avatarDataUrl:expect.anything()}))
  for (const saved of [source, direct])
    expect(previews.sources).toContainEqual(expect.objectContaining({ source:saved,selfSenderId:id,latest:expect.objectContaining({ senderId:id }) }))
  expect(fetch).toHaveBeenCalledTimes(9)
  expect((await reopened.call('context.history',{source},person)).events[0]).toMatchObject({text:'Shared original'})
  const sources = [direct,source]
  const first = await cli('query',{sources,limit:1})
  expect(first.sources).toMatchObject([{source:direct,displayName:'OpenAPI copy'},{source,displayName:'陈'}])
  expect(first).toMatchObject({through:1,more:true,items:[{ref:{source,sequence:1},event:{text:'Shared original'}}]})
  expect(await cli('query',{sources,limit:1,after:first.through})).toMatchObject({items:[],copies:1,through:2,more:false})
  expect(await cli('item',{source:direct,sequence:2})).toMatchObject({source:direct,event:{id:'om_copy'}})
  expect((await cli('history',{source})).events).toHaveLength(1)
  const [archive, independent] = await Promise.all([source, direct].map(async selected =>
    (await owner.call('context.sources', {source:selected},person)).sources[0]!))
  expect(archive!.backgroundSource).toEqual(direct)
  const proposed = {source,expectedRevision:archive!.revision}
  await expect(owner.call('context.background-source',proposed,agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(owner.call('context.background-source',{...proposed,expectedRevision:originalPolicy.revision},person))
    .rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  expect(fetch).toHaveBeenCalledTimes(9)
  expect(await cli('background-source',proposed)).toEqual({...independent,existing:true})
  expect(fetch).toHaveBeenCalledTimes(10)
  expect((await owner.call('context.sources',{source},person)).sources).toEqual([archive])
  const target = {spaceId:'mote',zoneId:'home',expectedResource:{hostId:'local',workspaceId:'homes',workspacePath:'/home'}}
  f.authorize.mockResolvedValue('mote')
  const grant = {userId:'local' as const,subscriptionId:'share',source,target}
  const live={...grant,subscriptionId:'live'}
  await expect(owner.call('context.subscribe',live,agent)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect(await owner.call('context.subscribe',live,person)).toMatchObject({source,receiving:true})
  expect(owner.supportsAutomation(source.adapterId)).toBe(true)
  expect(owner.automationChannel(source.adapterId).automationEvents).toEqual(expect.arrayContaining(['command','direct']))
  await expect(owner.call('context.approve',{subscriptionId:'live',operationId:'no-send',source,text:'blocked'},person))
    .rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await owner.call('context.revoke',{subscriptionId:'live'},person)
  const topic = await cli('collect', { ...proposed, topic: { anchor: 1 } })
  expect(topic).toMatchObject({ revision: archive!.revision, range, canCollectTopic: true,
    topicPage: { anchor: 1, received: 1, written: 1, more: false } })
  expect(topic).not.toHaveProperty('page')
  const local = await cli('history', { source, recent: true, order: 'sent', topicId: item.thread_id })
  expect(local.events).toHaveLength(2)
  expect(local.events).toContainEqual(expect.objectContaining({ id: reply.message_id, text: 'Imported reply' }))
  // Archived access works offline, without invoking either transport again.
  rmSync(join(f.root,'lark-cli'))
  await owner.call('context.subscribe',{...grant,scope:{range,read:'full'}},person)
  const op = {subscriptionId:'share',operationId:'op-read-only'}
  await expect(owner.call('context.approve',{...op,source,text:'blocked'},person)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(owner.call('context.send',op,person)).rejects.toThrow()
  await owner.call('context.sync',{subscriptionId:'share'},person)
  expect((await owner.call('context.read',{subscriptionId:'share',sequence:1},person)).source).toEqual(source)
  expect(fetch).toHaveBeenCalledTimes(10)
},90000)

it('creates only absent sources through the CLI and returns the original policy, progress and revision on a competing add', async () => {
  const f = fixture(), owner = f.open(), cli = await startCli(f.root, owner)
  const request = { ...settings, displayName: 'Design 设计', createOnly: true as const }
  const created = await cli('source', request)
  expect(created).not.toHaveProperty('existing')
  expect(created.displayName).toBe(request.displayName)
  f.collect.mockResolvedValueOnce(page('private-cursor', [event('kept')], true))
  const progress = await owner.call('context.collect', { source, expectedRevision: created.revision }, person)
  const preserved = await owner.call('context.source', { source, enabled: false, retention: 'metadata', expectedRevision: progress.revision }, person)
  expect(progress.displayName).toBe(request.displayName)
  expect(preserved.displayName).toBe(request.displayName)
  expect(await cli('source', { ...request, displayName: 'Competing', continuous: true })).toEqual({ ...preserved, existing: true })
  expect(await cli('sources', {})).toEqual({ sources: [preserved], next: null })
  expect(f.collect).toHaveBeenCalledTimes(1)
  const other = { ...source, accountId: 'other' }
  expect(await cli('source', { ...request, source: other, displayName: 'Other' })).toMatchObject({ source: other, displayName: 'Other' })
  expect(await owner.call('context.sources', { source }, person)).toEqual({ sources: [preserved], next: null })
  expect(await cli('source', { ...settings, expectedRevision: preserved.revision })).toMatchObject({ enabled: true, more: true })
}, 30000)

it('opens an unnamed archive, adds a name and keeps the original page through a concurrent rename and reopen', async () => {
  const f = fixture(), first = f.open()
  await first.call('context.source', settings, person)
  f.collect.mockResolvedValueOnce(page('original', [event('kept')], true))
  const {page: initial, ...before} = await first.call('context.collect', { source }, person)
  expect(initial).toEqual({received:1,written:1})
  cleanup.pop()!()
  const db = new DatabaseSync(f.path)
  try { db.exec('ALTER TABLE personal_sources DROP COLUMN display_name') } finally { db.close() }

  const owner = f.open()
  expect(await owner.call('context.sources', { source }, person)).toEqual({ sources: [before], next: null })
  await expect(owner.call('context.source', { ...settings, enabled: false, displayName: 'bad\ud800' }, person))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const named = await owner.call('context.source', { ...settings, displayName: 'Review', expectedRevision: before.revision }, person)
  expect(named).toMatchObject({ displayName: 'Review', more: true })
  expect(named.revision).not.toBe(before.revision)
  await expect(owner.call('context.source', { ...settings, displayName: 'Stale', expectedRevision: before.revision }, person))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  f.collect.mockImplementationOnce(async (channel, cursor, assertCurrent) => {
    expect(channel).toEqual(source)
    expect(cursor).toBe('original')
    await owner.call('context.source', { ...settings, displayName: '陈 👋', expectedRevision: named.revision }, person)
    await assertCurrent()
    return page('finished', [event('next')])
  })
  const {page: final, ...saved} = await owner.call('context.collect', { source, expectedRevision: named.revision }, person)
  expect(final).toEqual({received:1,written:1})
  expect(saved).toMatchObject({ source, displayName: '陈 👋', more: false, issue: null })
  cleanup.pop()!()
  const reopened = f.open()
  for (const input of [{}, { source }])
    expect(await reopened.call('context.sources', input, person)).toEqual({ sources: [saved], next: null })
  expect((await reopened.call('context.history', { source }, person)).events.map(e => e.id)).toEqual(['kept', 'next'])
  expect(f.collect).toHaveBeenCalledTimes(2)
})

it('reads and renames a single source at constant cost as unrelated named archives grow', async () => {
  const f = fixture(), owner = f.open()
  const probe = async () => {
    const initial = await owner.call('context.source', { ...settings, displayName: 'Original' }, person)
    const gets = vi.spyOn(StatementSync.prototype, 'get')
    const rows = vi.spyOn(StatementSync.prototype, 'all')
    const writes = vi.spyOn(StatementSync.prototype, 'run')
    try {
      expect(await owner.call('context.sources', { source }, person)).toEqual({ sources: [initial], next: null })
      expect(await owner.call('context.source', { ...settings, displayName: 'Duplicate', createOnly: true }, person))
        .toEqual({ ...initial, existing: true })
      expect(writes).not.toHaveBeenCalled()
      const saved = await owner.call('context.source', { ...settings, displayName: 'Renamed', expectedRevision: initial.revision }, person)
      expect(saved.displayName).toBe('Renamed')
      expect(await owner.call('context.sources', { source }, person)).toEqual({ sources: [saved], next: null })
      const read = [...gets.mock.results.map(r => r.value), ...rows.mock.results.flatMap(r => r.value)]
      return { rows: read.length, bytes: Buffer.byteLength(JSON.stringify(read)), writes: writes.mock.calls.length,
        changed: writes.mock.results.reduce((n, r) => n + Number(r.value.changes), 0), writeBytes: Buffer.byteLength(JSON.stringify(writes.mock.calls)) }
    } finally { gets.mockRestore(); rows.mockRestore(); writes.mockRestore() }
  }
  const baseline = await probe()
  expect(baseline.changed).toBe(1)
  for (let i = 0; i < 64; i++)
    await owner.call('context.source', { ...settings, source: { ...source, channelId: 'extra-' + i }, displayName: 'z'.repeat(1024) }, person)
  const db = new DatabaseSync(f.path)
  try {
    db.prepare('INSERT INTO signals(source,native,data) SELECT ?,value,? FROM json_each(?)')
      .run(JSON.stringify({ ...source, channelId: 'extra-0' }), JSON.stringify(event('other')), JSON.stringify(Array.from({length:3000},(_,i)=>i)))
  } finally { db.close() }
  const after = await probe()
  console.log(JSON.stringify({ probe: 'personal-source-name', unrelated: 64, signals: 3000, baseline, after }))
  expect(after).toEqual(baseline)
  expect(f.collect).not.toHaveBeenCalled()
})

it.each([0, 3000])('fills missing personal message details once on full reread with %i unrelated records', async unrelated => {
  const f = fixture(), owner = f.open()
  await owner.call('context.source', settings, person)
  const original = { ...event('post'), kind: 'post' as const, text: '{"image_key":"img_1"}' }
  const details = { senderName: 'Ada', resources: ['img_1'], parentId: 'reply', threadId: 'root', mentions: [] }
  const reread = { ...original, ...details }
  const range = { from: 1000, to: 3000 }
  const collect = async (cursor: string, items: ContextSignal[]) => {
    f.collect.mockResolvedValueOnce(page(cursor, items))
    return owner.call('context.collect', { source, range }, person)
  }
  await collect('first', [original, { ...event('gone'), text: '', deleted: true }, event('shared')])
  const db = new DatabaseSync(f.path)
  try {
    const key = JSON.stringify(source)
    db.exec(`INSERT INTO signals SELECT * FROM personal_signals WHERE native='shared';
      DELETE FROM personal_signals WHERE native='shared';
      CREATE TABLE changed_details (bytes INTEGER);
      CREATE TRIGGER measure_details AFTER UPDATE ON personal_signals BEGIN
        INSERT INTO changed_details VALUES(length(CAST(NEW.data AS BLOB)));
      END;`)
    db.prepare('INSERT INTO personal_signals(source,native,data) SELECT ?,value,? FROM json_each(?)')
      .run(key, JSON.stringify(event('other')), JSON.stringify(Array.from({ length: unrelated }, (_, i) => i)))
    const position = db.prepare('SELECT max(seq) AS last FROM personal_signals').get()
    const result = await collect('reread', [reread, { ...event('gone'), ...details }, { ...event('shared'), ...details }])
    // The private row gains its details. Only the display name is stored beside the shared original.
    expect(result.page).toEqual({ received: 3, written: 2 })
    const again = await collect('repeat', [reread, { ...reread, senderName:'Renamed', resources:['unrelated'], mentions:['other'] }])
    expect(again.page).toEqual({ received: 2, written: 0 })
    expect((await collect('repeat-shared', [{ ...event('shared'), ...details }])).page).toEqual({ received: 1, written: 0 })
    expect(db.prepare('SELECT seq,hints FROM personal_signal_hints').all()
      .map(row => [row.seq, JSON.parse(String(row.hints))])).toEqual([[3, { senderName:'Ada' }]])
    expect(db.prepare('SELECT seq,data FROM signals').all()
      .map(row => [row.seq, JSON.parse(String(row.data))])).toEqual([[3, event('shared')]])
    expect(db.prepare('SELECT max(seq) AS last FROM personal_signals').get()).toEqual(position)
    expect(db.prepare('SELECT * FROM changed_details').all()).toEqual([{ bytes: Buffer.byteLength(JSON.stringify(reread)) }])
    expect(db.prepare('SELECT count(*) AS n FROM past_signals').get()).toEqual({ n: 0 })
  } finally { db.close() }
  await cleanup.pop()!()
  const reopened = f.open()
  const { events } = await reopened.call('context.history', { source, limit: 3 }, person)
  expect((await reopened.call('context.item', { source, sequence:3 }, person)).event)
    .toEqual({ ...event('shared'), senderName:'Ada' })
  expect(events).toEqual([
    { ...reread, sequence: 1, truncated: false },
    { ...event('gone'), text: '', deleted: true, sequence: 2, truncated: false },
    { ...event('shared'), sequence: 3, truncated: false }
  ])
})

it('never joins inconsistent same-revision bodies, senders, creation times or metadata-only reads', async () => {
  const f = fixture(), owner = f.open()
  await owner.call('context.source', settings, person)
  const original = event('native')
  const collect = async (cursor: string, items: ContextSignal[]) => {
    f.collect.mockResolvedValueOnce(page(cursor, items))
    return owner.call('context.collect', { source }, person)
  }
  await collect('first', [original])
  const named = { ...original, senderName:'Wrong', resources:['other'] }
  await collect('conflict', [{ ...named, text:'changed' }, { ...named, senderId:'different' },
    { ...named, kind:'file' }, { ...named, at:2000, updatedAt:original.at }])
  await owner.call('context.source', { ...settings, retention:'metadata' }, person)
  await collect('limited', [named])
  expect((await owner.call('context.history', { source }, person)).events)
    .toEqual([{ ...original, sequence: 1, truncated: false }])
})

it('reads only the referenced picture and topic root through the compiled history CLI after reopen', async () => {
  const sample = fixture()
  sample.channel.messageParts = signal => signal.resources?.map(resourceId => ({kind:'image',resourceId}))
  sample.channel.resource = vi.fn()
  const initial = sample.open()
  await initial.call('context.source',settings,person)
  const picture = {...event('picture',100),kind:'image' as const,resources:['landscape'],senderName:'Casey',threadId:'root'}
  const reply = {...event('reply',300),parentId:'picture',threadId:'root'}
  sample.collect.mockResolvedValueOnce(page('stored',[reply,event('another',200),picture,event('root',1)]))
  await initial.call('context.collect',{source},person)
  await cleanup.pop()!()
  const reopened = sample.open()
  const cli = await startCli(sample.root,reopened)
  const input = {source, recent:true, bodies:true, rich:'styled', order:'sent', referencesOf:1} as const
  const history = await cli('history',input)
  expect(history.next).toBeNull()
  expect(history.events.map((row:ContextSignal) => row.id)).toEqual(['reply','picture','root'])
  expect(history.events[1]).toMatchObject({sequence:3, parts:[{kind:'image',resourceId:'landscape'}]})
  expect(history.people).toMatchObject([{senderId:'author',name:'Casey'}])
  expect(sample.collect).toHaveBeenCalledOnce()
  expect(sample.channel.resource).not.toHaveBeenCalled()
  sample.collect.mockResolvedValueOnce(page('changed',[{...reply,updatedAt:400,text:'edited'}]))
  await reopened.call('context.collect',{source},person)
  await expect(reopened.call('context.history',input,person)).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
})

it('projects an archived post through the requested connector after reopening without another platform call', async () => {
  const f = fixture()
  const source = {adapterId:'feishu',accountId:'ou_reader',channelId:'oc_team'}
  const at = historySecond * 1000
  const content = JSON.stringify({zh_cn:{title:'[Update]',content:[[
    {tag:'text',text:'Review',style:['bold']},{tag:'text',text:' by Friday'}
  ]]}})
  const row = {chat_id:source.channelId,message_id:'om_update',create_time:String(at),
    sender:{id:'ou_reader',sender_name:'Maya'},msg_type:'post',body:{content}}
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE',undefined)
  writeFileSync(join(f.root,'feishu-user-token'),'test-user-secret',{mode:0o600})
  const fetch = vi.fn(async (url: string | URL) => {
    const {pathname} = new URL(url)
    const data = pathname.endsWith('/user_info') ? {open_id:source.accountId}
      : pathname.endsWith('/users/batch') ? {items:[{open_id:source.accountId,name:'Profile name'}]}
      : pathname.endsWith('/messages') ? {items:[row],has_more:false} : {items:[]}
    return Response.json({code:0,data})
  })
  vi.stubGlobal('fetch',fetch)
  const initial = f.open(true)
  await initial.call('context.source',{source,enabled:true,retention:'full'},person)
  const result = await initial.call('context.collect',{source,range:{from:at,to:at+1000}},person)
  expect(result.page).toMatchObject({received:1,written:1})
  // Collection also schedules a profile lookup. Wait for its own result before isolating local reads.
  await vi.waitFor(async () => {
    const page = await initial.call('context.history',{source,recent:true,bodies:true,rich:true},person)
    expect(page.people).toMatchObject([{senderId:source.accountId,name:'Profile name'}])
  })
  cleanup.pop()!()
  fetch.mockClear()
  const reopened = f.open(true)
  const cli = await startCli(f.root,reopened)
  const lookup = await cli('sources',{source,previews:true,rich:'styled'})
  const [saved] = lookup.sources
  expect(saved.canReadRichHistory).toBe('styled')
  expect(saved.latest).toMatchObject({text:'[Update] Review by Friday', projected:true, kind:'post', truncated:false})
  const directory = await reopened.call('context.sources',{previews:true,rich:'styled'},person)
  expect(directory.sources[0]?.latest).toEqual(saved.latest)
  const older = await reopened.call('context.sources',{previews:true,rich:true},person)
  expect(older.sources[0]?.latest?.text).toBe(content.slice(0,240))
  expect(older.sources[0]?.latest).not.toHaveProperty('projected')
  const read = {source,recent:true,bodies:true,order:'sent'} as const
  const {events:[message]} = await cli('history',{...read,rich:saved.canReadRichHistory})
  expect(message.text).toBe(content)
  expect(message.parts).toContainEqual(expect.objectContaining({kind:'text',text:'Review',style:{marks:['bold']}}))
  const detail = await cli('item',{source,sequence:message.sequence,rich:'styled'})
  expect(detail.parts).toEqual(message.parts)
  for (const request of [read,{...read,rich:true as const}]) {
    const {events:[event]} = await reopened.call('context.history',request,person)
    expect(event).toMatchObject({text:content,sequence:message.sequence})
    expect(event!.parts!.every(part => !('style' in part))).toBe(true)
  }
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps the entire card readable in the styled CLI and returns rich titles only to a detailed RPC reader', async () => {
  const sample = fixture()
  const title = { kind:'text', text:'**Report**', format:'markdown', style:{role:'title'} } as const
  const link = { kind:'link', text:'Plan', href:'https://example.org/plan' } as const
  const nested = { ...link, text:'Details', href:'https://example.org/details', style:{role:'title'} } as const
  const body = { kind:'text', text:'Original body' } as const
  const image = { kind:'image', resourceId:'diagram' } as const
  const styled = [title, link, nested, body, image]
  const detailed: ContextMessagePart[] = [
    {...title, disclosure:{titleSize:2, size:3, expanded:false}}, link,
    {...nested, disclosure:{size:1, expanded:true}}, body, image
  ]
  const native = structuredClone(detailed)
  const basic = [{kind:'text', text:title.text, format:title.format} as const, link, body, image]
  const project = vi.fn<NonNullable<UserContextChannel['messageParts']>>((_event, rich) => rich === 'styled' ? native : basic)
  sample.channel.messageParts = project
  const author = {senderId:'author', name:'Casey'}
  const profile = {...author, alternateName:'Kay', jobTitle:'Designer'}
  sample.channel.senderProfiles = vi.fn(async () => [profile])
  const owner = sample.open()
  const original = {...event('report'), kind:'card' as const, resources:[image.resourceId]}
  await owner.call('context.source',settings,person)
  sample.collect.mockResolvedValueOnce(page('saved',[original]))
  await owner.call('context.collect',{source},person)
  const cli = await startCli(sample.root,owner)
  const reader = await connectAgentMuxRpc({endpoint:cli.endpoint})
  cleanup.push(() => reader.dispose())
  const read = {source, recent:true, order:'sent', bodies:true} as const
  const item = {source, sequence:1}
  const history = await cli('history',{...read,rich:'styled',referencesOf:1})
  expect(history.events).toEqual([{...original, sequence:1, truncated:false, parts:styled}])
  expect(history.people).toEqual([{...author, observedAt:expect.any(Number)}])
  expect(await cli('item',{...item,rich:'styled'})).toEqual({...item,event:original,parts:styled})
  expect(native).toEqual(detailed)
  const directory = await reader.call('context.sources',{source,rich:'detailed'})
  expect(directory.sources[0]?.canReadRichHistory).toBe('detailed')
  const group = await reader.call('context.history',{...read,rich:'detailed',referencesOf:1})
  expect(group.events).toEqual([{...original, sequence:1, truncated:false, parts:detailed}])
  expect(group.people).toEqual([{...profile, observedAt:history.people[0].observedAt}])
  expect(await reader.call('context.item',{...item,rich:'detailed'})).toEqual({...item,event:original,parts:detailed})
  const originalPage = await reader.call('context.history',{...read,rich:true})
  expect(originalPage.events[0]?.parts).toEqual(basic)
  expect(originalPage.people).toEqual(history.people)
  expect((await reader.call('context.item',item)).parts).toEqual([{kind:'text',text:title.text},link,body,image])
  expect(project.mock.calls.map(([,rich]) => rich)).toEqual(['styled','styled','styled','styled',true,false])
  expect(sample.collect).toHaveBeenCalledOnce()
  expect(sample.channel.senderProfiles).toHaveBeenCalledOnce()
})

it.each(['styled','detailed'] as const)('only projects the latest small message per conversation on %s directory reads', async rich => {
  const f = fixture()
  const project = vi.fn<NonNullable<UserContextChannel['messageParts']>>(() => [
    {kind:'text',format:'markdown',text:'**[Release]** [plan](https://example.org/plan)\n'}, {kind:'link',text:'note',href:'https://example.org'}
  ])
  f.channel.messageParts = project
  const owner = f.open()
  for (const [i, size] of [8192,8193].entries()) {
    const saved = {...source,channelId:String(i)}
    await owner.call('context.source',{...settings,source:saved},person)
    f.collect.mockResolvedValueOnce(page('last', [event('first'), {
      ...event('current'+i,3000),kind:'card',text:'x'.repeat(size)
    }]))
    await owner.call('context.collect',{source:saved},person)
  }
  await owner.call('context.sources',{rich},person)
  await owner.call('context.sources',{previews:true,rich:true},person)
  expect(project).not.toHaveBeenCalled()
  const {sources} = await owner.call('context.sources',{previews:true,order:'sent',rich},person)
  expect(sources.map(row => row.latest?.text)).toEqual(['[Release] plan note','x'.repeat(240)])
  expect(sources.map(row => row.latest?.projected)).toEqual([true,undefined])
  expect(sources.map(row => row.canReadRichHistory)).toEqual([rich,rich])
  expect(project).toHaveBeenCalledTimes(1)
  expect(project.mock.calls[0]?.[0].id).toBe('current0')
  expect(project.mock.calls[0]?.[1]).toBe('styled')
})

it('exposes the committed automatic page to the requesting CLI only, even after a Host restart', async () => {
  const f = fixture(['history', 'on-demand', 'scheduled-history'])
  f.collect.mockResolvedValue(page('private-cursor', [event('first')]))
  vi.useFakeTimers()
  const before = new ContextMux({ path: f.path, channels: [f.channel], profile: vi.fn(), authorize: f.authorize })
  let at: number
  try {
    await before.call('context.source', { ...settings, continuous: true }, person)
    await vi.advanceTimersByTimeAsync(1000)
    at = Date.now()
  } finally {
    before.close()
    vi.useRealTimers()
  }
  const cli = await startCli(f.root, f.open())
  const original = (await cli('sources', { source })).sources[0]
  expect(original).not.toHaveProperty('checkStatus')
  expect((await cli('sources', { source, includeCheckStatus: true })).sources).toEqual([{
    ...original, checkStatus: { lastSuccessAt: at, nextAt: at + 60_000, received: 1, written: 1, more: false }
  }])
  expect(f.collect).toHaveBeenCalledOnce()
})

it('reads progress in one bounded batch for both one source and a full page without starting a check', async () => {
  vi.useFakeTimers()
  const f = fixture(['history', 'on-demand', 'scheduled-history'])
  const owner = f.open()
  try {
    for (let i = 0; i < 51; ++i) {
      await owner.call('context.source', { ...settings, source: { ...source, channelId: String(i) }, continuous: true }, person)
    }
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    for (const count of [1, 50]) {
      const input = count === 1 ? { source: { ...source, channelId: '30' } } : {}
      prepare.mockClear()
      const basic = await owner.call('context.sources', input, person)
      const baseline = prepare.mock.calls.length
      prepare.mockClear()
      const progress = await owner.call('context.sources', { ...input, includeCheckStatus: true }, person)
      expect(prepare.mock.calls.length - baseline).toBeLessThanOrEqual(1)
      expect(progress.sources).toHaveLength(count)
      expect(progress.sources).toEqual(basic.sources.map(row => ({ ...row, checkStatus: {} })))
      expect(progress.next).toEqual(basic.next)
    }
    expect(f.collect).not.toHaveBeenCalled()
    prepare.mockRestore()
  } finally { vi.useRealTimers() }
})
