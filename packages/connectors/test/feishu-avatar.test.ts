import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createFeishuCliContextChannel, createFeishuContextChannel } from '../src/human/index.js'
import { feishuConversationAvatar, feishuProfiles } from '../src/human/feishu-avatar.js'

const source = { adapterId: 'feishu', accountId: 'ou_user', channelId: 'oc_room' }
const signal = new AbortController().signal
const current = async () => {}
const cdn = 'https://s1-imfile.feishucdn.com/static-resource/v1/fixture~'
const avatar = cdn + '?image_size=noop&signature=private'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const art = () => new Response(Buffer.from(png, 'base64'), { headers: { 'content-type':'image/png' } })
const reply = (data: unknown) => Response.json({ code:0, data })
const requests = vi.fn<typeof fetch>()
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'amux-chat-avatar-'))
  vi.stubGlobal('fetch', requests.mockReset())
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  writeFileSync(join(dir, 'feishu-user-token'), 'fixture', { mode:0o600 })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive:true, force:true })
})

it('authenticates the selected user and fetches only a bounded anonymous thumbnail for this chat', async () => {
  requests.mockResolvedValueOnce(reply({open_id:source.accountId}))
    .mockResolvedValueOnce(reply({avatar})).mockResolvedValueOnce(art())
  const channel = createFeishuContextChannel(dir)
  const check = vi.fn(current)
  expect(await channel.conversationAvatar!(source,check,signal)).toEqual('data:image/png;base64,' + png)
  expect(check).toHaveBeenCalledTimes(2)
  expect(requests.mock.calls.map(([url]) => String(url))).toEqual([
    'https://open.feishu.cn/open-apis/authen/v1/user_info',
    'https://open.feishu.cn/open-apis/im/v1/chats/oc_room',
    cdn + '?image_size=96x96&quality=80&format=jpeg'
  ])
  expect(requests.mock.calls[2]![1]).toEqual({ redirect:'error', credentials:'omit', signal })
})

it('reads both chat fields once, independently of CDN failure, without lending one chat another identity', async () => {
  const channel = createFeishuContextChannel(dir)
  const profile = channel.conversationProfile!
  const chat = { chat_id: source.channelId, name: 'Planning', avatar }
  function next(data: object) {
    requests.mockResolvedValueOnce(reply({open_id:source.accountId})).mockResolvedValueOnce(reply(data))
  }
  next(chat)
  requests.mockResolvedValueOnce(art())
  expect(await profile(source,current,signal)).toEqual({displayName:chat.name,avatarDataUrl:'data:image/png;base64,' + png})
  next(chat)
  requests.mockRejectedValueOnce(Error('CDN unavailable'))
  expect(await profile(source,current,signal)).toEqual({displayName:chat.name})
  next(chat)
  expect(await profile(source,current,signal,{ skipAvatar:true })).toEqual({displayName:chat.name})
  next({...chat,chat_id:'oc_other'})
  expect(await profile(source,current,signal)).toBeUndefined()
  next({...chat,name:source.channelId})
  requests.mockResolvedValueOnce(art())
  expect(await profile(source,current,signal)).toEqual({avatarDataUrl:'data:image/png;base64,' + png})
  expect(requests.mock.calls.filter(([url]) => String(url).includes('/chats/'))).toHaveLength(5)
  expect(requests.mock.calls.filter(([url]) => String(url).startsWith(cdn))).toHaveLength(3)
})

