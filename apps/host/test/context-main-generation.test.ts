import { expect, it, vi } from 'vitest'
import type { UserContextChannel } from '@agentmux/core'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

const main = { ...person, agent: { hostId: 'local', agentSessionId: 'private' } }
const changed = { code: 'MOTE_MAIN_CHANGED' }

it.each(['context.ls', 'context.events', 'context.read', 'context.review'] as const)(
  'fences an old %s when the Main changes during the final Session check', async method => {
    const f = fixture()
    await f.grant()
    f.batch('one')
    await f.sync()
    const { events } = await f.host.owner.call('context.events', ref, person)
    const request = method === 'context.ls' ? { target } : { ...ref, ...(method !== 'context.events' && { sequence: events[0]!.sequence }) }
    // The first call enters the owner. The next re-authenticates a still-live
    // Session. Its identity is valid even though the person replaced Main.
    const assertCurrent = vi.fn(person.assertCurrent).mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => { f.changeMain('successor') })
    await expect(f.host.owner.call(method, request, { ...main, assertCurrent })).rejects.toMatchObject(changed)
    await expect(f.host.owner.call('context.events', ref, main)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    const successor = { ...main, agent: { ...main.agent, agentSessionId: 'successor' } }
    expect((await f.host.owner.call('context.events', ref, successor)).events).toEqual(events)
  })

it('does not adopt a later term of the same Main while reading the platform', async () => {
  const f = fixture()
  await f.grant()
  f.collect.mockImplementationOnce(async () => {
    f.changeMain('other')
    f.changeMain(main.agent.agentSessionId)
    return { cursor: 'late', more: false, events: [{ id:'one', senderId:'peer', at:1, kind:'text', text:'late' }] }
  })
  await expect(f.host.owner.call('context.sync', ref, main)).rejects.toMatchObject(changed)
  expect((await f.host.owner.call('context.events', ref, main)).events).toEqual([])
  f.batch('next')
  await f.host.owner.call('context.sync', ref, main)
  expect(f.collect.mock.calls[1]![1]).toBeNull()
})

it('keeps the original user approval unclaimed if Main changes during account verification', async () => {
  const sent = vi.fn()
  const channel: UserContextChannel = {
    adapterId: source.adapterId,
    account: async () => source.accountId,
    collect: vi.fn(),
    async send(_source, _message, beforeSend) {
      f.changeMain('other')
      f.changeMain(main.agent.agentSessionId)
      await beforeSend()
      sent()
      return { messageId: 'fixture' }
    }
  }
  const f = fixture(false, source.accountId, undefined, [channel])
  const op = { ...ref, operationId: 'exact-request' }
  await f.grant()
  await f.host.owner.call('context.approve', { ...op, source, text: 'approved' }, person)
  await expect(f.host.owner.call('context.send', op, main)).rejects.toMatchObject(changed)
  expect(sent).not.toHaveBeenCalled()
  expect((await f.host.owner.call('context.inspect', op, person)).status).toBe('approved')
})
