import fs from 'node:fs/promises'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

const [directory, target] = process.argv.slice(2)
if (target) {
  const open = fs.open
  fs.open = async (path, flags, ...args) => {
    if (flags === 'wx' && String(path).startsWith(join(directory, 'generations') + '/')) {
      process.send('before-manifest')
      await new Promise(resolve => process.once('disconnect', resolve))
      throw new Error('The capture was disconnected.')
    }
    return open(path, flags, ...args)
  }
  syncBuiltinESMExports()
}
const { AgentMuxStorageRecovery } = await import('../../src/storage-recovery.ts')
const owner = new AgentMuxStorageRecovery(directory, 'original-namespace', [{
  id: 'interrupted-owner',
  async capture(output) {
    const file = join(output, 'unfinished')
    await writeFile(file, 'unpublished-snapshot', { mode: 0o600 })
    if (target) return { revision: 'original-cut', members: [{ id: 'original', file, target, kind: 'file', capturedAt: Date.now() }], gaps: [] }
    process.send(output)
    await new Promise(resolve => process.once('disconnect', resolve))
    throw new Error('The capture was disconnected.')
  }
}])
await owner.capture()
