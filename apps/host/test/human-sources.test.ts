import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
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
function fixture() {
  const root = mkdtempSync(join(tmpdir(),'human-'))
  cleanup.push(() => rmSync(root,{ recursive: true, force: true }))
  const path = join(root,'context.sqlite')
  const authorize = vi.fn(async (): Promise<string> => { throw new Error('Unexpected Mote') })
  const collect = vi.fn<UserContextChannel['collect']>()
  const channel: UserContextChannel = {
    adapterId: source.adapterId, account: async () => source.accountId, collect, capabilities: ['account','history','range'],
    openWindow: (_source,cursor,range) => range ? 'frozen' : cursor === null ? 'start' : 'reopen'
  }
  function open(native = false) {
    const owner = new ContextMux({ path, authorize, profile: vi.fn(), ...(!native ? { channels: [channel] } : {}) })
    cleanup.push(() => owner.close())
    return owner
  }
  return { root,path,authorize,collect,open }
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
  const server = new AgentMuxControlServer({ socketPath: join(f.root,'c.sock'),coreClients: () => [],userContext:f.open(true) })
  await server.start()
  cleanup.push(() => server.stop())
  const cli = async (name: string, input: unknown) => {
    const result = await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context',name,'--input','-'],
      objectCliEnvironment(f.root),JSON.stringify(input),30000)
    expect(result.code,result.stderr + result.stdout).toBe(0)
    expect(result.stdout).not.toMatch(/xoxp-first-test|private-cursor/)
    return JSON.parse(result.stdout).result
  }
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
  const source = { ...account,channelId:'C123' }
  expect(await cli('source',{ source, enabled:true,retention:'full' })).toMatchObject({ source,enabled:true })
  const range = { from:historySecond * 1000,to:historySecond * 1000 + 1_000 }
  const pending = await cli('collect',{source,range})
  expect(pending).toMatchObject({range,more:true,issue:null,coverage:'partial'})
  expect(typeof pending.revision).toBe('string')
  expect(await cli('collect',{source,expectedRevision:pending.revision})).toMatchObject({range,more:false,issue:null,coverage:'unknown'})
  const history = await cli('history',{source,range,limit:1})
  expect(history.events[0]).toMatchObject({ text:content.slice(0,240),truncated:true })
  const sequence = history.next
  expect(await cli('item',{source,sequence})).toMatchObject({source,sequence,event:{text:content}})
  expect((await cli('history',{source,after:sequence})).events[0].text).toBe('second')
  expect(requests).toEqual(['','private-cursor'])
  expect(await cli('source',{source,enabled:true,retention:'full',continuous:true})).toMatchObject({continuous:true})
  expect((await cli('source',{source,enabled:true,retention:'full',continuous:false})).continuous).toBeFalsy()
  expect(f.authorize).not.toHaveBeenCalled()
  const db = new DatabaseSync(f.path,{readOnly:true})
  try { expect(db.prepare('SELECT count(*) AS n FROM subscriptions').get()?.n).toBe(0) } finally { db.close() }
},90000)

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
  const second = await owner.call('context.collect', { source, range }, person)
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
  expect(await joined).toEqual(await active)
  expect(f.collect).toHaveBeenCalledOnce()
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
