import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const proveContinuity = (scope: string) => promisify(execFile)(process.execPath, [
    '--experimental-transform-types', '--import', './apps/host/test/mobile-web-node-loader.mjs',
    'apps/desktop/scripts/verify-mesh-device-access.mjs',
  ], {
    cwd: resolve(import.meta.dirname, '../../..'), timeout: 210_000,
    env: { ...process.env, AGENTMUX_REMOTE_VIEW_SCOPE: scope },
  })

it('retains the original window, draft and live terminal across an approved carrier handover', async () => {
  const { stdout } = await proveContinuity('live-continuity')
  expect(stdout).toContain('Remote View retained its original window, draft, terminal and cursor after a live carrier cut')
}, 220_000)

it('opens an additional saved carrier and reconnects the original reader from the device window', async () => {
  const { stdout } = await proveContinuity('saved-device-carriers')
  expect(stdout).toContain('Remote View reached the fifth saved carrier and manually reconnected the original reader')
}, 220_000)

it('reconnects the original explicit device reader in its window', async () => {
  const { stdout } = await proveContinuity('explicit-device-retry')
  expect(stdout).toContain('Remote View manually reconnected its original explicit device reader')
}, 220_000)
