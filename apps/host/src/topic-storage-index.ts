import type { BigIntStats } from 'node:fs'
import { constants, lstat, open } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { parseTopicParams, type TopicCategory } from '@agentmux/core/control'
import { directoryIdentity } from '@agentmux/core/space-identity'
import type { WorkspaceRecord } from './content-types.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, scratchTopicStorageRoots } from './mote-topic-model.js'
import { revisionFor, type OrdinaryWorkspaceFiles } from './ordinary-files.js'
import { WORKSPACE_FILE_MAX_BYTES } from './workspace-file-bytes.js'

type TopicIndex = {
  workspace: WorkspaceRecord
  category: TopicCategory
  entries: readonly { topicId: string; title: string; directoryPath: string }[]
  execute: boolean
  files: Pick<OrdinaryWorkspaceFiles, 'write' | 'mkdirPath'>
  confirm(): Promise<void>
}

const indexPath = '.amux/topics/README.md'
const marker = (id: string, body: Uint8Array) => '<!-- amux-topic-index v1 ' + id + ' ' + revisionFor(body) + ' -->'
const changed = () => new Error('The original Topic directory or index changed. Check its files before updating.')
const unowned = () => new Error('The Topic index is edited, unrecognized or belongs to another project. Its contents are kept.')

async function observe(path: string) {
  try { return await lstat(path, { bigint: true }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
}

function generation(stat: BigIntStats) {
  return { device: String(stat.dev), inode: String(stat.ino), birthtimeNs: String(stat.birthtimeNs),
    size: String(stat.size), ctimeNs: String(stat.ctimeNs), mtimeNs: String(stat.mtimeNs) }
}

async function readIndex(path: string, id: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > WORKSPACE_FILE_MAX_BYTES) throw unowned()
    const { buffer, bytesRead } = await file.read(Buffer.alloc(stat.size + 1))
    if (bytesRead !== stat.size) throw changed()
    const bytes = buffer.subarray(0, bytesRead), end = bytes.indexOf(10)
    if (end < 0 || bytes.toString('utf8', 0, end) !== marker(id, bytes.subarray(end + 1))) throw unowned()
    return revisionFor(bytes)
  } finally { await file.close() }
}

async function syncDirectory(path: string) {
  const dir = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await dir.sync() } finally { await dir.close() }
}

