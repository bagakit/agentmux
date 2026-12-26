import { expect, it, onTestFinished, vi } from 'vitest'
import { humanCliFixture } from './helpers/human-cli.js'

const person = { assertCurrent: async () => {} }
const source = { adapterId:'feishu-cli', accountId:'feishu:work:cli_app:ou_self', channelId:'oc_room' }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

it('repairs an interrupted CLI author thumbnail from saved history without requesting the healthy one again', async () => {
  vi.useFakeTimers({ toFake:['Date'] })
  onTestFinished(() => { vi.useRealTimers() })
  const fixture = humanCliFixture()
  const start = Date.now()
  const messages = ['ou_complete', 'ou_pending', 'ou_pending'].map((id,i) => ({
    chat_id:source.channelId, message_id:'om_' + i, create_time:String(start - 3000 + i), msg_type:'text',
    sender:{ sender_type:'user', id_type:'open_id', id, sender_name:'Local ' + id },
    body:{ content:JSON.stringify({text:'Original ' + i}) }
  }))
  const profiles = ['ou_complete','ou_pending'].map(open_id => ({
    open_id, name:'Private directory name', avatar:{
      avatar_72:'https://s1-imfile.larkoffice.com/static-resource/v1/' + open_id + '%3Aavatar~?token=private'
    }
  }))
  const calls: string[] = []
  let unavailable = true
  vi.mocked(fetch).mockImplementation(async input => {
    const path = decodeURIComponent(new URL(String(input)).pathname)
    calls.push(path)
    if (path.includes('ou_pending') && unavailable) throw Error('interrupted')
    return new Response(Buffer.from(png, 'base64'), { headers:{ 'content-type':'image/png' } })
  })
  let owner = fixture.open()
  const history = async () => (await owner.call('context.history', {
    source, rich:'structured', order:'sent', recent:true, bodies:true
  }, person))
  fixture.respond({ items:messages, has_more:false, profiles })
  await owner.call('context.source', { source, enabled:true, retention:'full', continuous:true }, person)
  const ready = { senderId:'ou_complete', name:'Local ou_complete', avatarDataUrl:'data:image/png;base64,' + png }
  await vi.waitFor(async () => expect((await history()).people).toContainEqual(expect.objectContaining(ready)), { timeout:12_000 })
  const saved = await history()
  expect(saved.people?.filter(row => row.avatarDataUrl)).toHaveLength(1)
  expect(saved.events).toHaveLength(3)
  expect(calls).toHaveLength(2)
  unavailable = false
  vi.setSystemTime(start + 120_000)
  fixture.respond({ items:[], has_more:false, profiles:[profiles[1]] })
  owner = fixture.open()
  await vi.waitFor(async () => expect((await history()).people?.filter(row => row.avatarDataUrl)).toHaveLength(2), { timeout:12_000 })
  const page = await history()
  expect(page.events).toEqual(saved.events)
  expect(JSON.stringify(page)).not.toMatch(/Private directory name|avatarUnavailable|token=private/u)
  expect(calls.filter(path => path.includes('ou_pending'))).toHaveLength(2)
  expect(calls).toHaveLength(3)
  owner = fixture.open()
  expect((await history()).people).toEqual(page.people)
  expect(calls).toHaveLength(3)
}, 40_000)
