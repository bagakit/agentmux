import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { forwardAgentMuxRpcStdio } from '../src/agentmux-rpc-stdio.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxRpcLines, parseRpcRequest, rpcEncode } from '../src/public-rpc-frame.js'
import { AgentMuxRpcRemoteTransport } from '../src/rpc-remote-transport.js'

vi.mock('../src/rpc-remote-transport.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/rpc-remote-transport.js')>(),
  AgentMuxRpcRemoteTransport: vi.fn(function () { throw new Error('No external stdio transport in this fixture') })
}))

const url = 'amux://context/human/chat/123456789ABC/message/123456789DEF'
const caller = { agentSessionId:'123456789XYZ', capability:'fixture' }
const grant = {url, agentSessionId:caller.agentSessionId, sequence:3, allow:true}
const denied = {code:'CONTROL_PERMISSION_DENIED'}

it.each([{transport:'ssh',host:'fixture.invalid'}, {transport:'tailcat',address:'tcFixture',keyFile:'fixture'}] as const)(
  'rejects single-message grants and reads before opening $transport', async endpoint => {
    const client = await connectAgentMuxRpc({endpoint})
    try {
      await expect(client.call('context.share-link',grant)).rejects.toMatchObject(denied)
      await expect(client.call('context.share-link',{...grant,allow:false})).rejects.toMatchObject(denied)
      await expect(client.call('context.read-link',{url},{credentials:caller})).rejects.toMatchObject(denied)
      expect(AgentMuxRpcRemoteTransport).not.toHaveBeenCalled()
    } finally { await client.dispose() }
  }
)

it.each([
  {method:'context.share-link',params:grant},
  {method:'context.read-link',params:{url,caller}}
])('rejects an entire stdio frame containing $method and preserves the next independent frame', async request => {
  const root = await mkdtemp(join(tmpdir(),'amx-link-'))
  const path = join(root,'owner.sock')
  const forwarded: unknown[] = []
  const server = createServer(socket => {
    const lines = new AgentMuxRpcLines()
    socket.on('data',chunk => lines.accept(chunk,value => {
      forwarded.push(value)
      const replies = (Array.isArray(value) ? value : [value]).map(parseRpcRequest)
        .filter(row => Object.hasOwn(row,'id')).map(({id}) => ({jsonrpc:'2.0',id,result:'fixture'}))
      if (replies.length) socket.write(rpcEncode(Array.isArray(value) ? replies : replies[0]))
    }))
  })
  const input = new PassThrough(), output = new PassThrough(), abort = new AbortController()
  const lines = new AgentMuxRpcLines(), replies: unknown[] = []
  output.on('data',chunk => lines.accept(chunk,value => replies.push(value)))
  try {
    await new Promise<void>((resolve,reject) => server.once('error',reject).listen(path,resolve))
    const bridge = forwardAgentMuxRpcStdio({endpoint:{transport:'unix',path},input,output,signal:abort.signal})
    const link = {jsonrpc:'2.0',id:1,...request}
    const next = {jsonrpc:'2.0',id:4,method:'context.access',params:{method:request.method}}
    try {
      input.write(rpcEncode(link))
      const batch = rpcEncode([{...next,id:2},{...link,id:3}])
      input.write(batch.slice(0,20))
      const notification = rpcEncode([{jsonrpc:'2.0',...request},{...next,id:5}])
      input.write(batch.slice(20) + notification + rpcEncode(next))
      await vi.waitFor(() => expect(replies).toHaveLength(4), { timeout:5_000 })
      const refusal = (id:number) => ({id,error:{data:denied}})
      expect(replies).toMatchObject([refusal(1),[refusal(2),refusal(3)],[refusal(5)],{id:4,result:'fixture'}])
      expect(forwarded).toEqual([next])
    } finally { abort.abort(); await bridge }
  } finally {
    input.destroy()
    output.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root,{recursive:true,force:true})
  }
})
