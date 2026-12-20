import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, resolve, sep } from 'node:path'
import { AgentMuxError } from './errors.js'
import { readPinnedDirectory } from './node-publishing-files.js'
import { saveHeadlessFile } from './headless-folder-save.js'
import type { FileWriteParams, FileCreateParams, FileWriteContext, FileWriteResult } from './public-rpc-files.js'
import { withDirectory } from './space-folder-owner.js'
import { FILE_LIST_MAX_RESULT_BYTES, fileUploadRevision, type AgentMuxRpcFilesOwner, type FileReadParams,
  type FileReadResource, type FileStatResult, type FileEntryWitness, type FileNameListing, type FileReadResult, type FileListResult } from './public-rpc-files.js'
import type { AgentMuxSpatialStateStore } from './spatial-state.js'

function witness(info: import('node:fs').BigIntStats): FileEntryWitness {
  return { device: String(info.dev), inode: String(info.ino), size: String(info.size),
    ctimeNs: String(info.ctimeNs), mtimeNs: String(info.mtimeNs), birthtimeNs: info.birthtimeNs ? String(info.birthtimeNs) : null }
}

function changed(): never {
  throw new AgentMuxError('The original directory or its binding changed. Reopen the Folder on its owning device.', 'SPACE_DIRECTORY_CHANGED')
}
const missing = (error: unknown) => {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  return null
}

/** Only explicit, durable admissions can supply a file root. In particular a
 * path in a caller-authored layout, an alias or a Node publication cannot. */
