import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseContextMessageDetail, type ContextSignal } from '@agentmux/core'
import { createUserContextChannels } from '../src/human/index.js'

const cliSource = { adapterId: 'feishu-cli', accountId: 'lark:work:cli_app:ou_owner', channelId: 'oc_selected' }
const apiSource = { adapterId: 'feishu', accountId: 'ou_owner', channelId: 'oc_selected' }
const signal = new AbortController().signal
const current = async () => {}
const transport = vi.fn<typeof fetch>()
const reply = (data: unknown) => Response.json({ code: 0, data })
const user = () => reply({ open_id: apiSource.accountId })
const reaction = (reaction_type: string, count: unknown) => ({ reaction_type, count })
const counts = (message_id: string, ...reaction_count: unknown[]) => ({ message_id, reaction_count })
const details = (message_id: string, has_more: boolean, ...message_reaction_items: unknown[]) =>
  ({ message_id, has_more, message_reaction_items })
const item = (emoji_type: string, reaction_id: string, operator_id: string, operator_type = 'user') =>
  ({ emoji_type, reaction_id, operator: { operator_id, operator_type } })
let dir: string

// Execute the real local user connector against a private executable and profile.
const fixture = `#!${process.execPath}
const fs = require('node:fs')
process.chdir(process.env.LARKSUITE_CLI_CONFIG_DIR)
const args = process.argv.slice(2)
const body = fs.readFileSync(0, 'utf8')
const input = JSON.parse(fs.readFileSync('input', 'utf8'))
fs.appendFileSync('calls',JSON.stringify({args,body})+'\\n')
const print = value => console.log(JSON.stringify(value))
if (args[0] === 'whoami') print({ identity:'user', identitySource:'flag', available:true, profile:'work',
  appId:'cli_app', brand:'lark', onBehalfOf:{openId:input.switched && fs.existsSync('switched') ? 'ou_other' : 'ou_owner'} })
else if (args[0] === 'api' && args[1] === 'GET' && args[2] === '/open-apis/authen/v1/user_info')
  print({ok:true, identity:'user', data:{open_id:input.openId ?? 'ou_owner'}})
else if (args[0] === 'api' && args[1] === 'GET' && args[2].startsWith('/open-apis/im/v1/')) {
  if (input.switched) fs.writeFileSync('switched', '')
  if (input.changed) fs.writeFileSync('config.json', 'replacement')
  const data = input.resources?.[args[2]]
  if (!data) process.exit(4)
  print({ok:true, identity:input.identity ?? 'user', data})
}
else if (args.slice(0,3).join(' ') === 'im reactions batch_query') {
  if (input.denied) process.exit(3)
  if (input.switched) fs.writeFileSync('switched', '')
  if (input.changed) fs.writeFileSync('config.json', 'replacement')
  if (input.unavailable) process.exit(4)
  const first = JSON.parse(body).queries[0].message_id
  print({ok:true, identity:input.identity ?? 'user', data:input.pages?.[first] ?? {}})
} else process.exit(9)`
const configure = (input: unknown) => writeFile(join(dir, 'input'), JSON.stringify(input))
const calls = async () => (await readFile(join(dir, 'calls'), 'utf8')).trim().split('\n')
  .map(line => JSON.parse(line) as { args: string[]; body: string })
const channel = (id: string) => createUserContextChannels(dir).find(entry => entry.adapterId === id)!
const cli = () => channel(cliSource.adapterId)
const oauth = () => channel(apiSource.adapterId)

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'amux-user-reaction-'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR', dir)
  vi.stubEnv('PATH', dir)
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  vi.stubGlobal('fetch', transport.mockReset())
  await writeFile(join(dir, 'config.json'), '{}')
  await writeFile(join(dir, 'lark-cli'), fixture, { mode: 0o700 })
  await writeFile(join(dir, 'feishu-user-token'), 'fixture-token', { mode: 0o600 })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

