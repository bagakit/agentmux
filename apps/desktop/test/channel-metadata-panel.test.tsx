// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { ChannelMetadataEntry, ChannelMetadataRefreshInput, ConnectionRecord } from '@agentmux/core/connections'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { ChannelMetadataPanel } from '../src/renderer/src/components/settings/ChannelMetadataPanel'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const application = { domain: 'open.feishu.cn', appId: 'original-app' }
const owner = { connectionId: 'original-bot', connectionRevision: 4, application }
const record: ConnectionRecord = {
  config: { connectionId: owner.connectionId, adapterId: 'feishu', application, enabled: true, label: 'Bot', credentialRef: 'private' },
  revision: 4, observation: { authentication: { state: 'unknown' }, transport: { state: 'unknown' }, intake: { state: 'unknown' }, delivery: { state: 'unknown' } }
}
function person(id: string, name?: string): ChannelMetadataEntry {
  const actor = { application, idType: 'open_id', userId: id }
  return { subject: { kind: 'actor', actor }, cacheRevision: 'cache-' + id,
    observation: { actor, checkedAt: 1, ...(name ? { state: 'observed', freshness: 'current', profile: { name, observedAt: 1 } } as const
      : { state: 'unavailable', freshness: 'unknown', reason: 'source-unconfirmed', profile: null } as const) } }
}
async function open(connection = record) {
  await dom.render(<ChannelMetadataPanel connection={connection} active />)
  const panel = dom.container.querySelector('details')!
  await act(async () => { panel.open = true; panel.dispatchEvent(new Event('toggle')) })
}
const page = (entries: ChannelMetadataEntry[]) => ({ ...owner, entries, next: null })
const ids = Array.from({ length: 8 }, (_, i) => 'open-id-' + i)

it('checks a bounded page once, retries only missing IDs and never offers to clear empty profiles', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const requests: ChannelMetadataRefreshInput[] = []
  let retry = false
  const known = person('known', 'Saved name')
  const loaded = [...ids.map(id => person(id)), known]
  vi.spyOn(api.connections, 'call').mockImplementation(async (method, input) => {
    if (method === 'connection.metadata.ls') {
      expect(input).toEqual({ connectionId: owner.connectionId, kind: 'actor', limit: 10, includeActivity: true })
      return page(loaded)
    }
    if (method !== 'connection.metadata.refresh') throw Error(method)
    const params = input as ChannelMetadataRefreshInput
    requests.push(params)
    await gate
    const id = params.subject.kind === 'actor' ? params.subject.actor.userId : ''
    return { ...owner, entry: person(id, retry ? 'Found ' + id : undefined) }
  })
  await open()
  expect(requests).toHaveLength(3)
  expect(dom.container.textContent).toContain('Saved name')
  await act(async () => release())
  const manual = loaded.slice(0, -1).map(({ subject }) => ({ connectionId: owner.connectionId, subject, expectedConnectionRevision: record.revision }))
  expect(requests).toEqual(manual.map(input => ({ ...input, mode: 'on-demand' })))
  expect(dom.container.textContent).not.toContain('source-unconfirmed')
  expect(dom.container.querySelectorAll('.channel-metadata__actions button:nth-child(2)')).toHaveLength(1)
  await dom.click('.channel-metadata__toolbar > button')
  expect(requests).toHaveLength(8)
  retry = true
  await dom.click('.channel-metadata__retry button')
  expect(requests.slice(8)).toEqual(manual)
  expect(dom.container.textContent).toContain('Found open-id-7')
  expect(dom.container.querySelector('.channel-metadata__retry')).toBeNull()
})

it('leaves the group tab usable and stops the old queue after switching subjects', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const calls = vi.spyOn(api.connections, 'call').mockImplementation(async (method, input) => {
    if (method === 'connection.metadata.ls') return page((input as {kind:string}).kind === 'actor' ? ids.map(id => person(id)) : [])
    if (method !== 'connection.metadata.refresh') throw Error(method)
    await gate
    return { ...owner, entry: person(ids[0]!, 'Late') }
  })
  await open()
  await dom.click('.channel-metadata__toolbar div button:last-child')
  expect(dom.container.textContent).toContain('No saved group profiles yet.')
  await act(async () => release())
  expect(dom.container.textContent).not.toContain('Late')
  expect(calls.mock.calls.filter(([method]) => method === 'connection.metadata.refresh')).toHaveLength(3)
})

