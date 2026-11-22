import { defineConfig } from 'vitest/config'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import base from './relay-carrier.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const mutation = process.env.SHORT_LINK_HELLO_MUTATION
const variants = {
  'skip-hello-host': { path: 'packages/core/src/relay-hosted.ts', from: 'if (result.hostId !== this.hostId) throw protocol()', to: 'void result; void this.hostId', pattern: 'foreign encrypted hello Host' },
  'skip-rpc-hello-host': { path: 'packages/core/src/public-rpc-client.ts', from: "if (method === 'device.hello' && this.endpoint.transport === 'relay' &&", to: "if (false && method === 'device.hello' && this.endpoint.transport === 'relay' &&", pattern: 'raw RPC hello refuses a foreign Host' },
  'skip-route-runtime': { path: 'packages/core/src/relay-hosted-routes.ts', from: 'expectedRuntimeId && owner.runtimeId !== expectedRuntimeId', to: 'expectedRuntimeId && !owner.runtimeId', pattern: 'skips the wrong Runtime' },
  'identity-only-opening': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'const { runtimeId } = await admitWorkface(relayFor(address), expectedRuntimeId, probeSignal,\n              (phase, error) => { if (!readSignal.aborted) recordReadFailure(address, phase, probeSignal.aborted ? probeSignal.reason : error) })',
    to: 'const { runtimeId } = await readRuntime(relayFor(address), expectedRuntimeId, probeSignal)', pattern: 'reachable carrier' },
  'expire-slow-standby': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'return await firstWorkfaceRelay(pending, limit, readSignal, qualify)',
    to: 'return await firstWorkfaceRelay(pending, limit, AbortSignal.any([readSignal, AbortSignal.timeout(CARRIER_CHECK_MS)]), qualify)',
    pattern: 'gives a slow saved standby' },
  'expire-stalled-workface-standby': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'readWait = Math.min(readWait * 2, 2 ** 31 - 1)', to: 'readWait = CARRIER_CHECK_MS',
    pattern: 'extends a slow standby read' },
  'identity-only-recovery': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'const identity = opening && !opening.confirmed\n        ? readWorkface(relay, opening.fence, signal)\n        : qualifyCarrier(relay, expectedRuntimeId, signal)',
    to: 'const identity = readRuntime(relay, expectedRuntimeId, signal)', pattern: 'workface client skips the wrong Runtime' },
  'ignore-reader-refusal': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'refusedWorkfaceReaders.add(addressKey(route.address))',
    to: 'refusedWorkfaceReaders.delete(addressKey(route.address))', pattern: 'refuses its original event reader' },
  'confirm-header-only': { path: 'packages/core/src/relay-hosted.ts',
    from: 'admitted = true; clearTimeout(deadline)',
    to: 'admitted = true; clearTimeout(deadline); void openingReader.then(reader => reader.confirmWorkface?.())',
    pattern: 'refuses its original event reader.*first event' },
  'displace-pending-reader': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'const hasWorkface = route.workfaceReader && !route.workfaceReader.signal.aborted',
    to: 'const hasWorkface = route.workfaceReader?.confirmed && !route.workfaceReader.signal.aborted',
    pattern: 'cannot displace a workface reader' },
  'ignore-first-state-stall': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'const address = await waitForWorkfaceStandby(reader.fence, lifetime, route.address)',
    to: 'const address = null as RelayAddress | null', pattern: 'Desktop workface continues.*first-state stall' },
  'ignore-header-silence': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: '      watchdog?.progress()',
    to: '      void watchdog', pattern: 'primary is silent before its header' },
  'ignore-opening-disconnect': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: '&& !recentlyDisconnected.has(key)',
    to: '', pattern: 'primary is disconnected before its header' },
  'forget-recovered-primary': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'const eligible = candidates.filter(canReadWorkface)',
    to: 'const eligible = candidates.filter(address => canReadWorkface(address) && !sameAddress(address, offer.relay))',
    pattern: 'return to an approved reader that stalled earlier' },
  'ignore-first-state-progress': { path: 'packages/core/src/hosted-client.ts',
    from: 'if (!initialSeen && value.data.dataBase64.length > 0) acquired?.noteInitialProgress?.()',
    to: 'void acquired', pattern: 'large first state that continues progressing' },
  'ignore-standby-recheck': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'if (address !== undefined) return address',
    to: 'return address ?? null', pattern: 'rechecks a standby' },
  'abandon-disconnected-opening': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'const address = await waitForWorkfaceStandby(opening.fence, lifetime)',
    to: 'const address = await findWorkfaceStandby(opening.fence, lifetime, CARRIER_CHECK_MS)',
    pattern: 'standby recovers after a reader disconnects' },
  'ignore-standby-owner-instance': { path: 'packages/core/src/relay-hosted-routes.ts',
    from: 'owner.runtimeId !== fence.runtimeId || owner.ownerInstanceId !== fence.ownerInstanceId',
    to: 'owner.runtimeId !== fence.runtimeId', pattern: 'exact Desktop observation when standby wrong owner' },
  'skip-description-host': { path: 'packages/core/src/relay-hosted-routes.ts', from: 'description.serverId !== offer.serverId || ', to: '', pattern: 'saved route with a foreign description' }
} as const
if (mutation && !(mutation in variants)) throw Error('Unknown hello subject mutant')
export default defineConfig({ ...base,
  cacheDir: resolve(root, '.tmp/relay-host-identity-cache', mutation ?? 'normal'),
  plugins: [...base.plugins!, { name: 'original-hello-host-source', enforce: 'pre', transform(original, id) {
    const path = relative(root, id.split('?')[0]!)
    if (!Object.values(variants).some(variant => variant.path === path)) return
    const variant = mutation ? variants[mutation as keyof typeof variants] : undefined
    if (variant?.path === path && original.split(variant.from).length !== 2) throw Error('Hello host mutant must match the actual owner once')
    const code = variant?.path === path ? original.replace(variant.from, variant.to) : original
    const digest = (text: string) => createHash('sha256').update(text).digest('hex')
    if (process.env.SHORT_LINK_HELLO_LOADED) appendFileSync(process.env.SHORT_LINK_HELLO_LOADED, JSON.stringify({ path, originalSHA256: digest(original), loadedSHA256: digest(code), mutation: mutation ?? null }) + '\n')
    return code === original ? undefined : { code, map: null }
  } }],
  test: { ...base.test, include: ['packages/core/test/relay-host-identity.test.ts', 'packages/relay/test/connection-offer.test.ts'],
    environmentMatchGlobs: [], ...(mutation ? { testNamePattern: variants[mutation as keyof typeof variants].pattern } : {}) }
})
