import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { createFeishuContextChannel, createSlackContextChannel } from '../src/human/index.js'
import { createHostContext } from '../../../apps/host/src/context/index.js'

const syncSecond = 20_000 * 86_400
const slack = { adapterId: 'slack', accountId: 'T01:W02', channelId: 'C03' }
const feishu = { adapterId: 'feishu', accountId: 'ou_owner', channelId: 'oc_room' }
const transport = vi.fn<typeof fetch>()
const ack = (data: unknown) => transport.mockResolvedValueOnce(Response.json(data))
const current = async () => {}
const live = { automation: true }
const now = syncSecond * 1000
let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'human-automation-'))
  writeFileSync(join(directory, 'slack-user-token'), 'xoxp-first', { mode: 0o600 })
  writeFileSync(join(directory, 'feishu-user-token'), 'feishu-demo', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE', undefined)
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  vi.stubGlobal('fetch', transport.mockReset())
  vi.spyOn(Date, 'now').mockReturnValue(now)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true })
})

const sender = { id: 'ou_peer', id_type: 'open_id', sender_type: 'user' }
const atMe = { id: feishu.accountId, id_type: 'open_id' }
function feishuPage(rows: object[]) {
  ack({ code: 0, data: { open_id: feishu.accountId } })
  const items = rows.map((row, i) => ({
    chat_id: feishu.channelId, message_id: 'om_' + i, msg_type: 'text', sender,
    create_time: String(now - 2000 + i), body: { content: '{"text":"@ou_owner"}' }, ...row
  }))
  ack({ code: 0, data: { items, has_more: false } })
}
function slackPage(rows: object[]) {
  ack({ ok: true, team_id: 'T01', user_id: 'W02' })
  const messages = rows.map((row, i) => ({
    type: 'message', ts: String(syncSecond - 2) + '.' + String(i).padStart(6, '0'), user: 'U10', text: '<@W02>', ...row
  })).reverse()
  ack({ ok: true, messages, has_more: false })
}

async function check(channel: UserContextChannel, source: ContextSource) {
  const recheck = vi.fn(current)
  const page = await channel.collect(source, null, recheck, undefined, live)
  expect(page.automationIssue).toBeUndefined()
  expect(recheck).toHaveBeenCalledTimes(2)
  return page.events.map(event => parseContextSignal(event).automationEvent)
}

it('uses native Feishu user identities and group mentions, never rendered text, system, self, edit or withdrawal', async () => {
  feishuPage([
    {}, { mentions: [atMe], update_time: String(now - 1999) },
    { mentions: [{ ...atMe, id_type: 'user_id' }] }, { mentions: [sender] },
    { sender: { ...sender, id: feishu.accountId } }, { sender: { ...sender, sender_type: 'app' } },
    { sender: { ...sender, open_bot_id: 'bot' } }, { sender: { id: sender.id } },
    { sender: { ...sender, id_type: 'union_id' } }, { sender: { ...sender, id: 'on_wrong' } },
    { deleted: true }, { updated: true }, { update_time: String(now - 1) }, { msg_type: 'system' }
  ])
  ack({ code: 0, data: { chat_mode: 'topic' } })
  expect(await check(createFeishuContextChannel(directory), feishu)).toEqual([
    'group', 'mention', 'group', 'group', ...Array(10).fill(undefined)
  ])
  expect(transport.mock.calls.map(([path]) => new URL(String(path)).pathname)).toEqual([
    '/open-apis/authen/v1/user_info', '/open-apis/im/v1/messages', '/open-apis/im/v1/chats/oc_room'
  ])
})