function label(title: string) {
  // Keep arbitrary headings inside one Markdown link label, including nested links and HTML.
  return title.replace(/[\p{Cc}\s]+/gu, ' ').trim().replace(/[!-/:-@\x5b-\x60{-~]/gu, '\\$&')
}

function topicLabels(entries: TopicIndex['entries']) {
  const groups = new Map<string, string[]>(), labels = new Map<string, string>()
  for (const { title, topicId } of entries) {
    const text = label(title) || label(topicId)
    const ids = groups.get(text) ?? []
    ids.push(topicId)
    groups.set(text, ids)
  }
  for (const [text, ids] of groups) {
    const short = new Set(ids.map(id => id.slice(-6))).size === ids.length
    for (const id of ids) labels.set(id, ids.length === 1 ? text : text + ' · ' + label(short ? id.slice(-6) : id))
  }
  return labels
}

/** A rebuildable list of relative links. Ownership and file access still come from the original Zone. */
export async function maintainTopicIndex({ workspace, category, entries, execute, files, confirm }: TopicIndex):
  Promise<'planned' | 'updated' | 'current' | 'empty'> {
  const { categoryId, directoryPath } = category
  parseTopicParams('topic.ls', { categoryId })
  const roots = scratchTopicStorageRoots(workspace.path)
  if (workspace.hostId !== 'local' || workspace.id !== SCRATCH_WORKSPACE_ID || !isAbsolute(workspace.path) ||
      category.hostId !== workspace.hostId || directoryPath !== join(roots.topics, 'category--' + categoryId) ||
      category.spaceId !== directoryIdentity(category.hostId, directoryPath) || category.readError) throw changed()

  const pinned = new Map<string, BigIntStats>()
  async function inspect(path: string, kind: 'file' | 'directory', optional = false) {
    const stat = await observe(path)
    if (!stat && optional) return
    if (!stat || !(kind === 'directory' ? stat.isDirectory() : stat.isFile())) throw changed()
    pinned.set(path, stat)
    return stat
  }
  async function verifyPaths() {
    for (const [path, original] of pinned) {
      const actual = await observe(path)
      if (!actual || actual.dev !== original.dev || actual.ino !== original.ino || actual.birthtimeNs !== original.birthtimeNs)
        throw changed()
    }
  }
  async function verify() {
    await confirm()
    await verifyPaths()
  }
  await inspect(roots.topics, 'directory')
  await inspect(directoryPath, 'directory')
  const path = join(directoryPath, indexPath), folder = dirname(path)
  const parents = [dirname(folder), folder]
  for (const parent of parents) if (!await inspect(parent, 'directory', true)) break
  const existing = pinned.has(folder) && await observe(path)
  if (existing && !existing.isFile()) throw unowned()
  if (!existing && !entries.length) return 'empty'
  const expectedRevision = existing ? await readIndex(path, categoryId) : null

  const rows = new Map<string, string>(), labels = topicLabels(entries)
  for (const { topicId, directoryPath: home } of entries) {
    const name = scratchTopicDirectoryName(topicId)
    const root = [roots.topics, roots.legacy].find(root => home === join(root, name))
    if (!root || rows.has(topicId)) throw changed()
    if (!pinned.has(root)) await inspect(root, 'directory')
    await inspect(home, 'directory')
    await inspect(join(home, 'topic.md'), 'file')
    const base = relative(folder, home).split(sep).map(encodeURIComponent).join('/').replaceAll('(', '%28').replaceAll(')', '%29')
    const links = ['[' + labels.get(topicId) + '](' + base + '/topic.md)']
    for (const child of ['refs', 'outcome']) {
      if (await inspect(join(home, child), 'directory', true)) links.push('[' + child + '/](' + base + '/' + child + '/)')
    }
    rows.set(topicId, '- ' + links.join(' · '))
  }
  const body = '# Topics\n' + (rows.size ? '\n' + [...rows.keys()].sort().map(id => rows.get(id)).join('\n') + '\n' : '')
  const content = marker(categoryId, Buffer.from(body)) + '\n' + body
  if (Buffer.byteLength(content) > WORKSPACE_FILE_MAX_BYTES) throw new Error('The Topic index exceeds the file size limit.')
  const revision = revisionFor(Buffer.from(content))
  if (expectedRevision === revision || !execute) {
    await verifyPaths()
    return expectedRevision === revision ? 'current' : 'planned'
  }

  const project = { ...workspace, path: directoryPath }
  const scope = (parent: string) => ({ root: generation(pinned.get(directoryPath)!), parent: generation(pinned.get(parent)!) })
  for (const parent of parents) {
    if (pinned.has(parent)) continue
    // The native owner checks the original parent again at no-replace publication.
    const target = relative(directoryPath, parent), expected = scope(dirname(parent))
    const digest = revisionFor(Buffer.from(JSON.stringify([categoryId, target, expected]))).slice('sha256:'.length)
    const created = await files.mkdirPath(project, { path: target, expected, digest,
      stage: '.agentmux-mkdir-' + digest, retainProducer: verify })
    if (created.filesystem !== 'created' || created.durability !== 'confirmed' || !created.createdWitness) throw changed()
    const current = await inspect(parent, 'directory')
    if (!current || String(current.dev) !== created.createdWitness.device || String(current.ino) !== created.createdWitness.inode ||
        String(current.birthtimeNs) !== created.createdWitness.birthtimeNs) throw changed()
  }
  const result = await files.write(project, { path: indexPath, content, expectedRevision }, {
    beforeWrite: verify, ...(!existing ? { expectedCreateScope: scope(folder) } : {})
  })
  if (result.status === 'conflict') throw changed()
  if (result.status !== 'written' || result.revision !== revision)
    throw new Error('Topic index save is unconfirmed. Inspect the original project before retrying. ' + ('code' in result ? result.code : result.status))
  await verify()
  await syncDirectory(folder)
  if (await readIndex(path, categoryId) !== revision) throw changed()
  return 'updated'
}
