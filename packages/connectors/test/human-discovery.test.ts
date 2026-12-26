import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createUserContextChannels } from '../src/human/index.js'

const transport = vi.fn<typeof fetch>()
const ack = (data: unknown, status = 200) => transport.mockResolvedValueOnce(Response.json(data, { status }))
const current = async () => {}
const cursor = 'next+/=&user=ignored'
const feishu = {
  adapterId: 'feishu', accountId: 'ou_owner', token: 'feishu-local',
  auth: { code: 0, data: { open_id: 'ou_owner' } },
  changed: { code: 0, data: { open_id: 'ou_other' } },
  expired: { code: 99991677, msg: 'server_detail' },
  denied: { code: 99991679, msg: 'server_detail' },
  endpoint: 'https://open.feishu.cn/open-apis/im/v1/chats',
  query: { page_size: '50' }, continuation: 'page_token',
  row: (i: number) => ({ chat_id: 'oc_' + i, name: '组 ' + i, owner_id: 'server_detail' }),
  page: (items: unknown[], page_token?: unknown) => ({ code: 0, data: { items, has_more: page_token !== undefined, page_token } })
}
const slack = {
  adapterId: 'slack', accountId: 'T01:U02', token: 'xoxp-local',
  auth: { ok: true, team_id: 'T01', user_id: 'U02' },
  changed: { ok: true, team_id: 'T03', user_id: 'U02' },
  expired: { ok: false, error: 'token_expired', detail: 'server_detail' },
  denied: { ok: false, error: 'missing_scope', detail: 'server_detail' },
  endpoint: 'https://slack.com/api/users.conversations',
  query: { types: 'public_channel,private_channel,im,mpim', limit: '50' }, continuation: 'cursor',
  row: (i: number) => ({ id: 'D' + i, user: 'server_detail' }),
  page: (channels: unknown[], next_cursor?: unknown) => ({ ok: true, channels, response_metadata: { next_cursor } })
}
let directory: string
const file = (adapterId: string) => join(directory, adapterId + '-user-token')
const channel = (id: string) => createUserContextChannels(directory).find(item => item.adapterId === id)!

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'human-discovery-'))
  for (const p of [slack, feishu]) {
    writeFileSync(file(p.adapterId), p.token, { mode: 0o600 })
    vi.stubEnv('AGENTMUX_' + p.adapterId.toUpperCase() + '_USER_TOKEN_FILE', undefined)
  }
  vi.stubGlobal('fetch', transport.mockReset())
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(directory, { recursive: true })
})

it.each([feishu, slack])('reads only one native $adapterId page per call, including an empty continuation and a full page', async p => {
  const adapter = channel(p.adapterId)
  ack(p.auth)
  ack(p.page([], cursor))
  const check = vi.fn(async () => {
    expect(transport).toHaveBeenCalledOnce()
    writeFileSync(file(p.adapterId), p.token + '-rotated')
  })
  const first = await adapter.discover!(p.accountId, undefined, check)
  expect(check).toHaveBeenCalledOnce()
  expect(first).toEqual({ conversations: [], next: cursor })
  expect(transport).toHaveBeenCalledTimes(2)
  const rows = Array.from({ length: 50 }, (_, i) => p.row(i))
  ack(p.auth)
  ack(p.page(rows))
  expect(await adapter.discover!(p.accountId, first.next!, current)).toEqual({
    conversations: rows.map((_, i) => p === slack ? { channelId: 'D' + i } : { channelId: 'oc_' + i, name: '组 ' + i }),
    next: null
  })
  expect(transport).toHaveBeenCalledTimes(4)
  for (const [index, [url, init]] of transport.mock.calls.entries()) {
    expect(init).toMatchObject({ redirect: 'error', headers: { authorization: 'Bearer ' + p.token + (index < 2 ? '' : '-rotated') } })
    if (index % 2) {
      const parsed = new URL(String(url))
      expect(init?.method).toBe('GET')
      expect(parsed.origin + parsed.pathname).toBe(p.endpoint)
      expect(Object.fromEntries(parsed.searchParams)).toEqual(index === 1 ? p.query : { ...p.query, [p.continuation]: cursor })
    }
  }
})