it('queries only requested original messages in authenticated CLI batches and keeps totals independent of operator samples', async () => {
  const ids = Array.from({ length: 50 }, (_, index) => 'om_' + index)
  await configure({ pages: {
    om_0: {
      success_msg_reaction_counts: [counts('om_20'), counts('om_4'), counts('om_2'), counts('om_unrequested'),
        counts('om_0', reaction('THUMBSUP', '47'), reaction('NewSticker', '2'), reaction('HEART', '1'))],
      success_msg_reaction_details: [
        details('om_0', true, item('THUMBSUP', 'r1', 'ou_owner'), item('NewSticker', 'r2', 'ou_other'),
          item('HEART', 'r3', 'ou_owner', 'app')),
        details('om_1', false), details('om_3', true)
      ],
      fail_msg_reaction_details: [{ message_id: 'om_2', fail_reason: 'no_permission' }]
    },
    om_20: { success_msg_reaction_counts: [counts('om_20', reaction('DONE', '1'))] },
    om_40: { success_msg_reaction_counts: [counts('om_49')] }
  } })
  const reader = cli()
  expect(reader.capabilities).toContain('message-reactions')
  expect(reader.send).toBeUndefined()
  const result = await reader.messageReactions!(cliSource, [...ids, 'om_0', 'omt_not_a_message', ''], current, signal,
    new Map([['ou_owner','Sam'], ['ou_other','Casey']]))
  expect(result).toEqual([
    { messageId: 'om_0', reactions: [
      { key: 'THUMBSUP', label: 'THUMBSUP', emoji: '👍', count: 47, self: true, names: ['Sam'] },
      { key: 'NewSticker', label: 'NewSticker', count: 2, names: ['Casey'] },
      { key: 'HEART', label: 'HEART', emoji: '❤️', count: 1 }
    ] },
    { messageId: 'om_1', reactions: [] }, { messageId: 'om_4', reactions: [] },
    { messageId: 'om_20', reactions: [{ key: 'DONE', label: 'DONE', emoji: '✅', count: 1 }] },
    { messageId: 'om_49', reactions: [] }
  ])
  const log = await calls()
  expect(log.slice(0, 2).map(({ args }) => args[0])).toEqual(['whoami', 'api'])
  expect(log.slice(2).map(({ args }) => args[0]).sort()).toEqual(['im', 'im', 'im', 'whoami', 'whoami', 'whoami'])
  for (const { args } of log) {
    expect(args[args.indexOf('--as') + 1]).toBe('user')
    expect(args[args.indexOf('--profile') + 1]).toBe('work')
    expect(args.join(' ')).not.toContain('om_')
  }
  const batches = log.filter(({ args }) => args[0] === 'im')
  expect(batches.map(({ body }) => JSON.parse(body))).toEqual(expect.arrayContaining(
    [ids.slice(0, 20), ids.slice(20, 40), ids.slice(40)].map(page =>
      ({ queries: page.map(message_id => ({ message_id })), page_size_per_message: 10 }))))
  for (const { args } of batches) {
    expect(args[args.indexOf('--data') + 1]).toBe('-')
    expect(JSON.parse(args[args.indexOf('--params') + 1]!)).toEqual({ user_id_type: 'open_id' })
  }
  expect(transport).not.toHaveBeenCalled()
})

it('uses the original OAuth account for a read-only POST and derives counts only from complete unique records', async () => {
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({ success_msg_reaction_details: [
    details('om_complete', false, item('Fire', 'r1', 'ou_author'), item('Fire', 'r2', 'ou_owner')),
    details('om_duplicate', false, item('Fire', 'r1', 'ou_author'), item('Fire', 'r1', 'ou_author')),
    details('om_partial', true, item('Fire', 'r2', 'ou_owner')),
    { message_id: 'om_missing', message_reaction_items: [] }
  ] }))
  const reader = oauth()
  expect(reader.capabilities).toContain('message-reactions')
  const ids = ['om_complete', 'om_duplicate', 'om_partial', 'om_missing']
  expect(await reader.messageReactions!(apiSource, ids, current, signal,
    new Map([['ou_owner','Avery'], ['ou_author','bad\nname']]))).toEqual([
    { messageId: 'om_complete', reactions: [{ key: 'Fire', label: 'Fire', emoji: '🔥', count: 2, self: true, names: ['Avery'] }] }
  ])
  expect(transport).toHaveBeenCalledTimes(2)
  expect(transport.mock.calls[0]![0]).toBe('https://open.feishu.cn/open-apis/authen/v1/user_info')
  const [endpoint, options] = transport.mock.calls[1]!
  expect(endpoint).toBe('https://open.feishu.cn/open-apis/im/v1/messages/reactions/batch_query?user_id_type=open_id')
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: 'Bearer fixture-token' } })
  expect(JSON.parse(options!.body as string)).toEqual({ queries: ids.map(message_id => ({ message_id })), page_size_per_message: 10 })
})