it('uses authored Slack user elements and excludes app users, bots, self, edits and service messages', async () => {
  const user = { type: 'user', user_id: 'W02' }
  const part = { type: 'rich_text_section', elements: [user] }
  const rich = (element: unknown) => ({ blocks: [{ type: 'rich_text', elements: [element] }] })
  slackPage([
    {}, rich(part), rich({ type: 'rich_text_list', elements: [part] }), rich({ ...part, type: 'rich_text_quote' }),
    rich({ ...part, elements: [{ ...user, user_id: 'U04' }] }), { bot_id: 'B01' }, { bot_profile: {} },
    { app_id: 'A01' }, { user: 'W02' }, { user: 'USLACKBOT' }, { subtype: 'channel_join' },
    { edited: { ts: `${syncSecond - 1}.000000` } }, { subtype: 'bot_message' }, { user: undefined, bot_id: 'B02' }
  ])
  ack({ ok: true, channel: { id: slack.channelId, is_channel: true, is_im: false } })
  expect(await check(createSlackContextChannel(directory), slack)).toEqual([
    'group', 'mention', 'mention', 'group', 'group', ...Array(9).fill(undefined)
  ])
  expect(String(transport.mock.calls[2]![0])).toBe('https://slack.com/api/conversations.info?channel=C03')
})

it('preserves authored user references for history and keeps text-only references out of triggers', async () => {
  const section = {type:'rich_text_section',elements:[{type:'user',user_id:'W02'},{type:'user',user_id:'U04'}]}
  const rows = [
    {text:'fallback',blocks:[{type:'rich_text',elements:[section]}]},
    {text:'<@W02>',blocks:[{type:'rich_text',elements:[{type:'rich_text_list',elements:[section]}]}]},
    {text:'<@W02>'}
  ]
  const channel = createSlackContextChannel(directory)
  for (const options of [undefined,live]) {
    slackPage(rows)
    if (options) ack({ok:true,channel:{id:slack.channelId,is_channel:true}})
    const page = await channel.collect(slack,null,current,undefined,options)
    expect(page.events.map(item=>item.mentions)).toEqual([['W02','U04'],['W02','U04'],['W02']])
    expect(page.events.map(item=>item.automationEvent)).toEqual(options ? ['mention','mention','group'] : Array(3).fill(undefined))
  }
  expect(transport).toHaveBeenCalledTimes(5)
})

it('retains unresolved and broadcast mentions without inferring a personal Slack trigger', async () => {
  const rich = (...elements: object[]) => ({ text:'fallback', blocks:[{type:'rich_text',elements:[
    {type:'rich_text_section',elements}
  ]}] })
  const missing = { type:'user' }
  const user = { type:'user',user_id:'W02' }
  const rows = [
    rich(missing), rich({type:'broadcast',range:'here'}), rich({type:'usergroup',usergroup_id:'S04'}),
    {text:'<!here>'}, {text:'<!channel|channel>'}, {text:'<!everyone>'}, {text:'<!subteam^S04|@team>'},
    {text:'<@|unresolved>'}, {text:'<@missing>'}, rich(missing, user), {text:'<!here> <@W02>'},
    {text:'<!date^1234^{date}|tomorrow> <#C03> @here'}, rich({type:'user',user_id:'wrong'})
  ]
  const channel = createSlackContextChannel(directory)
  for (const options of [undefined, live]) {
    slackPage(rows)
    if (options) ack({ok:true,channel:{id:slack.channelId,is_channel:true}})
    const page = await channel.collect(slack,null,current,undefined,options)
    expect(page.events.map(event=>event.mentions)).toEqual([...Array(9).fill([]),['W02'],['W02'],undefined,[]])
    expect(page.events.map(event=>event.automationEvent)).toEqual(rows.map((_, i) =>
      options ? i === 9 ? 'mention' : 'group' : undefined))
  }
  expect(transport).toHaveBeenCalledTimes(5)
})