it.each([feishu, slack])('stops before listing $adapterId conversations on account drift, revocation or cancellation', async p => {
  const discover = channel(p.adapterId).discover!
  await expect(discover('wrong', undefined, current)).rejects.toThrow()
  await expect(discover(p.accountId, ' ', current)).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  ack(p.changed)
  await expect(discover(p.accountId, cursor, current)).rejects.toMatchObject({ code: p.adapterId.toUpperCase() + '_CONTEXT_ACCOUNT_MISMATCH' })
  ack(p.auth)
  await expect(discover(p.accountId, cursor, async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  ack(p.auth)
  const controller = new AbortController()
  await expect(discover(p.accountId, cursor, async () => controller.abort(), controller.signal)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(3)
  expect(transport.mock.calls.map(([path]) => new URL(String(path)).pathname)).toEqual(
    Array(3).fill(p === slack ? '/api/auth.test' : '/open-apis/authen/v1/user_info'))
})

it.each([feishu, slack])('reports $adapterId expiry and scope denial without leaking details or caching failure', async p => {
  const adapter = channel(p.adapterId)
  const prefix = p.adapterId.toUpperCase() + '_CONTEXT_'
  ack(p.expired, 401)
  await expect(adapter.account()).rejects.toMatchObject({ code: prefix + 'CREDENTIAL_EXPIRED', message: expect.not.stringContaining('server_detail') })
  writeFileSync(file(p.adapterId), p.token + '-renewed')
  ack(p.auth)
  ack(p.denied)
  await expect(adapter.discover!(p.accountId, undefined, current)).rejects.toMatchObject({
    code: prefix + 'PERMISSION_DENIED', message: expect.not.stringContaining('server_detail')
  })
  expect(transport.mock.calls[1]![1]!.headers).toMatchObject({ authorization: 'Bearer ' + p.token + '-renewed' })
  ack(p.auth, 403)
  await expect(adapter.account()).rejects.toMatchObject({ code: prefix + 'READ_UNCONFIRMED' })
  ack(p.auth)
  await expect(adapter.account()).resolves.toBe(p.accountId)
  expect(transport).toHaveBeenCalledTimes(5)
})

it.each([feishu, slack])('rejects unconfirmed $adapterId pages and retains independently confirmed rows', async p => {
  const discover = channel(p.adapterId).discover!
  const rows = Array.from({ length: 51 }, (_, i) => p.row(i))
  for (const data of [p.page(rows), p.page([{ id: 'U1', chat_id: 'ou_1' }]), p.page([], cursor), p.page([], 42)]) {
    ack(p.auth)
    ack(data)
    await expect(discover(p.accountId, cursor, current)).rejects.toMatchObject({ code: 'CONTEXT_DISCOVERY_INVALID' })
  }
  ack(p.auth)
  ack(p.page([p.row(0), { id: 'U1', chat_id: 'ou_1' }, p.row(0)]))
  const page = await discover(p.accountId, cursor, current)
  expect(page.partial).toBe(true)
  expect(page.conversations).toHaveLength(1)
  expect(page.conversations[0]!.channelId).toBe(p === feishu ? 'oc_0' : 'D0')
  expect(transport).toHaveBeenCalledTimes(10)
})

it('keeps Slack channels and group DMs without rendering peer names, and respects an empty cursor', async () => {
  const adapter = channel('slack')
  ack(slack.auth)
  ack(slack.page([{ id: 'C01', name: 'general', topic: { value: 'server_detail' } }, { id: 'G02' }], ''))
  await expect(adapter.discover!(slack.accountId, cursor, current)).resolves.toEqual({
    conversations: [{ channelId: 'C01', name: 'general' }, { channelId: 'G02' }], next: null
  })
})

it('keeps Slack discovery cooldown independent of account checks and user history', async () => {
  const adapter = channel('slack')
  ack({ ok: false, error: 'token_revoked' })
  await expect(adapter.account()).rejects.toMatchObject({ code: 'SLACK_CONTEXT_CREDENTIAL_REVOKED' })
  writeFileSync(file('slack'), 'xoxp-renewed')
  ack(slack.auth)
  transport.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '60' } }))
  for (const after of [undefined, cursor])
    await expect(adapter.discover!(slack.accountId, after, current)).rejects.toMatchObject({ code: 'SLACK_RATE_LIMITED' })
  expect(transport).toHaveBeenCalledTimes(3)
  ack(slack.auth)
  ack({ ok: true, messages: [], has_more: false })
  await expect(adapter.collect({ adapterId: 'slack', accountId: slack.accountId, channelId: 'G03' }, null, current)).resolves.toMatchObject({ more: false })
  expect(transport).toHaveBeenCalledTimes(5)
})

