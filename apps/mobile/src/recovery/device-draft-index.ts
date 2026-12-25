import { DEVICE_WORKFACE_KEY } from './device-storage-lock'

export type DeviceStorage = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem' | 'key' | 'length'>>
export type TextBucket = 'drafts' | 'moteTextSources' | 'attachmentDrafts'
export type DraftPage = [TextBucket, string, string | null, number]
export const format = 'agentmux.mobile-draft-pages.v1'
export type DraftPageIndex = { parent?: string; storage: typeof format; base: string; publication: string; revision: number; bytes: number; changes: DraftPage[] }
export const prefix = DEVICE_WORKFACE_KEY + '/'
export const token = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
export const address = (bucket: TextBucket, key: string) => JSON.stringify([bucket, key])
export const isTextBucket = (bucket: unknown): bucket is TextBucket => bucket === 'drafts' || bucket === 'moteTextSources' || bucket === 'attachmentDrafts'
export const deviceId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256
export function addressParts(key: unknown): unknown[] | undefined {
  if (typeof key !== 'string' || !key.startsWith('[')) return
  try {
    const parts: unknown = JSON.parse(key)
    return Array.isArray(parts) && JSON.stringify(parts) === key ? parts : undefined
  } catch { return }
}

// The same draft address occurs in the page index, its base record and the manual input.
export function draftSessionId(parts: unknown[]): string | undefined {
  if (parts.length !== 2 || parts[0] !== 'draft') return
  if (deviceId(parts[1]) && !parts[1].startsWith('[')) return parts[1]
  const member = addressParts(parts[1])
  if (!member || member.length !== 9 || member[0] !== 'member' || !deviceId(member[8])) return
  const [, source, space, region, runtime, contextSpace, tab, contextRegion] = member
  if (source !== null && !deviceId(source)) return
  if (!(space === null && region === null && runtime === null ||
        deviceId(source) && deviceId(space) && deviceId(region) && deviceId(runtime))) return
  if (!(contextSpace === null && tab === null && contextRegion === null ||
        (contextSpace === null || deviceId(contextSpace)) && deviceId(tab) && deviceId(contextRegion))) return
  return member[8]
}
export function isInteractionDraftKey(key: unknown): boolean {
  if (typeof key !== 'string' || !key.startsWith('["interaction",')) return false
  const parts = addressParts(key)
  return !!parts && parts.length === 4 && deviceId(parts[1]) && deviceId(parts[2]) &&
    typeof parts[3] === 'string' && /^[a-f0-9]{64}$/u.test(parts[3])
}
// A page overlay may replace the text of an already committed conflict slot.
// The original key is mandatory so a slot cannot be read against another form.
export function interactionCopyPage(key: unknown) {
  if (typeof key !== 'string' || !key.startsWith('["interaction-copy",')) return
  const parts = addressParts(key)
  if (parts?.length === 3 && typeof parts[1] === 'string' && isInteractionDraftKey(parts[1]) &&
      typeof parts[2] === 'number' && Number.isSafeInteger(parts[2]) && parts[2] >= 0) return { key: parts[1], index: parts[2] }
}
export function validAddress(bucket: unknown, key: unknown): boolean {
  if (!isTextBucket(bucket)) return false
  if (deviceId(key)) return true
  if (bucket !== 'drafts') return false
  if (isInteractionDraftKey(key) || interactionCopyPage(key)) return true
  const parts = addressParts(key)
  return Boolean(parts && draftSessionId(parts))
}
export const unreadable = () => new Error('设备工作面的草稿索引或原始数据页暂不可读。')

export function draftPageIndex(value: unknown): DraftPageIndex | undefined {
  if (!value || typeof value !== 'object' || !('storage' in value) || value.storage !== format) return
  const index = value as DraftPageIndex
  if (!token(index.base) || index.parent !== undefined && !token(index.parent) || !token(index.publication) || !Number.isSafeInteger(index.bytes) || index.bytes < 0 || !Number.isSafeInteger(index.revision) || index.revision < 0 ||
      !Array.isArray(index.changes) || index.changes.length > 2) throw unreadable()
  const seen = new Set<string>()
  for (const entry of index.changes) {
    if (!Array.isArray(entry) || entry.length !== 4 || !Number.isSafeInteger(entry[3]) || entry[3] < 0 || !validAddress(entry[0], entry[1]) || entry[2] !== null && !token(entry[2])) throw unreadable()
    const id = address(entry[0], entry[1])
    if (seen.has(id)) throw unreadable()
    seen.add(id)
  }
  return index
}

export function readDraftPage(storage: DeviceStorage, id: string): string {
  const page = storage.getItem(prefix + id)
  if (page === null) throw unreadable()
  return page
}