it('limits concurrent native reads, settles every batch and preserves confirmed siblings of transient failures', async () => {
  let active = 0, peak = 0
  transport.mockResolvedValueOnce(user()).mockImplementation(async (_url, options) => {
    const first = JSON.parse(options!.body as string).queries[0].message_id
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    if (first === 'om_20') throw Error('unavailable')
    return reply({ success_msg_reaction_counts: [counts(first)] })
  })
  const ids = Array.from({ length: 61 }, (_, index) => 'om_' + index)
  expect(await oauth().messageReactions!(apiSource, ids, current, signal)).toEqual(
    ['om_0', 'om_40', 'om_60'].map(messageId => ({ messageId, reactions: [] })))
  expect(transport).toHaveBeenCalledTimes(5)
  expect({ active, peak }).toEqual({ active: 0, peak: 3 })
})

it('rejects the whole observation when the original account loses permission or a read is cancelled', async () => {
  const ids = Array.from({ length: 21 }, (_, index) => 'om_' + index)
  const controller = new AbortController()
  const success = () => reply({ success_msg_reaction_counts: [counts('om_0')] })
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(success()).mockResolvedValueOnce(Response.json({ code: 99991672 }))
  await expect(oauth().messageReactions!(apiSource, ids, current, signal)).rejects
    .toMatchObject({ code: 'FEISHU_CONTEXT_PERMISSION_DENIED' })
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(success()).mockImplementationOnce(async () => {
    controller.abort(Error('cancelled'))
    return reply({ success_msg_reaction_counts: [counts('om_20')] })
  })
  await expect(oauth().messageReactions!(apiSource, ids, current, controller.signal)).rejects.toThrow('cancelled')
})

it('isolates conflicting observations and never interprets invalid or absent results as removals', async () => {
  const rows = [counts('om_ok', reaction('SMILE', 1)), counts('om_twice'), counts('om_twice'),
    counts('om_key', reaction('X', 1), reaction('X', 2)), counts('om_overflow', reaction('X', '9007199254740992')),
    counts('om_decimal', reaction('X', '1.5')), counts('om_zero', reaction('X', 0)), counts('om_empty', reaction('', 1)),
    counts('om_unsafe', reaction('future\u202e', 1)), counts('om_long', reaction('A'.repeat(65), '1')),
    counts('om_full', ...Array.from({ length: 33 }, (_, i) => reaction('type_' + i, '1'))),
    counts('om_conflict'), counts('om_incomplete'), counts('om_bad_empty'), counts('om_valid_total', reaction('OK', '1'))]
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({ success_msg_reaction_counts: rows,
    success_msg_reaction_details: [details('om_conflict', false, item('SMILE', 'r1', 'ou_other')), details('om_incomplete', true),
      { message_id: 'om_bad_empty', message_reaction_items: 42 }, details('om_valid_total', true, {})] }))
  expect(await oauth().messageReactions!(apiSource, [...rows.map(row => row.message_id), 'om_absent'], current, signal)).toEqual([
    { messageId: 'om_ok', reactions: [{ key: 'SMILE', label: 'SMILE', emoji: '🙂', count: 1 }] },
    { messageId: 'om_valid_total', reactions: [{ key: 'OK', label: 'OK', emoji: '👌', count: 1 }] }
  ])
})

it.each([
  [{ changed: true, unavailable: true }, 'FEISHU_CLI_ACCOUNT_MISMATCH'], [{ switched: true }, 'FEISHU_CLI_ACCOUNT_MISMATCH'],
  [{ changed: true }, 'FEISHU_CLI_ACCOUNT_MISMATCH'], [{ openId: 'ou_other' }, 'FEISHU_CLI_ACCOUNT_MISMATCH'],
  [{ identity: 'bot' }, 'FEISHU_CLI_READ_UNCONFIRMED'], [{ denied: true }, 'FEISHU_CLI_ACCESS_UNCONFIRMED']
] as const)('discards a CLI result under %o and keeps the independently authorized account available', async (input, code) => {
  await configure(input)
  const reader = cli()
  await expect(reader.messageReactions!(cliSource, ['om_a'], current, signal)).rejects.toMatchObject({ code })
  if ('openId' in input) expect((await calls()).map(call => call.args[0])).toEqual(['whoami', 'api'])
  await configure({})
  expect(await reader.account(signal, cliSource.accountId)).toBe(cliSource.accountId)
})