it('keeps only verified sender fields from the existing batch when a thumbnail fails', async () => {
  const limit = '名'.repeat(256)
  requests.mockResolvedValueOnce(reply({ open_id: source.accountId }))
    .mockResolvedValueOnce(reply({ items: [
      { open_id: 'ou_first', name: ' Maya ', en_name: ' May ', job_title: ' Editor ', avatar: { avatar_72: avatar },
        email: 'private', mobile: 'private', access_token: 'private', nickname: 'private' },
      { open_id: 'ou_second', name: 'bad\n', en_name: limit, job_title: limit + 'x' },
      { open_id: 'ou_third', name: limit + 'x', en_name: '\u0085hidden', job_title: limit },
      { open_id: 'ou_fourth', name: limit, en_name: limit + 'x', job_title: 'bad\u0000title' },
      { open_id: 'ou_empty', name: '  ', en_name: {}, job_title: 123 },
      { open_id: 'ou_other', en_name: 'foreign', job_title: 'foreign', avatar: { avatar_72: avatar } },
      { open_id: 'ou_first', en_name: 'duplicate', job_title: 'duplicate', avatar: { avatar_72: avatar } }
    ] })).mockRejectedValueOnce(Error('image unavailable'))
  const ids = ['ou_first', 'ou_second', 'ou_third', 'ou_fourth', 'ou_empty', 'ou_missing', 'ou_last']
  const channel = createFeishuContextChannel(dir)
  expect(await channel.senderProfiles!(source, [...ids, 'ou_first', 'system'], current, signal)).toEqual([
    { senderId: 'ou_first', name: 'Maya', alternateName: 'May', jobTitle: 'Editor' },
    { senderId: 'ou_second', alternateName: limit },
    { senderId: 'ou_third', jobTitle: limit },
    { senderId: 'ou_fourth', name: limit }
  ])
  expect(requests).toHaveBeenCalledTimes(3)
  const batch = new URL(String(requests.mock.calls[1]![0]))
  expect(batch.pathname).toBe('/open-apis/contact/v3/users/batch')
  expect(batch.searchParams.getAll('user_ids')).toEqual(ids)
  expect(requests.mock.calls[2]![1]).toEqual({ redirect: 'error', credentials: 'omit', signal: expect.any(AbortSignal) })
})

it.each(['deadline','shutdown'])('preserves the finished photo and cancels the stalled request on %s', async reason => {
  const timer = new AbortController(), stop = new AbortController()
  const expiry = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  const urls = ['fast','stalled'].map(id => ({ open_id:'ou_' + id, avatar:{ avatar_72:cdn.replace('fixture',id) } }))
  const stalled = vi.fn()
  requests.mockResolvedValueOnce(art()).mockImplementationOnce(async (_,init) =>
    new Promise((_resolve,reject) => init!.signal!.addEventListener('abort',() => {
      stalled()
      reject(new Error('aborted'))
    }, {once:true})))
  try {
    const reading = feishuProfiles(urls.map(row => row.open_id),async () => ({items:urls}),current,stop.signal)
    await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(2))
    if (reason === 'deadline') timer.abort()
    else stop.abort()
    await expect(reading).resolves.toEqual([{senderId:'ou_fast',avatarDataUrl:'data:image/png;base64,'+png}])
    expect(stalled).toHaveBeenCalledOnce()
    expect(stop.signal.aborted).toBe(reason === 'shutdown')
  } finally {
    stop.abort()
    expiry.mockRestore()
  }
})

it('loads missing profile fields without downloading an already cached author photo', async () => {
  requests.mockResolvedValueOnce(reply({open_id:source.accountId}))
    .mockResolvedValueOnce(reply({items:[
      { open_id:'ou_cached', job_title:'Writer', avatar:{avatar_72:avatar} },
      { open_id:'ou_new', name:'New', avatar:{avatar_72:cdn.replace('fixture','fresh')} }
    ]})).mockResolvedValueOnce(art())
  const channel = createFeishuContextChannel(dir)
  const people = await channel.senderProfiles!(source,['ou_cached','ou_new'],current,signal,{skipAvatarFor:['ou_cached']})
  expect(people).toEqual([{senderId:'ou_cached',jobTitle:'Writer'},
    {senderId:'ou_new',name:'New',avatarDataUrl:'data:image/png;base64,'+png}])
  expect(requests).toHaveBeenCalledTimes(3)
  expect(new URL(String(requests.mock.calls[2]![0])).pathname).toBe('/static-resource/v1/fresh~')
})

