import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, CONTEXT_RESOURCE_CHUNK_LIMIT, isDocumentOnlyChannel, parseContextSignal, type ContextSignal, type ContextSource,
  type UserContextChannel } from '@agentmux/core'
import { denied, type ContextStore } from '../store.js'
import { MediaQuotaError, MediaStorageError } from './media-files.js'
import { sourceChunks } from './message-downloads.js'
import { personalDisplay, personalSignal, revision, visibility } from './signals.js'
import { sourceKey } from './sources.js'

// Finish the local read before any network or file I/O. Current, retained versions
// can live in either table. Old provider dates need not be in local capture order.
function nextMedia(db: DatabaseSync, source: ContextSource, after: number,
  decode: NonNullable<UserContextChannel['messageParts']>, failed: () => void) {
  const query = db.prepare(`SELECT seq,data FROM ${visibility(undefined, true).table}
    WHERE source=? AND seq>? ORDER BY seq LIMIT 64`)
  let sequence: number | null = null
  for (const row of query.iterate(sourceKey(source), after)) {
    sequence = Number(row.seq)
    let saved: ContextSignal
    try { saved = parseContextSignal(JSON.parse(String(row.data))) }
    catch { failed(); continue }
    if (!saved.resources?.length || saved.deleted || saved.retained) continue
    const event = personalSignal(personalDisplay(db, sequence, saved))
    try {
      const allowed = new Set(saved.resources)
      const ids = new Set<string>()
      for (const part of decode(event) ?? []) {
        if ((part.kind === 'image' || part.kind === 'video') && allowed.has(part.resourceId)) ids.add(part.resourceId)
      }
      if (ids.size) return { sequence, event, ids }
    } catch (error) {
      if (error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED') throw error
      failed()
    }
  }
  return { sequence }
}

/** A single failed original is recoverable on a later scan. Policy, storage
 * and cancellation failures must escape without committing this position. */
class MissingOriginal extends Error {}

export async function backfillMedia(store: ContextStore, db: DatabaseSync, channel: UserContextChannel, source: ContextSource,
  after: number, check: () => number, signal: AbortSignal, failed: () => void): Promise<number | null> {
  signal.throwIfAborted()
  check()
  const { generation, retention } = store.sources.access(source)
  if (source.adapterId !== channel.adapterId || retention !== 'full' || isDocumentOnlyChannel(channel.capabilities)) denied()
  const files = store.mediaFiles
  if (!files || !channel.messageParts || !channel.streamResource && !channel.resource)
    throw new AgentMuxError('Check local media storage and the original attachment reader.', 'CONTROL_UNAVAILABLE')
  const { sequence, event, ids } = nextMedia(db, source, after,
    event => channel.messageParts!(event, channel.structuredParts ? 'structured' : 'styled'), failed)
  if (sequence === null || !ids || !event) return sequence
  for (const resourceId of ids) {
    const input = { source, sequence, resourceId }
    const current = () => {
      signal.throwIfAborted()
      const quota = check()
      const original = store.resourceEvent(input, generation)
      if (original.id !== event.id || revision(original) !== revision(event) ||
          original.kind !== event.kind || original.text !== event.text) denied()
      return quota
    }
    const quota = current()
    if (files.has(input)) continue
    const maxBytes = quota - files.usage(source).usedBytes
    if (maxBytes <= 0) throw new MediaQuotaError()
    const read = async function* () {
      let rejected = false
      const assertCurrent = async () => {
        try { current() } catch (error) { rejected = true; throw error }
      }
      try {
        let received = false
        for await (const chunk of sourceChunks(channel, input, event, assertCurrent, signal, { maxBytes, purpose: 'media-archive' })) {
          if (!(chunk instanceof Uint8Array) || !chunk.length || chunk.length > CONTEXT_RESOURCE_CHUNK_LIMIT) throw new MissingOriginal()
          received = true
          yield chunk
        }
        if (!received) throw new MissingOriginal()
      } catch (error) {
        signal.throwIfAborted()
        if (rejected || error instanceof MediaStorageError) throw error
        if (error instanceof AgentMuxError && error.code === 'CONTEXT_STAGING_QUOTA') throw new MediaQuotaError()
        if (error instanceof AgentMuxError && error.code !== 'CONTROL_UNAVAILABLE') throw error
        throw new MissingOriginal()
      }
    }
    try { await files.save(input, read(), current, signal) }
    catch (error) {
      if (!(error instanceof MissingOriginal)) throw error
      current()
      failed()
    }
  }
  return sequence
}
