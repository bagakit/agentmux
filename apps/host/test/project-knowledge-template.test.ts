import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { beforeAll, expect, it, onTestFinished } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { parseProjectTemplateResult, type ProjectTemplateParams } from '@agentmux/core/control'
import { FileReadOwner } from '../src/file-read-owner.js'
import { OrdinaryWorkspaceFiles, type OrdinaryWorkspaceFilesOptions } from '../src/ordinary-files.js'
import { FilePathMutations } from '../src/file-path-mutations.js'
import { AgentMuxControlServer } from '@agentmux/core'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { createHostContent } from '../src/content-owner.js'
import { applyProjectTemplate } from '../src/project-template.js'

const helperPath = resolve('apps/host/resources/bin/agentmux-workspace-move')
beforeAll(async () => {
  await promisify(execFile)(process.execPath, [resolve('apps/host/scripts/build-workspace-move-helper.mjs')])
}, 60000)

async function fixture(options: OrdinaryWorkspaceFilesOptions = {}, child: boolean | 'worktree' = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'project-template-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const workspace = { id: 'workspace-A', hostId: 'local', path: join(root, 'original') }
  const zonePath = child ? join(workspace.path, 'sub') : workspace.path
  await mkdir(zonePath, { recursive: true })
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const zoneId = 'zone-A', spaceId = 'space-A'
  await spatial.commit({ expectedRevision: 0, graph: {
    spaces: [{ spaceId, kind: 'folder', hostId: workspace.hostId, name: 'Research', projectId: spaceId, directoryPath: workspace.path }],
    zones: [{ zoneId, kind: child === 'worktree' ? 'worktree' : 'directory', workspaceId: workspace.id, hostId: workspace.hostId,
      directoryPath: zonePath, branch: child === 'worktree' ? 'feature' : null }],
    bindings: [{ zoneId, spaceId }], tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {}
  } })
  const ordinary = new OrdinaryWorkspaceFiles({ helperPath, ...options })
  const paths = new FilePathMutations({ directory: join(root, 'operations'), files: ordinary, noteLease: work => work() })
  const files = new FileReadOwner({ files: ordinary, paths, workspace: id => id === workspace.id ? workspace : undefined,
    catalog: async () => null, exactZone: (id, space) => spatial.readSpaceZone(id, space) })
  const context = { actor: { kind: 'user' as const, id: 'local-user' } }
  const call = async (params: ProjectTemplateParams, credentials: Parameters<typeof applyProjectTemplate>[3] = context) =>
    parseProjectTemplateResult(await applyProjectTemplate(params, files, spatial, credentials), params)
  const target = { spaceId, resource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path, zoneId, zonePath } }
  const topic = async (topicId: string) => {
    const { graph, revision } = (await spatial.read())!
    await spatial.commit({ expectedRevision: revision, graph: addProjectTopic(graph, {
      spaceId, sourceZoneId: zoneId, topicId, title: 'Research', expectedRevision: revision
    }) })
    return { spaceId, topicId, resource: { ...target.resource, zoneId: projectTopicZoneId(topicId) } }
  }
  const preview = (location: Pick<ProjectTemplateParams, 'spaceId' | 'resource' | 'topicId'> = target) =>
    call({ ...location, action: 'preview' })
  const prepare = async (location: Parameters<typeof preview>[0] = target) => {
    const result = await preview(location)
    expect(result.issue).toBeUndefined()
    expect(result.preview).toMatch(/^[0-9a-f]{64}$/u)
    return { ...location, operationId: location.topicId ?? 'template-original', action: 'apply' as const, expectedPreview: result.preview! }
  }
  const inspect = () => call({ ...target, operationId: 'template-original', action: 'inspect' })
  return { root, workspace, zonePath, spatial, files, context, target, topic, preview, prepare, call, inspect }
}

it.each([false, true])('previews without writes, initializes the exact directory and inspects without replay (nested=%s)', async child => {
  const f = await fixture({}, child)
  const request = await f.prepare()
  expect(await readdir(f.zonePath)).toEqual([])
  const applied = await f.call(request)
  expect(applied.issue).toBeUndefined()
  expect(applied.items.map(item => item.status)).toEqual(['created', 'created', 'created'])
  expect((await readdir(f.zonePath)).sort()).toEqual(['README.md', 'outcome', 'refs'])
  expect(await readFile(join(f.zonePath, 'README.md'), 'utf8')).toContain('[References](refs/)')
  if (child) expect(await readdir(f.workspace.path)).toEqual(['sub'])
  await writeFile(join(f.zonePath, 'README.md'), 'user content')
  const observed = await f.inspect()
  expect(observed.items.map(item => item.status)).toEqual(['exists', 'exists', 'exists'])
  expect(observed.items[1]?.message).toContain('Original directory creation observed')
  expect((await f.call(request)).issue).toBeTruthy()
  expect(await readFile(join(f.zonePath, 'README.md'), 'utf8')).toBe('user content')
}, 30000)

