import { parseProjectMigrationInput, type ProjectMigrationInput, type ProjectMigrationItem, type ProjectMigrationResult } from '@agentmux/core/control'
import { mintObjectId } from '@agentmux/core/object-id'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import type { FolderDirectoryInspection, FolderDirectoryResource, FolderSpaceRegistrationInspection } from '@agentmux/core/space-folder'
import type { AppConfig, SshHostConfig, WorkspaceRecord } from '../shared/contracts.js'
import type { ProjectMigrationRequest } from '../shared/project-migration.js'
import type { ConfigOwner } from './config-owner.js'
import type { RuntimeController } from './runtime-controller.js'
import { migrationDigest } from './project-migration-backup.js'
import { insertOrGetWorkspace } from './workspace-location.js'

type Ports = {
  config: Pick<ConfigOwner,'inspect' | 'update'>
  runtime: Pick<RuntimeController,'inspectProjectDirectory' | 'registerFolderSpace'>
  backup(source: SshHostConfig, workspaces: WorkspaceRecord[]): Promise<string>
}
type Row = { item: ProjectMigrationItem; directory?: FolderDirectoryResource; workspace?: WorkspaceRecord; registered?: FolderSpaceRegistrationInspection }
const stale = () => Error('The original connection, project list or target directory changed. Check the project list again.')
const registrationKey = (r?: FolderSpaceRegistrationInspection) => r ?
  JSON.stringify([r.reference.runtimeId, r.reference.spaceId, r.zoneId, r.workspaceId]) : null
const identity = ({ witness }: FolderDirectoryResource) => JSON.stringify([witness.device, witness.inode])
const message = (error: unknown) => error instanceof Error ? error.message : 'The original directory could not be confirmed. Check again.'

function capture(config: AppConfig, request: ProjectMigrationInput) {
  const requireHost = (ref: ProjectMigrationInput['source']) => {
    const host = config.hosts.find(h => h.id === ref.id)
    if (host?.kind !== 'ssh' || host.runtimeId !== ref.runtimeId) throw stale()
    return host
  }
  const source = requireHost(request.source), target = requireHost(request.target)
  const workspaces = config.workspaces.filter(w => w.hostId === source.id)
  if (!workspaces.length) throw Error('No registered projects on the original connection.')
  const destination = config.workspaces.filter(w => w.hostId === target.id)
  return { source, target, workspaces, destination }
}

/** A user-selected pair, never an automatic reassignment after an outage.
 * One preview reads only directory metadata. No configuration lock spans an RPC. */
