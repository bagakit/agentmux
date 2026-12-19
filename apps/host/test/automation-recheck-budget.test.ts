import { statSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

afterEach(() => { vi.useRealTimers() })

async function pending() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const event: ContextSignal = { at: Date.now(), id: 'original', senderId: 'peer', kind: 'text', text: 'fixture' }
  let live = true
  const cursors: string[] = []
  const pages = { cycle: 0, length: 1, withdrawn: false, edited: false, slow: false }
  const channel: UserContextChannel = {
    adapterId: source.adapterId, capabilities: ['history', 'automation', 'range', 'edits', 'deletions'],
    account: async () => source.accountId,
    openWindow: (_source, _previous, range) => range ? '1' : 'live',
    async collect(_source, cursor, current, _signal, options) {
      await current()
      if (options?.automation) {
        const events = live ? [{...event, automationEvent:'group' as const}] : []
        live = false
        return { events, cursor: 'live-next', more: false }
      }
      cursors.push(cursor!)
      if (cursors.length > Math.max(100,pages.length+10)) throw Error('Unexpected repeated transport')
      if (pages.slow) vi.setSystemTime(Date.now()+16000)
      const page = Number(cursor)
      const more = !!pages.cycle || page < pages.length
      const original = pages.edited ? {...event, edited:true as const, updatedAt:event.at+1, text:'x'.repeat(65536)} : event
      const events = page === 1 ? [original] : pages.withdrawn && !more ? [{...event, deleted:true as const, text:''}] : []
      return { events, cursor: String(pages.cycle && page === pages.cycle+1 ? pages.cycle : page+1), more }
    }
  }
  const f = fixture(true, source.accountId, undefined, [channel])
  const dispatch = vi.fn<HookDestination['threads']['dispatch']>(async (_work, _body, tick, check, _report,
    _path, _authorize, _original, _agent, verify, beforeSubmit) => {
    await check()
    await verify!('worker')
    beforeSubmit!({ threadId: 'thread', inputKey: { kind: 'prompt', agentSessionId: 'worker', expectedRun: { runId: 'run' }, submissionId: tick.operationId } })
    return { conversationId: 'thread', agentSessionId: 'worker', messageId: tick.operationId }
  })
  await f.grant()
  await f.host.automationHooks.call('automation.hook', { ...ref, target, enabled:true,
    rule: {event:'group', thread:'reuse', revision:0, debounceMs:0, maxWaitMs:30000, prompt:'observe'} },person)
  const start = () => f.host.runner.start({
    threads: {dispatch, isDispatching:()=>false, inspectOccurrence:vi.fn(), reconcileOccurrence:vi.fn(), readHistory:vi.fn()},
    resource: async () => ({path:'/homes'})
  })
  const receipt = async () => (await f.host.owner.call('context.sharing',{source},person)).items[0]!.latest!
  const poll = async (ms=0) => {
    vi.setSystemTime(Date.now()+ms)
    await f.host.runner.poll()
  }
  start()
  await poll()
  const original = await receipt()
  expect(original.execution?.status).toBe('pending')
  return { poll, receipt, dispatch, original, cursors, pages, path:f.path, reopen(quota?:number) { f.reopen(quota); start() } }
}

it('retains the original operation when a verified edit cannot fit the Context quota', async () => {
  const f = await pending()
  const quota = statSync(f.path).size + 8192
  f.pages.edited = true
  f.reopen(quota)
  await f.poll()
  expect(f.cursors).toEqual(['1'])
  expect(f.dispatch).not.toHaveBeenCalled()
  expect(statSync(f.path).size).toBeLessThanOrEqual(quota)
  expect((await f.receipt()).execution).toMatchObject({status:'unknown',issue:expect.stringMatching(/quota/i)})
  f.reopen()
  await f.poll(30000)
  expect(f.cursors).toEqual(['1','1'])
  expect(f.dispatch).not.toHaveBeenCalled()
  expect(await f.receipt()).toMatchObject({submissionId:f.original.submissionId,execution:{status:'cancelled'}})
})

it.each([1, 35])('stops a cursor cycle starting on page %i and retries the same unsubmitted operation', async start => {
  const f = await pending()
  f.pages.cycle = start
  await f.poll()
  if (start === 35) {
    expect(f.cursors).toHaveLength(32)
    await f.poll(1000)
    await f.poll(1000)
    expect(f.cursors).toHaveLength(66)
  } else expect(f.cursors).toEqual(['1','2'])
  expect(f.dispatch).not.toHaveBeenCalled()
  expect((await f.receipt()).execution).toMatchObject({status:'unknown',issue:expect.any(String)})
  f.pages.cycle = 0
  await f.poll(15000)
  expect(f.cursors.at(-1)).toBe('1')
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0]![2].operationId).toBe(f.original.submissionId)
})

it('yields after 32 pages and continues a healthy original window without replaying its prefix', async () => {
  const f = await pending()
  f.pages.length = 40
  await f.poll()
  expect(f.cursors).toHaveLength(32)
  expect(f.dispatch).not.toHaveBeenCalled()
  expect((await f.receipt()).execution?.status).toBe('unknown')
  await f.poll(1000)
  expect(f.cursors).toEqual(Array.from({length:40},(_,i)=>String(i+1)))
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0]![2].operationId).toBe(f.original.submissionId)
})

it('yields a slow page and honors a late deletion before delivery', async () => {
  const f = await pending()
  Object.assign(f.pages, {length:2,slow:true,withdrawn:true})
  await f.poll()
  expect(f.cursors).toEqual(['1'])
  f.pages.slow = false
  await f.poll(1000)
  expect(f.cursors).toEqual(['1','2'])
  expect(f.dispatch).not.toHaveBeenCalled()
  expect((await f.receipt()).execution?.status).toBe('cancelled')
})

it('restarts an unfinished version check from its original window after reopening the store', async () => {
  const f = await pending()
  f.pages.length = 40
  await f.poll()
  expect(f.dispatch).not.toHaveBeenCalled()
  f.reopen()
  f.pages.length = 1
  await f.poll(1000)
  expect(f.cursors[32]).toBe('1')
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0]![2].operationId).toBe(f.original.submissionId)
})