it('rejects unrelated content, a stale empty-directory generation, and substituted links', async () => {
  const f = await fixture({}, true)
  const request = await f.prepare()
  await rename(f.zonePath, join(f.root, 'retained'))
  await mkdir(f.zonePath)
  expect((await f.call(request)).issue).toMatch(/preview changed/u)
  expect(await readdir(f.zonePath)).toEqual([])
  await writeFile(join(f.zonePath, '.keep'), '')
  expect((await f.preview()).preview).toBeUndefined()
  await rename(f.zonePath, join(f.root, 'other'))
  await symlink(join(f.root, 'retained'), f.zonePath)
  expect((await f.preview()).preview).toBeUndefined()
  expect(await readdir(join(f.root, 'retained'))).toEqual([])
}, 30000)

it('rejects cancellation, missing actor, an unbound space and a stale resource without creating anything', async () => {
  const f = await fixture()
  const request = await f.prepare()
  for (const result of [
    await f.call(request, { ...f.context, signal: AbortSignal.abort() }),
    await f.call(request, {}),
    await f.call({ ...request, spaceId: 'another-space' }),
    await f.call({ ...request, resource: { ...request.resource, workspacePath: f.root } }),
    await f.call({ ...request, resource: { ...request.resource, zonePath: f.root } })
  ]) expect(result.issue).toBeTruthy()
  expect(await readdir(f.zonePath)).toEqual([])
}, 30000)

it('preserves a competing README and the original directory receipts after partial creation', async () => {
  const f = await fixture({ beforeWrite: async () => { await writeFile(join(f.zonePath, 'README.md'), 'competing edit', { flag: 'wx' }) } })
  const applied = await f.call(await f.prepare())
  expect(applied.issue).toBeTruthy()
  expect(applied.items.map(item => item.status)).toEqual(['failed', 'created', 'created'])
  expect(await readFile(join(f.zonePath, 'README.md'), 'utf8')).toBe('competing edit')
  expect((await f.inspect()).items[0]?.status).toBe('exists')
}, 30000)

it('does not replay an unknown first publication or continue into later paths', async () => {
  const f = await fixture()
  const original = f.files.mkdir.bind(f.files)
  f.files.mkdir = async (...args) => { await original(...args); throw new Error('reply lost') }
  const applied = await f.call(await f.prepare())
  expect(applied.items[1]).toMatchObject({ status: 'unknown', message: 'reply lost' })
  expect((await f.inspect()).items.map(item => item.status)).toEqual(['absent', 'exists', 'absent'])
  expect(await readdir(f.zonePath)).toEqual(['refs'])
}, 30000)

it('leaves a competing link intact when it appears during native directory publication', async () => {
  const f = await fixture({ beforePathRename: async () => { await symlink(join(f.root, 'unrelated'), join(f.zonePath, 'refs')) } })
  await mkdir(join(f.root, 'unrelated'))
  const applied = await f.call(await f.prepare())
  expect(applied.issue).toBeTruthy()
  expect(applied.items[1]?.status).not.toBe('created')
  expect(await realpath(join(f.zonePath, 'refs'))).toBe(join(f.root, 'unrelated'))
  expect(await readdir(join(f.root, 'unrelated'))).toEqual([])
  expect(await readdir(f.zonePath)).not.toContain('README.md')
}, 30000)

it('does not publish in a replacement directory or follow an obsolete binding during apply', async () => {
  const f = await fixture({}, true)
  const original = f.files.mkdir.bind(f.files)
  f.files.mkdir = async (...args) => {
    const first = await original(...args)
    const snapshot = (await f.spatial.read())!
    await f.spatial.commit({ expectedRevision: snapshot.revision, graph: { ...snapshot.graph, bindings: [] } })
    return first
  }
  const result = await f.call(await f.prepare())
  expect(result.items[1]?.status).toBe('created')
  expect(result.issue).toContain('binding changed')
  expect(await readdir(f.zonePath)).toEqual(['refs'])
}, 30000)

