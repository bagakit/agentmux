import { vi } from 'vitest'

export const slackConfig = { connectionId: 'slack-connection', adapterId: 'slack', application: { domain: 'slack.com', appId: 'T123:A123:B123' }, label: 'Slack bot', enabled: true, credentialRef: 'slack-ref' }
export const slackCredential = 'xoxb-fixture xapp-fixture'

/** Only the remote Slack HTTPS and WebSocket peers are replaced. */
export function slackTransport() {
  const calls: Array<{ method: string; params: Record<string, string>; authorization: string | null; verb: string | undefined }> = []
  const room = { id: 'C300', name: 'launch', is_member: true, is_channel: true, is_shared: false, is_ext_shared: false, is_archived: false }
  const overrides: Record<string, unknown> = {}
  const sockets: Socket[] = []
  const acks: string[] = []
  const peer = { appId: 'A123', onAck: (_id: string) => {} }
  class Socket extends EventTarget {
    constructor(public url: string) {
      super()
      sockets.push(this)
      queueMicrotask(() => this.incoming({ type: 'hello', connection_info: { app_id: peer.appId } }))
    }
    incoming(envelope: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(envelope) })) }
    send(data: string) { const id = JSON.parse(data).envelope_id; peer.onAck(id); acks.push(id) }
    closed = false
    close() { this.closed = true }
  }
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
    const url = new URL(input)
    if (url.origin !== 'https://slack.com' || !url.pathname.startsWith('/api/')) throw Error('Unexpected request')
    const method = url.pathname.slice(5)
    const params = init.body ? JSON.parse(String(init.body)) : Object.fromEntries(url.searchParams)
    calls.push({ method, params, authorization: new Headers(init.headers).get('authorization'), verb: init.method })
    const results: Record<string, unknown> = {
      'auth.test': { team: 'Team', team_id: 'T123', bot_id: 'B123', user_id: 'U123' },
      'bots.info': { bot: { id: 'B123', app_id: 'A123', user_id: 'U123', name: 'Agent' } },
      'apps.connections.open': { url: 'wss://wss-primary.slack.com/link/?ticket=fixture' },
      'conversations.info': { channel: room },
      'users.conversations': { channels: [room, { ...room, id: 'C500', is_shared: true }] },
      'conversations.members': { members: ['U400', 'U401'] },
      'chat.postMessage': { channel: 'C300', ts: '157.432' },
      'chat.update': { channel: 'C300', ts: params.ts },
      'chat.delete': { channel: 'C300', ts: params.ts }
    }
    if (!(method in results)) throw Error('Unexpected Slack method')
    const data = overrides[method] ?? results[method]
    if (data instanceof Response) return data
    return Response.json({ ok: true, ...(data as object) })
  })
  const mention = (id: string, event = {}, payload = {}, envelopeId = id) => sockets.at(-1)!.incoming({
    type: 'events_api', envelope_id: envelopeId, payload: {
      type: 'event_callback', team_id: 'T123', api_app_id: 'A123', event_id: 'Ev' + id,
      is_ext_shared_channel: false, token: 'deprecated-verification-secret',
      event: { type: 'app_mention', channel: 'C300', ts: '101.' + id, user: 'U400', text: '<@U123> Original Slack input', ...event }, ...payload
    }
  })
  return { room, calls, sockets, overrides, acks, mention, peer }
}
