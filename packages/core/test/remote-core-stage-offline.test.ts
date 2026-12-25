import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { SELECT_CORE_RELEASE, STAGE_CORE } from '../src/remote-core-upgrade-programs.js'

const exec = promisify(execFile)
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function offlineRelease() {
  const root = await mkdtemp(join(tmpdir(), 'offline-core-'))
  roots.push(root)
  const archive = join(root, 'core.tar.gz'), payload = join(root, 'payload')
  const state = join(root, 'state'), releases = join(state, 'core-releases'), current = join(releases, 'current')
  const stage = join(root, 'stage.mjs')
  await mkdir(state)
  await mkdir(join(payload, 'dist'), { recursive: true })
  await copyFile(new URL('../scripts/linux-release/stage.mjs', import.meta.url), stage)
  await writeFile(join(root, 'stage-core.cjs'), STAGE_CORE)
  await writeFile(join(root, 'select-core.cjs'), SELECT_CORE_RELEASE)
  const files = []
  for (const [path, content] of Object.entries({
    'package.json': '{"type":"module"}',
    'dist/headless-runtime.js': 'export {}',
    'dist/directory-write.js': 'export function assertDirectoryWriteSupport() {}'
  })) {
    await writeFile(join(payload, path), content)
    files.push({ path, sha256: hash(content), mode: 0o644 })
  }
  await exec('tar', ['-czf', archive, '-C', payload, '.'])
  const digest = hash(JSON.stringify(files)), release = join(releases, digest)
  await writeFile(join(root, 'deployment.json'), JSON.stringify({ files, digest, archiveDigest: hash(await readFile(archive)) }))
  const run = () => exec(process.execPath, [stage, '--core', root, '--node', process.execPath, '--state', state])
  return { state, releases, current, release, digest, run }
}

it('selects a fresh offline install and can finish the same first selection after staging', async () => {
  const f = await offlineRelease()
  await mkdir(join(f.releases, 'interrupted.staging'), { recursive: true })
  expect((await f.run()).stdout.trim()).toBe(f.release)
  expect(await readlink(f.current)).toBe(f.digest)
  await rm(f.current)
  await f.run()
  expect(await readlink(f.current)).toBe(f.digest)
})

it('keeps a healthy release selected and stages the candidate beside the original Store', async () => {
  const f = await offlineRelease(), previous = 'a'.repeat(64)
  await mkdir(join(f.releases, previous), { recursive: true })
  await symlink(previous, f.current)
  await writeFile(join(f.state, 'agent-sessions.sqlite'), 'retained')
  expect((await f.run()).stdout.trim()).toBe(f.release)
  expect(await readlink(f.current)).toBe(previous)
})

it.each(['deployment', 'semantic-runtime.json', 'agent-creation-identity.json', 'agent-sessions.sqlite', 'agent-sessions.json',
  'agent-sessions.json.sqlite-identity.original', 'agentmux-devices.json', 'agent-message-trusted-sources/approval.json'])(
  'stages without replacing a missing release pointer when %s remains', async evidence => {
    const f = await offlineRelease()
    if (evidence === 'deployment') await mkdir(join(f.releases, 'a'.repeat(64)), { recursive: true })
    else {
      await mkdir(dirname(join(f.state, evidence)), { recursive: true })
      await writeFile(join(f.state, evidence), 'retained')
    }
    await expect(f.run()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('staged only') })
    expect(await readdir(f.releases)).toContain(f.digest)
    expect(await readdir(f.releases)).not.toContain('current')
    if (evidence !== 'deployment') expect(await readFile(join(f.state, evidence), 'utf8')).toBe('retained')
  }
)

it.each(['candidate', 'other'])('does not implicitly activate a dangling %s release', async target => {
  const f = await offlineRelease(), link = target === 'candidate' ? f.digest : 'a'.repeat(64)
  await mkdir(f.releases)
  await symlink(link, f.current)
  await writeFile(join(f.state, 'agent-creation-identity.json'), 'retained')
  await expect(f.run()).rejects.toMatchObject({ code: 1 })
  expect(await readlink(f.current)).toBe(link)
  expect(await readdir(f.releases)).toEqual(target === 'candidate' ? ['current'] : expect.arrayContaining(['current', f.digest]))
})
