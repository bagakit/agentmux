import type { WebContentsDidStartNavigationEventParams } from 'electron'

type Sender = {
  id: number
  isDestroyed(): boolean
  once(event: 'destroyed', listener: () => void): unknown
  on(event: 'did-start-navigation', listener: (details: WebContentsDidStartNavigationEventParams) => void): unknown
  removeListener(event: 'destroyed', listener: () => void): unknown
  removeListener(event: 'did-start-navigation', listener: (details: WebContentsDidStartNavigationEventParams) => void): unknown
}

// IPC domains share only the document boundary. Tokens stay local to their owner.
type DocumentReads = { readers: Set<() => void>; detach(): void }
const documents = new WeakMap<Sender, DocumentReads>()

function documentReads(sender: Sender): DocumentReads {
  const current = documents.get(sender)
  if (current) return current
  const readers = new Set<() => void>()
  const detach = () => {
    if (documents.get(sender) !== group) return
    documents.delete(sender)
    sender.removeListener('destroyed', close)
    sender.removeListener('did-start-navigation', navigation)
  }
  const close = () => {
    // Abort callbacks may synchronously start reads in the next document.
    detach()
    for (const cancel of readers) cancel()
  }
  const navigation = (details: WebContentsDidStartNavigationEventParams) => {
    if (details.isMainFrame && !details.isSameDocument) close()
  }
  const group = { readers, detach }
  documents.set(sender, group)
  try {
    sender.once('destroyed', close)
    sender.on('did-start-navigation', navigation)
  } catch (error) {
    detach()
    throw error
  }
  return group
}

/** A view can outlive its opening call. Keep it within the same document. */
export function retainDocumentRead(sender: Sender, close: () => void) {
  const group = documentReads(sender)
  group.readers.add(close)
  return () => { if (group.readers.delete(close) && !group.readers.size) group.detach() }
}

/** Only live read lifetimes. Records and queries stay in the original Core history owner. */
export class SessionHistoryReadOwners {
  private readonly reads = new Map<string, () => void>()

  async read<T>(sender: Sender, token: string, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (typeof token !== 'string' || !token || token.length > 128) throw new Error('History read requires its request token.')
    const key = `${sender.id}:${token}`
    if (this.reads.has(key)) throw new Error('This history read is already active.')
    const controller = new AbortController()
    const group = documentReads(sender)
    const release = () => {
      if (this.reads.get(key) === cancel) this.reads.delete(key)
      if (group.readers.delete(cancel) && !group.readers.size) group.detach()
    }
    const cancel = () => {
      release()
      controller.abort(new Error('The history reader closed.'))
    }
    this.reads.set(key, cancel)
    group.readers.add(cancel)
    try {
      if (sender.isDestroyed()) cancel()
      controller.signal.throwIfAborted()
      const value = await read(controller.signal)
      controller.signal.throwIfAborted()
      return value
    } finally {
      release()
    }
  }

  cancel(senderId: number, token: string): void { this.reads.get(`${senderId}:${token}`)?.() }
  dispose(): void { for (const cancel of [...this.reads.values()]) cancel() }
}