it('keeps identity, cancellation and revocation checks on both sides of each native page', async () => {
  const reader = oauth()
  await expect(reader.messageReactions!({ ...apiSource, adapterId: 'feishu-cli' }, ['om_a'], current, signal))
    .rejects.toMatchObject({ code: 'FEISHU_CONTEXT_SOURCE_INVALID' })
  await expect(cli().messageReactions!({ ...cliSource, channelId: 'wrong' }, ['om_a'], current, signal))
    .rejects.toMatchObject({ code: 'FEISHU_CLI_SOURCE_INVALID' })
  await expect(reader.messageReactions!(apiSource, ['om_a'], current, AbortSignal.abort(Error('cancelled')))).rejects.toThrow('cancelled')
  expect(transport).not.toHaveBeenCalled()
  transport.mockResolvedValueOnce(reply({ open_id: 'ou_other' }))
  await expect(reader.messageReactions!(apiSource, ['om_a'], current, signal)).rejects.toMatchObject({ code: 'FEISHU_CONTEXT_ACCOUNT_MISMATCH' })
  expect(transport).toHaveBeenCalledTimes(1)
  transport.mockReset().mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({ success_msg_reaction_counts: [counts('om_0')] }))
  const guard = async () => { if (transport.mock.calls.length === 2) throw Error('revoked') }
  await expect(reader.messageReactions!(apiSource, ['om_0'], guard, signal)).rejects.toThrow('revoked')
  expect(transport).toHaveBeenCalledTimes(2)
})

const share = (id:string, nativeType:string, body:object):ContextSignal =>
  ({id, nativeType,kind:'other',senderId:'ou_owner',at:100,text:JSON.stringify(body)})
const bundle = share('om_bundle','merge_forward',{content:'Merged and Forwarded Message'})
const group = share('om_chat','share_chat',{chat_id:'oc_shared'})
const header = {message_id:bundle.id,chat_id:apiSource.channelId,create_time:'100',
  msg_type:'merge_forward',sender:{id:'ou_owner'},body:{content:bundle.text}}
const child = (message_id:string, msg_type:string, data:object) => ({
  upper_message_id:bundle.id,message_id,msg_type,create_time:'50',sender:{id:'ou_sender',sender_name:'小林'},
  body:{content:JSON.stringify(data)}
})
const children = [
  {...child('om_text','text',{text:'请 @_user_1 核查'}), mentions:[{key:'@_user_1',id:'ou_review',name:'小赵'}]},
  child('om_card','interactive',{header:{title:{tag:'plain_text',content:'进度'}},body:{elements:[
    {tag:'button',text:{tag:'plain_text',content:'查看'},value:{url:'https://private.invalid'}}]}}),
  child('om_image','image',{image_key:'img_hidden'}),
  child('om_group','share_chat',{chat_id:'oc_nested'}),
  child('om_columns','interactive',{elements:[{tag:'column_set',columns:['左','右'].map(content =>
    ({tag:'column',elements:[{tag:'plain_text',content}]}))}]})
]
const resources = {
  '/open-apis/im/v1/messages/om_bundle':{items:[header,...children]},
  '/open-apis/im/v1/chats/oc_shared':{name:'产品组',chat_mode:'group',description:'private',members:['ou_other']}
}
const mentionEntry = {author:'小林',at:50,text:'请 @小赵 核查',parts:[
  {kind:'text',text:'请 '},{kind:'text',text:'@小赵',style:{role:'mention'}},{kind:'text',text:' 核查'}]}