it('uses the selected CLI profile for chat metadata and sends no credentials to the CDN', async () => {
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR',dir)
  vi.stubEnv('HOME',dir)
  vi.stubEnv('PATH',dir)
  writeFileSync(join(dir,'config.json'),'fixture')
  writeFileSync(join(dir,'lark-cli'), `#!${process.execPath}
const args = process.argv.slice(2)
if (args[args.indexOf('--profile') + 1] !== 'work' || args[args.indexOf('--as') + 1] !== 'user') process.exit(2)
if (args[0] === 'whoami') console.log(JSON.stringify({
  brand:'feishu', profile:'work', appId:'cli_work', identity:'user', identitySource:'flag',
  available:true, onBehalfOf:{openId:'ou_user'}
}))
else {
  require('node:fs').readFileSync(0)
  const data = args[2] === '/open-apis/authen/v1/user_info' ? {open_id:'ou_user'} :
    args[2] === '/open-apis/im/v1/chats/oc_room' ? {avatar:'${avatar}',name:'Design'} :
    args[2] === '/open-apis/contact/v3/users/batch' ? {items:[
      {open_id:'ou_writer', en_name:'Ada', job_title:'Writer', mobile:'private', email:'private'}
    ]} : null
  console.log(JSON.stringify({ok:true,identity:'user',data}))
}
`,{mode:0o700})
  requests.mockResolvedValueOnce(art())
  const channel = createFeishuCliContextChannel()
  const cli = { ...source, adapterId:'feishu-cli',accountId:'feishu:work:cli_work:ou_user' }
  expect(await channel.conversationAvatar!(cli,current,signal)).toBe('data:image/png;base64,' + png)
  expect(await channel.conversationProfile!(cli,current,signal,{skipAvatar:true})).toEqual({displayName:'Design'})
  expect(await channel.senderProfiles!(cli, ['ou_writer'], current, signal))
    .toEqual([{ senderId: 'ou_writer', alternateName: 'Ada', jobTitle: 'Writer' }])
  expect(requests).toHaveBeenCalledOnce()
  expect(requests.mock.calls[0]![1]).toEqual({ redirect:'error',credentials:'omit',signal })
  await expect(channel.conversationAvatar!({...cli,accountId:'feishu:work:cli_work:ou_other'},current,signal))
    .rejects.toMatchObject({code:'FEISHU_CLI_ACCOUNT_MISMATCH'})
  expect(requests).toHaveBeenCalledOnce()
})

it('rejects mismatched chat IDs, external origins, arbitrary paths and stale authority before downloading', async () => {
  for (const chat of [{chat_id:'oc_other',avatar},{},...[
    'http://s.feishucdn.com/static-resource/v1/abc','https://s.feishucdn.com.invalid/static-resource/v1/abc',
    'https://s.feishucdn.com/open-apis/authen/v1/user_info', 'https://user@s.feishucdn.com/static-resource/v1/abc',
    'https://s.feishucdn.com:8443/static-resource/v1/abc', 'not a url'
  ].map(avatar => ({avatar}))]) expect(await feishuConversationAvatar(chat,'oc_room',current,signal)).toBeUndefined()
  await expect(feishuConversationAvatar({avatar},'oc_room',async () => {throw Error('changed')},signal)).rejects.toThrow('changed')
  expect(requests).not.toHaveBeenCalled()
})

it('cancels oversized streams and ignores SVG, HTTP failures and unexpected content types', async () => {
  const cancel = vi.fn()
  const stream = new ReadableStream({pull(controller) { controller.enqueue(new Uint8Array(7000)) },cancel})
  for (const response of [
    new Response(stream,{headers:{'content-type':'image/jpeg'}}),
    new Response('<svg/>',{headers:{'content-type':'image/svg+xml'}}),
    new Response('unknown',{headers:{'content-type':'image/jpeg'},status:403}),
    new Response('text')
  ]) {
    requests.mockResolvedValueOnce(response)
    expect(await feishuConversationAvatar({avatar},'oc_room',current,signal)).toBeUndefined()
  }
  expect(cancel).toHaveBeenCalledOnce()
})