it('preserves Feishu unknown send outcome even when the response mentions expiry', async () => {
  const adapter = channel('feishu')
  ack({ code: 99991668 })
  await expect(adapter.account()).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_CREDENTIAL_REJECTED' })
  ack(feishu.auth)
  ack(feishu.expired, 400)
  await expect(adapter.send!({ adapterId: 'feishu', accountId: feishu.accountId, channelId: 'oc_team' },
    { operationId: 'operation', text: 'approved' }, current)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_SEND_UNCONFIRMED' })
  expect(transport).toHaveBeenCalledTimes(3)
})

it.each([feishu, slack])('keeps $adapterId requests and bytes fixed as membership beyond page one grows', async p => {
  const adapter = channel(p.adapterId)
  const delivered: number[] = []
  for (const total of [51, 10001]) {
    const rows = Array.from({ length: total }, (_, i) => p.row(i))
    let bytes = 0
    transport.mockClear().mockImplementation(async target => {
      const url = new URL(String(target))
      const size = Number(url.searchParams.get(p === slack ? 'limit' : 'page_size'))
      const payload = url.origin + url.pathname === p.endpoint
        ? p.page(rows.slice(0, size), size < total ? cursor : undefined) : p.auth
      const body = JSON.stringify(payload)
      bytes += Buffer.byteLength(body)
      return new Response(body)
    })
    const result = await adapter.discover!(p.accountId, undefined, current)
    expect(result.conversations).toHaveLength(50)
    expect(result.next).toBe(cursor)
    expect(transport).toHaveBeenCalledTimes(2)
    delivered.push(bytes)
  }
  expect(delivered[0]).toBeGreaterThan(0)
  expect(delivered[1]).toBe(delivered[0])
})

it.each([feishu, slack])('keeps the $adapterId override authoritative across expiry, replacement and recovery', async p => {
  const adapter = channel(p.adapterId)
  const prefix = p.adapterId.toUpperCase() + '_CONTEXT_'
  const variable = 'AGENTMUX_' + p.adapterId.toUpperCase() + '_USER_TOKEN_FILE'
  const path = join(directory, 'custom-location')
  const discover = () => adapter.discover!(p.accountId, cursor, current)
  // A valid default exists throughout. An empty override or missing custom file must not select it.
  for (const value of ['', path]) {
    vi.stubEnv(variable, value)
    await expect(discover()).rejects.toMatchObject({ code: prefix + 'CREDENTIAL_UNAVAILABLE', detail: variable })
  }
  expect(transport).not.toHaveBeenCalled()
  writeFileSync(path, p.token + '-expired', { mode: 0o600 })
  ack(p.expired, 400)
  await expect(adapter.account()).rejects.toMatchObject({ code: prefix + 'CREDENTIAL_EXPIRED' })
  writeFileSync(path, p.token + '-changed')
  ack(p.changed)
  await expect(discover()).rejects.toMatchObject({ code: prefix + 'ACCOUNT_MISMATCH' })
  writeFileSync(path, p.token + '-renewed')
  transport.mockRejectedValueOnce(new Error('offline ' + path))
  await expect(discover()).rejects.toMatchObject({ code: prefix + 'READ_UNCONFIRMED', message: expect.not.stringContaining(path) })
  ack(p.auth)
  ack(p.page([]))
  await expect(discover()).resolves.toEqual({ conversations: [], next: null })
  expect(new URL(String(transport.mock.calls[4]![0])).searchParams.get(p.continuation)).toBe(cursor)
  vi.stubEnv(variable, undefined)
  ack(p.auth)
  await expect(adapter.account()).resolves.toBe(p.accountId)
  expect(transport.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))).toEqual(
    ['-expired', '-changed', '-renewed', '-renewed', '-renewed', ''].map(suffix => 'Bearer ' + p.token + suffix))
})

