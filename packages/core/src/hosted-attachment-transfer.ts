import { AgentMuxError } from './errors.js'
import type { AgentMuxAgentSession, AgentMuxRunAttachment, AgentMuxRunDataEvent } from './types.js'

export type HostedAttachment = AgentMuxRunAttachment | { session: AgentMuxAgentSession; attachment: AgentMuxRunAttachment }

type Opening = { kind: 'attachment-opening'; value: HostedAttachment; restoreBytes: number; replayItems: number }
type Part =
  | { kind: 'attachment-restore'; offset: number; bytes: Uint8Array }
  | { kind: 'attachment-replay'; index: number; item: AgentMuxRunDataEvent }
  | { kind: 'attachment-complete' }
export type HostedAttachmentFrame = Opening | Part

const RESTORE_PAGE_BYTES = 256 * 1024

/**
 * Keep small cuts inline. Spend at most one restore page on variable payload
 * (raw bytes, UTF-16 strings and numeric reply offsets) before choosing pages.
 * This bounds the work before the first write, without serializing the replay.
 * The transfer codec still checks the exact wire size of each logical value.
 */
export function canInlineHostedAttachment(value: HostedAttachment): boolean {
  const { terminal, replay } = 'attachment' in value ? value.attachment : value
  let bytes = terminal.type === 'basic-vt' ? terminal.restoreBytes.byteLength : 0
  if (bytes > RESTORE_PAGE_BYTES) return false
  for (const item of replay) {
    bytes += item.dataBytes.byteLength + 2 * (item.runId.length + item.data.length) +
      8 * ((item.terminalReplies?.queryEndBytes?.length ?? 0) + (item.terminalReplies?.cancelBytes?.length ?? 0))
    if (bytes > RESTORE_PAGE_BYTES) return false
  }
  return true
}

export function splitHostedAttachment(value: HostedAttachment): { opening: Opening; parts: Iterable<Part> } {
  const attachment = 'attachment' in value ? value.attachment : value
  const { terminal, replay } = attachment
  const restore = terminal.type === 'basic-vt' ? terminal.restoreBytes : new Uint8Array()
  const header = { ...attachment, replay: [], terminal: terminal.type === 'basic-vt'
    ? { ...terminal, restoreBytes: new Uint8Array() } : terminal }
  function* parts(): IterableIterator<Part> {
    for (let offset = 0; offset < restore.length; offset += RESTORE_PAGE_BYTES) {
      yield { kind: 'attachment-restore', offset, bytes: restore.subarray(offset, offset + RESTORE_PAGE_BYTES) }
    }
    for (const [index, item] of replay.entries()) yield { kind: 'attachment-replay', index, item }
    yield { kind: 'attachment-complete' }
  }
  return { opening: { kind: 'attachment-opening', value: 'attachment' in value ? { session: value.session, attachment: header } : header,
    restoreBytes: restore.byteLength, replayItems: replay.length }, parts: parts() }
}

function invalidAttachment(): never {
  throw new AgentMuxError('The original Attachment transfer is incomplete or out of order.', 'CONTROL_PROTOCOL_ERROR')
}

/** Assembles only an operation-local observation. It never advances the live output cursor. */
export class HostedAttachmentOpening {
  private readonly attachment: AgentMuxRunAttachment
  private readonly restore: Uint8Array[] = []
  private readonly replay: AgentMuxRunDataEvent[] = []
  private restored = 0

  constructor(private readonly opening: Opening) {
    const { value, restoreBytes, replayItems } = opening
    this.attachment = 'attachment' in value ? value.attachment : value
    const { terminal, replay } = this.attachment
    if (!Number.isSafeInteger(restoreBytes) || restoreBytes < 0 ||
      !Number.isSafeInteger(replayItems) || replayItems < 0 || !Array.isArray(replay) || replay.length !== 0 ||
      (terminal.type === 'basic-vt' ? !(terminal.restoreBytes instanceof Uint8Array) || terminal.restoreBytes.byteLength !== 0 : restoreBytes !== 0)) invalidAttachment()
  }

  accept(part: Part): HostedAttachment | undefined {
    const { restoreBytes, replayItems } = this.opening
    if (part.kind === 'attachment-restore') {
      const { bytes, offset } = part
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > RESTORE_PAGE_BYTES ||
        offset !== this.restored || this.replay.length || offset + bytes.byteLength > restoreBytes) invalidAttachment()
      this.restore.push(bytes); this.restored += bytes.byteLength
      return
    }
    if (part.kind === 'attachment-replay') {
      const { item, index } = part
      const previousEnd = this.replay.at(-1)?.endByte
      if (this.restored !== restoreBytes || index !== this.replay.length || index >= replayItems ||
        item.type !== 'data' || item.runId !== this.attachment.run.runId || typeof item.data !== 'string' ||
        !(item.dataBytes instanceof Uint8Array) || !Number.isSafeInteger(item.startByte) || item.startByte < 0 ||
        !Number.isSafeInteger(item.endByte) || item.endByte - item.startByte !== item.dataBytes.byteLength ||
        item.endByte > this.attachment.run.latestOutputBytes || (previousEnd !== undefined && item.startByte !== previousEnd)) invalidAttachment()
      this.replay.push(item)
      return
    }
    if (this.restored !== restoreBytes || this.replay.length !== replayItems ||
      (replayItems > 0 && this.replay.at(-1)?.endByte !== this.attachment.run.latestOutputBytes)) invalidAttachment()
    let terminal = this.attachment.terminal
    if (terminal.type === 'basic-vt') {
      if (this.replay.length && this.replay[0]!.startByte !== terminal.checkpoint.throughByte) invalidAttachment()
      const bytes = new Uint8Array(this.restored)
      let offset = 0
      for (const page of this.restore) { bytes.set(page, offset); offset += page.byteLength }
      terminal = { ...terminal, restoreBytes: bytes }
    }
    const result = { ...this.attachment, terminal, replay: this.replay }
    const { value } = this.opening
    return 'attachment' in value ? { session: value.session, attachment: result } : result
  }
}
