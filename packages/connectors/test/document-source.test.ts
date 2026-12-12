import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseAutomationHookResult, parseContextSignal } from '@agentmux/core'
import { createHostContext } from '../../../apps/host/src/context/index.js'
import { createUserContextChannels } from '../src/human/index.js'

const source = { adapterId: 'feishu-docx', accountId: 'ou_reader', channelId: 'docx123' }
const target = { spaceId: 'space', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'motes', workspacePath: '/homes' } }
const current = async () => {}
const person = { assertCurrent: current }
const request = vi.fn<typeof fetch>()
const time = 60 * 60
let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'doc-observation-'))
  writeFileSync(join(directory, 'feishu-user-token'), 'fixture-only', { mode: 0o600 })
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  vi.stubGlobal('fetch', request.mockReset())
  vi.spyOn(Date, 'now').mockReturnValue(time * 1000)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(directory, { recursive: true })
})
const reply = (data: unknown) => request.mockResolvedValueOnce(Response.json({ code: 0, data }))
function page(edit: object = {}, body: object = {}) {
  reply({ open_id: source.accountId })
  reply({ metas: [{ doc_token: source.channelId, doc_type: 'docx', title: 'Do not retain this title',
    latest_modify_user: 'ou_editor', latest_modify_time: String(time - 1), ...edit }], ...body })
}
const channel = () => createUserContextChannels(directory).find(item => item.adapterId === source.adapterId)!
const live = { automation: true }

it('observes only the last native editor and time, scopes the cursor and ignores duplicates across reopen', async () => {
  const docs = channel()
  expect(docs.send).toBeUndefined()
  expect((await docs.accounts!()).adapterId).toBe(source.adapterId)
  const collect = (cursor: string | null) => channel().collect(source,cursor,current,undefined,live)
  page()
  const first = await collect(null)
  expect(request).toHaveBeenCalledTimes(2)
  const [url, init] = request.mock.calls[1]!
  expect(url).toBe('https://open.feishu.cn/open-apis/drive/v1/metas/batch_query?user_id_type=open_id')
  expect(JSON.parse(String(init!.body))).toEqual({ request_docs:[{ doc_type:'docx',doc_token:source.channelId }] })
  expect(first.events.map(parseContextSignal)).toEqual([{ kind:'document',text:'',at:(time-1)*1000,senderId:'ou_editor',
    id:'change-'+(time-1),automationEvent:'document' }])
  expect(JSON.stringify(first)).not.toContain('Do not retain')
  page()
  expect(await collect(first.cursor)).toEqual({events:[],cursor:first.cursor,more:false})
  page({ latest_modify_user:source.accountId,latest_modify_time:String(time) })
  expect((await collect(first.cursor)).events[0]).not.toHaveProperty('automationEvent')
  page()
  expect((await collect(docs.openLiveWindow!(source,time*1000-500))).events).toHaveLength(0)
  await expect(docs.collect({...source,channelId:'other'},first.cursor,current)).rejects.toMatchObject({code:'FEISHU_DOCUMENT_UNCONFIRMED'})
  expect(() => docs.openWindow!(source,null,{from:1,to:2})).toThrow()
  expect(request).toHaveBeenCalledTimes(8)
  for (const change of [{text:'body'}, {kind:'text'}, {automationEvent:'mention'}])
    expect(() => parseContextSignal({...first.events[0],...change})).toThrow()
})

it('never reads a document as a different user or after revocation and rejects unconfirmed metadata', async () => {
  const docs = channel()
  reply({open_id:'ou_another'})
  await expect(docs.collect(source,null,current)).rejects.toMatchObject({code:'FEISHU_CONTEXT_ACCOUNT_MISMATCH'})
  reply({open_id:source.accountId})
  await expect(docs.collect(source,null,async()=>{throw Error('revoked')})).rejects.toThrow('revoked')
  expect(request).toHaveBeenCalledTimes(2)
  for (const change of [{doc_type:'wiki'}, {doc_token:'other'}, {latest_modify_user:''}, {latest_modify_time:String(time+1)}, {latest_modify_time:'01'}]) {
    page(change)
    await expect(docs.collect(source,null,current)).rejects.toMatchObject({code:'FEISHU_DOCUMENT_UNCONFIRMED'})
  }
  page({}, {failed_list:[{token:source.channelId}]})
  await expect(docs.collect(source,null,current)).rejects.toMatchObject({code:'FEISHU_DOCUMENT_UNCONFIRMED'})
})