it('keeps two thumbnail slots busy and serves each contact before trying alternate keys', async () => {
  const items = Array.from({length:7}, (_,i) => ({open_id:'ou_' + i,name:'Person ' + i,
    avatar:{avatar_72:cdn.replace('fixture',i+'a'),avatar_240:cdn.replace('fixture',i+'b')}}))
  const first = Promise.withResolvers<Response>(), second = Promise.withResolvers<Response>()
  const keys: string[] = []
  requests.mockResolvedValueOnce(reply({open_id:source.accountId})).mockResolvedValueOnce(reply({items}))
    .mockImplementation(async input => {
      const key = new URL(String(input)).pathname.split('/').at(-1)!
      keys.push(key)
      if (key === '0a~') return first.promise
      if (key === '1a~') return second.promise
      return key.endsWith('b~') ? art() : new Response('missing',{status:404})
    })
  const channel = createFeishuContextChannel(dir)
  const check = vi.fn(current)
  const reading = channel.senderProfiles!(source,items.map(row => row.open_id),check,signal)
  try {
    await vi.waitFor(() => expect(keys.length).toBeGreaterThanOrEqual(2))
    expect(keys).toEqual(['0a~','1a~'])
    second.resolve(new Response('missing',{status:404}))
    await vi.waitFor(() => expect(keys).toHaveLength(8))
    expect(keys).toEqual(['0a~','1a~','2a~','3a~','4a~','5a~','6a~','1b~'])
    first.resolve(art())
    const saved = await reading
    expect(saved.map(row => row.senderId)).toEqual(items.map(row => row.open_id))
    expect(saved.filter(row => row.avatarDataUrl).map(row => row.senderId)).toEqual(['ou_0','ou_1'])
    expect(check).toHaveBeenCalledTimes(9)
  } finally {
    first.resolve(art())
    second.resolve(art())
    await reading
  }
})

it('uses one six-second budget even when the transport ignores cancellation and another identity check stalls', async () => {
  const expiry = new AbortController()
  const timeout = vi.spyOn(AbortSignal,'timeout').mockReturnValue(expiry.signal)
  const late = Promise.withResolvers<Response>(), blocked = Promise.withResolvers<void>()
  const items = Array.from({length:5}, (_,i) => ({open_id:'ou_' + i,name:'Person ' + i,
    avatar:{avatar_72:cdn.replace('fixture',String(i))}}))
  const guard = vi.fn(current).mockImplementationOnce(current).mockImplementationOnce(current)
    .mockImplementationOnce(() => blocked.promise)
  requests.mockImplementationOnce(() => late.promise).mockResolvedValueOnce(art()).mockResolvedValue(art())
  const done = vi.fn()
  const reading = feishuProfiles(items.map(row => row.open_id),async () => ({items}),guard,signal).then(done)
  try {
    await vi.waitFor(() => expect(guard.mock.calls.length).toBeGreaterThanOrEqual(3))
    expect(timeout.mock.calls).toEqual([[6000]])
    expiry.abort()
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
    const saved = done.mock.calls[0]![0]
    expect(saved).toEqual(items.map(({open_id,name}, i) => ({
      senderId:open_id, name, ...(i === 1 && {avatarDataUrl:'data:image/png;base64,' + png})
    })))
    late.resolve(art())
    blocked.resolve()
    await new Promise(resolve => setImmediate(resolve))
    expect(saved[0]).not.toHaveProperty('avatarDataUrl')
    expect(requests).toHaveBeenCalledTimes(2)
  } finally {
    late.resolve(art())
    blocked.resolve()
    timeout.mockRestore()
    await reading
  }
})
