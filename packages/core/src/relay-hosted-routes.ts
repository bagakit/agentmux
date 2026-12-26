import { relayOpeningFailure, type RetryOpening } from './hosted-prompt-opening.js'
import { generateKeyPair } from '@agentmux/relay/e2ee'
import { parseConnectionOffer, type ConnectionOffer } from '@agentmux/relay/offer'
import { randomClientRequestId } from './client-request-id.js'
import { AgentMuxError } from './errors.js'
import { parseHostedBootstrap, parseHostedRuntimeOwnerIdentity } from './hosted-value.js'
import { firstAvailableRead, observeRead } from './observation-read.js'
import { parseRpcResponse, rpcRecord, rpcResponseError, type JSONRPCRequest } from './public-rpc-http.js'
import { createAgentMuxRpcRelayClient, type AgentMuxRelayOpening, type AgentMuxRpcRelayClient, type AgentMuxRpcRelayOptions, type AgentMuxRpcRelayReader } from './public-rpc-relay.js'
import type { AgentMuxHostedRelayRecheck, AgentMuxRuntimeFence } from './hosted-client-contract.js'
import type { ConnectionFailure } from './remote-transport-observation.js'

// Route qualification bypasses the Hosted exchange. Both reads must still
// release an unresponsive reader so that the original caller can reconnect.
export const HOSTED_RELAY_REPLY_MS = 60_000

async function readRelay(relay: AgentMuxRpcRelayClient, method: string, params: object, signal: AbortSignal): Promise<unknown> {
  const id = randomClientRequestId()
  let opening: Promise<AgentMuxRpcRelayReader> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    const frame = await new Promise<unknown>((resolve, reject) => {
      deadline = setTimeout(() => reject(new AgentMuxError(
        'Relay route qualification is unconfirmed.', 'CONTROL_TIMEOUT')), HOSTED_RELAY_REPLY_MS)
      opening = relay.open({ jsonrpc: '2.0', id, method, params },
        resolve, error => reject(error ?? unavailable()), signal, false)
      void opening.catch(reject)
    })
    const response = parseRpcResponse(frame)
    if (response.id !== id) throw new AgentMuxError('The Relay observation belongs to another request.', 'CONTROL_PROTOCOL_ERROR')
    const error = rpcResponseError(response)
    if (error) throw error
    return response.result
  } finally {
    clearTimeout(deadline)
    await opening?.then(reader => reader.dispose(), () => {})
  }
}

async function readRuntime(relay: AgentMuxRpcRelayClient, expectedRuntimeId: string | undefined, signal: AbortSignal) {
  const result = await readRelay(relay, 'runtime.owner.identity', expectedRuntimeId ? { expectedRuntimeId } : {}, signal)
  const owner = parseHostedRuntimeOwnerIdentity(rpcRecord(result, ['owner'], 'CONTROL_PROTOCOL_ERROR').owner)
  if (expectedRuntimeId && owner.runtimeId !== expectedRuntimeId) {
    throw new AgentMuxError('The Relay replied for a different original Runtime.', 'RUNTIME_OWNER_MISMATCH')
  }
  return owner
}

async function admitWorkface(relay: AgentMuxRpcRelayClient, expectedRuntimeId: string | undefined, signal: AbortSignal,
  failed?: (phase: 'identity' | 'workface-access', error: unknown) => void) {
  let phase: 'identity' | 'workface-access' = 'identity'
  try {
    const { runtimeId, ownerInstanceId } = await readRuntime(relay, expectedRuntimeId, signal)
    phase = 'workface-access'
    return await readWorkface(relay, { runtimeId, ownerInstanceId }, signal)
  } catch (error) {
    failed?.(phase, error)
    throw error
  }
}