it.each(['subject', 'revision', 'connection'])('ignores a refresh that returns the wrong %s', async mismatch => {
  const wrong = { ...owner, entry: person(mismatch === 'subject' ? 'other' : 'known', 'Foreign') }
  if (mismatch === 'revision') wrong.connectionRevision++
  if (mismatch === 'connection') wrong.connectionId = 'other'
  vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.metadata.ls') return page([person('known', 'Saved name')])
    if (method === 'connection.metadata.refresh') return wrong
    throw Error(method)
  })
  await open()
  await dom.click('.channel-metadata__actions button')
  expect(dom.container.textContent).toContain('Saved name')
  expect(dom.container.textContent).not.toContain('Foreign')
  expect(dom.container.querySelector('.channel-metadata__issue')).not.toBeNull()
})

it.each(['unknown', 'changed', 'other person'])('discloses only the original profile source on demand when %s', async state => {
  const entry = person('known', 'Saved name')
  const calls = vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.metadata.ls') return page([entry])
    if (method === 'connection.metadata.get') return {
      ...owner, entry: state === 'changed' ? { ...entry, cacheRevision: 'newer' } : state === 'other person' ? person('other', 'Other') : entry,
      source: state === 'unknown' ? null : { latest: { kind: 'member-list', at: 1, externalConversationId: 'unrelated-room' } }
    }
    throw Error(method)
  })
  await open()
  expect(calls.mock.calls.map(([method]) => method)).toEqual(['connection.metadata.ls'])
  const source = dom.container.querySelector<HTMLDetailsElement>('.channel-metadata__source')!
  await act(async () => { source.open = true; source.dispatchEvent(new Event('toggle')) })
  expect(source.textContent).toContain(state === 'unknown' ? 'No source recorded' : 'Reload saved profiles')
  expect(source.textContent).not.toContain('unrelated-room')
  expect(calls.mock.calls.map(([method]) => method)).toEqual(['connection.metadata.ls', 'connection.metadata.get'])
})

it('keeps sender evidence separate from a readable name and preserves it after a recheck', async () => {
  const incoming = { ...person('sender'), activity: 'message' as const }
  const people = [incoming, { ...person('visible', 'Alex'), activity: 'lookup' as const },
    { ...person('legacy', 'Lin'), activity: 'unknown' as const }, { ...person('action', 'Pat'), activity: 'action' as const }]
  vi.spyOn(api.connections, 'call').mockImplementation(async (method, input) => {
    if (method === 'connection.metadata.ls') return { ...owner, entries: people, next: null }
    if (method === 'connection.metadata.refresh') {
      expect((input as ChannelMetadataRefreshInput).subject).toEqual(incoming.subject)
      return { ...owner, entry: person('sender', 'Sam') }
    }
    throw Error(method)
  })
  await open()
  const rows = () => [...dom.container.querySelectorAll('.channel-metadata li')].map(node => node.textContent)
  await vi.waitFor(() => expect(rows()[0]).toContain('Sam'))
  expect(rows()).toMatchObject([expect.stringMatching(/Sam.*Sent a message/), expect.stringMatching(/Alex.*Profile lookup only/),
    expect.stringMatching(/Lin.*Activity unknown/), expect.stringMatching(/Pat.*Interaction recorded/)])
})

it('keeps the original user list on older Hosts and never infers activity from a name', async () => {
  const read = vi.spyOn(api.connections, 'call').mockImplementation(async (method, input) => {
    if (method !== 'connection.metadata.ls') throw Error(method)
    if ('includeActivity' in input) throw Object.assign(Error('Unsupported field'), { code: 'INVALID_CHANNEL_METADATA' })
    return page([person('legacy', 'Old bot')])
  })
  await open()
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Activity unknown'))
  expect(read).toHaveBeenCalledTimes(2)
  expect(dom.container.textContent).toContain('Old bot')
})
