import { afterEach, expect, it, vi } from 'vitest'
import type { AppPageGrantRequest } from '@agentmux/core/control'
import { AppPermissionOwner } from '../../../packages/core/src/app-permission-owner.js'
import { confirmAppPageGrant, confirmPageDefault } from '../src/main/app-page-approval.js'

const show = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showMessageBox: show } }))

const intent: Required<AppPageGrantRequest> = { surface:'human-context', allow:['capture','focus','scroll'],
  windowId:'primary', documentGeneration:'doc-31', agentSessionId:'local-reader', runId:'run-44', operationId:'access-1', ttlMs:300_000 }
const denied = { code:'CONTROL_PERMISSION_DENIED' }
const authority = async () => 'original-runtime'
const owner = () => {
  const grants = new AppPermissionOwner()
  const main = { isDestroyed:() => false }
  const windows = { windowForDocument:vi.fn(() => main as never) }
  const ask = (request: Required<AppPageGrantRequest>) => confirmAppPageGrant(windows,request)
  return { grants, windows, ask, main }
}
afterEach(() => { show.mockReset() })

it('requires acceptance from the original window and prompts once for the same successful intent', async () => {
  const { grants, ask, main } = owner()
  try {
    show.mockResolvedValueOnce({ response:0 })
    await expect(grants.grant(intent,authority,ask)).rejects.toMatchObject(denied)
    expect(grants.list()).toEqual([])
    const [window, dialog] = show.mock.calls[0]!
    expect(window).toBe(main)
    expect(dialog).toMatchObject({ defaultId:0, cancelId:0, buttons:['Cancel','Allow for 5 min'] })
    expect(dialog.message).toContain(intent.surface)
    for (const expected of [intent.agentSessionId,intent.runId,intent.windowId,intent.documentGeneration,
      'Open the page','Scroll','screenshots','notification']) expect(dialog.detail).toContain(expected)
    show.mockResolvedValueOnce({response:1})
    const next = { ...intent, operationId:'accepted' }
    const result = await grants.grant(next,authority,ask)
    expect(await grants.grant(next,authority,ask)).toEqual(result)
    expect(show).toHaveBeenCalledTimes(2)
    expect(grants.revoke(result.grantId)).toBe(true)
    await expect(grants.grant(next,authority,ask)).rejects.toMatchObject(denied)
    expect(show).toHaveBeenCalledTimes(2)
  } finally { grants.dispose() }
})

it('discards a delayed answer after document changes, caller cancellation or a different Runtime', async () => {
  const { grants, windows, ask } = owner()
  try {
    show.mockImplementationOnce(async () => {
      windows.windowForDocument.mockReturnValueOnce({ isDestroyed:() => false } as never)
      return {response:1}
    })
    await expect(grants.grant(intent,authority,ask)).rejects.toMatchObject(denied)
    const stop = new AbortController()
    show.mockImplementationOnce(async () => { stop.abort(); return {response:1} })
    await expect(grants.grant(intent,authority,request => confirmAppPageGrant(windows,request,stop.signal))).rejects.toMatchObject(denied)
    show.mockResolvedValueOnce({response:1})
    const check = vi.fn().mockResolvedValueOnce('original').mockResolvedValueOnce('replacement')
    await expect(grants.grant(intent,check,ask)).rejects.toMatchObject(denied)
    expect(grants.list()).toEqual([])
  } finally { grants.dispose() }
})

it('never revives an empty permission slot when a later grant has already been revoked', async () => {
  const { grants, ask } = owner()
  const delayed = Promise.withResolvers<{response:number}>()
  try {
    show.mockImplementationOnce(() => delayed.promise).mockResolvedValueOnce({response:1})
    const first = grants.grant(intent,authority,ask)
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce())
    const second = await grants.grant({ ...intent, operationId:'second',allow:['scroll'] },authority,ask)
    expect(grants.revoke(second.grantId)).toBe(true)
    delayed.resolve({response:1})
    await expect(first).rejects.toMatchObject(denied)
    expect(grants.list()).toEqual([])
  } finally { grants.dispose() }
})

it('requires the person to restore screenshot access for all Agents over Unix and ignores unrelated settings', async () => {
  const { windows, main } = owner()
  await confirmPageDefault(windows, 'other.setting')
  expect(show).not.toHaveBeenCalled()
  const key = 'humanContext.agentPage.capture'
  show.mockResolvedValueOnce({ response: 0 })
  await expect(confirmPageDefault(windows, key)).rejects.toMatchObject(denied)
  expect(show).toHaveBeenCalledWith(main, expect.objectContaining({
    defaultId: 0, message: expect.stringContaining('all local Agents'), detail: expect.stringContaining('private messages')
  }))
  show.mockResolvedValueOnce({ response: 1 })
  await expect(confirmPageDefault(windows, key)).resolves.toBeUndefined()
})
