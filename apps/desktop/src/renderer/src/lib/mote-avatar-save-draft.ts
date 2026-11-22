import { avatarRequestHash, avatarSavedReceiptMatches, type AvatarActor } from '@agentmux/core/object-avatar'
import { avatarSeriesCanonical } from '@agentmux/core/mote-avatar-series'
import { parseMoteAvatarSave, parseMoteAvatarTarget, type MoteAvatarRead, type MoteAvatarSave, type MoteAvatarTarget } from '@agentmux/core/mote-avatar-write'
import { desktopUserFragments } from './desktop-user-state'

/** Original submitted request only; saved choices and receipts stay with their native owners. */
export function moteAvatarSaveDraftKey(target: MoteAvatarTarget): string {
  const exact = parseMoteAvatarTarget(target)
  return 'agentmux.mote-avatar-save-draft.v1:' + JSON.stringify([exact.workspaceId, exact.topicId, exact.objectKey])
}

function readLoadedDraft(target: MoteAvatarTarget): MoteAvatarSave | null {
  const key = moteAvatarSaveDraftKey(target)
  const bytes = desktopUserFragments.read('moteAvatarSaveDrafts')[key]
  if (bytes === undefined) return null
  if (typeof bytes !== 'string') throw new Error('The kept save request is unreadable. Its original bytes are retained.')
  const request = parseMoteAvatarSave(JSON.parse(bytes))
  if (moteAvatarSaveDraftKey(request.target) !== key) throw new Error('The kept save request belongs to another Mote. Its original bytes are retained.')
  return request
}

export async function readMoteAvatarSaveDraft(target: MoteAvatarTarget): Promise<MoteAvatarSave | null> {
  await loadDraftDocument()
  return readLoadedDraft(target)
}

export async function moteAvatarSaveRequestHash(request: MoteAvatarSave, actor?: AvatarActor): Promise<string> {
  parseMoteAvatarSave(request)
  return avatarRequestHash(request, actor)
}

export async function moteAvatarSaveMatches(request: MoteAvatarSave, read: MoteAvatarRead): Promise<boolean> {
  return avatarSeriesCanonical(read.target) === avatarSeriesCanonical(request.target) && avatarSavedReceiptMatches(request, read.operation, read.readerIdentity)
}

async function withDraftLock(target: MoteAvatarTarget, work: () => Promise<void>): Promise<void> {
  // One original target per key; concurrent windows cannot replace or retire another request.
  if (!navigator.locks) throw new Error('Save request storage cannot be coordinated. This save was not sent.')
  await navigator.locks.request(moteAvatarSaveDraftKey(target), work)
}

export async function keepMoteAvatarSaveDraft(request: MoteAvatarSave): Promise<void> {
  parseMoteAvatarSave(request)
  await loadDraftDocument()
  await withDraftLock(request.target, async () => {
    const existing = readLoadedDraft(request.target)
    if (existing && avatarSeriesCanonical(existing) !== avatarSeriesCanonical(request)) throw new Error('Another original save request is kept for this Mote. Inspect it before saving again.')
    if (!existing) desktopUserFragments.write('moteAvatarSaveDrafts', { ...desktopUserFragments.read('moteAvatarSaveDrafts'),
      [moteAvatarSaveDraftKey(request.target)]: JSON.stringify(request) })
    await desktopUserFragments.checkpoint('moteAvatarSaveDrafts')
  })
}

/** Only called after a native refusal or acknowledged original publication. */
export async function retireMoteAvatarSaveDraft(request: MoteAvatarSave): Promise<void> {
  await loadDraftDocument()
  await withDraftLock(request.target, async () => {
    const key = moteAvatarSaveDraftKey(request.target), previous = desktopUserFragments.read('moteAvatarSaveDrafts'), bytes = previous[key]
    if (bytes === undefined) return
    const existing = readLoadedDraft(request.target)
    if (existing?.operationId !== request.operationId || avatarSeriesCanonical(existing) !== avatarSeriesCanonical(request)) throw new Error('Another original save request is kept. Its bytes are retained.')
    try {
      const next = { ...previous }; delete next[key]
      desktopUserFragments.write('moteAvatarSaveDrafts', next)
      await desktopUserFragments.checkpoint('moteAvatarSaveDrafts')
    } catch (cause) {
      // Restore the exact original bytes under the same lock; keep the request for read-only reconciliation.
      desktopUserFragments.write('moteAvatarSaveDrafts', { ...desktopUserFragments.read('moteAvatarSaveDrafts'), [key]: bytes })
      throw cause
    }
  })
}

async function loadDraftDocument(): Promise<void> {
  // The document keeps all original bytes. Only the caller's slot is decoded.
  await desktopUserFragments.load('moteAvatarSaveDrafts', entries => {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Original avatar requests are unreadable.')
  })
}
