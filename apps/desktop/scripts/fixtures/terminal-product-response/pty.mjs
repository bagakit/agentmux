import { writeFileSync } from 'node:fs'
import { markerRecord } from './marker.mjs'
import { nativeProbe, rendererProbe, hiddenReplyRecord } from './protocol.mjs'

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
  const receipt = process.argv[3]
  let timings = receipt ? [] : undefined
  process.stdout.write(Array.from({ length: 240 }, (_, index) => 'PROBE_' + index + '\r\n').join(''))
  process.stdin.on('data', input => {
    const received = performance.now()
    for (const byte of input) {
      if (reply) {
        reply.bytes.push(byte)
        if (reply.bytes.length === reply.expected) {
          process.stdout.write(hiddenReplyRecord(reply.bytes))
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
        // The existing end-of-reading marker orders a single private receipt
        // after all measured keys and scrolling. No timing bytes enter the PTY.
        if (timings) {
          writeFileSync(receipt, JSON.stringify({ pid: process.pid, timings }), { mode: 0o600, flag: 'wx' })
          timings = undefined
        }
        reading = undefined
        process.stdout.write('READING_DONE\r\n')
        continue
      }
      const probe = byte === nativeProbe.trigger ? nativeProbe : byte === rendererProbe.trigger ? rendererProbe : null
      if (probe) {
        reply = { bytes: [], expected: probe.reply.length }
        process.stdout.write(probe.query)
        continue
      }
      const marker = markerRecord(byte)
      const writing = performance.now()
      process.stdout.write(marker)
      timings?.push({ byte, received, writing, returned: performance.now() })
    }
  })
}
