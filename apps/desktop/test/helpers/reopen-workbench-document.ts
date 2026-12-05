import { expect } from 'vitest'

/** Exercise the production document writer and reader in separate Node processes. */
export async function reopenWorkbenchDocument(saved: unknown) {
  const { mkdtemp, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os')
  const { resolve, join } = await import('node:path'), { execFileSync } = await import('node:child_process')
  const dir = await mkdtemp(join(tmpdir(), 'amux-source-document-'))
  const loader = resolve('packages/core/scripts/helpers/core-source-loader.mjs')
  const worker = `
    import { WorkbenchUserStateStore } from './apps/desktop/src/main/workbench-user-state.ts'
    import { readFileSync } from 'node:fs'
    const store = new WorkbenchUserStateStore(process.argv[1])
    if (process.argv[2] === 'write') process.stdout.write((await store.write(readFileSync(0,'utf8'))).diskDurability)
    else process.stdout.write(await store.read())
    await store.flushDiagnostics()`
  const restart = (mode: string, input = '') => execFileSync(process.execPath, ['--import', loader, '--input-type=module', '--eval', worker,
    '--', join(dir, 'workbench-user-state.json'), mode], { input, encoding: 'utf8' })
  try {
    expect(restart('write', JSON.stringify({ version: 1, state: saved }))).toBe('confirmed')
    return JSON.parse(restart('read')).state
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
