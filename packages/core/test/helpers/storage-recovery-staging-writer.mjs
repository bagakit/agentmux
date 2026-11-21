import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxStorageRecovery } from '../../src/storage-recovery.ts'

const directory = process.argv[2]
const owner = new AgentMuxStorageRecovery(directory, 'original-namespace', [{
  id: 'interrupted-owner',
  async capture(output) {
    await writeFile(join(output, 'unfinished'), 'unpublished-snapshot', { mode: 0o600 })
    process.send(output)
    await new Promise(resolve => process.once('disconnect', resolve))
    throw new Error('The capture was disconnected.')
  }
}])
await owner.capture()