it('does not attribute a moved directory to a new parent at the old path', async () => {
  const f = await fixture({}, true)
  expect((await f.call(await f.prepare())).issue).toBeUndefined()
  const previous = join(f.root, 'prior')
  await rename(f.zonePath, previous)
  await mkdir(f.zonePath)
  await rename(join(previous, 'refs'), join(f.zonePath, 'refs'))
  const inspected = await f.inspect()
  expect(inspected.items[1]?.status).toBe('exists')
  expect(inspected.items[1]?.message).not.toContain('Original directory creation observed')
  expect(await readdir(f.zonePath)).toEqual(['refs'])
}, 30000)

it('keeps same-title Topic materials separate in the selected worktree and preserves project files', async () => {
  const f = await fixture({}, 'worktree')
  const first = await f.topic('23456789ABCD')
  const second = await f.topic('23456789ABCE')
  const before = await f.spatial.read()
  await writeFile(join(f.zonePath, 'README.md'), 'Project notes')
  const request = await f.prepare(first)
  expect(await readdir(f.zonePath)).toEqual(['README.md'])
  const created = await f.call(request)
  expect(created.issue).toBeUndefined()
  expect(created.topicId).toBe(first.topicId)
  const directory = `.amux/topics/${first.topicId}`
  expect(created.items.map(item => [item.path, item.status])).toEqual([
    ['.amux', 'created'], ['.amux/topics', 'created'], [directory, 'created'],
    [directory + '/README.md', 'created'], [directory + '/refs', 'created'], [directory + '/outcome', 'created']
  ])
  const edited = join(f.zonePath, directory, 'README.md')
  await writeFile(edited, 'First discussion')
  const other = await f.call(await f.prepare(second))
  expect(other.issue).toBeUndefined()
  expect(other.items.map(item => item.status)).toEqual(['exists', 'exists', 'created', 'created', 'created', 'created'])
  expect(await readFile(join(f.zonePath, '.amux/topics', second.topicId, 'README.md'), 'utf8')).toContain('[References](refs/)')
  expect((await f.call(request)).issue).toBeTruthy()
  expect((await f.preview(first)).preview).toBeUndefined()
  expect(await readFile(edited, 'utf8')).toBe('First discussion')
  expect(await readFile(join(f.zonePath, 'README.md'), 'utf8')).toBe('Project notes')
  expect(await readdir(f.workspace.path)).toEqual(['sub'])
  expect(await f.spatial.read()).toEqual(before)
}, 30000)

it('routes the compiled template CLI to the original Host and verifies the target through a read-only check', async () => {
  const f = await fixture()
  const configurationPath = join(f.root, 'host.json')
  await writeFile(configurationPath, JSON.stringify({
    hosts: [{ id: f.workspace.hostId, kind: 'local', label: 'Local' }], workspaces: [{ ...f.workspace, name: 'Research' }]
  }))
  const { topics } = createHostContent({ configurationPath, spatial: f.spatial, files: new OrdinaryWorkspaceFiles({ helperPath }) })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [], topics: topics! })
  await server.start()
  try {
    const invoke = async (request: object) => runCompiledObjectCli(['topic', 'knowledge', 'template', '--input', '-'],
      objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path }), JSON.stringify(request))
    const preview = await invoke({ ...f.target, action: 'preview' })
    expect(preview.code, preview.stderr).toBe(0)
    const request = { ...f.target, action: 'apply', expectedPreview: JSON.parse(preview.stdout).result.preview, operationId: 'initialize-docs' }
    expect((await invoke({ ...request, actor: { kind: 'user', id: 'other' } })).code).not.toBe(0)
    expect(await readdir(f.zonePath)).toEqual([])
    const applied = await invoke(request)
    expect(applied.code, applied.stderr).toBe(0)
    expect(JSON.parse(applied.stdout).result).toMatchObject({ operationId: request.operationId, items: [
      { status: 'created' }, { status: 'created' }, { status: 'created' }
    ] })
    await writeFile(join(f.zonePath, 'README.md'), 'edited')
    const check = await invoke({ ...f.target, action: 'inspect', operationId: request.operationId })
    expect(check.code, check.stderr).toBe(0)
    expect(JSON.parse(check.stdout).result.items[0].status).toBe('exists')
    expect(await readFile(join(f.zonePath, 'README.md'), 'utf8')).toBe('edited')
  } finally { await server.stop() }
}, 60000)
