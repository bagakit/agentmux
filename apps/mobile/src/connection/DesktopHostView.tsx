import { useEffect, useRef, useState } from 'react'
import { connectHostedAgentMux, type AgentMuxHostedClient, type AgentMuxHostedRpcPort } from '@agentmux/core/hosted'
import type { AgentMuxRuntimeFence } from '@agentmux/core'
import type { HostRouteWorkfaceAccess } from '@agentmux/core/host-route'
import type { ClientUiPlatform } from '@agentmux/client-ui/platform'
import type { MobileConnection } from '../conversation/use-hosted-conversation'
import { getDeviceWorkface } from '../recovery/device-workface'
import { prepareMobileApp } from './prepare-mobile-app'
import './startup.css'

type Reply<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }
type InputAccess = Pick<HostRouteWorkfaceAccess, 'promptInput' | 'terminalInput'>
type RemoteHostViewBridge = {
  ready(owner: AgentMuxRuntimeFence | null, token?: string, issue?: { message: string; code?: string }): Promise<boolean>
  inputAccess(token: string, owner: AgentMuxRuntimeFence): Promise<Reply<InputAccess>>
  request(token: string, method: string, params: unknown, fence?: AgentMuxRuntimeFence): Promise<Reply<unknown>>
  subscribe(token: string, method: string, params: unknown, fence?: AgentMuxRuntimeFence): Promise<Reply<void>>
  cancel(token: string): Promise<void>
  onFrame(receive: (token: string, kind: string, value?: unknown) => void): () => void
}
function unwrap<T>(value: Reply<T>) {
  if (!value.ok) throw Object.assign(new Error(value.error.message), value.error)
  return value.value
}

function remoteHostRpc(bridge: RemoteHostViewBridge) {
  const token = () => crypto.randomUUID()
  let eventsReader: string | undefined
  const cancel = (id: string) => { void bridge.cancel(id).catch(() => {}) }
  async function read<T>(dispatch: (id: string) => Promise<Reply<T>>, signal?: AbortSignal): Promise<T> {
    const id = token()
    signal?.throwIfAborted()
    const abort = () => cancel(id)
    signal?.addEventListener('abort', abort, { once: true })
    try { return unwrap(await dispatch(id)) }
    finally { signal?.removeEventListener('abort', abort) }
  }
  const request = (method: string, params: unknown, signal?: AbortSignal, fence?: AgentMuxRuntimeFence): Promise<never> =>
    read(id => bridge.request(id, method, params, fence), signal) as Promise<never>
  const subscribe: NonNullable<AgentMuxHostedClient['subscribeRpc']> = (method, params, handlers) => {
    const id = token(), { signal } = handlers
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      let started = false
      const dispose = async () => {
        if (eventsReader === id) eventsReader = undefined
        release(); signal?.removeEventListener('abort', abort); cancel(id)
      }
      const finish = (cause?: unknown) => {
        void dispose()
        const error = cause ? Object.assign(new Error('Remote View stream closed.'), cause) : undefined
        if (started) handlers.onEnd?.(error)
        else reject(error ?? new Error('Remote View stream closed before connection.'))
      }
      const abort = () => finish(signal?.reason ?? new Error('Remote View request cancelled.'))
      const release = bridge.onFrame((request, kind, value) => {
        if (request !== id) return
        if (kind === 'initial') {
          if (method === 'runtime.events') eventsReader = id
          try { handlers.onInitial(value as never); started = true; resolve({ subscriptionId: id, dispose }) }
          catch (cause) { finish(cause) }
        } else if (kind === 'event') handlers.onEvent(value as never)
        else if (kind === 'end') finish(value)
      })
      signal?.addEventListener('abort', abort, { once: true })
      void bridge.subscribe(id, method, params, handlers.runtimeFence).then(reply => {
        if (!reply.ok) finish(reply.error)
      }, finish)
    })
  }
  const call: NonNullable<AgentMuxHostedClient['forwardRpc']> = (method, params, context, fence) =>
    request(method, params, context?.signal, fence ?? context?.runtimeFence)
  return { request, call, subscribe, currentEventsReader: () => eventsReader,
    inputAccess: (owner: AgentMuxRuntimeFence, signal: AbortSignal) => read(id => bridge.inputAccess(id, owner), signal) }
}

