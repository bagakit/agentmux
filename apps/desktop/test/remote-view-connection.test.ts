import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../../..')
const run = promisify(execFile)

const verifyRemoteView = (scope?: string) => run(process.execPath, [
    '--experimental-transform-types',
    '--import', './apps/host/test/mobile-web-node-loader.mjs',
    'apps/desktop/scripts/verify-mesh-device-access.mjs',
], { cwd: root, timeout: 210_000, env: { ...process.env, AGENTMUX_REMOTE_VIEW_SCOPE: scope } })

it('opens through LAN or Gateway and retains the qualified original Remote View window', async () => {
  const { stdout } = await verifyRemoteView()
  expect(stdout).toContain('Remote View proved direct LAN, a stalled primary, and authenticated Gateway on the same original Runtime')
  expect(stdout).toContain('Remote View reused the original authorized window and retained its draft under reordered candidates and revoked access')
}, 220_000)

it('reuses an already authorized explicit Relay window', async () => {
  const { stdout } = await verifyRemoteView('window-reuse')
  expect(stdout).toContain('Remote View focused the existing authorized Gateway window')
}, 220_000)

it('reads a paired device without opening a workface', async () => {
  const { stdout } = await verifyRemoteView('paired-device-observation')
  expect(stdout).toContain('Devices confirmed the paired Runtime without leaving a workface open')
}, 220_000)

it('shares one opening budget and preserves each ordered intent', async () => {
  const { stdout } = await verifyRemoteView('opening-budget')
  expect(stdout).toContain('Remote View sharing one opening budget completed')
}, 220_000)

it('returns observed phases on a failed Devices opening and leaves a silent candidate unknown', async () => {
  const { stdout } = await verifyRemoteView('opening-unavailable')
  expect(stdout).toContain('Remote View reported actual failed routes and kept the silent route unknown at its original deadline')
}, 220_000)

it('opens and restores the same reader when a successful subscription stalls before its first state', async () => {
  const { stdout } = await verifyRemoteView('first-state-stall')
  expect(stdout).toContain('Remote View cold and warm first-state handover retained the original consumer and Native Run')
}, 220_000)

it('confirms a single Host reader and retains a late original device window in a mixed opening', async () => {
  const { stdout } = await verifyRemoteView('hosted-opening')
  expect(stdout).toContain('Remote View confirmed the sole Host and adopted the late original device window')
  expect(stdout).toContain('Remote View preserved the original Host and device link failure attribution')
}, 220_000)
