import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { connectRelayHostedClient, openRelayHostedWorkface } from '@agentmux/core/relay-hosted'
import type { ConnectionFailure } from '@agentmux/core/remote-transport-observation'
import { parseConnectionOffer, readPinnedConnectionOffer, type ConnectionOffer, type ConnectionPin } from '@agentmux/relay/offer'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { NoticeDiagnostics } from '@agentmux/client-ui/components/Notice'
import { describeError } from '@agentmux/client-ui/error-presentation'
import { prepareMobileApp } from './prepare-mobile-app'
import { LoadFailure } from '../navigation/defer-mobile-surface'
import type { MobileConnection } from '../conversation/use-hosted-conversation'
import { DEVICE_WORKFACE_KEY, DeviceHostMismatchError, DeviceWorkfaceRecordChangedError, getDeviceWorkface } from '../recovery/device-workface'
import { OfflineReadingScope, offlineReadingScope } from '../recovery/offline-reading'
import { withDeviceStorageLock } from '../recovery/device-storage-lock'
import { deviceRelayIdentity, existingDeviceRelayIdentity } from './relay-identity'
import type { KeyPair } from '@agentmux/relay/e2ee'
import { relayDeviceKeyFingerprint } from '@agentmux/core/public-rpc-relay'
import { MobileWebCatalogObservation, useMobileWebObservation } from '../mobile-web/use-mobile-web-observation'
import { MobileWebUpdateSafetyProvider } from '../mobile-web/update-safety'
import { finishReloadIdentity, matchesReloadIdentity, mobileUpdateFragment, prepareReloadIdentity, reloadOfferIdentity } from './reload-identity'
import { openDesktopDeviceWorkface, type DesktopDeviceOpening, type ReadCurrentDesktopWorkface } from './desktop-device-connection'
import { MobileGatewayAccess } from './MobileGatewayAccess'
import './startup.css'

