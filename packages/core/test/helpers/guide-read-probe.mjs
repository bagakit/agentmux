// Preload the documents, not the index or CLI. Observe their first access even during module evaluation.
import * as guides from '../../src/generated/agentmux-guides.js'
import { writeSync } from 'node:fs'

const reads = []
for (const guide of Object.values(guides)) {
  const { id, text } = guide
  const body = id === process.env.BROKEN_GUIDE ? text + 'x'.repeat(1_000_000) + '<!-- amux:generated missing.fact -->' : text
  Object.defineProperty(guide, 'text', { get() { reads.push(id); return body } })
}
process.on('exit', () => writeSync(2, 'guide-reads ' + JSON.stringify(reads) + '\n'))