it('withholds native mentions from both Main summaries and group-rule hits when fallback text omits them', async()=>{
  const target = {spaceId:'space',zoneId:'home',expectedResource:{hostId:'local',workspaceId:'motes',workspacePath:'/homes'}}
  const person = {assertCurrent:current}
  const snapshot = {hostId:'local',sessionId:'main',displayWorkspaceId:'space',groupId:'group',tabId:'tab',regionId:'region'}
  const path = join(directory,'context.sqlite')
  const host = createHostContext({
    path,configurationPath:join(directory,'configuration.json'),
    channels:[createSlackContextChannel(directory)],agentAudience:async()=>({assertOwnAgent:current}),
    main:{assertCurrent:current,async readCurrentMoteMain(home) {
      return {target:home,identity:{hostId:'local',moteId:'mote'},status:'ready',current:snapshot,
        roleRevision:'original',documentRevision:null,resource:null,issue:null}
    }}
  })
  try {
    const ref = {subscriptionId:'first'}
    vi.mocked(Date.now).mockReturnValue(now-3000)
    await host.owner.call('context.subscribe',{...ref,userId:'local',target,source:slack,scope:{read:'summary'}},person)
    await host.automationHooks.call('automation.hook',{...ref,target,enabled:true,
      rule:{event:'group',thread:'reuse',prompt:'Review',debounceMs:0,maxWaitMs:30000,revision:0}},person)
    // An older shared collector stored the same body but missed its broadcast.
    const old = { id:String(syncSecond - 2)+'.000000', kind:'text', senderId:'U10', at:now-2000, text:'<!channel>' }
    const db = new DatabaseSync(path)
    try {
      db.prepare('INSERT INTO signals(seq,source,native,data) VALUES (1,?,?,?)')
        .run(JSON.stringify(slack),old.id,JSON.stringify(old))
    } finally { db.close() }
    const threads = {dispatch:vi.fn(),isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
    host.runner.start({threads,resource:async()=>({path:'/homes'})})
    vi.mocked(Date.now).mockReturnValue(now)
    slackPage([{text:old.text,user_profile:{display_name:'New label'}}, {text:'ordinary text'},
      {text:'private fallback',blocks:[{type:'rich_text',elements:[
      {type:'rich_text_section',elements:[{type:'user',user_id:'W02'}]}
    ]}]}, {text:'unresolved',blocks:[{type:'rich_text',elements:[
      {type:'rich_text_section',elements:[{type:'user',user_id:''}]}
    ]}]}])
    ack({ok:true,channel:{id:slack.channelId,is_channel:true}})
    await host.runner.poll()
    const caller = {...person,agent:{agentSessionId:'main',hostId:'local'}}
    const events = await host.owner.call('context.events',ref,caller)
    const history = await host.automationHooks.call('automation.history',{target,from:0,to:now+1},person)
    expect(history.events).toMatchObject([{execution:{event:'group',count:4}}])
    const hits = await host.automationHooks.call('automation.hits',{target,receiptId:history.events[0]!.id},person)
    expect.soft(events.events.map(item=>item.text)).toEqual(['','ordinary text','',''])
    expect(hits.items.map(item=>item.preview)).toEqual([undefined,'ordinary text',undefined,undefined])
    expect(hits.items[0]?.issue).toMatch(/withheld/i)
    const reader = new DatabaseSync(path)
    try {
      const stored = reader.prepare('SELECT seq,data FROM signals WHERE native=?').get(old.id)
      expect(stored?.seq).toBe(1)
      expect(JSON.parse(String(stored?.data))).toEqual({ ...old, mentions:[] })
    } finally { reader.close() }
    expect(transport).toHaveBeenCalledTimes(3)
  } finally {host.close()}
})

it('requires native direct mode, and on Slack also the exact peer', async () => {
  feishuPage([{ mentions: [atMe] }])
  ack({ code: 0, data: { chat_mode: 'p2p' } })
  expect(await check(createFeishuContextChannel(directory), feishu)).toEqual(['direct'])
  slackPage([{}])
  ack({ ok: true, channel: { id: 'D03', is_im: true, user: 'U10' } })
  expect(await check(createSlackContextChannel(directory), { ...slack, channelId: 'D03' })).toEqual(['direct'])
})

it.each([
  { id: 'C03', is_channel: true, is_archived: true }, { id: 'C04', is_channel: true }, { id: 'C03' }, { id: 'C03', is_im: true, user: 'U11' },
  { id: 'C03', is_im: true, user: 'U10', is_channel: true }
])('keeps Slack history without granting a trigger for ambiguous metadata %o', async channel => {
  slackPage([{}])
  ack({ ok: true, channel })
  const page = await createSlackContextChannel(directory).collect(slack, null, current, undefined, live)
  expect(page.automationIssue).toMatch(/Slack/)
  expect(page.events[0]?.text).toBe('<@W02>')
  expect(page.events[0]).not.toHaveProperty('automationEvent')
})

it.each([{ chat_mode: 'group', chat_id: 'oc_other' }, { chat_type: 'private' },
  { chat_mode: 'group', chat_status: 'dissolved' }])('does not guess a Feishu channel from %o', async data => {
  feishuPage([{}])
  ack({ code: 0, data })
  const page = await createFeishuContextChannel(directory).collect(feishu, null, current, undefined, live)
  expect(page.automationIssue).toMatch(/Feishu/)
  expect(page.events[0]).not.toHaveProperty('automationEvent')
})

it('isolates a Slack rate limit on metadata from history and resumes after the native delay', async () => {
  const adapter = createSlackContextChannel(directory)
  slackPage([{}])
  transport.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '30' } }))
  const denied = await adapter.collect(slack, null, current, undefined, live)
  expect(denied.automationIssue).toMatch(/rate-limiting/)
  slackPage([{}])
  const blocked = await adapter.collect(slack, null, current, undefined, live)
  expect(blocked.events).toHaveLength(1)
  expect(blocked.automationIssue).toBe(denied.automationIssue)
  expect(transport).toHaveBeenCalledTimes(5)
  vi.mocked(Date.now).mockReturnValue(now + 30_000)
  slackPage([{}])
  ack({ ok: true, channel: { id: slack.channelId, is_channel: true } })
  expect(await check(adapter, slack)).toEqual(['group'])
})

