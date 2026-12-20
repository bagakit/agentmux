import { randomBytes } from 'node:crypto'
import { AgentMuxError } from '@agentmux/core'
import type { MobileSnapshotKey, MobileSnapshotPort, MobileSnapshotRead, MobileSnapshotReceipt,
  MobileSnapshotResult, MobileSnapshotShare, MobileSnapshotWithdrawal } from '@agentmux/core/mobile-web'

const lifetime = 10 * 60 * 1000
// The public codec bounds each JPEG to 512 KiB. Reserve one replay slot at admission
// so that even at capacity the original phone can always withdraw its image.
const limits = { images: 16, deviceImages: 4, slots: 128, deviceSlots: 32 }
type Slot = { devicePrincipalId: string; deadline: number } & (
  | { state: 'live'; image: MobileSnapshotShare; receipt: MobileSnapshotReceipt; timer: NodeJS.Timeout }
  | { state: 'expired' | 'withdrawn' | 'not-retained' })

/** A withdrawal that overtakes its upload must not reserve another phone's share ID. */
const earlyWithdrawal = (device: string, shareId: string) => device + ':' + shareId

/** This Host instance keeps only explicitly shared pixels. Core authenticates each call. */
export class MobileSnapshots implements MobileSnapshotPort {
  private readonly slots = new Map<string, Slot>()
  private closed = false
  constructor(private readonly hostId = 'local') {}

  share(input: MobileSnapshotShare, devicePrincipalId: string): MobileSnapshotReceipt {
    const { shareId, documentId } = input
    const previous = this.lookup(shareId)
    if (previous && previous.devicePrincipalId !== devicePrincipalId) throw new AgentMuxError(
      'The snapshot belongs to another device.', 'CONTROL_PERMISSION_DENIED')
    if (previous?.state === 'live') {
      const { image, receipt } = previous
      if (image.documentId !== documentId || image.buildId !== input.buildId || image.namespaceDigest !== input.namespaceDigest ||
          image.observedAt !== input.observedAt || image.jpegBase64 !== input.jpegBase64) throw new AgentMuxError(
        'This share ID already identifies another snapshot.', 'INVALID_CONTROL_REQUEST')
      return structuredClone(receipt)
    }
    if (previous || this.lookup(earlyWithdrawal(devicePrincipalId, shareId))) throw new AgentMuxError(
      'This snapshot has expired or was withdrawn. Share a new snapshot to continue.', 'INVALID_CONTROL_REQUEST')
    this.checkCapacity(devicePrincipalId, true)
    // Only the phone's operation ID is reusable. Each new admission gets an
    // independent Host-issued read ID, including after expiry or a Host restart.
    const readId = randomBytes(16).toString('hex')
    if (readId === shareId || this.byReadId(readId)) throw new AgentMuxError(
      'A unique snapshot read ID could not be allocated.', 'CONTROL_UNAVAILABLE')
    const receivedAt = Date.now()
    const receipt = { shareId, readId, hostId: this.hostId, producer: { devicePrincipalId, documentId }, receivedAt, expiresAt: receivedAt + lifetime }
    this.slots.set(shareId, { state: 'live', devicePrincipalId, deadline: performance.now() + lifetime,
      image: { ...input }, receipt, timer: setTimeout(() => this.retire(shareId, 'expired'), lifetime).unref() })
    return structuredClone(receipt)
  }

  revoke({ shareId }: MobileSnapshotKey, devicePrincipalId: string): MobileSnapshotWithdrawal {
    const original = this.lookup(shareId)
    if (original && original.devicePrincipalId !== devicePrincipalId) throw new AgentMuxError(
      'Only the sharing device can withdraw this snapshot.', 'CONTROL_PERMISSION_DENIED')
    if (original?.state === 'live') this.retire(shareId, 'withdrawn')
    if (!original) {
      const key = earlyWithdrawal(devicePrincipalId, shareId)
      if (!this.lookup(key)) {
        this.checkCapacity(devicePrincipalId, false)
        this.slots.set(key, { state: 'not-retained', devicePrincipalId, deadline: performance.now() + lifetime })
      }
    }
    return { shareId, status: original?.state === 'live' || original?.state === 'withdrawn' ? 'withdrawn' : 'not-retained' }
  }

  read({ readId, hostId }: MobileSnapshotRead): MobileSnapshotResult {
    if (hostId !== this.hostId) throw new AgentMuxError('The requested snapshot belongs to another Host.', 'CONTROL_PERMISSION_DENIED')
    const original = this.byReadId(readId)
    return original?.state === 'live' ? { status: 'found', ...original.image, ...structuredClone(original.receipt) }
      : { status: 'not-retained', readId, hostId }
  }

  private byReadId(readId: string): Slot | undefined {
    for (const [key, slot] of this.slots) {
      if (slot.state === 'live' && slot.receipt.readId === readId) return this.lookup(key)
    }
  }

  private retire(shareId: string, state: 'withdrawn' | 'expired'): void {
    const original = this.slots.get(shareId)
    if (original?.state !== 'live') return
    clearTimeout(original.timer)
    // Drop both the JPEG and the receipt now. Only bounded replay markers survive
    // for another window, reclaimed lazily without keeping a background timer.
    this.slots.set(shareId, { state, devicePrincipalId: original.devicePrincipalId, deadline: performance.now() + lifetime })
  }

  private lookup(key: string): Slot | undefined {
    if (this.closed) throw new AgentMuxError('The original snapshot Host has stopped.', 'CONTROL_UNAVAILABLE')
    const slot = this.slots.get(key)
    if (!slot) return
    // A busy event loop can delay a timer. A clock correction cannot extend a grant.
    if (slot.state === 'live') {
      if (Date.now() >= slot.receipt.expiresAt || performance.now() >= slot.deadline) this.retire(key, 'expired')
    } else if (performance.now() >= slot.deadline) this.slots.delete(key)
    return this.slots.get(key)
  }

  private checkCapacity(devicePrincipalId: string, image: boolean): void {
    let images = 0, deviceImages = 0, deviceSlots = 0
    for (const key of this.slots.keys()) {
      const slot = this.lookup(key)
      if (!slot) continue
      if (slot.state === 'live') images++
      if (slot.devicePrincipalId === devicePrincipalId) {
        deviceSlots++
        if (slot.state === 'live') deviceImages++
      }
    }
    if (this.slots.size >= limits.slots || deviceSlots >= limits.deviceSlots ||
        image && (images >= limits.images || deviceImages >= limits.deviceImages)) throw new AgentMuxError(
      'Snapshot capacity reached. Existing shares are unchanged.', 'CONTROL_UNAVAILABLE')
  }

  dispose(): void {
    this.closed = true
    for (const slot of this.slots.values()) if (slot.state === 'live') clearTimeout(slot.timer)
    this.slots.clear()
  }
}