import type { ReturningRelay } from './returning-relay'
import { OFFER_KEY } from './offer-key'
function sameDeviceKey(left: KeyPair, right: KeyPair): boolean {
  const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])
  return equal(left.publicKey, right.publicKey) && equal(left.secretKey, right.secretKey)
}
function reloadRecordIdentity(hostId: string): string | null {
  const { record, issue } = getDeviceWorkface().snapshot()
  if (issue || record.host?.origin !== location.origin || record.host.hostId !== hostId) throw new Error('这台设备的工作面记录暂时无法完整读取。')
  return record.recordId ?? null
}
export function MobileConnectionRoot({ platform, native, returning, focusComposer, offer: initialOffer, pin: initialPin, linkIssue: initialIssue, deviceAccess, onDeviceClient, desktopOpening }: {
  platform: ClientUiPlatform; native: boolean; focusComposer?: () => boolean; offer?: ConnectionOffer; pin?: ConnectionPin; linkIssue?: string
  onDeviceClient?: (client: AgentMuxHostedClient | null, relay?: ConnectionOffer['relay'], readCurrentWorkface?: ReadCurrentDesktopWorkface) => void
  deviceAccess?: (retry: () => void, connected: boolean, admitted: boolean) => ReactNode
  returning?: ReturningRelay
  desktopOpening?: DesktopDeviceOpening
}) {
  const [manual, setManual] = useState<ConnectionOffer | null>(null)
  const offer = manual ?? initialOffer, pin = manual ? undefined : initialPin, linkIssue = manual ? undefined : initialIssue
  const publicEntry = !deviceAccess && (native || location.protocol === 'https:') && !pin
  const [gateway, setGateway] = useState<string>()
  const [client, setClient] = useState<AgentMuxHostedClient | null>(null)
  const [connection, setConnection] = useState<MobileConnection & { recovery?: 'device-approval' }>({ state: 'connecting', message: '正在连接 Mac' })
  const [desktopReaderUnconfirmed, setDesktopReaderUnconfirmed] = useState(false)
  useEffect(() => {
    if (client && connection.state === 'connected' && onDeviceClient) {
      const original = binding.current
      if (original?.client !== client) return
      onDeviceClient(client, original.relay, original.readCurrentWorkface)
      return () => onDeviceClient(null)
    }
  }, [client, connection.state, onDeviceClient])
  const [updatePending, setUpdatePending] = useState(() => !native && location.hash === mobileUpdateFragment)
  const restoreWorkface = useRef(false)
  const admittedDesktop = useRef<{ offer: ConnectionOffer; runtimeId: string } | undefined>(undefined)
  const [connectionRetry, retryConnection] = useState(0)
  const [returnIssue, setReturnIssue] = useState('')
  const [App, setApp] = useState<(typeof import('../MobileApp'))['MobileApp'] | null>(null)
  const [moduleIssue, setModuleIssue] = useState<string | null>(null)
  // A verified update waits for the first successful preparation. Retrying a
  // download must not repeat the connection request or bypass the locked read.
  const [handoff] = useState(() => {
    type Module = Awaited<ReturnType<typeof prepareMobileApp>>
    let ready!: (module: Module) => void
    const prepared = new Promise<Module>(resolve => { ready = resolve })
    return { prepared, ready }
  })
  const [readingScope, setReadingScope] = useState<string | null>(null)
  const [metadataPending, setMetadataPending] = useState(false)
  const cancelMetadata = useRef<(() => void) | null>(null)
  const binding = useRef<{ client: AgentMuxHostedClient; offer: string; hostId: string; key: KeyPair; state: MobileConnection['state']
    snapshotScope: string; relay: ConnectionOffer['relay']; readCurrentWorkface?: ReadCurrentDesktopWorkface } | null>(null)
  const verifyConnection = useCallback(async () => {
    const original = binding.current
    if (!original) throw new Error('Original connection unavailable')
    const key = await existingDeviceRelayIdentity()
    if (!key || !sameDeviceKey(key, original.key)) throw new Error('Original device identity unavailable')
    const check = () => {
      try {
        const saved = localStorage.getItem(OFFER_KEY), host = getDeviceWorkface().snapshotIdentity().host
        return binding.current === original && original.state === 'connected' && !!saved && reloadOfferIdentity(parseConnectionOffer(JSON.parse(saved))) === original.offer
          && host?.origin === location.origin && host.hostId === parseConnectionOffer(JSON.parse(saved)).serverId
      } catch { return false }
    }
    if (!check()) throw new Error('Original connection unavailable')
    return check
  }, [])
  const prepareReload = useCallback(() => {
    const original = binding.current
    if (original?.state !== 'connected') throw new Error('连接暂不可用')
    return prepareReloadIdentity(original.key, original.offer, reloadRecordIdentity(original.hostId))
  }, [])
  const mobileWeb = useMobileWebObservation(client, !native && !deviceAccess, { assetsManaged: import.meta.env.MODE !== 'standalone' })
  const build = mobileWeb.observation?.page.buildId
  useEffect(() => {
    if (import.meta.env.MODE !== 'standalone' || !App || !build || !readingScope || connection.state !== 'connected' ||
      location.protocol !== 'https:' || !('serviceWorker' in navigator)) return
    const worker = new URL('../mobile-web/agentmux-offline.js', import.meta.url)
    worker.searchParams.set('build', build)
    // A host may deliberately serve online-only. Never block first read or pairing.
    void navigator.serviceWorker.register(worker, { scope: '/' }).catch(() => {})
  }, [App, build, readingScope, connection.state])
  useEffect(() => {
    if (moduleIssue !== null) return
    let current = true
    void prepareMobileApp().then(module => {
      if (!current) return
      setApp(() => module.MobileApp)
      handoff.ready(module)
    }, error => {
      if (current) setModuleIssue(error instanceof Error ? error.message : String(error))
    })
    return () => { current = false }
  }, [handoff, moduleIssue])
  useEffect(() => {
    setReadingScope(null)
    setMetadataPending(false)
    const controller = new AbortController()
    const metadata = new AbortController()
    let owned: AgentMuxHostedClient | undefined, release: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined
    let checkBoundWorkface: (() => void) | undefined, recheckBoundReader: (() => void) | undefined
    let pinKey: KeyPair | undefined
    let attempt = 0, working = false, manualRetryRequired = false, bindingNotice = '', offerNotice = ''
    // Saving the verified link only lets this device reconnect later without opening it again.
    // A failed save is reported beside the connection; it never stops the connection itself.
    const keepOffer = (value: ConnectionOffer) => {
      try { localStorage.setItem(OFFER_KEY, JSON.stringify(value)); offerNotice = ''; return true }
      catch { offerNotice = '这次的连接链接没有保存到这台设备；当前连接可继续使用，下次请从 Mac 重新打开连接链接。'; return false }
    }
    let selected: ConnectionOffer | undefined, original: ConnectionOffer | undefined, saved: string | null = null, unpaired = false
    const workface = getDeviceWorkface()
    const pinOrigin = location.origin, { recordId: pinRecord, host: originalHost } = workface.snapshotIdentity()
    const pinSourceCurrent = () => {
      try { return !controller.signal.aborted && location.origin === pinOrigin && getDeviceWorkface().recordIdentity() === pinRecord && localStorage.getItem(OFFER_KEY) === saved }
      catch { return false }
    }
    const cancelObservation = () => {
      if (!cancelMetadata.current || selected || metadata.signal.aborted) return
      manualRetryRequired = true
      metadata.abort()
      cancelMetadata.current = null; setMetadataPending(false)
      setConnection({ state: 'unavailable', message: '本次连接读取已取消，原工作面与连接记录保留。', paired: true })
    }
    const checkOffer = (value: ConnectionOffer) => {
      const previous = getDeviceWorkface().snapshotIdentity().host
      if (previous && previous.hostId !== value.serverId) throw new Error('这个链接属于另一台 Mac，请打开之前那台 Mac 的连接链接。')
      if (original && original.serverId === value.serverId && original.daemonPublicKeyB64 !== value.daemonPublicKeyB64) throw new Error('这台 Mac 的加密身份已变化，请先在 Mac 上恢复原来的身份。')
    }
    try {
      if (linkIssue) throw new Error(linkIssue)
      try { saved = localStorage.getItem(OFFER_KEY) }
      catch { throw new Error('这台设备暂时读不到 Mac 连接记录，请恢复设备存储后重新检查。') }
      if (saved) try { original = parseConnectionOffer(JSON.parse(saved)) }
      catch { throw new Error('Mac 连接记录无法完整读取，请恢复这条记录后重新检查。') }
      selected = pin ? undefined : admittedDesktop.current?.offer ?? desktopOpening?.paths[0]?.offer ?? offer ?? original
      if (!selected && !pin) { unpaired = true; throw new Error('请在 Mac 的手机连接中复制链接，在这台设备打开。') }
      if (selected) {
        checkOffer(selected)
        setGateway(selected.relay.useTls ? selected.relay.endpoint : undefined)
      }
      // A prospective public address must not displace a confirmed route before admission.
      if (offer && !offer.relay.useTls && (native || location.hash !== mobileUpdateFragment)) keepOffer(offer)
    } catch (error) {
      returning?.opening.dispose()
      if (desktopOpening && !admittedDesktop.current) void desktopOpening.unavailable(error instanceof Error ? error.message : String(error)).catch(() => {})
      setConnection({ state: 'unavailable', message: error instanceof Error ? error.message : String(error), ...(selected ? { paired: true } : unpaired ? { paired: false } : {}) })
      return
    }
    setConnection({ state: 'connecting', message: pin ? '正在读取连接…' : '正在连接 Mac', paired: true })
    const connect = async () => {
      if (controller.signal.aborted || working || manualRetryRequired) return
      if (owned) { if (binding.current?.state !== 'unavailable') void owned.connect().catch(() => {}); return }
      working = true
      let openingFailures: ConnectionFailure<number>[] | undefined
      try {
        if (pin && !selected) {
          cancelMetadata.current = cancelObservation; setMetadataPending(true)
          const value = await readPinnedConnectionOffer(pinOrigin, pin, metadata.signal)
          if (metadata.signal.aborted || controller.signal.aborted) return
          cancelMetadata.current = null; setMetadataPending(false)
          if (!pinSourceCurrent()) { manualRetryRequired = true; throw new Error('读取连接时原工作面或连接记录已变化，请核对后重新读取。') }
          checkOffer(value)
          selected = value
          setConnection({ state: 'connecting', message: '正在连接 Mac', paired: true })
        }
        const updating = !native && location.hash === mobileUpdateFragment
        const selectedOffer = selected!
        const pairedHost = !deviceAccess && originalHost?.origin === pinOrigin && originalHost.hostId === selectedOffer.serverId ? originalHost : undefined
        const keyPair = pinKey ?? (updating || desktopOpening || pairedHost ? await existingDeviceRelayIdentity() : await deviceRelayIdentity())
        if (pin && keyPair) pinKey = keyPair
        const deviceKeyFingerprint = keyPair && relayDeviceKeyFingerprint(keyPair.publicKey)
        if (pairedHost && (!keyPair || pairedHost.deviceKeyFingerprint && pairedHost.deviceKeyFingerprint !== deviceKeyFingerprint)) {
          setConnection({ state: 'unavailable', message: '这台设备的原连接密钥无法确认。请恢复原设备身份后重新检查，原工作面仍保留。', paired: true })
          return
        }
        if (!keyPair && desktopOpening) throw new Error('Pair this device using one of its saved connections before opening automatically.')
        if (!keyPair || updating && !matchesReloadIdentity(keyPair, reloadOfferIdentity(selected!), reloadRecordIdentity(selected!.serverId))) throw new Error('更新网页后，设备身份、工作面或 Mac 连接对不上，请恢复后重试。')
        if (controller.signal.aborted) return
        if (pin && !pinSourceCurrent()) { manualRetryRequired = true; throw new Error('连接前原工作面或连接记录已变化，请核对后重新读取。') }
        if (updating && offer) keepOffer(offer)
        if (updating) {
          // The actual component must be ready before the synchronous locked first read.
          const module = await handoff.prepared
          if (controller.signal.aborted) return
          // All DeviceWorkface writers take this same cross-page lock. React's
          // first read is committed inside its synchronous transaction callback.
          await withDeviceStorageLock(() => {
            if (controller.signal.aborted) return
            if (!matchesReloadIdentity(keyPair, reloadOfferIdentity(selected!), reloadRecordIdentity(selected!.serverId))) throw new Error('重新打开网页期间工作面发生了变化，请恢复后重试。')
            restoreWorkface.current = true
            flushSync(() => { setApp(() => module.MobileApp); setUpdatePending(false) })
          })
          if (controller.signal.aborted) return
        }
        const name = deviceAccess ? 'AgentMux Desktop' : /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : '浏览器'
        const savedSameOrigin = !native && !deviceAccess && !updating && !pin && !offer &&
          selectedOffer.relay.endpoint === location.host && selectedOffer.relay.useTls === (location.protocol === 'https:')
        const savedRuntime = pairedHost?.runtimeId
        if (pairedHost && !updating && pinSourceCurrent()) setReadingScope(offlineReadingScope(pinRecord, pairedHost))
        const savedRoute = !deviceAccess && !updating && !pin && !offer && !!savedRuntime
        if (savedRoute && !pinSourceCurrent()) {
          manualRetryRequired = true
          setConnection({ state: 'unavailable', message: '原工作面或连接记录已变化，请核对后重新检查。', paired: true })
          return
        }
        const reopenSavedWorkface = savedRoute && selectedOffer.alternateRelays?.length
        let value: AgentMuxHostedClient
        let openingRelay: ConnectionOffer['relay'] | undefined
        let currentRelay: (() => ConnectionOffer['relay'] | undefined) | undefined
        let readCurrentWorkface: ReadCurrentDesktopWorkface | undefined
        if (desktopOpening) {
          const prior = admittedDesktop.current
          const admitted = await openDesktopDeviceWorkface(prior ? { ...desktopOpening, expectedRuntimeId: prior.runtimeId } : desktopOpening, keyPair, controller.signal, failures => {
            openingFailures = failures
            if (!prior) void desktopOpening.observeFailures(failures).catch(() => {})
          })
          value = admitted.client
          currentRelay = admitted.currentRelay
          readCurrentWorkface = admitted.readCurrentWorkface
          try {
            controller.signal.throwIfAborted()
            const runtimeId = value.runtimeOwnerIdentity()?.runtimeId
            if (!runtimeId || !prior && !await desktopOpening.admitted(runtimeId, admitted.link, admitted.failures)) throw new Error('The original device workface is unconfirmed.')
            controller.signal.throwIfAborted()
            admittedDesktop.current = { offer: admitted.offer, runtimeId }
          } catch (error) { await value.dispose(); throw error }
          selected = admitted.offer
          keepOffer(admitted.offer)
        } else {
          // The full store and the current device key have now been read. Core checks the exact
          // peer and key again when taking the carrier. A stale preparation never selects a route.
          const relayOpening = savedSameOrigin && returning && savedRuntime === returning.runtimeId &&
            pinRecord === returning.recordId && saved === returning.saved ? returning.opening : undefined
          if (!relayOpening) returning?.opening.dispose()
          const options = { offer: selectedOffer, keyPair, signal: controller.signal, sessions: 'summary' as const,
            ...(relayOpening ? { relayOpening } : {}),
            ...(savedRuntime ? { expectedRuntimeId: savedRuntime } : {}),
            ...(savedSameOrigin ? { readSameOriginDescription: (signal: AbortSignal) => readPinnedConnectionOffer(pinOrigin, selectedOffer, signal) } : {}) }
          if (reopenSavedWorkface) {
            const opened = await openRelayHostedWorkface(options)
            value = opened.client
            currentRelay = opened.currentRelay
            openingRelay = opened.relay
          } else {
            value = await connectRelayHostedClient({ ...options, ...(savedRuntime ? {} : { name }), waitForReady: false })
          }
        }
        if (controller.signal.aborted) { await value.dispose(); return }
        const runtimeId = !deviceAccess ? value.runtimeOwnerIdentity?.()?.runtimeId : undefined
        const matchesWorkface = () => {
          const current = workface.snapshotIdentity(), host = current.host
          return location.origin === pinOrigin && current.recordId === pinRecord &&
            (host ? host.hostId === selectedOffer.serverId && (!pairedHost || host.origin === pinOrigin) &&
              (!host.runtimeId || host.runtimeId === runtimeId && host.deviceKeyFingerprint === deviceKeyFingerprint) : !originalHost)
        }
        const retireChangedWorkface = () => {
          manualRetryRequired = true
          if (owned === value) {
            release?.()
            if (binding.current?.client === value) binding.current = null
            setReadingScope(null)
            clearTimeout(timer)
            checkBoundWorkface = undefined
            recheckBoundReader = undefined
            owned = undefined
            setClient(null)
          }
          setConnection({ state: 'unavailable', message: '原工作面或设备身份已变化，请核对后重新检查。', paired: true })
          void value.dispose().catch(() => {})
        }
        if (pairedHost) {
          let currentKey: KeyPair | null | undefined
          try { currentKey = await existingDeviceRelayIdentity() }
          catch { bindingNotice = '暂时无法重新读取本机设备密钥，当前认证连接仍可使用。' }
          if (controller.signal.aborted) { await value.dispose(); return }
          if (currentKey !== undefined && (!currentKey || !sameDeviceKey(currentKey, keyPair))) {
            retireChangedWorkface()
            return
          }
        }
        if (!deviceAccess && (!matchesWorkface() || savedRoute && !pinSourceCurrent())) {
          retireChangedWorkface()
          return
        }
        if (offer?.relay.useTls && !updating) {
          if (!pinSourceCurrent()) { retireChangedWorkface(); return }
          if (keepOffer(offer)) saved = JSON.stringify(offer)
        }
        if (pin) {
          if (!pinSourceCurrent()) { manualRetryRequired = true; await value.dispose(); throw new Error('连接期间原工作面或连接记录已变化，请核对后重新读取。') }
          if (keepOffer(selected!)) {
            saved = JSON.stringify(selected)
            try { history.replaceState(null, '', location.pathname + location.search) } catch { /* The original pin remains available. */ }
          }
        }
        if (updating) try {
          if (!matchesReloadIdentity(keyPair, reloadOfferIdentity(selected!), reloadRecordIdentity(selected!.serverId))) throw new Error('重新连接期间工作面发生了变化，请恢复后重试。')
        } catch (error) { await value.dispose(); throw error }
        if (updating) {
          try {
            const offerIdentity = reloadOfferIdentity(selected!), recordId = reloadRecordIdentity(selected!.serverId)
            finishReloadIdentity(keyPair, offerIdentity, recordId)
            try { history.replaceState(null, '', location.pathname + location.search) }
            catch (error) { prepareReloadIdentity(keyPair, offerIdentity, recordId); throw error }
          }
          catch { /* Keep the handoff for the next original connection attempt. */ }
        }
        binding.current = { client: value, offer: reloadOfferIdentity(selected!), hostId: selected!.serverId, key: keyPair, state: 'connected',
          // A new carrier to this same peer may replace the client without losing its withdrawal.
          snapshotScope: JSON.stringify([selected!.serverId, selected!.daemonPublicKeyB64, selected!.originPeerId,
            runtimeId, deviceKeyFingerprint]),
          relay: currentRelay?.() ?? openingRelay ?? selected!.relay, ...(readCurrentWorkface ? { readCurrentWorkface } : {}) }
        owned = value; setClient(value); attempt = 0
        let observation: MobileConnection = { state: 'connected', message: '已连接 Mac' }
        // Losing the event reader does not revoke the original owner's exact reads or controls.
        let updatesUnconfirmed = !deviceAccess && value.sessionObservation?.().state === 'unavailable'
        const publish = () => {
          if (controller.signal.aborted || binding.current?.client !== value) return
          binding.current.state = observation.state
          const issue = [observation.issue, bindingNotice, offerNotice].filter(Boolean).join('\n')
          setConnection({ ...observation, paired: true, updatesUnconfirmed, ...(issue ? { issue } : {}) })
        }
        const noteUpdates = (unconfirmed: boolean) => {
          if (updatesUnconfirmed === unconfirmed) return
          updatesUnconfirmed = unconfirmed
          publish()
        }
        release = value.onEvent(event => {
          if (currentRelay && (event.type === 'session-observation-state' || event.type === 'connection-state')) {
            const relay = currentRelay()
            if (relay && binding.current?.client === value && relay.endpoint !== binding.current.relay.endpoint) {
              binding.current.relay = relay
              if (!deviceAccess) { setGateway(relay.useTls ? relay.endpoint : undefined); publish() }
            }
          }
          if (event.type === 'session-observation-state') {
            if (!deviceAccess) {
              if (event.observation.state !== 'unconfirmed') noteUpdates(event.observation.state === 'unavailable')
              return
            }
            const diagnostic = event.observation.diagnostic
            setDesktopReaderUnconfirmed(event.observation.state !== 'ready')
            observation = { state: 'connected', message: '已连接 Mac', ...(diagnostic ? {
              issue: '会话信息暂未更新。已读内容保留，可在连接详情中核对。', diagnostic: diagnostic.message
            } : {}) }
            publish()
            return
          }
          if (event.type !== 'connection-state' || event.observationOrigin?.boundary !== 'consumer-core') return
          clearTimeout(timer)
          const detail = event.diagnostic ? { diagnostic: `${event.diagnostic.code}: ${event.diagnostic.message}` } : {}
          observation = event.state === 'restored'
            ? { state: 'connected', message: '已连接 Mac', ...(event.diagnostic ? { issue: '部分状态仍待确认，当前连接可以继续使用。', ...detail } : {}) }
            : event.state === 'unrecoverable' ? { state: 'unavailable', message: '连接需要处理，自动重连已暂停。', ...detail }
            : { state: 'disconnected', message: '连接中断，正在自动重连。', ...detail }
          publish()
        })
        if (!deviceAccess) {
          checkBoundWorkface = () => { if (owned === value && !matchesWorkface()) retireChangedWorkface() }
          // An online notification can precede a usable route. Keep checking only
          // the same inconclusive reader. Core owns handover and closed sockets.
          let checking = false, failures = 0
          const currentReader = () => !controller.signal.aborted && owned === value &&
            binding.current?.state === 'connected' && document.visibilityState !== 'hidden'
          recheckBoundReader = async () => {
            checkBoundWorkface?.()
            if (checking || !currentReader()) return
            checking = true
            try {
              const result = await value.recheckRelayReader?.()
              if (!currentReader()) return
              if (result !== 'unconfirmed') {
                failures = 0
                if (result === undefined) await value.connect()
                if (result === 'retained' && value.sessionObservation().state === 'ready') noteUpdates(false)
                return
              }
            } catch { /* Retry the read without touching writes or the current binding. */ }
            finally { checking = false }
            if (!currentReader()) return
            noteUpdates(true)
            timer = setTimeout(() => recheckBoundReader?.(), Math.min(30_000, 2_000 * 2 ** Math.min(failures++, 4)))
          }
        }
        try {
          await workface.confirmHost({ origin: pinOrigin, hostId: selected!.serverId,
            ...(runtimeId && deviceKeyFingerprint ? { runtimeId, deviceKeyFingerprint } : {}) }, !deviceAccess ? pinRecord : undefined, controller.signal)
        }
        catch (error) {
          if (controller.signal.aborted || owned !== value) return
          if (error instanceof DeviceWorkfaceRecordChangedError || error instanceof DeviceHostMismatchError) { retireChangedWorkface(); return }
          bindingNotice = '设备工作面保存尚未确认，当前连接可继续使用；请保全工作面或恢复设备存储。'
        }
        if (!deviceAccess && owned === value && !controller.signal.aborted && matchesWorkface()) {
          const { recordId, host } = workface.snapshotIdentity()
          setReadingScope(offlineReadingScope(recordId, host))
        }
        publish()
      } catch (error) {
        if (controller.signal.aborted || metadata.signal.aborted) return
        if (desktopOpening && !admittedDesktop.current) {
          const message = error instanceof Error ? error.message : String(error)
          void desktopOpening.unavailable(message, openingFailures).catch(() => {})
          setConnection({ state: 'unavailable', message, paired: true })
          return
        }
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
        const { raw } = describeError(error)
        const diagnostic = typeof code === 'string' ? `${code}: ${raw}` : raw
        if (code === 'RUNTIME_OWNER_MISMATCH') {
          manualRetryRequired = true
          setConnection({ state: 'unavailable', message: '返回的运行环境与原 Mac 不符。已暂停连接，原工作面和草稿保留，请核对链接后重新检查。', diagnostic, paired: true })
          return
        }
        if (pin && (!selected || manualRetryRequired || !pinSourceCurrent() || code === 'CONTROL_PROTOCOL_ERROR' || code === 'CONTROL_PERMISSION_DENIED' || code === 'AGENT_CAPABILITY_INVALID')) {
          manualRetryRequired = true
          setConnection({ state: 'unavailable', message: '这次连接尚未确认。可重新读取连接或从原 Mac 重新复制。', diagnostic, paired: true })
          return
        }
        if (selected && code === 'CONTROL_PERMISSION_DENIED') {
          manualRetryRequired = true
          const message = publicEntry ? '原 Mac 未允许本次访问。' : '原 Mac 未允许本次访问。请核对设备公钥和授权后重新连接。'
          setConnection({ state: 'unavailable', message, recovery: 'device-approval', diagnostic, paired: true })
          return
        }
        if (code === 'AGENT_CAPABILITY_INVALID') { setConnection({ state: 'unavailable', message: '这台设备的授权未通过确认，请重新确认授权后连接。', diagnostic, paired: true }); return }
        setConnection({ state: 'disconnected', message: '暂时无法连接，正在自动重试。', diagnostic, paired: true })
        timer = setTimeout(() => { void connect() }, Math.min(30000, 1000 * 2 ** Math.min(attempt++, 5)))
      } finally {
        returning?.opening.dispose()
        working = false
        if (!controller.signal.aborted && cancelMetadata.current === cancelObservation) { cancelMetadata.current = null; setMetadataPending(false) }
      }
    }
    const resume = () => {
      if (document.visibilityState === 'hidden') { if (recheckBoundReader) clearTimeout(timer); return }
      clearTimeout(timer)
      if (recheckBoundReader && binding.current?.state !== 'unavailable') recheckBoundReader()
      else void connect()
    }
    const verifyWorkface = () => {
      if (checkBoundWorkface) checkBoundWorkface()
      else {
        const { recordId, host } = workface.snapshotIdentity()
        if (offlineReadingScope(recordId, host) !== offlineReadingScope(pinRecord, originalHost)) setReadingScope(null)
      }
    }
    const releaseWorkface = workface.subscribeRecordReplacement(verifyWorkface)
    const workfaceChanged = (event: StorageEvent) => { if (event.key === DEVICE_WORKFACE_KEY || event.key === null) verifyWorkface() }
    window.addEventListener('online', resume); document.addEventListener('visibilitychange', resume)
    window.addEventListener('storage', workfaceChanged)
    void connect()
    return () => {
      controller.abort(); metadata.abort(); returning?.opening.dispose()
      if (cancelMetadata.current === cancelObservation) cancelMetadata.current = null
      clearTimeout(timer); release?.(); releaseWorkface()
      if (binding.current?.client === owned) binding.current = null
      void owned?.dispose().catch(() => {})
      window.removeEventListener('storage', workfaceChanged); window.removeEventListener('online', resume); document.removeEventListener('visibilitychange', resume)
    }
  }, [offer, pin, linkIssue, connectionRetry, deviceAccess, desktopOpening, returning, handoff])
  const recheckConnection = () => retryConnection(value => value + 1)
  const observationPanel = metadataPending ? <div className="mobile-startup-observation" role="status"><button type="button" onClick={() => cancelMetadata.current?.()}>取消本次读取</button></div>
    : connection.state === 'unavailable' && pin ? <div className="mobile-startup-observation"><button type="button" onClick={recheckConnection}>重新检查连接</button></div> : null
  const diagnostic = connection.diagnostic && <NoticeDiagnostics text={connection.diagnostic} summary="连接详情"
    identity={connection.state} copyLabel="复制连接诊断" />
  const waiting = <main className="mobile-startup" aria-live="polite" aria-busy={!moduleIssue}>
    {!moduleIssue && <strong>正在准备工作面</strong>}<p>{connection.message}</p>
    {moduleIssue !== null ? <LoadFailure active label="工作面" failure={moduleIssue} onRetry={() => setModuleIssue(null)} onReturn={() => { if (history.length > 1) history.back(); else setReturnIssue('没有可返回的上一页，原工作面仍保留。') }} /> : <div className="mobile-startup-skeleton" aria-hidden="true"><span /><span /><span /></div>}
    {observationPanel}{diagnostic}{returnIssue && <p role="status">{returnIssue}</p>}
  </main>
  const recovery = <main className="mobile-chat-start mobile-update-recovery mobile-startup" aria-live="polite">
    <strong>正在接回工作面</strong><p>{connection.message}</p>
    <p>如果无法返回上一页，请恢复这台设备的工作面、身份与 Mac 连接后重新检查。</p>
    <div className="mobile-update-recovery__actions">
      <button type="button" onClick={recheckConnection}>重新检查连接</button>
      <button type="button" onClick={() => { if (history.length > 1) history.back(); else setReturnIssue('没有可返回的上一页，请恢复工作面、设备身份与 Mac 连接后重新检查。') }}>返回上一页</button>
    </div>
    {returnIssue && <p role="status">{returnIssue}</p>}
    {moduleIssue !== null && <LoadFailure active label="工作面" failure={moduleIssue} onRetry={() => setModuleIssue(null)} onReturn={() => { if (history.length > 1) history.back(); else setReturnIssue('没有可返回的上一页，原工作面仍保留。') }} />}
    {metadataPending && observationPanel}{diagnostic}
  </main>
  const gatewayEndpoint = deviceAccess
    ? binding.current?.relay.endpoint ?? (admittedDesktop.current?.offer ?? offer)?.relay.endpoint
    : binding.current ? binding.current.relay.useTls ? binding.current.relay.endpoint : undefined : gateway
  function retryDeviceConnection() {
    const original = binding.current
    if (!deviceAccess || !original) { recheckConnection(); return }
    void original.client.connect().catch(cause => {
      if (binding.current !== original) return
      const issue = cause instanceof Error ? cause.message : String(cause)
      setConnection(current => current.state === 'connected' ? current : { ...current, issue })
    })
  }
  const needsApproval = publicEntry && !client && connection.recovery === 'device-approval'
  const gatewayPanel = publicEntry && (!client || gateway) ? <MobileGatewayAccess platform={platform} unpaired={connection.paired === false}
    {...(needsApproval ? { onRetryAfterApproval: recheckConnection } : {})}
    {...(gateway ? { endpoint: gateway } : {})} pending={connection.state === 'connecting'}
    {...(!client ? { onConnect: (value: ConnectionOffer) => { if (!binding.current) setManual(value) } } : {})} /> : null
  const relayRecoveryPanel = metadataPending ? observationPanel : !needsApproval && connection.paired !== false && connection.state === 'unavailable'
      ? <><p>请核对 Mac 的连接与授权，修复后重新检查。</p><button className="mobile-primary" type="button" onClick={recheckConnection}>重新检查连接</button></>
      : undefined
  return <MobileWebUpdateSafetyProvider verifyConnection={verifyConnection} prepareReload={prepareReload} native={native}><MobileWebCatalogObservation.Provider value={mobileWeb.observeCatalog}>
    <OfflineReadingScope.Provider value={connection.state === 'unavailable' ? null : readingScope}>
    {updatePending || !App ? <ClientUiProvider platform={platform}>{updatePending ? recovery : waiting}</ClientUiProvider> : <App client={client} connection={connection} platform={platform} native={native} webObservation={mobileWeb.observation} restoreWorkface={restoreWorkface.current}
      {...(binding.current ? { relayEndpoint: binding.current.relay.endpoint, snapshotScope: binding.current.snapshotScope } : {})}
      {...(focusComposer ? { focusComposer } : {})} {...(gatewayEndpoint && (deviceAccess || publicEntry) ? { gatewayEndpoint } : {})} connectionPanel={deviceAccess
        ? deviceAccess(retryDeviceConnection, connection.state === 'connected' && !desktopReaderUnconfirmed, binding.current !== null)
        : gatewayPanel ? <>{relayRecoveryPanel}{gatewayPanel}</> : relayRecoveryPanel} />}
    </OfflineReadingScope.Provider>
  </MobileWebCatalogObservation.Provider></MobileWebUpdateSafetyProvider>
}