it('checks document rules at the Host, starts at activation, and writes one real Hook receipt without exposing the title', async () => {
  const host = createHostContext({
    path:join(directory,'context.sqlite'),configurationPath:join(directory,'configuration.json'),
    channels:[channel()],agentAudience:async()=>({assertOwnAgent:current}),
    main:{assertCurrent:current,async readCurrentMoteMain(home) {
      return {target:home,identity:{hostId:'local',moteId:'mote'},status:'ready',
        current:{hostId:'local',sessionId:'main',displayWorkspaceId:'space',groupId:'group',tabId:'tab',regionId:'region'},
        roleRevision:'original',documentRevision:null,resource:null,issue:null}
    }}
  })
  try {
    const ref = {subscriptionId:'document-test',target}
    vi.mocked(Date.now).mockReturnValue((time-3)*1000)
    await host.owner.call('context.source',{source,enabled:true,retention:'metadata',createOnly:true},person)
    await host.owner.call('context.subscribe',{...ref,userId:'local',source,scope:{read:'metadata'}},person)
    const input = {...ref,enabled:true,rule:{event:'document',thread:'reuse',prompt:'Review',debounceMs:0,maxWaitMs:30000,revision:0}} as const
    await expect(host.automationHooks.call('automation.hook',{...input,rule:{...input.rule,event:'group'}},person))
      .rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
    const result = await host.automationHooks.call('automation.hook',input,person)
    expect(parseAutomationHookResult('automation.hook',result,input).eventTypes).toEqual(['document'])
    const hooks = await host.automationHooks.call('automation.hooks',{target},person)
    expect(hooks.hooks[0]?.eventTypes).toEqual(['document'])
    expect(()=>parseAutomationHookResult('automation.hooks',{...hooks,hooks:[{...result,eventTypes:['video']}]},{target})).toThrow()
    const dispatch = vi.fn(async () => ({ conversationId: 'thread', agentSessionId: 'worker', messageId: 'received' }))
    const threads = {dispatch,isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
    host.runner.start({threads,resource:async()=>({path:'/homes'})})
    vi.mocked(Date.now).mockReturnValue(time*1000)
    page()
    await host.runner.poll()
    await host.runner.poll()
    expect(dispatch).toHaveBeenCalledTimes(1)
    const args = JSON.stringify(dispatch.mock.calls)
    expect(args).toContain('Review')
    for (const detail of ['Do not retain', 'ou_editor', source.channelId]) expect(args).not.toContain(detail)
    const range = {target,from:0,to:time*1000+1}
    const history = await host.automationHooks.call('automation.history',range,person)
    expect(parseAutomationHookResult('automation.history',history,range).events).toMatchObject([{execution:{event:'document',count:1,status:'accepted'}}])
    const events = await host.owner.call('context.events',{subscriptionId:ref.subscriptionId},{...person,agent:{agentSessionId:'main',hostId:'local'}})
    expect(events.events).toMatchObject([{kind:'document',senderId:'ou_editor',text:''}])
    const receiptId = history.events[0]!.id
    const hits = await host.automationHooks.call('automation.hits',{target,receiptId},person)
    const address = {target,receiptId,sequence:hits.items[0]!.sequence}
    const hit = await host.automationHooks.call('automation.hit',address,person)
    expect(parseAutomationHookResult('automation.hit',hit,address).event).toEqual({
      kind:'document',senderId:'ou_editor',at:(time-1)*1000,id:'change-'+(time-1),text:''})
    expect(JSON.stringify([history,events,hit])).not.toContain('Do not retain')
  } finally {host.close()}
})