export function projectMigrations({ config, runtime, backup }: Ports) {
  const applying = new Set<string>()
  async function run(request: ProjectMigrationInput, original?: ProjectMigrationRequest): Promise<ProjectMigrationResult> {
    const scope = await config.inspect(c => capture(c, request))
    const { source, target, workspaces, destination } = scope
    if (original && (!sameHostConnectionConfiguration(source, original.source) || !sameHostConnectionConfiguration(target, original.target))) throw stale()
    const signature = migrationDigest(scope)
    const verify = (c: AppConfig) => { if (signature !== migrationDigest(capture(c, request))) throw stale() }
    const runtimeId = request.target.runtimeId
    const observations = new Map<string, Promise<FolderDirectoryInspection>>()
    const inspect = (path: string) => {
      let read = observations.get(path)
      if (!read) {
        read = runtime.inspectProjectDirectory(target.id, { runtimeId, path })
        observations.set(path, read)
      }
      return read
    }
    const existing = new Map<string, WorkspaceRecord>()
    for (const workspace of destination) {
      const physical = await inspect(workspace.path).catch(() => undefined)
      if (physical?.resource && physical.source.runtimeId === runtimeId) existing.set(identity(physical.resource), workspace)
    }
    const rows: Row[] = []
    const seen = new Map<string,string>()
    // Prefer a named project over a second worktree spelling of its root.
    for (const w of [...workspaces].sort((a,b) => Number(a.kind === 'worktree') - Number(b.kind === 'worktree'))) {
      const item: ProjectMigrationItem = { name: w.name, path: w.path, status: 'skipped' }
      const row: Row = { item }
      rows.push(row)
      if (w.closeout) { item.detail = 'Original worktree closeout is pending.'; continue }
      try {
        const observed = await inspect(w.path)
        if (observed.source.runtimeId !== runtimeId) throw stale()
        const directory = observed.resource
        if (!directory || observed.issue) { item.detail = observed.issue?.message ?? 'Directory unavailable.'; continue }
        const key = identity(directory)
        const first = seen.get(key)
        if (first) { item.status = 'duplicate'; item.detail = first; continue }
        const workspace = existing.get(key)
        if (workspace?.closeout) { item.detail = 'Target worktree closeout is pending.'; continue }
        const selected = workspace ? await inspect(workspace.path) : observed
        if (selected.issue || !selected.resource || selected.source.runtimeId !== runtimeId ||
          identity(selected.resource) !== key || selected.registrations.length > 1) {
          item.detail = 'Choose the exact target directory on this device.'; continue
        }
        seen.set(key, w.name)
        row.directory = selected.resource
        if (workspace) row.workspace = workspace
        if (selected.registrations[0]) row.registered = selected.registrations[0]
        item.status = workspace && row.registered ? 'existing' : 'ready'
        if (workspace && !row.registered) item.detail = 'Register the existing folder on the target Core.'
      } catch (error) { item.detail = message(error) }
    }
    await config.inspect(verify)
    const planId = migrationDigest([signature, rows.map(r => [r.directory, r.workspace?.id, registrationKey(r.registered), r.item.status])])
    const items = rows.map(row => row.item)
    if (request.step === 'preview') return { planId, items }
    if (request.planId !== planId) throw stale()
    const backupPath = await backup(source, workspaces)
    const additions: Array<{ item: ProjectMigrationItem; workspace: WorkspaceRecord }> = []
    for (const { item, directory, workspace, registered } of rows) {
      if (!directory || item.status !== 'ready') continue
      try {
        await config.inspect(verify)
        let expected = registered
        if (!registered) {
          const receipt = await runtime.registerFolderSpace(target.id, { runtimeId, directory })
          expected = receipt
          if (receipt.reference.runtimeId !== runtimeId || receipt.diskDurability !== 'confirmed') throw stale()
        }
        const current = await runtime.inspectProjectDirectory(target.id, { runtimeId, path: directory.workspacePath, expectedResource: directory })
        if (current.source.runtimeId !== runtimeId || current.issue || !current.resource ||
          current.registrations.length !== 1 || registrationKey(current.registrations[0]) !== registrationKey(expected) ||
          identity(current.resource) !== identity(directory)) throw stale()
        if (workspace) item.status = 'added'
        else additions.push({ item, workspace: { id: mintObjectId(), kind: 'folder', name: item.name, hostId: target.id, path: item.path } })
      } catch (error) { item.status = 'skipped'; item.detail = message(error) }
    }
    if (additions.length) {
      try {
        const saved = await config.update(current => {
          verify(current)
          return additions.reduce((next, a) => insertOrGetWorkspace(next, a.workspace).config, current)
        })
        for (const { item, workspace } of additions) {
          item.status = saved.workspaces.some(w => w.id === workspace.id && w.hostId === target.id && w.path === workspace.path) ? 'added' : 'skipped'
          if (item.status === 'skipped') item.detail = 'Desktop registration unconfirmed. Check again.'
        }
      } catch (error) {
        for (const { item } of additions) { item.status = 'skipped'; item.detail = 'Check Desktop registration. ' + message(error) }
      }
    }
    return { planId, items, backupPath }
  }
  return async (input: ProjectMigrationInput | ProjectMigrationRequest): Promise<ProjectMigrationResult> => {
    const original = 'kind' in input.source ? input as ProjectMigrationRequest : undefined
    const ref = (host: SshHostConfig) => ({ id: host.id, runtimeId: host.runtimeId })
    const request = parseProjectMigrationInput(original ? { ...original, source: ref(original.source), target: ref(original.target) } : input)
    if (request.step === 'preview') return run(request, original)
    if (applying.has(request.target.runtimeId)) throw Error('A migration to this device is already in progress. Check its result before continuing.')
    applying.add(request.target.runtimeId)
    try { return await run(request, original) } finally { applying.delete(request.target.runtimeId) }
  }
}