it('uses one joined-group OpenAPI search page without listing or locally re-ranking matches', async () => {
  const search = channel('feishu').searchGroups!
  ack(feishu.auth)
  ack({ code: 0, data: { items: [{ meta_data: feishu.row(4) }, { meta_data: feishu.row(2) }],
    has_more: true, next_page_token: 'more' } })
  const check = vi.fn(current)
  expect(await search(feishu.accountId, 'zu-2', cursor, check)).toEqual({
    conversations: [{ name: '组 4', channelId: 'oc_4' }, { name: '组 2', channelId: 'oc_2' }], next: 'more'
  })
  expect(check).toHaveBeenCalledOnce()
  expect(transport).toHaveBeenCalledTimes(2)
  const [url, options] = transport.mock.calls[1]!
  const parsed = new URL(String(url))
  expect(parsed.origin + parsed.pathname).toBe('https://open.feishu.cn/open-apis/im/v2/chats/search')
  expect(Object.fromEntries(parsed.searchParams)).toEqual({ page_size: '50', page_token: cursor })
  expect(options?.method).toBe('POST')
  expect(JSON.parse(String(options?.body))).toEqual({ query: '"zu-2"', filter: { search_types: ['private', 'public_joined', 'external'] } })
  expect(new Headers(options?.headers).get('authorization')).toBe('Bearer ' + feishu.token)
})