const expected = [
  {messageId:bundle.id,presentation:{kind:'forward',total:5,entries:[
    mentionEntry, {author:'小林',at:50,text:'进度\n查看',card:{kind:'card',headerSize:1,actions:[{appearance:'default',index:2}]},
      parts:[{kind:'text',text:'进度',style:{role:'title'}},{kind:'text',text:'\n'},{kind:'text',text:'查看',style:{role:'action'}}]},
    {author:'小林',at:50,text:'[image]',parts:[{kind:'text',format:'literal',text:'Image not saved',style:{role:'note'}}]},
    {author:'小林',at:50,text:'Shared group',parts:[{kind:'text',text:'Shared group',style:{role:'title'}}]},
    {author:'小林',at:50,text:'左\n右',card:{kind:'card',headerSize:0},parts:[
      {kind:'columns',sizes:[1,1]},{kind:'text',text:'左'},{kind:'text',text:'右'}]}]}},
  {messageId:group.id,presentation:{kind:'chat',title:'产品组'}},
  {messageId:'om_second',presentation:{kind:'chat',title:'产品组'}}
]
const page = [bundle, group, {...group,id:'om_second'}]

it('reads native forward children and the referenced group once via the original CLI profile', async () => {
  await configure({ resources })
  const views = await cli().messageDetails!(cliSource, page, current, signal)
  expect(views.map(parseContextMessageDetail)).toEqual(expected)
  const invocations = await calls()
  const reads = invocations.filter(({args}) => args[2]?.startsWith('/open-apis/im/'))
  expect(reads.map(({args}) => args[2]).sort()).toEqual(Object.keys(resources).sort())
  for (const {args,body} of reads) {
    expect(args.slice(0,2)).toEqual(['api','GET'])
    expect(args[args.indexOf('--as') + 1]).toBe('user')
    expect(args[args.indexOf('--profile') + 1]).toBe('work')
    expect(JSON.parse(body)).toEqual(args[2]!.includes('/messages/')
      ? {card_msg_content_type:'user_card_content',with_sender_name:'true'} : {})
  }
  expect(invocations.filter(({args}) => args[0] === 'whoami')).toHaveLength(3)
  expect(transport).not.toHaveBeenCalled()
})

it('uses one pinned OAuth credential with fresh authorization before each detail GET', async () => {
  let guards = 0
  transport.mockResolvedValueOnce(user()).mockImplementation(async path => {
    expect(guards).toBeGreaterThanOrEqual(2)
    return reply(resources[new URL(String(path)).pathname as keyof typeof resources])
  })
  const views = await oauth().messageDetails!(apiSource, page, async () => { guards++ }, signal)
  expect(views.map(parseContextMessageDetail)).toEqual(expected)
  expect(guards).toBeGreaterThanOrEqual(4)
  expect(transport).toHaveBeenCalledTimes(3)
  for (const [url, options] of transport.mock.calls) {
    expect(options).toMatchObject({method:'GET', redirect:'error',headers:{authorization:'Bearer fixture-token'}})
    if (String(url).includes('/messages/')) expect(Object.fromEntries(new URL(String(url)).searchParams))
      .toEqual({card_msg_content_type:'user_card_content',with_sender_name:'true'})
  }
})

it('does not read contacts, nested IDs, other event types, detached data or non-full originals', async () => {
  const omitted:ContextSignal[] = [share('om_contact','share_user',{user_id:'ou_hidden'}),
    share('om_text','share_chat',{chat_id:'oc_visible',chat_name:'已知群'}),share('om_bad','share_chat',{chat_id:'oc_x/../x'}),
    {...bundle,id:'om_x?query'}, {...group,deleted:true}, {...bundle,retained:'metadata'},
    {...bundle,text:'broken'}, {...group, kind:'text'}, {...bundle,nativeType:'unknown'}]
  for (const [channel, source] of [[cli(),cliSource],[oauth(),apiSource]] as const) {
    expect([...omitted,bundle,group].filter(channel.needsMessageDetails!)).toEqual([bundle,group])
    expect(await channel.messageDetails!(source, omitted, current, signal)).toEqual([])
    expect(await channel.messageDetails!(source, [group,group], current, signal)).toEqual([])
    expect(await channel.messageDetails!(source, Array.from({length:51}, (_,i) => ({...group,id:'om_' + i})),
      current, signal)).toEqual([])
  }
  expect(transport).not.toHaveBeenCalled()
  await expect(calls()).rejects.toMatchObject({code:'ENOENT'})
})