for (const [source, open, page, size] of [
  [slack, createSlackContextChannel, slackPage, 15], [feishu, createFeishuContextChannel, feishuPage, 50]
] as const) {
  it(source.adapterId + ' preserves history on insufficient access and checks authority before a metadata read', async () => {
    const adapter = open(directory)
    page([{}])
    ack({ ok: false, code: 403, error: 'missing_scope', msg: 'private' })
    const result = await adapter.collect(source, null, current, undefined, live)
    expect(result.events).toHaveLength(1)
    expect(result.events[0]).not.toHaveProperty('automationEvent')
    expect(result.automationIssue).toMatch(/access/)
    expect(result.automationIssue).not.toContain('private')
    page([{}])
    const revoke = vi.fn(current).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('revoked'))
    await expect(adapter.collect(source, null, revoke, undefined, live)).rejects.toThrow('revoked')
    expect(transport).toHaveBeenCalledTimes(5)
  })

  it(source.adapterId + ' makes at most one extra read per candidate page, none for unrelated traffic or backfills', async () => {
    const adapter = open(directory)
    const rows = Array(size).fill({})
    const cursor = adapter.openWindow!(source, null, { from: now - 3000, to: now })
    for (const options of [undefined, live]) {
      page(rows)
      const result = await adapter.collect(source, options ? cursor : null, current, undefined, options)
      expect(result.events).toHaveLength(size)
      expect(result.events.every(event => !event.automationEvent)).toBe(true)
      expect(result.automationIssue).toBeUndefined()
    }
    const self = { user: 'W02', sender: { ...sender, id: feishu.accountId } }
    page(Array(size).fill(self))
    const ignored = await adapter.collect(source, null, current, undefined, live)
    expect(ignored.events).toHaveLength(size)
    expect(ignored.automationIssue).toBeUndefined()
    expect(ignored.events.every(event => !event.automationEvent)).toBe(true)
    expect(transport).toHaveBeenCalledTimes(6)
    for (const count of [1, size]) {
      page(rows.slice(0, count))
      ack({ ok: true, channel: { id: slack.channelId, is_mpim: true }, code: 0, data: { chat_mode: 'group' } })
      expect(await check(adapter, source)).toEqual(Array(count).fill('group'))
    }
    // Hold useful work at one peer event as unrelated traffic fills the rest of the page.
    page([{}, ...Array(size - 1).fill(self)])
    ack({ ok: true, channel: { id: slack.channelId, is_channel: true }, code: 0, data: { chat_mode: 'group' } })
    expect(await check(adapter, source)).toEqual(['group', ...Array(size - 1).fill(undefined)])
    expect(transport).toHaveBeenCalledTimes(15)
  })
}

