import { markerRecord } from './marker.mjs'
import { hiddenQuery, hiddenQueryTrigger, hiddenReply, hiddenReplyRecord } from './protocol.mjs'

// Executed inside the real PTY. Input echo is disabled and each byte produces
// a unique printable marker with a swatch owned by the same output record.
const background = process.argv[2] === 'background'
if (background) {
  let timer, index = 0
  process.stdin.on('data', input => {
    for (const byte of input) {
      if (byte === 49 && !timer) {
        timer = setInterval(() => {
          if (!process.stdout.writableNeedDrain) {
            process.stdout.write(Array.from({ length: 36 }, () => 'BACKGROUND_' + index++ + ' '.repeat(54) + '\r\n').join(''))
          }
        }, 16)
      }
      if (byte === 48) { clearInterval(timer); timer = undefined }
    }
  })
} else {
  let reply, reading, line = 0
  process.stdout.write(Array.from({ length: 240 }, (_, index) => 'PROBE_' + index + '\r\n').join(''))
  process.stdin.on('data', input => {
    for (const byte of input) {
      if (reply) {
        reply.push(byte)
        if (reply.length === hiddenReply.length) {
          process.stdout.write(hiddenReplyRecord(reply))
          reply = undefined
        }
        continue
      }
      if (byte === 1 && !reading) {
        process.stdout.write(Array.from({ length: 5_100 }, () => 'READING_' + line++ + '\r\n').join(''))
        reading = setInterval(() => {
          if (!process.stdout.writableNeedDrain) process.stdout.write('READING_' + line++ + '\r\n')
        }, 100)
        continue
      }
      if (byte === 2 && reading) {
        clearInterval(reading)
        reading = undefined
        process.stdout.write('READING_DONE\r\n')
        continue
      }
      if (byte === hiddenQueryTrigger) {
        reply = []
        process.stdout.write(hiddenQuery)
        continue
      }
      process.stdout.write(markerRecord(byte))
    }
  })
}
