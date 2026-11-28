import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import { z } from 'zod'
import type { DesktopPackageIdentity } from '../shared/client-observation.js'
import type { RuntimeStartup, RuntimeVersion } from '../shared/native-runtime-repair.js'
import { singleFlight } from './single-flight.js'
import { installedAppPath, upgradeStoppedRuntimeAtStartup } from './native-runtime-repair.js'

const execute = promisify(execFile)
const image = z.enum(['current', 'different', 'absent', 'unknown'])
const check = z.object({ status: image, bundled: z.string().regex(/^[a-f0-9]{40}$/u) })
const alignment = check.extend({ status: image.exclude(['different']).or(z.enum(['upgraded', 'old-confirmed', 'incompatible'])) })
let startup: RuntimeStartup = 'checking'

async function worker(stamp: DesktopPackageIdentity, command: '--align-installed' | '--check-installed') {
  const helper = join(app.getAppPath(), 'out', 'main', 'package-runtime-upgrade.mjs')
  const { stdout, stderr } = await execute(process.execPath, [helper, command, stamp.sourceCommit, stamp.sourceTree], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 1024 * 1024
  })
  if (stderr) console.info(stderr.trim())
  return JSON.parse(stdout) as unknown
}

/** Called once by the primary instance, outside window creation and IPC. */
export async function checkStartupRuntime(stamp: DesktopPackageIdentity | null): Promise<void> {
  if (!installedAppPath()) return
  if (process.argv.includes('--agentmux-install-activation')) { startup = 'installer'; return }
  try {
    startup = stamp ? alignment.parse(await worker(stamp, '--align-installed')).status : 'unknown'
    if (startup === 'absent') await upgradeStoppedRuntimeAtStartup()
  } catch (error) {
    startup = 'unknown'
    console.warn('The original Runtime could not be confirmed at startup.', error)
  }
}

/** Settings refresh is read-only, even if startup failed or has not finished. */
export const readRuntimeVersion = singleFlight(async (stamp: DesktopPackageIdentity | null): Promise<RuntimeVersion | null> => {
  if (!installedAppPath()) return null
  if (stamp) try {
    const result = check.parse(await worker(stamp, '--check-installed'))
    return { image: result.status, bundled: result.bundled, startup }
  } catch (error) {
    console.warn('The running Runtime version could not be confirmed.', error)
  }
  return { image: 'unknown', bundled: null, startup }
})
