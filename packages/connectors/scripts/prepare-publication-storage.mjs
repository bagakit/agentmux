// Operator-only. No service control, owner swap, live database or remote RPC.
import { writeSync } from 'node:fs'
import { preparePublicationCompaction } from '../dist/publication-storage-compaction.js'

const [, , scratch, format] = process.argv
if (process.argv.length !== 4 || !['shared-v1', 'inline'].includes(format)) {
  console.error('Usage: node prepare-publication-storage.mjs <private-scratch-directory> shared-v1|inline')
  process.exitCode = 2
} else {
  try {
    const result = preparePublicationCompaction(scratch, format, {
      onStage(stage) {
        const receipt = Buffer.from(JSON.stringify({ stage }) + '\n')
        if (writeSync(2, receipt) !== receipt.length) throw new Error('Missing staging receipt.')
      },
    })
    console.log(JSON.stringify({ format, ...result }))
  } catch (error) {
    // SQLite and parser diagnostics can contain private records.
    console.error(error?.errcode === 13 ? 'Insufficient scratch space.' :
      'Offline publication copy not confirmed. Keep the original and check scratch state, reader compatibility and free space.')
    process.exitCode = 1
  }
}