it('rejects unknown and impossible automation facts at the Core protocol boundary', () => {
  const event = { id: 'm', kind: 'text', senderId: 's', at: 1, text: '', automationEvent: 'group' }
  for (const patch of [{ automationEvent: 'text' }, { deleted: true }, { retained: 'metadata' },
    { updatedAt: 2 }, { updatedAt: 1, updatedAtUs: 1001 }])
    expect(() => parseContextSignal({ ...event, ...patch })).toThrow()
})

it('freezes a live Feishu cut before a delayed first read and reopens the same millisecond boundary across pages', async () => {
  const open = () => createFeishuContextChannel(directory)
  const from = now - 2 * 86400000 + 222
  const first = open().openLiveWindow!(feishu, from)
  expect(transport).not.toHaveBeenCalled()
  const query = (index: number) => Object.fromEntries(new URL(String(transport.mock.calls[index]![0])).searchParams)
  const page = (at: number, has_more: boolean) => {
    ack({ code: 0, data: { open_id: feishu.accountId } })
    const items = [{ sender, msg_type: 'text', message_id: 'om_' + at, chat_id: feishu.channelId,
      create_time: String(at), body: { content: '{"text":"event"}' }, mentions: [atMe] }]
    ack({ code: 0, data: { has_more, items, page_token: 'next' } })
  }
  vi.mocked(Date.now).mockReturnValue(now + 5000)
  page(from - 1, true)
  const before = await open().collect(feishu, first, current, undefined, live)
  expect(before.events).toEqual([])
  expect(before.more).toBe(true)
  expect(transport).toHaveBeenCalledTimes(2)
  const bounds = { start_time: String(Math.floor(from / 1000)), end_time: String(now / 1000) }
  expect(query(1)).toMatchObject(bounds)
  expect(open().openWindow!(feishu, before.cursor)).toBe(first)
  page(from, false)
  ack({ code: 0, data: { chat_mode: 'group' } })
  const last = await open().collect(feishu, before.cursor, current, undefined, live)
  expect(last.events).toMatchObject([{ at: from, automationEvent: 'mention' }])
  expect(query(3)).toMatchObject({ ...bounds, page_token: 'next' })
  page(now + 1000, false)
  ack({ code: 0, data: { chat_mode: 'group' } })
  const next = await open().collect(feishu, last.cursor, current, undefined, live)
  expect(next.events).toMatchObject([{ at: now + 1000, automationEvent: 'mention' }])
  expect(query(6)).toMatchObject({ start_time: String(now / 1000 - 1), end_time: String(now / 1000 + 5) })
})

it('retains the Slack live cut through same-second retries without borrowing mentions from earlier rows', async () => {
  const open = () => createSlackContextChannel(directory)
  vi.mocked(Date.now).mockReturnValue(now + 448)
  for (const from of [-1, NaN, now + 449, now + 0.1]) expect(() => open().openLiveWindow!(slack, from)).toThrow()
  let cursor = open().openLiveWindow!(slack, now + 300)
  await expect(open().collect({ ...slack, channelId: 'C04' }, cursor, current, undefined, live)).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  for (const i of [0, 1]) {
    slackPage([
      { ts: `${syncSecond}.299999`, blocks: [{ type: 'rich_text', elements: [
        { type: 'rich_text_section', elements: [{ type: 'user', user_id: 'W02' }] }
      ] }] },
      { ts: `${syncSecond}.300000` }
    ])
    ack({ ok: true, channel: { id: slack.channelId, is_channel: true } })
    const result = await open().collect(slack, cursor, current, undefined, live)
    expect(result.events).toMatchObject([{ automationEvent: 'group', at: now + 300 }])
    const query = new URL(String(transport.mock.calls[3 * i + 1]![0])).searchParams
    expect(query.get('oldest')).toBe(`${syncSecond}.300000`)
    expect(query.get('latest')).toBe(`${syncSecond}.999999`)
    cursor = result.cursor
  }
})

