import { it, expect, vi } from 'vitest'
import { downloadContextResource } from '../src/context/download.js'
const target = { source:{adapterId:'adapter',accountId:'a',channelId:'c'}, sequence:3,resourceId:'file' }
const inline = { ...target, mimeType:'application/octet-stream',base64:'YWJj' }
const chunk = { ...inline,transfer:{id:'reader',offset:0,done:false} }

it('does not ask for the next bytes until the destination confirms its write', async () => {
  const gate = Promise.withResolvers<void>()
  const wrote = Promise.withResolvers<void>()
  const read = vi.fn().mockResolvedValueOnce(chunk).mockResolvedValueOnce({
    ...inline,base64:'',transfer:{id:'reader',offset:3,done:true}
  })
  const pending = downloadContextResource(target,read,async bytes => {
    expect(Buffer.from(bytes).toString()).toBe('abc')
    wrote.resolve()
    await gate.promise
  })
  await wrote.promise
  expect(read).toHaveBeenCalledOnce()
  gate.resolve()
  expect(await pending).toBe(3)
  expect(read.mock.calls[1]?.[0]).toEqual({...target,transfer:{id:'reader',offset:3}})
})

it.each(['abort','disk'])('cancels at the received position after %s without publishing partial data', async cause => {
  const controller = new AbortController()
  const read = vi.fn(async () => {
    if (cause === 'abort') controller.abort()
    return chunk
  })
  const write = vi.fn(async () => { throw new Error('disk') })
  await expect(downloadContextResource(target,read,write,controller.signal)).rejects.toThrow()
  expect(write).toHaveBeenCalledTimes(cause === 'abort' ? 0 : 1)
  expect(read).toHaveBeenLastCalledWith({...target,transfer:{id:'reader',offset:3,cancel:true}},expect.anything())
})

it('only retries inline on explicit old-protocol refusal before the first byte', async () => {
  const rejected = { code:'INVALID_CONTROL_REQUEST', rpcCode:-32602 }
  const write = vi.fn(async () => {})
  for (const error of [{ ...rejected,controlFailure:{} },{ ...rejected,code:'CONTROL_PERMISSION_DENIED' }, new Error('offline')]) {
    const read = vi.fn().mockRejectedValue(error)
    await expect(downloadContextResource(target,read,write)).rejects.toBe(error)
    expect(read).toHaveBeenCalledOnce()
  }
  const read = vi.fn().mockRejectedValueOnce(rejected).mockResolvedValueOnce(inline)
  expect(await downloadContextResource(target,read,write)).toBe(3)
  expect(write).toHaveBeenCalledOnce()
  expect(read.mock.calls[1]?.[0]).toEqual(target)
})