export function headlessFolderFiles(spatial: AgentMuxSpatialStateStore, runtimeId: string): AgentMuxRpcFilesOwner {
  async function admittedRoot<T>(p: FileReadParams, use: (resource: FileReadResource, root: string,
    confirm: () => Promise<void>, rootWitness: { device: string; inode: string }) => Promise<T>): Promise<T> {
    const { workspaceId, workspacePath, hostId } = p.expectedResource
    const admitted = async () => {
      const facts = await spatial.readFolderDirectories([workspaceId])
      const f = facts?.folders[0]
      if (!f || facts.issues.length || f.runtimeId !== runtimeId || f.zoneId !== p.zoneId ||
        p.spaceId !== undefined && p.spaceId !== f.spaceId || f.resource.hostId !== 'local' ||
        hostId !== 'local' || f.resource.path !== workspacePath) return changed()
      return f.directory.witness
    }
    const saved = await admitted()
    return withDirectory(workspacePath, {}, async (root, current) => {
      const matches = (w: typeof saved) => w.realPath === root.realPath && w.device === root.device && w.inode === root.inode
      if (!matches(saved)) return changed()
      const path = p.path.split('/').filter(x => x && x !== '.').join('/') || '.'
      const confirm = async () => {
        await current()
        if (!matches(await admitted())) return changed()
      }
      return use({ hostId, workspaceId, workspacePath, zoneId: p.zoneId, zonePath: workspacePath, path }, root.realPath, confirm, root)
    })
  }

  function save(p: FileWriteParams | FileCreateParams, context?: FileWriteContext) {
    return admittedRoot<FileWriteResult>(p, async (resource, root, confirm) => {
      const expected = p.expectedResource
      if (resource.path === '.' || expected.zoneId !== resource.zoneId || expected.zonePath !== resource.zonePath ||
        expected.path !== resource.path || expected.logicalDirectory !== undefined) return changed()
      return { resource, result: await saveHeadlessFile(root, { ...p, path: resource.path }, confirm, context) }
    })
  }

  async function scoped<T>(p: FileReadParams, use: (resource: FileReadResource,
    target: string | null, read: (action: 'list' | 'read' | 'workspace-files', limit: number) => Promise<unknown>) => Promise<T>): Promise<T> {
    return admittedRoot(p, async (resource, root, confirm, rootWitness) => {
      const location = resolve(root, resource.path)
      const lookup = async () => {
        const target = await realpath(location).catch(missing)
        const inside = target ?? await realpath(dirname(location))
        if (inside !== root && !inside.startsWith(root === sep ? sep : root + sep)) return changed()
        if (!target && await lstat(location).catch(missing)) return changed()
        return target
      }
      const target = await lookup()
      const read = async (action: 'list' | 'read' | 'workspace-files', limit: number) => {
        if (!target) return changed()
        const directory = action === 'read' ? dirname(target) : target
        const info = await stat(directory, { bigint: true })
        return readPinnedDirectory({ root: { ...rootWitness, path: root }, action, name: action === 'read' ? basename(target) : '',
          directory: { path: directory, device: String(info.dev), inode: String(info.ino) }, logicalDirectory: directory,
          denied: [], offset: 0, limit, maxBytes: action === 'read' ? p.maxBytes ?? 16 * 1024 * 1024 : FILE_LIST_MAX_RESULT_BYTES })
      }
      const result = await use(resource, target, read)
      await confirm()
      if (await lookup() !== target) return changed()
      return result
    })
  }
  return {
    write: save, create: save,
    async stat(p) {
      return scoped<FileStatResult>(p, async (resource, target) => {
        const platform = process.platform
        if (platform !== 'linux' && platform !== 'darwin') throw new AgentMuxError('Unsupported original Files platform.', 'CONTROL_UNAVAILABLE')
        const root = await stat(resource.workspacePath, { bigint: true })
        const parentPath = dirname(resource.path)
        const parent = parentPath === '.' ? root : await stat(resolve(resource.workspacePath, parentPath), { bigint: true })
        if (!target) return { resource, result: { status: 'observed', observation: {
          root: witness(root), parent: witness(parent), parentPath, entry: { kind: 'absent' },
          implementation: { platform, stat: 'native', mkdir: 'generation-unavailable' },
          ...(p.includeRevision ? { revision: { status: 'not-applicable' as const } } : {})
        } } }
        const original = resource.path === '.' ? root : await lstat(resolve(resource.workspacePath, resource.path), { bigint: true })
        const kind = original.isDirectory() ? 'directory' : original.isSymbolicLink() ? 'symlink' : original.isFile() ? 'file' : 'other'
        let revision
        if (p.includeRevision && kind === 'file') {
          const result = await this.read({zoneId: p.zoneId, path: p.path, expectedResource: p.expectedResource,
            ...(p.spaceId ? { spaceId:p.spaceId } : {}) })
          const after = await stat(target, {bigint:true})
          if (after.dev !== original.dev || after.ino !== original.ino || after.ctimeNs !== original.ctimeNs ||
              result.result.status !== 'read' && result.result.status !== 'binary') return changed()
          revision = { status: 'observed' as const, revision: result.result.status === 'read' ? result.result.document.revision : result.result.revision }
        }
        return { resource, result: { status: 'observed', observation: {
          root:witness(root), parent:witness(parent), parentPath, entry:{kind,witness:witness(original)},
          implementation:{ platform, stat:'native', mkdir:'generation-unavailable' },
          ...(p.includeRevision ? { revision:revision ?? {status:'not-applicable' as const} } : {})
        } } }
      })
    },
    async read(p) {
      return scoped<FileReadResult>(p, async (resource, target, read) => {
        if (!target) return { resource, result: { status: 'deleted' } }
        const metadata = await stat(target)
        if (metadata.isDirectory()) return { resource, result: { status: 'directory' } }
        const limit = p.maxBytes ?? 16 * 1024 * 1024
        if (!metadata.isFile() || metadata.size > limit) throw new AgentMuxError('Choose a regular file within the requested read budget.', 'FILE_READ_UNAVAILABLE')
        const body = await read('read', 1) as { data: string; totalBytes: number; nextOffset: number | null }
        const bytes = Buffer.from(body.data, 'base64')
        if (body.nextOffset !== null || bytes.length !== body.totalBytes) return changed()
        const revision = fileUploadRevision(bytes), path = resource.path
        const content = bytes.toString('utf8')
        if (bytes.includes(0) || !Buffer.from(content).equals(bytes)) return { resource, result: { status: 'binary', path, revision, byteLength: bytes.length } }
        return { resource, result: { status: 'read', document: { path, content, revision } } }
      })
    },
    async list(p) {
      return scoped<FileListResult>(p, async (resource, _target, read) => {
        const limit = p.limit ?? 20000
        if (p.mode !== 'directory') return { resource, result: await read('workspace-files', limit) as FileNameListing }
        const listed = await read('list', limit) as { entries: Array<{ name: string; kind: string }>; truncated: boolean }
        const entries = []
        let bytes = Buffer.byteLength(JSON.stringify(resource)) + 512
        for (const { name, kind } of listed.entries) {
          const entry = { name, path: resource.path === '.' ? name : resource.path + '/' + name, isDirectory: kind === 'directory', isSymlink: kind === 'link' }
          bytes += Buffer.byteLength(JSON.stringify(entry)) + 1
          if (bytes > FILE_LIST_MAX_RESULT_BYTES) break
          entries.push(entry)
        }
        const complete = !listed.truncated && entries.length === listed.entries.length
        return { resource, result: { status: 'directory-listed', entries, complete, partialReason: complete ? null : 'limit' } }
      })
    }
  }
}
