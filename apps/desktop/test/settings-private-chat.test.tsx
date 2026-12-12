// @vitest-environment happy-dom
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { afterAll, expect, it, vi } from 'vitest'
import { act } from 'react'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { ContextMux } from '../../host/src/context/amux/index'
// Load the real preload bridge before the renderer chooses between Desktop and preview.
vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
const { composerDOM } = await import('./helpers/composer-dom-fixture')
const { moteConfig } = await import('./fixtures/mote-workface')
const { useAppStore } = await import('../src/renderer/src/store')
const dom = composerDOM()
afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  bridge.invoke.mockReset()
})
async function locate(find: () => HTMLElement | null | undefined, desc: string) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const node = find()
    if (node && !node.matches(':disabled')) return node
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  }
  throw Error('Missing ' + desc + ' ' + dom.container.textContent)
}
async function click(label: string) {
  const btn = await locate(
    () => [...dom.container.querySelectorAll('button')].find((b) => b.textContent === label),
    label
  )
  await act(async () => btn.click())
}
it('recovers private search in Sources and keeps the selected chat through IPC, collection and scoped reading', async () => {
  const desktop = await owningBridge()
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  vi.stubEnv('AGENTMUX_SLACK_USER_TOKEN_FILE', undefined)
  vi.stubEnv('LARKSUITE_CLI_CONFIG_DIR', bridge.directory)
  vi.stubEnv('PATH', bridge.directory)
  await writeFile(join(bridge.directory, 'feishu-user-token'), 'test-user-secret', { mode: 0o600 })
  const expected = { adapterId: 'feishu', accountId: 'ou_person', channelId: 'oc_private' }
  const at = Date.UTC(2025, 0, 1)
  const range = { from: at, to: at + 1000 }
  let allowDirect = false
  const calls: string[] = []
  const transport = async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url)
    calls.push(pathname)
    const reply = (data: unknown) => Response.json({ code: 0, data })
    if (pathname.endsWith('/user_info')) return reply({ open_id: 'ou_person' })
    if (pathname.endsWith('/chats/search'))
      return reply({ has_more: false, items: [{ meta_data: { chat_id: 'oc_group', name: '陈' } }] })
    if (pathname.endsWith('/users/search')) {
      expect(init.method).toBe('POST')
      expect(JSON.parse(String(init.body))).toEqual({ query: 'Chen', filter: { has_contact: true } })
      if (!allowDirect) return Response.json({ code: 99991672, data: {} })
      return reply({
        has_more: false,
        items: [{ id: 'ou_chen', meta_data: { chat_id: 'oc_private', i18n_names: { zh_cn: '陈' } } }]
      })
    }
    if (pathname.endsWith('/messages')) {
      expect(init.method).toBe('GET')
      expect(searchParams.get('container_id')).toBe('oc_private')
      return reply({
        has_more: false,
        items: [
          {
            chat_id: 'oc_private',
            message_id: 'om_original',
            create_time: String(at),
            sender: { id: 'ou_sender' },
            msg_type: 'text',
            body: { content: JSON.stringify({ text: 'DM only' }) }
          }
        ]
      })
    }
    throw Error('unexpected path ' + pathname)
  }
  vi.stubGlobal('fetch', transport)
  const authorize = vi.fn(async () => 'mote')
  const path = join(bridge.directory, 'context.sqlite')
  const owner = new ContextMux({ path, profile: vi.fn(), authorize })
  const server = new AgentMuxControlServer({ socketPath: join(bridge.directory, 'dm.sock'), userContext: owner })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      Object.assign(desktop.client, { forwardRpc: rpc.call.bind(rpc) })
      const { api } = await import('../src/renderer/src/lib/api')
      const {
        contextSourcesSettingsModule: { Pane }
      } = await import('../src/renderer/src/components/settings/modules/context')
      useAppStore.setState({ config: { ...moteConfig, workspaces: [] }, sessions: [], scratchTopicSnapshots: {} })
      await dom.render(<Pane config={moteConfig} active={true} onClose={() => {}} onNavigate={vi.fn()} />)
      await click('Add source')
      const btn = await locate(() => dom.container.querySelector<HTMLElement>('[data-connector-instance="feishu:file"]'), 'OpenAPI')
      await act(async () => btn.click())
      await click('Check account')
      await click('Enter ID')
      expect(dom.container.querySelector('.conversation-picker .human-setup-help')?.textContent).toContain('Search chats')
      await click('Search chats')
      const el = await locate(() => dom.container.querySelector<HTMLElement>('[role=combobox]'), 'box')
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, 'Chen')
        el.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click('Search')
      await locate(() => dom.container.querySelector<HTMLElement>('[aria-label="Group · 陈 · oc_group"]'), 'available group')
      await locate(
        () => [...dom.container.querySelectorAll('button')].find((b) => b.textContent === 'Retry direct chats'),
        'retry'
      )
      const notice = dom.container.querySelector('.conversation-list [role=alert]')?.textContent
      expect(notice).toContain('Couldn’t find direct chats')
      expect(notice).toContain('contact:user:search')
      allowDirect = true
      await click('Retry direct chats')
      const direct = await locate(() => dom.container.querySelector<HTMLElement>('[aria-label="Direct · 陈 · oc_private"]'), 'direct')
      await locate(() => dom.container.querySelector<HTMLElement>('[aria-label="Group · 陈 · oc_group"]'), 'group')
      expect(calls.filter((p) => p.endsWith('/users/search'))).toHaveLength(2)
      expect(calls.filter((p) => p.endsWith('/chats/search'))).toHaveLength(1)
      await act(async () => direct.click())
      await dom.click('[data-option=full]')
      await click('Save source')
      await locate(() => dom.container.querySelector<HTMLElement>('[data-personal-source]'), 'saved row')
      await dom.render(null)
      const call = api.userContext.call
      const list = await call('context.sources', {})
      expect(list.sources).toHaveLength(1)
      expect(list.sources[0]).toMatchObject({ source: expected, displayName: '陈', retention: 'full' })
      expect(calls.some((p) => p.endsWith('/messages'))).toBe(false)
      expect(authorize).not.toHaveBeenCalled()
      expect(await call('context.collect', { source: expected, range })).toMatchObject({ source: expected, issue: null })
      expect((await call('context.history', { source: expected })).events[0]).toMatchObject({ text: 'DM only' })
      const grant = {
        userId: 'local' as const,
        subscriptionId: 'share',
        source: expected,
        scope: { range, read: 'full' as const },
        target: {
          spaceId: 'mote',
          zoneId: 'home',
          expectedResource: { hostId: 'local', workspaceId: 'homes', workspacePath: '/home' }
        }
      }
      const person = { assertCurrent: async () => {} }
      await owner.call('context.subscribe', grant, person)
      await owner.call('context.sync', { subscriptionId: 'share' }, person)
      expect((await owner.call('context.read', { subscriptionId: 'share', sequence: 1 }, person)).source).toEqual(
        expected
      )
    } finally {
      await rpc.dispose()
    }
  } finally {
    await server.stop()
    owner.close()
    await desktop.dispose()
  }
}, 60000)
