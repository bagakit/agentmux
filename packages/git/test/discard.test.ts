import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { GIT_NONINTERACTIVE_ENV, GitRepository, readLocalWorktreeFile, type GitCommandRunner } from '../src/index.js'

const roots: string[] = []
const exec = promisify(execFile)
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function fixture() {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'git-discard-')))
  roots.push(path)
  const run = vi.fn<GitCommandRunner['run']>(async (command, args, options) => {
    const output = await exec(command, args, { env: { ...process.env, ...options?.env }, encoding: 'utf8' })
    return { exitCode: 0, ...output }
  })
  const git = (...args: string[]) => run('git', ['-C', path, ...args], { env: GIT_NONINTERACTIVE_ENV })
  await git('init', '-b', 'main')
  await git('config', 'user.name', 'Discard fixture')
  await git('config', 'user.email', 'fixture@example.invalid')
  const file = join(path, 'tracked')
  await writeFile(file, 'base')
  await git('add', '--', 'tracked')
  await git('commit', '-m', 'Base')
  await writeFile(file, 'edit')
  const repo = new GitRepository({ hostId: 'original', path }, { run }, readLocalWorktreeFile)
  async function target(name: string) {
    const result = await repo.status()
    if (result.kind !== 'git-repository') throw new Error('Missing fixture repository')
    const change = result.changes.find(row => row.path === name)
    if (!change) throw new Error('Missing fixture change')
    return { hostId: result.hostId, repoPath: result.repoPath, change }
  }
  return { repo, path, file, run, git, target }
}

it('requires the original file generation even with identical bytes and unchanged porcelain', async () => {
  const { repo, path, file, target } = await fixture()
  const review = await repo.prepareDiscard(await target('tracked'))
  const other = join(path, 'replacement')
  await writeFile(other, 'edit')
  await rename(other, file)
  await expect(repo.discard(review)).rejects.toThrow(/Refresh Changes/)
  expect(await readFile(file, 'utf8')).toBe('edit')
  const retry = await repo.prepareDiscard(await target('tracked'))
  await writeFile(file, 'next')
  await expect(repo.discard(retry)).rejects.toThrow(/Refresh Changes/)
  expect(await readFile(file, 'utf8')).toBe('next')
})

it('binds consent to the original host, repository, paths, status and restore source', async () => {
  const { repo, file, git, target } = await fixture()
  const row = await target('tracked')
  const review = await repo.prepareDiscard(row)
  for (const changed of [{ hostId: 'other' }, { repoPath: join(row.repoPath, 'other') },
    { change: { ...row.change, origPath: 'old' } }, { change: { ...row.change, worktree: 'D' } }]) {
    await expect(repo.discard({ ...review, ...changed })).rejects.toThrow(/Refresh Changes/)
  }
  await git('commit', '--allow-empty', '-m', 'Different source')
  await expect(repo.discard(review)).rejects.toThrow(/Refresh Changes/)
  await git('add', '--', 'tracked')
  await expect(repo.prepareDiscard(row)).rejects.toThrow(/Refresh Changes/)
  expect(await readFile(file, 'utf8')).toBe('edit')
})

it('never cleans replacement directories and can remove a reviewed link without following it', async () => {
  const { repo, path, file, target } = await fixture()
  const name = 'new [a]*', entry = join(path, name)
  await writeFile(entry, 'old')
  const review = await repo.prepareDiscard(await target(name))
  await rm(entry)
  await mkdir(entry)
  await writeFile(join(entry, 'child'), 'kept')
  await expect(repo.discard(review)).rejects.toThrow(/Refresh Changes/)
  expect(await readFile(join(entry, 'child'), 'utf8')).toBe('kept')
  const link = join(path, 'link')
  await symlink(file, link)
  await repo.discard(await repo.prepareDiscard(await target('link')))
  await expect(realpath(link)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(file, 'utf8')).toBe('edit')
})

it('restores a reviewed deletion and refuses to overwrite a replacement', async () => {
  const { repo, file, target } = await fixture()
  await rm(file)
  const deleted = await repo.prepareDiscard(await target('tracked'))
  await writeFile(file, 'kept')
  await expect(repo.discard(deleted)).rejects.toThrow(/Refresh Changes/)
  expect(await readFile(file, 'utf8')).toBe('kept')
  await rm(file)
  await repo.discard(await repo.prepareDiscard(await target('tracked')))
  expect(await readFile(file, 'utf8')).toBe('base')
})

it('checks only the selected literal path regardless of unrelated worktree size', async () => {
  const { repo, path, run, target } = await fixture()
  const name = '-a?*\n文.txt'
  const entry = join(path, name)
  for (const count of [0, 128]) {
    await Promise.all(Array.from({ length: count }, (_, index) => writeFile(join(path, 'other-' + index), 'unused')))
    await writeFile(entry, Buffer.from([0, 2, 3]))
    run.mockClear()
    const row = await target(name)
    expect(run.mock.calls.some(([command]) => command === 'sh')).toBe(false)
    run.mockClear()
    const review = await repo.prepareDiscard(row)
    await repo.discard(review)
    const checks = run.mock.calls.filter(([command]) => command === 'sh')
    expect(checks.map(([, args]) => args.slice(-3))).toEqual([[path, name, 'present'], [path, name, 'present']])
    const status = run.mock.calls.filter(([, args]) => args.includes('status'))
    expect(status.map(([, args]) => args.slice(args.indexOf('--')))).toEqual([['--', ':(literal)' + name], ['--', ':(literal)' + name]])
    await expect(realpath(entry)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})
