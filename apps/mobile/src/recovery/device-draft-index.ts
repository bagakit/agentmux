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
export const validAddress = (bucket: unknown, key: unknown) => isTextBucket(bucket) && typeof key === 'string' && key.length > 0 && key.length <= 256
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
