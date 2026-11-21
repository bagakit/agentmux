import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../../..')
const run = promisify(execFile)

it('opens the original workface through LAN and then the authorized Gateway when the LAN dial stalls', async () => {
  const { stdout } = await run(process.execPath, [
    '--experimental-transform-types',
    '--import', './apps/host/test/mobile-web-node-loader.mjs',
    'apps/desktop/scripts/verify-mesh-device-access.mjs',
  ], { cwd: root, timeout: 210_000 })
  expect(stdout).toContain('Remote View proved direct LAN, a stalled primary, and authenticated Gateway on the same original Runtime')
}, 220_000)