it('checks the exact original and direct native parent, drops invalid siblings and never exposes unrelated messages', async () => {
  const wrong = child('om_other','text',{text:'unrelated'})
  const rows = [{...wrong,upper_message_id:'om_other_parent',parent_id:bundle.id},
    {...child('om_deleted','text',{text:'hidden'}),deleted:true},
    child('om_private','unknown',{content:'{"secret":true}'}),
    {...child('om_bad','text',{text:'private'}),body:{content:'broken'}},children[0]]
  for (const root of [undefined,{...header,chat_id:'oc_other'}, {...header,updated:true,update_time:'400'},
    {...header,sender:{id:'ou_impostor'}}, {...header,deleted:true},{...header,msg_type:'text'}]) {
    transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({items:[root,...rows]}))
    expect(await oauth().messageDetails!(apiSource, [bundle], current, signal)).toEqual([])
  }
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({items:[...rows,header]}))
    .mockResolvedValueOnce(reply({chat_id:'oc_other',name:'private'}))
  expect(await oauth().messageDetails!(apiSource, [bundle,group], current, signal)).toEqual([
    {messageId:bundle.id,presentation:{kind:'forward',total:4,truncated:true,
      entries:[mentionEntry]}}
  ])
})

it('bounds the entry count, text length and encoded forward byte size independently', async () => {
  for (const text of ['短', '😀'.repeat(2000)]) {
    const rows = Array.from({length:100}, (_,i) => child('om_'+i,'text',{text}))
    transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({items:[header,...rows]}))
    const [view] = await oauth().messageDetails!(apiSource, [bundle], current, signal)
    const detail = parseContextMessageDetail(view)
    expect(detail.presentation).toMatchObject({kind:'forward',total:100,truncated:true})
    if (detail.presentation.kind !== 'forward') throw Error('expected a forward')
    const {entries} = detail.presentation
    if (text.length === 1) expect(entries).toHaveLength(50)
    else {
      expect(entries.length).toBeGreaterThan(1)
      expect(entries.length).toBeLessThan(10)
      expect(entries[0]!.text).toEqual('😀'.repeat(1023) + '…')
    }
    expect(Buffer.byteLength(JSON.stringify(detail.presentation))).toBeLessThanOrEqual(32768)
  }
})

it('keeps successes on a missing group but rejects the observation on profile change or revocation', async () => {
  await configure({resources:{'/open-apis/im/v1/messages/om_bundle':resources['/open-apis/im/v1/messages/om_bundle']}})
  expect(await cli().messageDetails!(cliSource, page, current, signal)).toEqual(expected.slice(0,1))
  await configure({resources,switched:true})
  await expect(cli().messageDetails!(cliSource, page, current, signal)).rejects.toMatchObject({code:'FEISHU_CLI_ACCOUNT_MISMATCH'})
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply(resources['/open-apis/im/v1/messages/om_bundle']))
    .mockResolvedValueOnce(Response.json({code:99991672}))
  await expect(oauth().messageDetails!(apiSource, page, current, signal)).rejects.toMatchObject({code:'FEISHU_CONTEXT_PERMISSION_DENIED'})
  transport.mockReset().mockResolvedValueOnce(user())
  const guard = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(Error('revoked'))
  await expect(oauth().messageDetails!(apiSource, page, guard, signal)).rejects.toThrow('revoked')
  expect(transport).toHaveBeenCalledTimes(1)
})

it('settles bounded waves of unique group reads and stops on cancellation', async () => {
  const events = Array.from({length:8}, (_,i) => share('om_'+i,'share_chat',{chat_id:'oc_'+i}))
  let active = 0, peak = 0
  transport.mockResolvedValueOnce(user()).mockImplementation(async () => {
    peak = Math.max(peak,++active)
    await Promise.resolve()
    active--
    return reply({name:'小组'})
  })
  expect(await oauth().messageDetails!(apiSource, events, current, signal)).toHaveLength(8)
  expect(peak).toBe(3)
  const controller = new AbortController()
  transport.mockReset().mockResolvedValueOnce(user()).mockImplementation(async () => {
    controller.abort(Error('cancelled'))
    return reply({name:'hidden'})
  })
  await expect(oauth().messageDetails!(apiSource, events, current, controller.signal)).rejects.toThrow('cancelled')
  expect(transport.mock.calls.length).toBeLessThanOrEqual(4)
})

