import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { fileUploadRevision } from '../src/public-rpc-files.js'
import { saveHeadlessFile } from '../src/headless-folder-save.js'

const revision = (text: string) => fileUploadRevision(Buffer.from(text))
const stable = async () => {}
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mesh-save-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const parent = join(root, 'sub')
  await mkdir(parent)
  const file = join(parent, 'entry.txt')
  await writeFile(file, 'first')
  const path = 'sub/entry.txt', zoneId = 'original'
  const edit = { zoneId, path, expectedRevision: revision('first'), content: 'draft',
    expectedResource: { hostId: 'local', workspaceId: 'ws', workspacePath: root, zoneId, zonePath: root, path } }
  return { root, parent, file, edit }
}

it('retains the real concurrent content and cleans only its own stage when the revision changes before publish', async () => {
  const { root, parent, file, edit } = await fixture()
  const result = await saveHeadlessFile(root, edit, stable, { beforeWrite: () => writeFile(file, 'another editor') })
  expect(result).toEqual({ status: 'conflict', observedRevision: revision('another editor') })
  expect(await readFile(file, 'utf8')).toBe('another editor')
  expect(await readdir(parent)).toEqual(['entry.txt'])
})
it('distinguishes failed preparation from an unconfirmed acknowledgement after publication', async () => {
  const { root, parent, file, edit } = await fixture()
  const fault = async () => { throw Object.assign(Error('failure'), { code: 'ENOSPC' }) }
  expect(await saveHeadlessFile(root, edit, stable, { beforeWrite: fault })).toMatchObject({ status: 'error', code: 'ENOSPC' })
  expect(await readFile(file, 'utf8')).toBe('first')
  expect(await readdir(parent)).toEqual(['entry.txt'])
  const lost = await saveHeadlessFile(root, edit, async () => {
    if (await readFile(file, 'utf8') === 'draft') throw Error('receipt unavailable')
  })
  expect(lost.status).toBe('unknown')
  expect(await readFile(file, 'utf8')).toBe('draft')
  expect(await saveHeadlessFile(root, edit, stable)).toEqual({ status: 'conflict', observedRevision: revision('draft') })
})
it('cannot follow a replacement parent, write through a symlink or replace binary content', async () => {
  const { root, parent, file, edit } = await fixture()
  await rename(file, file + '.original')
  await symlink(file + '.original', file)
  expect((await saveHeadlessFile(root, edit, stable)).status).toBe('error')
  expect(await readFile(file + '.original', 'utf8')).toBe('first')
  await rm(file)
  await writeFile(file, Buffer.from([0, 1]))
  expect(await saveHeadlessFile(root, edit, stable)).toMatchObject({ status: 'error', code: 'WORKSPACE_BINARY_FILE_NOT_EDITABLE' })
  expect(await readFile(file)).toEqual(Buffer.from([0,1]))
  await writeFile(file, 'first')
  const moved = await saveHeadlessFile(root, edit, stable, { beforeWrite: async () => {
    await rename(parent, parent + '.old')
    await mkdir(parent)
    await writeFile(file, 'first')
  } })
  expect(moved.status).toBe('error')
  expect(await readFile(file, 'utf8')).toBe('first')
  expect(await readFile(join(parent + '.old', 'entry.txt'), 'utf8')).toBe('first')
})
it('retains edits for the original Note history owner', async () => {
  const { root, edit } = await fixture()
  expect((await saveHeadlessFile(root, { ...edit, path: 'journal.recall.md' }, stable)).status).toBe('error')
  expect(await readdir(root)).toEqual(['sub'])
})
