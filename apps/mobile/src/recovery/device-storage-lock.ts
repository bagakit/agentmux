export const DEVICE_WORKFACE_KEY = 'agentmux-mobile-workface-v1'
/** The exact write committed, but its synchronous view has not finished publication. */
export class DeviceProjectionError<T> extends Error {
  constructor(readonly committed: T, cause: unknown) {
    super('设备已提交原记录，但本页的恢复视图尚未持久保存。原数据仍在，可以重试保存。', { cause })
  }
}

type HeadOwner = { prepared(): string | undefined; publish(committed: string): void }

/** IndexedDB owns the committed index. The synchronous localStorage view is published from that exact index. */
export async function withDeviceStorageLock<T>(action: (head?: string) => T, signal?: AbortSignal, owner?: HeadOwner): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    let declined = false
    const cancel = () => { declined = true; reject(new DOMException('设备记录等待已取消。', 'AbortError')) }
    if (signal?.aborted) { cancel(); return }
    signal?.addEventListener('abort', cancel, { once: true })
    const opening = indexedDB.open('agentmux-device-workface-write-lock', 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore('write-lock')
    opening.onsuccess = () => { signal?.removeEventListener('abort', cancel); if (declined) opening.result.close(); else resolve(opening.result) }
    opening.onerror = () => { signal?.removeEventListener('abort', cancel); reject(opening.error ?? new Error('设备工作面写锁无法打开')) }
    opening.onblocked = () => { signal?.removeEventListener('abort', cancel); declined = true; reject(new Error('设备工作面写锁升级尚未完成；当前内容保留，可导出备份。')) }
  })
  const transact = <R>(run: (store: IDBObjectStore, committed?: string) => R, cancellable: boolean) => new Promise<R>((resolve, reject) => {
    const transaction = database.transaction('write-lock', 'readwrite')
    const store = transaction.objectStore('write-lock')
    let result: R, failure: unknown
    const cancel = () => {
      failure = new DOMException('设备记录等待已取消。', 'AbortError')
      try { transaction.abort() } catch { reject(failure) }
    }
    if (cancellable) signal?.addEventListener('abort', cancel, { once: true })
    const request = store.get(DEVICE_WORKFACE_KEY)
    request.onsuccess = () => {
      try {
        if (cancellable && signal?.aborted) { cancel(); return }
        result = run(store, request.result)
      } catch (error) { failure = error; transaction.abort() }
    }
    transaction.oncomplete = () => { signal?.removeEventListener('abort', cancel); resolve(result) }
    transaction.onerror = transaction.onabort = () => { signal?.removeEventListener('abort', cancel); reject(failure ?? transaction.error ?? new Error('设备工作面写入事务尚未确认')) }
  })
  try {
    const result = await transact((store, committed) => {
      const value = action(committed)
      const prepared = owner?.prepared()
      if (prepared !== undefined && prepared !== committed) store.put(prepared, DEVICE_WORKFACE_KEY)
      return value
    }, true)
    // A newer writer can finish between these transactions. Publishing the index read under
    // this lock also repairs a process exit after its commit but before the synchronous view.
    if (owner) {
      try { await transact((_store, committed) => { if (committed !== undefined) owner.publish(committed) }, false) }
      catch (error) { throw new DeviceProjectionError(result, error) }
    }
    return result
  } finally { database.close() }
}