async function readWorkface(relay: AgentMuxRpcRelayClient, fence: AgentMuxRuntimeFence, signal: AbortSignal) {
  const result = await readRelay(relay, 'runtime.bootstrap', { consumerId: randomClientRequestId(),
    fence, agentSessionIds: [] }, signal)
  const { owner } = parseHostedBootstrap(result, 'full', [])
  if (owner.runtimeId !== fence.runtimeId || owner.ownerInstanceId !== fence.ownerInstanceId) {
    throw new AgentMuxError('The workface read belongs to another Runtime owner.', 'RUNTIME_OWNER_MISMATCH')
  }
  return owner
}

const unavailable = () => new AgentMuxError('No known Relay address currently confirms the original Runtime. The original Sessions are retained.', 'CONTROL_UNAVAILABLE')
// Silence only gives another carrier a chance to qualify. It never expires the reader.
const WORKFACE_PROGRESS_WAIT_MS = 2_000
const CARRIER_CHECK_MS = 2_000
const MAX_STANDBY_RECHECK_WAIT_MS = 8_000
const CONCURRENT_WORKFACE_CHECKS = 4
type RelayAddress = ConnectionOffer['relay']
const sameAddress = (left: RelayAddress, right: RelayAddress) => left.endpoint === right.endpoint && left.useTls === right.useTls
const addressKey = (relay: RelayAddress) => JSON.stringify([relay.useTls, relay.endpoint])
type WorkfaceReader = { signal: AbortSignal; fence: AgentMuxRuntimeFence; confirmed: boolean; phase: 'subscription' | 'initial-state'
  readOwner?: AgentMuxRpcRelayReader['readStreamingOwner']; end(error: Error): void
  foreground?: { active: AbortController; result: Promise<AgentMuxHostedRelayRecheck> } }
type Route = { address: RelayAddress; workfaceReader?: WorkfaceReader; takeover?: true }
export type HostedRelayReader = AgentMuxRpcRelayReader & { noteWorkfaceProgress?(): void; confirmWorkface?(): void }

async function waitForCarrierCheck(delay: number, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { await observeRead(new Promise<void>(resolve => { timer = setTimeout(resolve, delay) }), signal) }
  finally { clearTimeout(timer) }
}

export type HostedRelayRouteOptions = AgentMuxRpcRelayOptions & {
  relayOpening?: AgentMuxRelayOpening
  readSameOriginDescription?: (signal: AbortSignal) => Promise<ConnectionOffer>
}