it('keeps group search a read on denial, never substitutes a directory or sends the keyword before rechecking', async () => {
  const search = channel('feishu').searchGroups!
  ack(feishu.auth)
  await expect(search(feishu.accountId, 'room', undefined, async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  expect(transport).toHaveBeenCalledOnce()
  ack(feishu.auth)
  ack(feishu.denied, 403)
  await expect(search(feishu.accountId, 'room', undefined, current)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_PERMISSION_DENIED' })
  expect(transport).toHaveBeenCalledTimes(3)
  expect(channel('slack').searchGroups).toBeUndefined()
})

it('queries only existing direct chats using the verified person without reading messages or retaining profiles', async () => {
  const search = channel('feishu').searchDirect!
  ack(feishu.auth)
  ack({ code: 0, data: { items: [
    { id: 'ou_x', meta_data: { i18n_names: { en_us: 'Alex', zh_cn: '小明' }, chat_id: 'oc_private', mail_address: 'private' } },
    { id: 'ou_y', meta_data: { chat_id: '' } },
    { id: 'ou_z', meta_data: { chat_id: 'oc_other', i18n_names: { en_us: 'Alex' } } }
  ], has_more: true, page_token: 'ignored' } })
  const check = vi.fn(current)
  expect(await search(feishu.accountId, 'Alex', check)).toEqual({
    conversations: [{ name: '小明', channelId: 'oc_private' }, { name: 'Alex', channelId: 'oc_other' }], refine: true
  })
  expect(check).toHaveBeenCalledOnce()
  expect(transport).toHaveBeenCalledTimes(2)
  const [url, options] = transport.mock.calls[1]!
  expect(String(url)).toBe('https://open.feishu.cn/open-apis/contact/v3/users/search?page_size=30')
  expect(options?.method).toBe('POST')
  expect(JSON.parse(String(options?.body))).toEqual({ query: 'Alex', filter: { has_contact: true } })
  expect(new Headers(options?.headers).get('authorization')).toBe('Bearer ' + feishu.token)
  ack(feishu.auth)
  await expect(search(feishu.accountId, 'Alex', async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  expect(transport).toHaveBeenCalledTimes(3)
  ack(feishu.auth)
  ack(feishu.denied, 403)
  await expect(search(feishu.accountId, 'Alex', current)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_PERMISSION_DENIED' })
  expect(channel('slack').searchDirect).toBeUndefined()
})

it('saves a confirmed chat without a corrupt optional name and isolates unrelated private hits', async () => {
  ack(feishu.auth)
  ack({ code: 0, data: { items: [
    { meta_data: { chat_id: 'oc_ok', i18n_names: { zh_cn: '\ud800' } } },
    { meta_data: { chat_id: 'ou_invalid' } }, null, { meta_data: { chat_id: 'oc_ok' } }
  ], has_more: true } })
  expect(await channel('feishu').searchDirect!(feishu.accountId, 'Chen', current)).toEqual({
    conversations: [{ channelId: 'oc_ok' }], partial: true, refine: true
  })
})

it('discovers only verified Feishu originals, with a frozen inclusive cut and independent command and direct filters', async () => {
  const accountId = feishu.accountId
  const discover = channel('feishu').discoverAutomation!
  const since = Date.now()-5000
  const sender = {id:'ou_peer',id_type:'open_id',sender_type:'user'}
  const original = {chat_id:'oc_new',sender,message_id:'om_message',create_time:String(since),
    msg_type:'text',body:{content:'{"text":"message"}'}}
  const direct = (message_id:string) => ({display_info:'@me !swarm fake',meta_data:{
    message_id,chat_id:original.chat_id,is_p2p_chat:true,from_id:sender.id
  }})
  const rows = [original, {...original,message_id:'om_old',create_time:String(since-1)},
    {...original,message_id:'om_edited',updated:true},
    {...original,message_id:'om_app',sender:{...sender,sender_type:'app'}}]
  ack(feishu.auth)
  ack(feishu.page(rows.map(row=>direct(row.message_id)),cursor))
  ack({code:0,data:{items:[...rows].reverse()}})
  const first = await discover(accountId,['direct','command'],since,null,current)
  expect(first.items).toHaveLength(1)
  expect(first.items[0]).toEqual({source:{adapterId:'feishu',accountId,channelId:original.chat_id},
    event:{id:original.message_id,kind:'text',senderId:sender.id,text:'message',at:since,automationEvent:'direct'}})
  expect(transport).toHaveBeenCalledTimes(3)
  const filter = (i:number) => JSON.parse(String(transport.mock.calls[i]![1]!.body)).filter
  expect(filter(1)).toEqual({from_types:['user'],chat_type:'p2p',time_range:{
    start_time:new Date(since).toISOString().replace(/\.\d+Z$/u,'+00:00'),end_time:expect.stringMatching(/\+00:00$/u)}})
  const originals = new URL(String(transport.mock.calls[2]![0]))
  expect(originals.pathname).toBe('/open-apis/im/v1/messages/mget')
  expect(originals.searchParams.getAll('message_ids')).toEqual(rows.map(row=>row.message_id))
  ack(feishu.auth)
  ack(feishu.page([]))
  const second = await discover(accountId,['direct','command'],since,first.cursor,current)
  expect(second.more).toBe(true)
  expect(filter(4)).toEqual(filter(1))
  expect(new URL(String(transport.mock.calls[4]![0])).searchParams.get('page_token')).toBe(cursor)
  ack(feishu.auth)
  ack(feishu.page([{
    meta_data:{message_id:original.message_id,chat_id:original.chat_id,from_id:accountId}
  }]))
  ack({code:0,data:{items:[{...original,sender:{...sender,id:accountId},body:{content:'{"text":"@_user_1 ! go"}'},
    mentions:[{id:accountId,id_type:'open_id',key:'@_user_1'}]}]}})
  const final = await discover(accountId,['direct','command'],since,second.cursor,current)
  expect(final).toMatchObject({items:[{event:{automationEvent:'command',automationKey:'!',senderId:accountId}}],more:false,cursor:null})
  expect(filter(6)).toEqual({from_types:['user'],from_ids:[accountId],at_chatter_ids:[accountId],time_range:filter(1).time_range})
  expect(transport).toHaveBeenCalledTimes(8)
  ack(feishu.auth)
  await expect(discover(accountId,['command'],since,first.cursor,current)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(9)
  expect(channel('slack').discoverAutomation).toBeUndefined()
})

it('cannot use a message search snippet, a group candidate or a mismatched raw original as a direct-message trigger', async () => {
  const discover = channel('feishu').discoverAutomation!
  const row = {meta_data:{message_id:'om_message',chat_id:'oc_source',is_p2p_chat:true}}
  const read = (guard=current) => discover(feishu.accountId,['direct'],Date.now()-5000,null,guard)
  for (const item of [{display_info:'!swarm'}, {meta_data:{...row.meta_data,is_p2p_chat:false}}]) {
    ack(feishu.auth)
    ack(feishu.page([item]))
    await expect(read()).rejects.toThrow()
  }
  expect(transport).toHaveBeenCalledTimes(4)
  for (const item of [{chat_id:'oc_other',message_id:'om_message'},{chat_id:'oc_source',message_id:'om_other'}]) {
    ack(feishu.auth)
    ack(feishu.page([row]))
    ack({code:0,data:{items:[item]}})
    await expect(read()).rejects.toThrow()
  }
  ack(feishu.auth)
  ack(feishu.page([row]))
  await expect(read(vi.fn(current).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('revoked')))).rejects.toThrow('revoked')
  expect(transport).toHaveBeenCalledTimes(12)
})