it('limits reaction names to eight distinct users per key without altering reported totals', async () => {
  const authors = new Map(Array.from({length:9},(_,i) => ['ou_'+i,'Name '+i]))
  const items = [...authors.keys()].map((id,i) => item('HEART','r'+i,id))
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({
    success_msg_reaction_counts:[counts('om_sample',reaction('HEART','30'))],
    success_msg_reaction_details:[details('om_sample',true,item('HEART','r9','ou_0'),...items)]
  }))
  expect(await oauth().messageReactions!(apiSource,['om_sample'],current,signal,authors)).toEqual([{
    messageId:'om_sample',reactions:[{key:'HEART',label:'HEART',emoji:'❤️',count:30,names:[...authors.values()].slice(0,8)}]
  }])
})

it('routes only exact user reaction actions and binds their continuation to the original ordered batch', async () => {
  const mine = { ...item('THUMBSUP','reaction-id','ou_owner'), action_time:String(fixtureEpoch(20023, 12800, 100)) }
  const pages = { success_msg_reaction_details:[
    { ...details('om_a',true, mine, item('DONE','app','ou_owner','app'),item('DONE','peer','ou_other')), page_token:'next' },
    details('om_b',false)
  ] }
  const ids = ['om_a','om_b']
  const expected = [{ id:'reaction-id', senderId:'ou_owner', parentId:'om_a', kind:'other', text:'',
    automationEvent:'reaction', automationKey:'THUMBSUP', at:fixtureEpoch(20023, 12800, 100) }]
  await configure({pages:{om_a:pages}})
  const first = await cli().reactionEvents!(cliSource, ids, null, current)
  expect(first.events).toEqual(expected)
  expect(first.more).toBe(true)
  expect(transport).not.toHaveBeenCalled()
  const initial = await calls()
  for (const changed of [[...ids].reverse(), ['om_a'], [...ids,'om_c']])
    await expect(cli().reactionEvents!(cliSource,changed,first.cursor,current)).rejects.toThrow()
  await expect(cli().reactionEvents!({...cliSource,channelId:'oc_other'},ids,first.cursor,current)).rejects.toThrow()
  expect(await calls()).toEqual(initial)
  await configure({pages:{om_a:{success_msg_reaction_details:[details('om_a',false)]}}})
  expect(await cli().reactionEvents!(cliSource,ids,first.cursor,current)).toEqual({events:[],more:false,cursor:null})
  const last = (await calls()).filter(call=>call.args[1]==='reactions').at(-1)!
  expect(JSON.parse(last.body).queries).toEqual([{message_id:'om_a',page_token:'next'}])
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply(pages))
  expect((await oauth().reactionEvents!(apiSource,ids,null,current)).events).toEqual(expected)
  expect(transport).toHaveBeenCalledTimes(2)
  expect(transport.mock.calls[1]![1]?.method).toBe('POST')
  expect(String(transport.mock.calls[1]![0])).toMatch(/reactions\/batch_query\?user_id_type=open_id$/u)
})

it('never infers a fresh user reaction from totals, an unverified operator or a failed read', async () => {
  const mine = { ...item('DONE','reaction-id','ou_owner'), action_time:String(fixtureEpoch(20023, 12800, 100)) }
  for (const data of [
    { success_msg_reaction_counts:[counts('om_a',reaction('DONE',1))] },
    { success_msg_reaction_details:[details('om_a',false,{...mine,action_time:undefined})] },
    { success_msg_reaction_details:[details('om_a',false,{...mine,reaction_id:undefined})] },
    { success_msg_reaction_details:[details('om_a',true,mine)] },
    { success_msg_reaction_details:[details('om_other',false,mine)] },
    { success_msg_reaction_details:[details('om_a',false,mine)],fail_msg_reaction_details:[{message_id:'om_a'}] }
  ]) {
    transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply(data))
    await expect(oauth().reactionEvents!(apiSource,['om_a'],null,current)).rejects.toThrow()
  }
  const ids = Array.from({length:20},(_,i)=>'om_'+i)
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({
    success_msg_reaction_details:ids.map(id=>details(id,false,{...mine,reaction_id:'id_'+id}))
  }))
  expect((await oauth().reactionEvents!(apiSource,ids,null,current)).events).toHaveLength(20)
  const before = transport.mock.calls.length
  await expect(oauth().reactionEvents!(apiSource,[...ids,'om_excess'],null,current)).rejects.toThrow()
  await expect(oauth().reactionEvents!(apiSource,ids,null,async()=>{throw Error('revoked')})).rejects.toThrow('revoked')
  expect(transport).toHaveBeenCalledTimes(before)
})