/** Selects only a carrier. The Hosted client retains the consumer, leases and reconnect policy. */
export function createHostedRelayRoutes({ offer: { alternateRelays: offered, ...offer }, readSameOriginDescription,
  keyPair = generateKeyPair(), createWebSocket, relayOpening }: HostedRelayRouteOptions,
  observeOpeningFailures?: (failures: ConnectionFailure<number>[]) => void, savedRelays?: RelayAddress[]): Omit<AgentMuxRpcRelayClient, 'open'> & {
    open(request: JSONRPCRequest, onFrame: (frame: unknown) => Error | void,
      onEnd: (error?: Error) => void, signal: AbortSignal, stream: boolean, retry?: RetryOpening): Promise<HostedRelayReader>
    pinRuntime(runtimeId: string): void
    refreshDescription(): void
    recheckReader(): Promise<AgentMuxHostedRelayRecheck>
    preflightWorkface(expectedRuntimeId: string | undefined, signal: AbortSignal): Promise<string>
    advanceWorkfaceOpening(signal: AbortSignal): Promise<boolean>
    workfaceRelay(): RelayAddress | undefined
    takeOpeningFailures(): ConnectionFailure<number>[]
    readCurrentWorkface(fence: AgentMuxRuntimeFence, signal: AbortSignal): Promise<{ relay: RelayAddress; runtimeId: string } | null>
  } {
  const relays = new Map<string, AgentMuxRpcRelayClient>()
  const relayFor = (relay: RelayAddress) => {
    const key = addressKey(relay)
    let value = relays.get(key)
    if (!value) {
      value = createAgentMuxRpcRelayClient({ keyPair, ...(createWebSocket ? { createWebSocket } : {}), offer: { ...offer, relay } }, relayOpening)
      relayOpening = undefined
      relays.set(key, value)
    }
    return value
  }
  const closing = new AbortController()
  let runtimeId: string | undefined
  let current: Route = { address: offer.relay }
  let interrupted = false
  const refusedWorkfaceReaders = new Set<string>()
  const recentlyDisconnected = new Map<string, number>()
  let checking: Promise<typeof current> | undefined
  let alternates = savedRelays ?? offered ?? []
  let reading: Promise<void> | undefined
  let qualifyCarrier = readRuntime
  const approved = new Map<string, number>()
  for (const [index, address] of [offer.relay, ...alternates].entries()) {
    const key = addressKey(address)
    if (!approved.has(key)) approved.set(key, index)
  }
  let openingFailures: Map<string, ConnectionFailure<number>> | undefined
  const recordFailure = (address: RelayAddress, phase: ConnectionFailure<number>['phase'], outcome: ConnectionFailure<number>['outcome']) => {
    if (!openingFailures) return
    const candidate = approved.get(addressKey(address))
    if (candidate === undefined) return
    const key = candidate + ':' + phase
    if (openingFailures.get(key)?.outcome === outcome) return
    openingFailures.set(key, { candidate, phase, outcome })
    if (observeOpeningFailures) {
      try { observeOpeningFailures([...openingFailures.values()].map(failure => ({ ...failure }))) }
      catch (error) { console.warn('Opening phases could not be reported.', error) }
    }
  }
  const recordReadFailure = (address: RelayAddress, phase: 'identity' | 'workface-access', error: unknown) => {
    const code = error instanceof AgentMuxError ? error.code : undefined
    const unavailable = code === 'CONTROL_UNAVAILABLE' || code === 'CONTROL_CONNECTION_FAILED'
    recordFailure(address, unavailable && phase === 'identity' ? 'transport' : phase,
      code === 'CONTROL_TIMEOUT' || error instanceof DOMException && error.name === 'TimeoutError' ? 'unconfirmed' : 'failed')
  }
  const canReadWorkface = (address: RelayAddress) => {
    const key = addressKey(address)
    return !refusedWorkfaceReaders.has(key) && (recentlyDisconnected.get(key) ?? 0) <= performance.now()
  }

  const readAlternates = async (read: NonNullable<HostedRelayRouteOptions['readSameOriginDescription']>) => {
    const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(3_000)])
    try {
      const description = parseConnectionOffer(await observeRead(read(signal), signal))
      if (signal.aborted || description.serverId !== offer.serverId || description.daemonPublicKeyB64 !== offer.daemonPublicKeyB64 ||
          !sameAddress(description.relay, offer.relay)) return
      // A route-aware Host returns an array, including when it has no alternates.
      if (description.alternateRelays !== undefined) alternates = description.alternateRelays
    } catch { /* A failed description read leaves the original routes available. */ }
  }

  const select = async (expectedRuntimeId: string) => {
    const preferred = current.address
    const opening = current.workfaceReader
    const confirm = async (address: RelayAddress) => {
      closing.signal.throwIfAborted()
      if (!canReadWorkface(address)) return undefined
      const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(CARRIER_CHECK_MS)])
      const relay = relayFor(address)
      const identity = opening && !opening.confirmed
        ? readWorkface(relay, opening.fence, signal)
        : qualifyCarrier(relay, expectedRuntimeId, signal)
      const confirmed = await identity.then(() => true, error => {
        if (!closing.signal.aborted) recordReadFailure(address, opening && !opening.confirmed ? 'workface-access' : 'identity', signal.aborted ? signal.reason : error)
        return false
      })
      closing.signal.throwIfAborted()
      if (!interrupted) return current
      if (!confirmed) return undefined
      interrupted = false
      return current = { address }
    }
    const retained = await confirm(preferred)
    if (retained) return retained
    await reading
    if (!interrupted) return current
    if (!alternates.length) return current
    for (const address of [offer.relay, ...alternates]) {
      if (sameAddress(address, preferred)) continue
      const next = await confirm(address)
      if (next) return next
    }
    // A later Hosted read can try the approved addresses again after this round.
    refusedWorkfaceReaders.clear()
    throw unavailable()
  }
  const selectRoute = (id: string, signal: AbortSignal) =>
    observeRead(checking ??= select(id).finally(() => { checking = undefined }), signal)

  const findWorkfaceStandby = async (fence: AgentMuxRuntimeFence, signal: AbortSignal, readWait: number, exclude?: RelayAddress,
    concurrent = CONCURRENT_WORKFACE_CHECKS) => {
    const candidates = [offer.relay, ...alternates].filter(address => !(exclude && sameAddress(address, exclude)) &&
      !refusedWorkfaceReaders.has(addressKey(address)))
    if (candidates.length === 0) return null
    const eligible = candidates.filter(canReadWorkface)
    if (eligible.length === 0) return undefined
    const checking = new AbortController()
    const lifetime = AbortSignal.any([signal, checking.signal])
    try {
      return await firstAvailableRead(eligible, concurrent, lifetime, async (address, probeSignal) => {
        const readSignal = AbortSignal.any([probeSignal, AbortSignal.timeout(readWait)])
        // A scoped read on the original device and exact Runtime fence never opens a second directory.
        try {
          const owner = await readWorkface(relayFor(address), fence, readSignal)
          if (owner.availability !== 'connected') throw unavailable()
        }
        catch (error) {
          if (!lifetime.aborted) recordReadFailure(address, 'workface-access', readSignal.aborted ? readSignal.reason : error)
          throw error
        }
        return address
      })
    } catch (error) {
      if (!(error instanceof AggregateError)) throw error
      return undefined
    } finally { checking.abort() }
  }

  const waitForWorkfaceStandby = async (fence: AgentMuxRuntimeFence, signal: AbortSignal, exclude?: RelayAddress) => {
    let delay = WORKFACE_PROGRESS_WAIT_MS
    let readWait = CARRIER_CHECK_MS
    for (;;) {
      signal.throwIfAborted()
      const address = await findWorkfaceStandby(fence, signal, readWait, exclude)
      signal.throwIfAborted()
      if (address !== undefined) return address
      await waitForCarrierCheck(delay, signal)
      delay = Math.min(delay * 2, MAX_STANDBY_RECHECK_WAIT_MS)
      // A quiet standby may be slow rather than unavailable. Give later reads
      // more of the caller's remaining wait, still cancelled by original progress.
      readWait = Math.min(readWait * 2, 2 ** 31 - 1)
    }
  }

  const watchWorkfaceProgress = (route: Route, reader: WorkfaceReader, onEnd: (error?: Error) => void) => {
    const signal = AbortSignal.any([reader.signal, closing.signal])
    const ownsOpening = () => current === route && route.workfaceReader === reader && !reader.confirmed && !signal.aborted
    let pending: AbortController | undefined
    const checkStandby = async (lifetime: AbortSignal) => {
      await waitForCarrierCheck(WORKFACE_PROGRESS_WAIT_MS, lifetime)
      const address = await waitForWorkfaceStandby(reader.fence, lifetime, route.address)
      if (!address || lifetime.aborted || !ownsOpening()) return
      recordFailure(route.address, reader.phase, 'unconfirmed')
      interrupted = false
      current = { address, takeover: true }
      // The port closes this exact stream before waking the original consumer to subscribe again.
      onEnd(new AgentMuxError('The initial workface state stopped advancing on this Relay. Reading the original Runtime on an approved route.', 'CONTROL_UNAVAILABLE'))
    }
    return {
      progress() {
        if (!ownsOpening()) return
        pending?.abort()
        const lifetime = AbortSignal.any([signal, (pending = new AbortController()).signal])
        void checkStandby(lifetime).catch(error => {
          if (!lifetime.aborted && ownsOpening()) console.warn('The standby workface observation is unconfirmed.', error)
        })
      },
      stop() { pending?.abort() }
    }
  }

  return {
    async recheckReader() {
      const route = current, reader = route.workfaceReader
      if (!reader?.confirmed || !reader.readOwner || reader.signal.aborted || closing.signal.aborted) return
      if (reader.foreground) return await reader.foreground.result
      const active = new AbortController()
      const signal = AbortSignal.any([active.signal, reader.signal, closing.signal])
      const ownsReader = () => current === route && route.workfaceReader === reader && !reader.signal.aborted && !closing.signal.aborted
      void reader.readOwner(reader.fence.runtimeId, signal).then(result => {
        const owner = parseHostedRuntimeOwnerIdentity(rpcRecord(result, ['owner'], 'CONTROL_PROTOCOL_ERROR').owner)
        if (owner.runtimeId === reader.fence.runtimeId && owner.ownerInstanceId === reader.fence.ownerInstanceId &&
          owner.availability === 'connected' && ownsReader()) active.abort()
      }).catch(() => { /* An unconfirmed observation leaves the original reader in place. */ })
      const result = (async (): Promise<AgentMuxHostedRelayRecheck> => {
        try {
          await waitForCarrierCheck(WORKFACE_PROGRESS_WAIT_MS, signal)
          let address = await findWorkfaceStandby(reader.fence, signal, CARRIER_CHECK_MS, route.address, 1)
          if (!address) {
            // The original address may already work on another connection, even
            // when every saved standby is unreachable. Keep the same owner fence.
            const owner = await readWorkface(relayFor(route.address), reader.fence, AbortSignal.any([signal, AbortSignal.timeout(CARRIER_CHECK_MS)]))
            if (owner.availability === 'connected') address = route.address
          }
          if (!ownsReader()) return
          if (active.signal.aborted) return 'retained'
          if (!address) return 'unconfirmed'
          current = { address }
          interrupted = false
          reader.end(new AgentMuxError('The original event reader stopped responding. The same Runtime is available on a verified Relay reader.', 'CONTROL_UNAVAILABLE'))
          return 'moved'
        } catch {
          if (ownsReader()) return active.signal.aborted ? 'retained' : 'unconfirmed'
        } finally {
          active.abort()
          delete reader.foreground
        }
      })()
      reader.foreground = { active, result }
      return await result
    },
    async advanceWorkfaceOpening(signal) {
      signal.throwIfAborted()
      if (current.takeover) return true
      const failed = current
      const opening = failed.workfaceReader
      const key = addressKey(failed.address)
      if (runtimeId === undefined || !opening || !interrupted || !alternates.length ||
          (!refusedWorkfaceReaders.has(key) && !recentlyDisconnected.has(key))) return false
      try {
        if (!refusedWorkfaceReaders.has(key)) {
          const lifetime = AbortSignal.any([signal, closing.signal])
          const recovery = checking ??= (async () => {
            const address = await waitForWorkfaceStandby(opening.fence, lifetime)
            if (!address || current !== failed || !interrupted) return current
            interrupted = false
            return current = { address }
          })().finally(() => { checking = undefined })
          return await observeRead(recovery, signal) !== failed
        }
        return await selectRoute(runtimeId, signal) !== failed
      }
      catch (error) {
        signal.throwIfAborted()
        if (error instanceof AgentMuxError && error.code === 'CONTROL_UNAVAILABLE') return false
        throw error
      }
    },
    workfaceRelay() {
      const reader = current.workfaceReader
      return reader?.confirmed && !reader.signal.aborted ? current.address : undefined
    },
    takeOpeningFailures() {
      const failures = [...openingFailures?.values() ?? []]
      openingFailures = undefined
      return failures
    },
    async readCurrentWorkface(fence, signal) {
      const route = current
      const reader = route.workfaceReader
      if (!reader?.confirmed || reader.signal.aborted) return null
      const owner = await readWorkface(relayFor(route.address), fence, AbortSignal.any([signal, closing.signal]))
      return current === route && route.workfaceReader === reader && !reader.signal.aborted && owner.availability === 'connected'
        ? { relay: route.address, runtimeId: owner.runtimeId } : null
    },
    async preflightWorkface(expectedRuntimeId, signal) {
      const lifetime = AbortSignal.any([signal, closing.signal])
      lifetime.throwIfAborted()
      openingFailures = new Map()
      let startAlternates!: () => void
      const readyForAlternates = new Promise<void>(resolve => { startAlternates = resolve })
      // Let the saved primary open first while its handshake is still in progress.
      const grace = setTimeout(startAlternates, 350)
      lifetime.addEventListener('abort', startAlternates, { once: true })
      const probing = new AbortController()
      const readSignal = AbortSignal.any([lifetime, probing.signal])
      let selected: RelayAddress | undefined
      // Rotating the bounded probes can discard earlier AggregateErrors. Keep
      // the original admission result for each route, independent of diagnostics.
      const denied = new Set<RelayAddress>()
      try {
        const qualify = async (address: RelayAddress, probeSignal: AbortSignal) => {
          try {
            probeSignal.throwIfAborted()
            const { runtimeId } = await admitWorkface(relayFor(address), expectedRuntimeId, probeSignal,
              (phase, error) => { if (!readSignal.aborted) recordReadFailure(address, phase, probeSignal.aborted ? probeSignal.reason : error) })
            return { address, runtimeId }
          } catch (error) {
            if (!probeSignal.aborted && error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED') denied.add(address)
            throw new Error(address.endpoint + ' · ' + (error instanceof Error ? error.message : String(error)))
          }
        }
        const primary = qualify(offer.relay, readSignal).catch(error => { startAlternates(); throw error })
        const standby = readyForAlternates.then(async () => {
          const limit = CONCURRENT_WORKFACE_CHECKS - 1
          let pending = alternates, slice = CARRIER_CHECK_MS
          while (pending.length > limit) {
            // Rotate only while other saved addresses are waiting for a slot. A timed-out
            // observation stays eligible until the caller cancels the whole opening.
            const unconfirmed = new Set<RelayAddress>()
            try {
              return await firstAvailableRead(pending, limit, readSignal, async address => {
                const turn = AbortSignal.timeout(slice)
                try { return await qualify(address, AbortSignal.any([readSignal, turn])) }
                catch (error) { if (turn.aborted && !readSignal.aborted) unconfirmed.add(address); throw error }
              })
            } catch (error) {
              if (readSignal.aborted || !unconfirmed.size) throw error
              pending = pending.filter(address => unconfirmed.has(address))
              slice *= 2
            }
          }
          return await firstAvailableRead(pending, limit, readSignal, qualify)
        })
        const { address, runtimeId: original } = await Promise.any([primary, standby])
        lifetime.throwIfAborted()
        selected = address
        current = { address }
        // Subsequent carriers need the same scoped preflight before opening the reader.
        qualifyCarrier = admitWorkface
        return original
      } catch (error) {
        lifetime.throwIfAborted()
        if (error instanceof AggregateError) {
          const refused = denied.has(offer.relay) && alternates.every(address => denied.has(address))
          const causes = error.errors.flatMap(cause => cause instanceof AggregateError ? cause.errors : [cause])
          throw new AgentMuxError(causes.map((cause: Error) => cause.message).join('\n'),
            refused ? 'CONTROL_PERMISSION_DENIED' : 'CONTROL_UNAVAILABLE')
        }
        throw error
      } finally {
        clearTimeout(grace)
        lifetime.removeEventListener('abort', startAlternates)
        probing.abort()
        const retained = selected && relayFor(selected)
        for (const [key, relay] of relays) {
          if (relay === retained) continue
          relays.delete(key)
          try { relay.dispose() } catch (error) { console.warn('Releasing an unused Relay reader is unconfirmed.', error) }
        }
      }
    },
    pinRuntime(value) {
      if (runtimeId !== undefined) return
      runtimeId = value
    },
    refreshDescription() {
      if (readSameOriginDescription) reading = readAlternates(readSameOriginDescription).finally(() => { reading = undefined })
    },
    async open(request, onFrame, onEnd, signal, stream, retry) {
      signal.throwIfAborted()
      closing.signal.throwIfAborted()
      const route = interrupted && runtimeId !== undefined && (reading !== undefined || alternates.length > 0)
        ? await selectRoute(runtimeId, signal).catch(error => { throw relayOpeningFailure(request.method, retry, error) })
        : current
      signal.throwIfAborted()
      closing.signal.throwIfAborted()
      const workface = qualifyCarrier === admitWorkface
      const fence = request.method === 'runtime.events' ? (request.params as { fence?: AgentMuxRuntimeFence }).fence : undefined
      const workfaceReader: WorkfaceReader | undefined = fence ? { signal, fence, confirmed: false, phase: 'subscription', end: onEnd } : undefined
      if (workfaceReader) {
        delete route.takeover
        route.workfaceReader = workfaceReader
      }
      const watchdog = workface && workfaceReader && alternates.length ? watchWorkfaceProgress(route, workfaceReader, onEnd) : undefined
      watchdog?.progress()
      const reader = await relayFor(route.address).open(request, frame => {
        const failure = onFrame(frame)
        if (current !== route) return
        if (!failure) workfaceReader?.foreground?.active.abort()
        if (!workface && (!route.workfaceReader?.confirmed || route.workfaceReader === workfaceReader)) interrupted = false
        if (workfaceReader && route.workfaceReader === workfaceReader && !workfaceReader.confirmed && failure) {
          if (failure instanceof AgentMuxError && failure.code === 'CONTROL_PERMISSION_DENIED') {
            recordFailure(route.address, 'workface-access', 'failed')
            refusedWorkfaceReaders.add(addressKey(route.address))
            interrupted = true
          } else recordFailure(route.address, workfaceReader.phase, 'failed')
        }
      }, error => {
        watchdog?.stop()
        // The workface reader owns its route while waiting for the first state as well.
        const hasWorkface = route.workfaceReader && !route.workfaceReader.signal.aborted
        const ownsWorkface = workfaceReader !== undefined && route.workfaceReader === workfaceReader
        if (current === route && ownsWorkface && !workfaceReader.confirmed && !signal.aborted && error)
          recordFailure(route.address, workfaceReader.phase, 'failed')
        if (current === route && (ownsWorkface || !hasWorkface) &&
            error instanceof AgentMuxError && error.code === 'CONTROL_UNAVAILABLE') {
          interrupted = true
          // Avoid immediately reopening a socket proven dead during this attempt.
          if (ownsWorkface && !workfaceReader.confirmed) recentlyDisconnected.set(addressKey(route.address), performance.now() + WORKFACE_PROGRESS_WAIT_MS)
        }
        onEnd(error)
      }, signal, stream, false, retry)
      if (!workfaceReader) return reader
      if (reader.readStreamingOwner) workfaceReader.readOwner = reader.readStreamingOwner
      return { ...reader,
        noteWorkfaceProgress() {
          workfaceReader.phase = 'initial-state'
          return watchdog?.progress()
        },
        confirmWorkface() {
          if (current !== route || route.workfaceReader !== workfaceReader || signal.aborted) return
          watchdog?.stop()
          workfaceReader.confirmed = true
          refusedWorkfaceReaders.clear()
          recentlyDisconnected.clear()
          interrupted = false
        }
      }
    },
    dispose() {
      if (closing.signal.aborted) return
      closing.abort()
      const errors: unknown[] = []
      try { relayOpening?.dispose() } catch (error) { errors.push(error) }
      for (const relay of relays.values()) try { relay.dispose() } catch (error) { errors.push(error) }
      if (errors.length) throw new AggregateError(errors, 'Hosted Relay routes reported errors during release.')
    }
  }
}