export function DesktopHostView({ bridge, runtimeId, platform, signed, confirm }: {
  bridge: RemoteHostViewBridge; runtimeId: string; platform: ClientUiPlatform; signed?: boolean; confirm?: boolean
}) {
  const [retry, setRetry] = useState(0)
  const [App, setApp] = useState<(typeof import('../MobileApp'))['MobileApp']>()
  const [client, setClient] = useState<AgentMuxHostedClient | null>(null)
  const [connection, setConnection] = useState<MobileConnection>({ state: 'connecting', message: 'Opening Remote View…' })
  const [inputAccess, setInputAccess] = useState<InputAccess>()
  const refreshInputAccess = useRef<() => void>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    let owned: AgentMuxHostedClient | undefined, release: (() => void) | undefined
    let accessRead = 0, initialReady = false
    async function connect() {
      const module = await prepareMobileApp()
      controller.signal.throwIfAborted()
      const rpc = remoteHostRpc(bridge)
      owned = await connectHostedAgentMux({
        rpc: { call: (method, params, options) => rpc.request(method, params, options?.signal), subscribe: rpc.subscribe } as AgentMuxHostedRpcPort,
        forwardRpc: rpc.call, subscribeRpc: rpc.subscribe, expectedRuntimeId: runtimeId, sessions: 'summary', waitForReady: false,
      })
      if (controller.signal.aborted) { await owned.dispose(); return }
      let workfaceIssue: string | undefined
      const connected = { state: 'connected', message: 'Connected to the device' } as const
      function readAccess() {
        if (!signed || controller.signal.aborted) return
        const owner = owned?.runtimeOwnerIdentity()
        if (!owner) return
        const read = ++accessRead
        setInputAccess(undefined)
        void rpc.inputAccess({ runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }, controller.signal)
          .then(value => {
            if (!controller.signal.aborted && read === accessRead) setInputAccess(value)
          }).catch(() => {})
      }
      refreshInputAccess.current = readAccess
      const show = (value: MobileConnection) => {
        if (!controller.signal.aborted) setConnection({ ...value, paired: true, ...(workfaceIssue && !value.issue ? { issue: workfaceIssue } : {}) })
      }
      const client = owned
      release = client.onEvent(event => {
        if (event.type === 'session-observation-state' && initialReady) {
          if (event.observation.state === 'ready') {
            void bridge.ready(client.runtimeOwnerIdentity(), rpc.currentEventsReader()).catch(() => {})
            show(connected)
            readAccess()
          } else if (event.observation.diagnostic) {
            show({ ...connected, issue: event.observation.diagnostic.message })
          }
          return
        }
        if (event.type !== 'connection-state' || event.observationOrigin.boundary !== 'consumer-core') return
        if (event.state === 'restored') {
          if (owned) void bridge.ready(owned.runtimeOwnerIdentity(), rpc.currentEventsReader()).catch(() => {})
          show(connected)
          if (initialReady) readAccess()
        } else {
          accessRead++
          if (signed) setInputAccess(undefined)
          show({ state: event.state === 'unrecoverable' ? 'unavailable' : 'disconnected', message: 'The saved device connection is unavailable.',
            ...(event.diagnostic ? { issue: event.diagnostic.code + ' · ' + event.diagnostic.message } : {}) })
        }
      })
      async function showWorkface() {
        try { await getDeviceWorkface().confirmHost({ origin: location.origin, hostId: runtimeId }) }
        catch { workfaceIssue = 'The device connection is available. Saving this window’s workface could not be confirmed.' }
        controller.signal.throwIfAborted()
        setClient(client)
        setApp(() => module.MobileApp)
      }
      if (!confirm) await showWorkface()
      await owned.connect()
      const ready = bridge.ready(owned.runtimeOwnerIdentity(), rpc.currentEventsReader())
      if (confirm) {
        if (!await ready) { await owned.dispose(); return }
        await showWorkface()
      } else if (signed) await ready
      else void ready.catch(() => {})
      initialReady = true
      show(connected)
      readAccess()
    }
    setClient(null)
    setConnection({ state: 'connecting', message: 'Opening Remote View…' })
    void connect().catch(cause => {
      if (!controller.signal.aborted) {
        const issue = cause instanceof Error ? cause.message : String(cause)
        const code = cause instanceof Error && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined
        void bridge.ready(null, undefined, { message: issue, ...(code ? { code } : {}) }).catch(() => {})
        setConnection({ state: 'unavailable', message: 'The saved device connection is unavailable.', issue })
      }
    })
    return () => { controller.abort(); refreshInputAccess.current = undefined; release?.(); void owned?.dispose() }
  }, [bridge, platform, retry, runtimeId, signed, confirm])
  const inspectInput = signed && connection.state === 'connected'
  const panel = inspectInput ? <button type="button" onClick={() => refreshInputAccess.current?.()}>Check input access</button>
    : <button type="button" onClick={() => setRetry(value => value + 1)}>Check connection again</button>
  const displayedConnection = inspectInput ? { ...connection, message: inputAccess
    ? `Last checked · Prompt input ${inputAccess.promptInput ? 'granted' : 'read-only'} · Terminal input ${inputAccess.terminalInput ? 'granted' : 'read-only'}`
    : 'Input access unconfirmed' } : connection
  return App ? <App client={client} connection={displayedConnection} platform={platform} connectionPanel={panel} />
    : <main className="mobile-startup" role="status"><p>{connection.message}</p>{connection.issue && <p>{connection.issue}</p>}
      {connection.state === 'unavailable' ? panel : null}</main>
}

export function desktopHostViewBridge(): RemoteHostViewBridge | undefined {
  return (window as typeof window & { amuxRemoteHostView?: RemoteHostViewBridge }).amuxRemoteHostView
}
