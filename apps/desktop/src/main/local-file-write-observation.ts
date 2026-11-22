import { createRequire } from 'node:module'

// Darwin sys/event.h: kevent64_s is 48 bytes; EVFILT_VNODE reports writes to the held fd.
const EVENT_SIZE = 48
const VNODE_FILTER = -4
const EV_ADD_ONESHOT = 0x11
const EV_ERROR = 0x4000
const NOTE_WRITE_OR_EXTEND = 0x06
const IMMEDIATE = Buffer.alloc(16) // timespec {0, 0}

function loadDarwinEvents() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const system = koffi.load('/usr/lib/libSystem.B.dylib')
  return {
    open: system.func('int kqueue(void)'),
    close: system.func('int close(int fd)'),
    event: system.func('int kevent64(int queue, const void *changes, int changeCount, void *events, int eventCount, unsigned int flags, const void *timeout)')
  }
}

let darwinEvents: ReturnType<typeof loadDarwinEvents> | null | undefined

/** Positive write evidence supplements fstat for local filesystems with coarse timestamps. */
export function observeLocalFileWrites(fd: number): { written(): boolean | undefined; close(): void } | undefined {
  if (process.platform !== 'darwin') return
  if (darwinEvents === undefined) {
    try { darwinEvents = loadDarwinEvents() }
    catch { darwinEvents = null }
  }
  const events = darwinEvents
  if (!events) return
  const queue = events.open()
  if (queue < 0) return
  const change = Buffer.alloc(EVENT_SIZE)
  change.writeBigUInt64LE(BigInt(fd), 0)
  change.writeInt16LE(VNODE_FILTER, 8)
  change.writeUInt16LE(EV_ADD_ONESHOT, 10)
  change.writeUInt32LE(NOTE_WRITE_OR_EXTEND, 12)
  if (events.event(queue, change, 1, null, 0, 0, IMMEDIATE) !== 0) {
    events.close(queue)
    return
  }
  let observing = true
  let written = false
  const event = Buffer.alloc(EVENT_SIZE)
  const close = () => {
    if (!observing) return
    observing = false
    events.close(queue)
  }
  return {
    written() {
      if (!observing) return written
      const count = events.event(queue, null, 0, event, 1, 0, IMMEDIATE)
      if (count < 0 || count === 1 && (event.readUInt16LE(10) & EV_ERROR) !== 0) return undefined
      if (count === 1) {
        written = (event.readUInt32LE(12) & NOTE_WRITE_OR_EXTEND) !== 0
        if (written) close()
      }
      return written
    },
    close
  }
}