it('accepts only fresh original Feishu commands and separates native broadcasts from direct mentions', async () => {
  const owner = { ...sender, id: feishu.accountId }
  const key = '@_user_1'
  const self = { ...atMe, key }
  const command = (text: string) => ({ sender: owner, mentions: [self], body: { content: JSON.stringify({ text }) } })
  const row = command('@_user_1 !swarm 评审')
  const post = { ...row, msg_type: 'post', body: { content: JSON.stringify({content:[[
    { tag:'at', user_id:key }, { tag:'text', text:' !review-2 note' }
  ]]}) } }
  const broadcast = { id: '', key: '@_all' }
  const rows = [
    row, command('@_user_1 ! 做点事'), post, { mentions: [broadcast] },
    { mentions: [broadcast, self] }, { body: { content: '{"text":"@_all"}' } },
    { ...row, sender }, { ...row, sender: { ...owner, open_bot_id: 'ou_bot' } },
    { ...row, updated: true }, { ...row, deleted: true }, { ...row, mentions: [] },
    { ...row, mentions: [{ ...self, id_type:'union_id' }] }, { ...row, mentions: [self, { ...self, id:'ou_other' }] },
    command('@_user_1 !帮忙'), command('@_user_1 !!'), command('> @_user_1 !'), command('@_user_1 ! @_user_1'),
    command('@_user_1 !swarm.'), command('@_user_1 !' + 'a'.repeat(33))
  ]
  feishuPage(rows)
  ack({ code:0, data:{chat_mode:'group'} })
  const channel = createFeishuContextChannel(directory)
  const page = await channel.collect(feishu, null, current, undefined, live)
  expect(page.events.map(item=>parseContextSignal(item).automationEvent)).toEqual([
    'command','command','command','broadcast','mention','group','mention', ...Array(rows.length - 7).fill(undefined)
  ])
  expect(page.events.slice(0,3).map(item=>item.automationKey)).toEqual(['!swarm','!','!review-2'])
  expect(transport).toHaveBeenCalledTimes(3)
  feishuPage(rows)
  const history = await channel.collect(feishu, null, current)
  expect(history.events.every(item=>!item.automationEvent && !item.automationKey)).toBe(true)
  expect(transport).toHaveBeenCalledTimes(5)
})

it('requires native Slack command and broadcast nodes in the authored section of the original', async () => {
  const speaker = { type:'user', user_id:'W02' }
  const all = { type:'broadcast', range:'channel' }
  const key = { type:'text', text:' !swarm 评审' }
  const rich = (...elements: object[]) => ({ blocks:[{ type:'rich_text',elements:[{ type:'rich_text_section',elements }] }] })
  const owner = { user:'W02', ...rich(speaker,key) }
  slackPage([
    owner, { ...owner, ...rich(speaker, { type:'text', text:'!' }) }, rich(all), rich({ ...all,range:'everyone' }),
    rich(all,speaker), rich({...all,range:'here'}), { text:'<!channel>' },
    { ...owner, app_id:'A01' }, { ...owner, edited:{ts:String(syncSecond-1)+'.000001'} },
    { user:'W02', text:'<@W02> !swarm' }, { ...owner, ...rich(speaker,{...key,style:{code:true}}) },
    { ...owner, ...rich({type:'text',text:'eg'},speaker,key) },
    { ...owner, blocks:[{ type:'rich_text',elements:[{ type:'rich_text_quote',elements:[speaker,key] }] }] },
    { ...owner, ...rich(speaker,{type:'text',text:' !'}, {type:'text',text:'untrusted'}) }
  ])
  ack({ok:true,channel:{id:slack.channelId,is_channel:true}})
  const page = await createSlackContextChannel(directory).collect(slack, null, current, undefined, live)
  expect(page.events.map(item=>parseContextSignal(item).automationEvent)).toEqual([
    'command','command','broadcast','broadcast','mention','group','group', ...Array(7).fill(undefined)
  ])
  expect(page.events.slice(0,2).map(item=>item.automationKey)).toEqual(['!swarm','!'])
  expect(transport).toHaveBeenCalledTimes(3)
})