it('keeps exact actions while marking unavailable originals unconfirmed, even when no action was observed', async () => {
  const action = { ...item('DONE','current','ou_owner'), action_time:String(fixtureEpoch(20023, 12800, 100)) }
  const failed = {message_id:'om_b',fail_reason:'no_permission'}
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({
    success_msg_reaction_details:[details('om_a',false,action)], fail_msg_reaction_details:[failed]
  }))
  const mixed = await oauth().reactionEvents!(apiSource,['om_a','om_b'],null,current)
  expect(mixed.events.map(event=>event.id)).toEqual(['current'])
  expect(mixed.automationWarning).toMatch(/access/)
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({fail_msg_reaction_details:[failed]}))
  const unknown = await oauth().reactionEvents!(apiSource,['om_b'],null,current)
  expect(unknown.events).toEqual([])
  expect(unknown.automationWarning).toMatch(/access/)
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({success_msg_reaction_details:[details('om_b',false)]}))
  expect(await oauth().reactionEvents!(apiSource,['om_b'],null,current)).toEqual({events:[],cursor:null,more:false})
})

it('keeps verified forwarded cards, tables, local replies and nested entries identical across both transports', async () => {
  const parent = child('om_outer','merge_forward',{title:'Design notes',messages:[{text:'private'}]})
  const note = {...child('om_note','post',{content:[
    [{tag:'a',text:'Spec',href:'https://example.org/spec'},{tag:'img',image_key:'img_private'}],
    [{tag:'table',columns:[{name:'progress'}],rows:[{progress:'ready',private:'hidden'}]}]
  ]}),parent_id:'om_text'}
  const inside = {...child('om_inner','text',{text:'Nested'}),upper_message_id:'om_outer',parent_id:'om_text'}
  const detached = {...child('om_other','text',{text:'private'}),upper_message_id:'om_card'}
  const items = [header,children[0],note,children[1],inside,parent,detached]
  await configure({resources:{'/open-apis/im/v1/messages/om_bundle':{items}}})
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({items}))
  const a = await cli().messageDetails!(cliSource,[bundle],current,signal)
  const b = await oauth().messageDetails!(apiSource,[bundle],current,signal)
  expect(a).toEqual(b)
  expect(transport).toHaveBeenCalledTimes(2)
  expect((await calls()).filter(({args}) => args[2]?.startsWith('/open-apis/im/'))).toHaveLength(1)
  const view = parseContextMessageDetail(a[0]).presentation
  expect(view).toMatchObject({kind:'forward',total:4,entries:[
    {text:'请 @小赵 核查',parts:[{text:'请 '},{text:'@小赵',style:{role:'mention'}},{text:' 核查'}]},
    {replyTo:0,parts:[{kind:'link',href:'https://example.org/spec'}, {kind:'text',text:'Image not saved'},
      {kind:'text',text:'\n'}, {kind:'table',header:['progress'],rows:[['ready']]}]},
    {card:{kind:'card',headerSize:1},text:'进度\n查看'},
    {forward:{kind:'forward',total:1,entries:[{text:'Nested',replyTo:null}]}}
  ]})
  expect(JSON.stringify(view)).not.toMatch(/private|hidden|resourceId|om_inner|ou_sender/)
})

it('marks a partial forward and keeps the direct siblings before spending the rich budget', async () => {
  const rows = [...Array.from({length:20}, (_,i) => child('om_'+i,'post',{content:[
    [{tag:'a',href:'https://example.org/' + 'x'.repeat(3000), text:'Visible '+i}]]}))]
  transport.mockResolvedValueOnce(user()).mockResolvedValueOnce(reply({items:[header,...rows],has_more:true}))
  const [detail] = await oauth().messageDetails!(apiSource,[bundle],current,signal)
  const view = parseContextMessageDetail(detail).presentation
  if (view.kind !== 'forward') throw Error('expected a forward')
  expect(view.total).toBeUndefined()
  expect(view.truncated).toBe(true)
  expect(view.entries.map(row => row.text)).toEqual(rows.map((_,i) => 'Visible '+i))
  expect(view.entries[0]?.parts?.[0]?.kind).toBe('link')
  expect(view.entries.at(-1)?.truncated).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(32768)
})
