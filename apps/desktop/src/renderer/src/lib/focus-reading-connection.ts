import { observeRead } from '@agentmux/core/observation-read'
import type { MemberConversationEvent, SpaceMountMemberEvent, SpaceMountReadingTarget } from '../../../shared/space-mount'
import { api } from './api'
import { sourceConversationPort, type SourceConversationPort } from './focus-source-conversation'

/** A Focus source can outlive every visible reader. The port is stable, the
 * underlying connection lasts only through its calls, watches and held pages.
 * Main alone owns Core release tokens and resolves outstanding returns. */
export function focusReadingConnection(target: SpaceMountReadingTarget, lifetime: AbortSignal,
  receive: (event: SpaceMountMemberEvent, established: boolean) => void, onOpen: () => void) {
  const windows = new Set<string>()
  let users = 0
  let active: ReturnType<typeof connect> | undefined

  function connect() {
    const controller = new AbortController()
    const signal = AbortSignal.any([lifetime, controller.signal])
    const observations = new Map<string, (event: MemberConversationEvent) => void>()
    let established = false
    const opening = api.spaceMounts.reading(target, event => {
      if (signal.aborted) return
      if (event.type === 'conversation') observations.get(event.readerId)?.(event.observation)
      else receive(event, established)
    }, signal).then(surface => {
      if (signal.aborted) {
        void surface.dispose()
        signal.throwIfAborted()
      }
      signal.addEventListener('abort', () => { void surface.dispose() }, { once: true })
      const port = sourceConversationPort(surface, target.target.agentSessionId, observations, signal)
      established = true
      onOpen()
      return port
    }).catch(cause => {
      if (active?.controller === controller) active = undefined
      throw cause
    })
    return { controller, opening }
  }
  function retireIfIdle() {
    if (users || windows.size) return
    const previous = active
    active = undefined
    previous?.controller.abort()
  }
  function release() { users--; retireIfIdle() }
  function retain(signal: AbortSignal) {
    if (signal.aborted) return
    users++
    signal.addEventListener('abort', release, { once: true })
  }
  async function use<T>(call: (port: SourceConversationPort) => Promise<T>, signal?: AbortSignal) {
    lifetime.throwIfAborted()
    signal?.throwIfAborted()
    users++
    try {
      const connection = active ??= connect()
      const port = await observeRead(connection.opening, signal)
      lifetime.throwIfAborted()
      signal?.throwIfAborted()
      return await call(port)
    } finally { release() }
  }
  function held<T extends { window: { id: string } }>(page: T): T {
    windows.add(page.window.id)
    return page
  }

  const port: SourceConversationPort = {
    readAgentConversation: (input, options) => use(reader => reader.readAgentConversation(input, options).then(held), options?.signal),
    readConversationChanges: (input, options) => use(reader => reader.readConversationChanges(input, options).then(held), options?.signal),
    observeConversation: (input, listener, options) => use(async reader => {
      const handle = await reader.observeConversation(input, listener, options)
      retain(handle.closed)
      return handle
    }, options?.signal),
    resource: input => use(reader => reader.resource(input)),
    async returnConversationWindow(input) {
      if (lifetime.aborted) return
      if (!active) throw Error('The original Focus reading connection has ended.')
      const reader = await active.opening
      if (!windows.has(input.viewId)) throw Error('The original Focus reading window is no longer held by this reader.')
      // The reader checks the exact original synchronously. Once dispatched,
      // Main owns the release even when its receipt outlives the last reader.
      const receipt = reader.returnConversationWindow(input)
      windows.delete(input.viewId)
      retireIfIdle()
      return receipt
    },
  }
  return { port, retain, connected: () => !!active }
}
