import { AgentMuxError } from './errors.js'

export function rpcTransportError(error: unknown, boundary: 'protocol' | 'connection' | 'unix-connect' = 'protocol'): Error {
  if (error instanceof AgentMuxError) return error
  const errno = (error as { code?: string })?.code
  if (boundary === 'unix-connect' && (errno === 'EACCES' || errno === 'EPERM')) {
    return new AgentMuxError('Access to the local AgentMux control socket was denied.', 'CONTROL_CONNECTION_FAILED', `connect: ${errno}`)
  }
  const unavailable = boundary !== 'protocol' && (errno === 'ENOENT' || errno === 'ECONNREFUSED')
  return new AgentMuxError(unavailable ? 'RPC owner is unavailable.' : 'RPC connection failed; its business outcome is unconfirmed.',
    unavailable ? 'CONTROL_UNAVAILABLE'
      : boundary === 'protocol' ? 'CONTROL_PROTOCOL_ERROR' : 'CONTROL_CONNECTION_FAILED')
}
