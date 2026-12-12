import { STATUS_CODES } from 'node:http'
import type { Duplex } from 'node:stream'

export function closeUpgrade(this: Duplex): void {
  this.destroy()
}

/** HTTP has released the socket. A refused upgrade never reaches ws's error handler. */
export function rejectUpgrade(socket: Duplex, status: 400 | 403 | 404 | 409 | 503 = 403): void {
  if (socket.destroyed || socket.writableEnded) return
  socket.on('error', closeUpgrade)
  socket.once('finish', closeUpgrade)
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}
