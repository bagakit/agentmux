import { afterEach, expect, it, vi } from 'vitest'
import { ConnectionReceivers, DurableIngressHost, type ConversationActivity } from '../dist/index.js'
import { FeishuAdapter } from '../src/adapters/feishu/index.js'
import { SlackAdapter } from '../src/adapters/slack/index.js'
import { createFeishuCliContextChannel } from '../src/human/feishu-cli.js'
import { createSlackContextChannel } from '../src/human/slack.js'
import { ingressFixture } from './fixtures/ingress.js'
import { feishuConfig, feishuPayload, feishuSdkTransport } from './fixtures/feishu.js'
import { slackConfig, slackCredential, slackTransport } from './fixtures/slack.js'

const cleanup: Array<() => void | Promise<void>> = []
const flush = () => new Promise<void>(resolve => setImmediate(resolve))
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks(); vi.unstubAllGlobals() }
})

it.each([['feishu', 'open.feishu.cn'], ['lark', 'open.larksuite.com']] as const)(
  'only hints once for an authenticated %s group and keeps original custody on callback failure', async (brand, domain) => {
    const wire = feishuSdkTransport(), adapter = new FeishuAdapter({ http: wire.http })
    const config = { ...feishuConfig, application: { ...feishuConfig.application, domain } }
    const f = await ingressFixture(false, config, { resolve: async () => 'fixture' }, { adapters: [adapter] })
    cleanup.push(f.close)
    const ingress = new DurableIngressHost({ ...f.options, authenticators: [adapter], core: () => undefined })
    const observer = vi.fn((_value: ConversationActivity) => { throw Error('unavailable observer') })
    const start = vi.spyOn(adapter.transport, 'start')
    const receivers = new ConnectionReceivers(f.connections, ingress, observer)
    cleanup.push(() => receivers.close())
    await vi.waitFor(() => expect(wire.sockets).toHaveLength(1))
    const payload = feishuPayload({ chat_id: 'oc_room' })
    await wire.receive(payload)
    await flush()
    await wire.receive(payload)
    await flush()
    const scope = createFeishuCliContextChannel().activityScope!
    const account = ':profile:' + config.application.appId + ':ou_person'
    expect(scope(brand + account)).toBe(brand + ':' + config.application.appId)
    expect(scope((brand === 'lark' ? 'feishu' : 'lark') + account)).not.toBe(scope(brand + account))
    expect(scope(brand + ':profile:cli_other:ou_person')).not.toBe(scope(brand + account))
    expect(scope('ou_person')).toBeUndefined()
    expect(observer.mock.calls).toEqual([[{ scope: scope(brand + account), channelId: 'oc_room' }]])
    expect(wire.ack()).toEqual([{ code: 200 }, { code: 200 }])
    const direct = feishuPayload({ chat_id: 'oc_direct', chat_type: 'p2p', message_id: 'om_direct' })
    direct.header.event_id = 'direct'
    await wire.receive(direct)
    expect(wire.ack().at(-1)).toEqual({ code: 200 })
    const foreign = feishuPayload({ chat_id: 'oc_other' })
    foreign.header.app_id = 'cli_wrong'
    await wire.receive(foreign)
    await flush()
    expect(observer).toHaveBeenCalledOnce()
    expect(wire.ack().at(-1)?.code).not.toBe(200)
    const old = start.mock.calls[0]![0].activity!
    const hint = { scope: scope(brand + account)!, channelId: 'oc_room' }
    await f.connections.service.configure({ operationId: 'pause', adapterId: config.adapterId,
      expectedRevision: 0, service: { enabled: false } })
    await old(hint)
    await f.connections.service.configure({ operationId: 'resume', adapterId: config.adapterId,
      expectedRevision: 1, service: { enabled: true } })
    await f.connections.configure({ operationId: 'revise', expectedRevision: 1, connection: { ...config, label: 'Revised' } })
    await old(hint)
    expect(observer).toHaveBeenCalledOnce()
  })

it('keeps ordinary Slack activity outside Agent custody and filters retries, teams and inactive sockets', async () => {
  const wire = slackTransport(), adapter = new SlackAdapter()
  cleanup.push(() => adapter.close())
  const activity = vi.fn(async (_value: ConversationActivity) => { throw Error('observer unavailable') })
  const receive = vi.fn().mockImplementation(async (input, ack) => {
    await adapter.verify(slackConfig, input.raw, input.transportProof)
    await ack()
    return { duplicate: null }
  })
  const receiver = await adapter.transport.start({ config: slackConfig, credential: slackCredential, signal: new AbortController().signal,
    storage: () => { throw Error('unexpected storage') }, receive, activity })
  await vi.waitFor(() => expect(receiver.lifecycle().state).toBe('ready'))
  const scope = createSlackContextChannel().activityScope!
  expect(scope('T123:U400')).toBe('slack:T123')
  expect(scope('T123')).toBeUndefined()
  expect(scope('T456:U400')).not.toBe(scope('T123:U400'))
  const normal = { type: 'message', channel: 'C600' }
  wire.mention('111', normal, { is_ext_shared_channel: true })
  wire.mention('112', normal, { team_id: 'T456' })
  wire.mention('113', normal, { api_app_id: 'A456' })
  wire.mention('114', { ...normal, bot_id: 'B450' })
  wire.mention('115', { ...normal, user_team: 'T456' })
  wire.mention('116', { ...normal, channel: 'D500' })
  wire.mention('117', { ...normal, user: undefined })
  wire.mention('118', { ...normal, ts: 'broken' })
  wire.mention('119', { ...normal, user: 'U123' })
  wire.mention('120', { ...normal, subtype: 'message_deleted' })
  await flush()
  await flush()
  expect(activity).not.toHaveBeenCalled()
  for (let i = 0; i < 500; i++) wire.mention('2' + i, normal)
  await vi.waitFor(() => expect(activity).toHaveBeenCalledOnce())
  wire.mention('2499', normal, {}, 'retry')
  wire.mention('201')
  await vi.waitFor(() => expect(wire.acks).toEqual(['201']))
  await flush()
  expect(receive).toHaveBeenCalledOnce()
  expect(activity.mock.calls).toEqual(['C600', 'C300'].map(channelId => [{ scope: scope('T123:U400'), channelId }]))
  expect(receiver.lifecycle().state).toBe('ready')
  wire.mention('555', normal)
  wire.sockets[0]!.incoming({ type: 'disconnect' })
  await vi.waitFor(() => expect(receiver.closed.aborted).toBe(true))
  expect(activity).toHaveBeenCalledTimes(2)
})
