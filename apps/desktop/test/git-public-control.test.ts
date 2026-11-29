import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { AgentMuxControlServer, AgentMuxError, connectAgentMuxRpc, LocalExecutionHost, type WorktreeCloseoutParams } from '@agentmux/core'
import type { AppConfig } from '../src/shared/contracts.js'
import { GitService } from '../src/main/git-service.js'
import { GitPublicControl } from '../src/main/git-public-control.js'
import type { GitCommitDetailsResult } from '@agentmux/git/types'

const exec = promisify(execFile)
const runOptions = { timeoutMs: 20_000, maxOutputBytes: 2 * 1024 * 1024 }
let root: string, repo: string, plain: string, server: AgentMuxControlServer, rootOid: string, renamedOid: string
let config: AppConfig, host: LocalExecutionHost, gitService: GitService, owner: GitPublicControl
let socket: string
const target = () => ({ workspaceId: 'original', expectedResource: { hostId: 'local', workspacePath: repo } })
const ready = (value: GitCommitDetailsResult) => { if (value.kind !== 'ready') throw new Error('Commit fixture must be readable'); return value }
async function git(...args: string[]) {
  const result = await host.run('git', ['-C', repo, ...args], runOptions)
  if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout.trim()
}
async function cli(args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:AGENTMUX_|CTXMUX_)/u.test(key)))
  const program = process.env.AGENTMUX_TEST_GIT_CLI ?? resolve('packages/core/bin/amux')
  try {
    const result = await exec(process.execPath, [program, '--endpoint', 'unix:' + socket, ...args], { env, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
    return { code: 0, body: JSON.parse(result.stdout), stderr: result.stderr }
  } catch (error) {
    const result = error as { code: number; stdout: string; stderr: string }
    if (typeof result.code !== 'number') throw error
    return { code: result.code, body: JSON.parse(result.stdout.trim() || result.stderr.trim()), stderr: result.stderr }
  }
}
const cliTarget = () => ['--workspace', 'original', '--host', 'local', '--workspace-path', repo]

describe('worktree closeout public owner', () => {
  it('keeps exact resource admission and source-free operation readback at the closeout owner', async () => {
    const original = { id: 'source', hostId: 'local', path: join(tmpdir(), 'source-resource'), name: 'Source', kind: 'worktree' as const }
    let current = { workspaces: [original] } as AppConfig
    const receipt = { workspaceId: 'source', targetWorkspaceId: 'default', movedTabIds: ['retained-tab'], workface: 'moved' as const, cleanup: 'removed' as const, reason: null }
    let mutations = 0
    const closeWorktree = vi.fn(async (input: WorktreeCloseoutParams) => {
      if (input.workspaceId !== original.id || input.expectedResource.hostId !== original.hostId || input.expectedResource.workspacePath !== original.path)
        throw new AgentMuxError('The original closeout resource changed.', 'GIT_RESOURCE_MISMATCH')
      if (current.workspaces.length) { mutations++; current = { ...current, workspaces: [] } }
      return receipt
    })
    const closeOwner = new GitPublicControl({ config: () => current, git: {} as GitService, closeWorktree })
    const params = { workspaceId: original.id, expectedResource: { hostId: original.hostId, workspacePath: original.path }, operationId: 'close-source' }
    await expect(closeOwner.call('git.worktree.close', { ...params, expectedResource: { ...params.expectedResource, hostId: 'other' } })).rejects.toMatchObject({ code: 'GIT_RESOURCE_MISMATCH' })
    expect(mutations).toBe(0)
    await expect(closeOwner.call('git.worktree.close', params)).resolves.toEqual(receipt)
    expect(current.workspaces).toEqual([])
    await expect(closeOwner.call('git.worktree.close', params)).resolves.toEqual(receipt)
    expect(mutations).toBe(1)
    expect(closeWorktree).toHaveBeenLastCalledWith(params)
    const unavailable = new GitPublicControl({ config: () => ({ ...current, workspaces: [original] }), git: {} as GitService })
    await expect(unavailable.call('git.worktree.close', params)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  })
  it('rejects malformed mutation receipts without replacing the original operation identity', async () => {
    const workspace = { id: 'source', hostId: 'local', path: join(tmpdir(), 'source-resource'), name: 'Source', kind: 'worktree' as const }
    const closeWorktree = vi.fn(async () => ({ workspaceId: 'different', targetWorkspaceId: 'default', movedTabIds: [], workface: 'pending' as const, cleanup: 'pending' as const, reason: null }))
    const closeOwner = new GitPublicControl({ config: () => ({ workspaces: [workspace] }) as AppConfig, git: {} as GitService, closeWorktree })
    const params = { workspaceId: workspace.id, expectedResource: { hostId: workspace.hostId, workspacePath: workspace.path }, operationId: 'original-closeout' }
    await expect(closeOwner.call('git.worktree.close', params)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
    expect(closeWorktree).toHaveBeenCalledExactlyOnceWith(params)
    const controller = new AbortController(); controller.abort()
    await expect(closeOwner.call('git.worktree.close', params, { signal: controller.signal })).rejects.toThrow()
    expect(closeWorktree).toHaveBeenCalledTimes(1)
  })
})

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'amx-git-public-')))
  repo = join(root, 'repo'); plain = join(root, 'plain')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(repo); await mkdir(plain)
  host = new LocalExecutionHost()
  await git('init', '-b', 'main'); await git('config', 'user.name', 'Public Fixture'); await git('config', 'user.email', 'public@example.invalid')
  await writeFile(join(repo, 'old name.txt'), 'original content\nline two\nline three\n')
  await git('add', '--', 'old name.txt'); await git('commit', '-m', 'Root title', '-m', '完整 root body\nsecond line')
  rootOid = await git('rev-parse', 'HEAD')
  await rename(join(repo, 'old name.txt'), join(repo, 'new\nname 中文.txt'))
  await git('add', '-A'); await git('commit', '-m', 'Rename title', '-m', 'Full body\nwith another line')
  renamedOid = await git('rev-parse', 'HEAD')
  await writeFile(join(repo, 'dirty.txt'), 'Keep user work\n')
  config = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }], executors: {},
    workspaces: [{ id: 'original', hostId: 'local', path: repo, name: 'Original', kind: 'folder' },
      { id: 'plain', hostId: 'local', path: plain, name: 'Plain', kind: 'folder' }],
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  gitService = new GitService(() => host)
  owner = new GitPublicControl({ config: () => config, git: gitService })
  socket = join(root, 'control.sock')
  server = new AgentMuxControlServer({ socketPath: socket, coreClients: () => [], git: owner,
    execute: async request => {
      if (request.operation !== 'open.git') throw new Error('Unexpected presentation request')
      const result = request.oid === undefined
        ? await owner.call('git.history', { workspaceId: request.workspaceId, expectedResource: request.expectedResource, limit: 1 })
        : await owner.call('git.commit', { workspaceId: request.workspaceId, expectedResource: request.expectedResource, oid: request.oid, ...(request.parentOid === undefined ? {} : { parentOid: request.parentOid }) })
      if (result.kind !== 'ready') throw new Error('Original repository unavailable')
      // Protocol-only placement; the real Renderer owner and public CLI are verified in the native probe.
      const snapshot = request.oid === undefined ? { hostId: result.snapshot.hostId, repoPath: result.snapshot.repoPath } : result.snapshot
      return { operation: 'open.git', workspaceId: request.workspaceId, read: { kind: 'ready', snapshot }, presentation: { tabId: 'original-git-tab', regionId: 'original-git-region' } }
    } })
  await server.start()
}, 20_000)
afterAll(async () => { await server?.stop(); if (root) await rm(root, { recursive: true, force: true }) })

describe('public CLI to Desktop Git owner to neutral Git on a real private repository', () => {
  it('preserves real fixed RPC reads and opens when reference observation is unavailable', async () => {
    const run = host.run.bind(host)
    const observed = vi.spyOn(host, 'run').mockImplementation((command, args, options) => args.includes('for-each-ref')
      ? Promise.resolve({ exitCode: 1, stdout: '', stderr: 'Reference observation temporarily unavailable' })
      : run(command, args, options))
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
    try {
      const selected = ready(await client.call('git.commit', { ...target(), oid: rootOid }))
      expect(selected.commit.message).toBe('Root title\n\n完整 root body\nsecond line\n')
      expect(selected.entries).toHaveLength(1)
      expect(selected.warnings.join('\n')).toContain('Commit references unavailable')
      const entry = selected.entries[0]!
      const diff = await client.call('git.diff', { ...target(), input: { kind: 'commit', snapshot: selected.snapshot, file: { path: entry.path, origPath: entry.origPath } } })
      expect(diff.new).toMatchObject({ present: true, text: 'original content\nline two\nline three\n' })
      const opened = await client.call('git.open', { ...target(), oid: rootOid })
      expect(opened).toMatchObject({ read: { kind: 'ready', snapshot: selected.snapshot }, presentation: { regionId: 'original-git-region' } })
    } finally { observed.mockRestore(); await client.dispose() }
  })

  it('reads all messages, root/rename entries and immutable file contents over actual Unix RPC', async () => {
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
    const before = await git('status', '--porcelain')
    try {
      const first = await client.call('git.commit', { ...target(), oid: rootOid })
      expect(first).toMatchObject({ kind: 'ready', snapshot: { commitOid: rootOid, parentOid: null }, commit: { message: 'Root title\n\n完整 root body\nsecond line\n' } })
      const selected = ready(await client.call('git.commit', { ...target(), oid: renamedOid, parentOid: rootOid }))
      expect(selected.entries).toEqual([{ path: 'new\nname 中文.txt', origPath: 'old name.txt', change: 'renamed' }])
      await git('commit', '--allow-empty', '-m', 'Moved HEAD')
      const entry = selected.entries[0]!
      const diff = await client.call('git.diff', { ...target(), input: { kind: 'commit', snapshot: selected.snapshot, file: { path: entry.path, origPath: entry.origPath } } })
      expect(diff).toMatchObject({ path: 'new\nname 中文.txt', old: { present: true, binary: false, text: 'original content\nline two\nline three\n' }, new: { present: true, binary: false, text: 'original content\nline two\nline three\n' } })
      expect(await git('status', '--porcelain')).toBe(before)
      expect(await readFile(join(repo, 'dirty.txt'), 'utf8')).toBe('Keep user work\n')
    } finally { await client.dispose() }
  }, 20_000)

  it('runs the production CLI entry for history, commit, diff, open and generated help', async () => {
    const before = await git('rev-parse', 'HEAD'), status = await git('status', '--porcelain')
    const history = await cli(['git', 'history', ...cliTarget(), '--limit', '1'])
    expect(history.code, history.stderr).toBe(0); expect(history.body.result.commits).toHaveLength(1)
    expect(history.body.result.nextCursor.offset).toBe(1)
    const next = await cli(['git', 'history', ...cliTarget(), '--limit', '1', '--cursor', JSON.stringify(history.body.result.nextCursor)])
    expect(next.code, next.stderr).toBe(0); expect(next.body.result.snapshot).toEqual(history.body.result.snapshot)
    expect(next.body.result.commits[0].oid).not.toBe(history.body.result.commits[0].oid)
    const commit = await cli(['git', 'commit', ...cliTarget(), '--oid', renamedOid])
    expect(commit.code, commit.stderr).toBe(0); expect(commit.body.result.commit.message).toContain('Full body\nwith another line')
    const inputPath = join(root, 'diff.json')
    await writeFile(inputPath, JSON.stringify({ kind: 'commit', snapshot: commit.body.result.snapshot, file: { path: 'new\nname 中文.txt', origPath: 'old name.txt' } }))
    const diff = await cli(['git', 'diff', ...cliTarget(), '--input', inputPath])
    expect(diff.code, diff.stderr).toBe(0); expect(diff.body.result.new.text).toBe('original content\nline two\nline three\n')
    const opened = await cli(['git', 'open', ...cliTarget(), '--oid', renamedOid, '--operation-id', 'git-open-public'])
    expect(opened.code, opened.stderr).toBe(0)
    expect(opened.body).toMatchObject({ operation: 'git.open', operationId: 'git-open-public', result: { read: { kind: 'ready', snapshot: { commitOid: renamedOid } }, presentation: { tabId: 'original-git-tab', regionId: 'original-git-region' } } })
    const repository = await cli(['git', 'open', ...cliTarget(), '--operation-id', 'git-history-public'])
    expect(repository.code, repository.stderr).toBe(0)
    expect(repository.body.result.read.snapshot).toEqual({ hostId: 'local', repoPath: repo })
    expect(await git('rev-parse', 'HEAD')).toBe(before); expect(await git('status', '--porcelain')).toBe(status)
  }, 60_000)

  it('refuses wrong targets before Git and refuses a resource changed during a read', async () => {
    const history = vi.spyOn(gitService, 'history')
    await expect(owner.call('git.history', { ...target(), expectedResource: { hostId: 'another', workspacePath: repo } })).rejects.toMatchObject({ code: 'GIT_RESOURCE_MISMATCH' })
    await expect(owner.call('git.history', { ...target(), workspaceId: 'missing' })).rejects.toMatchObject({ code: 'GIT_RESOURCE_MISMATCH' })
    await expect(owner.call('git.history', { ...target(), expectedResource: { hostId: 'local', workspacePath: plain } })).rejects.toMatchObject({ code: 'GIT_RESOURCE_MISMATCH' })
    expect(history).not.toHaveBeenCalled()
    history.mockRestore()
    const original = config.workspaces[0]!
    const pendingOwner = new GitPublicControl({ config: () => config, git: { ...gitService, lines: gitService.lines.bind(gitService), review: gitService.review.bind(gitService), compareBranches: gitService.compareBranches.bind(gitService), history: async (...args) => {
      const value = await gitService.history(...args); config = { ...config, workspaces: [{ ...original, path: plain }] }; return value
    }, commitDetails: gitService.commitDetails.bind(gitService), commitDiff: gitService.commitDiff.bind(gitService), branchDiff: gitService.branchDiff.bind(gitService) } })
    try { await expect(pendingOwner.call('git.history', target())).rejects.toMatchObject({ code: 'GIT_RESOURCE_MISMATCH' }) }
    finally { config = { ...config, workspaces: [original, { id: 'plain', hostId: 'local', path: plain, name: 'Plain', kind: 'folder' }] } }
  })

  it('keeps plain directories explicit and Git failures actionable through the real CLI', async () => {
    const folder = await owner.call('git.history', { workspaceId: 'plain', expectedResource: { hostId: 'local', workspacePath: plain } })
    expect(folder).toEqual({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: plain })
    const foreign = await cli(['git', 'commit', '--workspace', 'original', '--host', 'local', '--workspace-path', plain, '--oid', renamedOid])
    expect(foreign.code).toBe(1); expect(foreign.body.error.code).toBe('GIT_RESOURCE_MISMATCH')
    const missing = await cli(['git', 'commit', ...cliTarget(), '--oid', 'f'.repeat(40)])
    expect(missing.code).toBe(1); expect(missing.body.ok).toBe(false)
    const wrongParent = await cli(['git', 'commit', ...cliTarget(), '--oid', rootOid, '--parent', renamedOid])
    expect(wrongParent.code).toBe(1); expect(wrongParent.body.ok).toBe(false)
    expect(await readFile(join(repo, 'dirty.txt'), 'utf8')).toBe('Keep user work\n')
  }, 60_000)

  it('prints the actual compiled command and skill discovery without needing a Git request', async () => {
    const program = process.env.AGENTMUX_TEST_GIT_CLI ?? resolve('packages/core/bin/amux')
    const objectHelp = await exec(process.execPath, [program, '--help', 'git'], { timeout: 15_000 })
    for (const action of ['history', 'commit', 'diff', 'open', 'review', 'lines']) expect(objectHelp.stdout).toContain('amux git ' + action)
    const diffHelp = await exec(process.execPath, [program, '--help', 'git', 'diff'], { timeout: 15_000 })
    expect(diffHelp.stdout).toContain('--input FILE|-'); expect(diffHelp.stdout).toContain('Keep both rename paths')
    const skill = await exec(process.execPath, [program, 'git', '--skill'], { timeout: 15_000 })
    expect(skill.stdout).toContain('Use git review with the original resource and HTTPS URL')
    const help = await exec(process.execPath, [program, 'git', 'review', '--help'], { timeout: 15_000 })
    expect(help.stdout).toContain('--workspace ID --host ID --workspace-path PATH --url URL')
    expect(help.stdout).toContain('No checkout, posting or Git writes')
    expect(skill.stdout).toContain('use git lines')
    const linesHelp = await exec(process.execPath, [program, 'git', 'lines', '--help'], { timeout: 15_000 })
    expect(linesHelp.stdout).toContain('{repoPath,url,commitOid,path,line}')
    expect(objectHelp.stdout).toContain('Reading never checks out, stages or writes Git')
    expect(objectHelp.stdout.replace(/\s+/gu, ' ')).toContain('read and presentation are separate facts')
  }, 30_000)
})

it('reads a remote review through compiled CLI, private Unix RPC, real Git identity and a controlled service process', async () => {
  const url = 'https://reviews.example/team/tools/agent/-/merge_requests/42'
  const run = host.run.bind(host)
  const fixture = join(root, 'review.cjs'), log = join(root, 'reads.jsonl')
  const initial = await git('status', '--porcelain=v1'), initialHead = await git('rev-parse', 'HEAD')
  await git('remote', 'add', 'origin', 'git@reviews.example:team/tools/agent.git')
  await writeFile(fixture, `
    const [mode,log,...args] = process.argv.slice(2)
    const env = process.env
    require('node:fs').appendFileSync(log, JSON.stringify({args, cwd:process.cwd(), host:env.GITLAB_HOST, api:env.GITLAB_API_HOST, token:env.GITLAB_TOKEN})+'\\n')
    const mr={ id:74, iid:42, project_id:9, target_project_id:9, web_url:${JSON.stringify(url)}, title:'Read this change',
      source_branch:'topic', target_branch:'base', state:'opened', author:{username:'a'}, sha:'e'.repeat(40) }
    const note={ noteable_id:74, noteable_type:'MergeRequest', author:{username:'b'}, system:false, body:'Keep the original retry.',
      position:{old_path:'old name.txt',new_path:'renamed.txt',old_line:2,base_sha:${JSON.stringify(rootOid)},head_sha:'d'.repeat(40)},resolvable:true,resolved:false }
    if(mode==='foreign') mr.web_url=mr.web_url.replace('team','other')
    if(mode==='wrong-discussion') note.noteable_id=88
    const page=args.at(-1).includes('/discussions')
    if(mode==='unavailable'||mode==='partial'&&page){ console.error('private fixture: DO-NOT-LEAK'); process.exit(1) }
    console.log(JSON.stringify(page?[{notes:Array(mode==='large'?81:1).fill(note)}]:mr))
  `)
  let mode = 'normal'
  const spy = vi.spyOn(host, 'run').mockImplementation(async (command, args, options) => {
    if (command !== 'glab') return run(command, args, options)
    const output = await run(process.execPath, [fixture, mode, log, ...args], options)
    if (mode === 'moved' && args.at(-1)?.includes('/discussions')) await git('remote', 'set-url', 'origin', 'https://other.example/team/tools/agent.git')
    return output
  })
  const params = { ...target(), url }
  const review = () => owner.call('git.review', params)
  const requests = () => spy.mock.calls.filter(([command]) => command === 'glab')
  vi.stubEnv('GITLAB_TOKEN', 'unrelated-host-token')
  try {
    await expect(owner.call('git.review', { ...params, expectedResource: { hostId: 'foreign', workspacePath: repo } })).rejects.toMatchObject({ code: 'GIT_RESOURCE_MISMATCH' })
    for (const address of [url.replace('reviews.', 'other.'), url.replace('/team/', '/private/'), url.replace('https://', 'https://user@'), url + '?token=secret']) {
      await expect(owner.call('git.review', { ...params, url: address }), 'reject foreign URL before service contact').rejects.toThrow()
    }
    expect(requests()).toHaveLength(0)
    const cliRead = await cli(['git', 'review', ...cliTarget(), '--url', url])
    expect(cliRead.code, cliRead.stderr).toBe(0)
    expect(cliRead.body.result).toMatchObject({ url, hostId: 'local', workspacePath: repo, repoPath: repo, headOid: 'e'.repeat(40),
      feedback: { clipped: false, notes: [{ author: 'b', body: 'Keep the original retry.', position: { side: 'old', line: 2, path: 'old name.txt', headOid: 'd'.repeat(40), commitOid: rootOid } }] } })
    const path = 'projects/team%2Ftools%2Fagent/merge_requests/42'
    expect((await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))).toEqual([path, path + '/discussions?per_page=20'].map(endpoint => ({
      args: ['api', '--hostname', 'reviews.example', '--method', 'GET', endpoint], cwd: '/', host: 'reviews.example', api: 'reviews.example'
    })))
    const position = cliRead.body.result.feedback.notes[0].position
    const input = { url, repoPath: repo, commitOid: position.commitOid, path: position.path, line: position.line }
    const descriptor = join(root, 'lines.json')
    await writeFile(descriptor, JSON.stringify(input))
    const lines = await cli(['git', 'lines', ...cliTarget(), '--input', descriptor])
    expect(lines.code, lines.stderr).toBe(0)
    expect(lines.body.result).toEqual({ hostId: 'local', workspacePath: repo, input, firstLine: 1,
      lines: ['original content', 'line two', 'line three'] })
    expect(requests()).toHaveLength(2)
    for (const bad of [{ ...input, repoPath: plain }, { ...input, url: url.replace('team', 'other') },
      { ...input, commitOid: renamedOid }, { ...input, line: 4 }, { ...input, commitOid: 'c'.repeat(40) }]) {
      await expect(owner.call('git.lines', { ...target(), input: bad })).rejects.toThrow()
    }
    mode = 'foreign'
    await expect(review(), 'reject foreign response before discussions').rejects.toThrow('did not confirm')
    expect(requests()).toHaveLength(3)
    for (mode of ['partial', 'wrong-discussion']) await expect(review()).resolves.toMatchObject({ url, feedback: null })
    mode = 'large'
    const before = requests().length
    const active = config
    config = { ...active, workspaces: [...active.workspaces, ...Array.from({ length: 2000 }, (_, i) => ({
      ...active.workspaces[0]!, id: 'unrelated-' + i, path: join(plain, String(i))
    }))] }
    try {
      const start = spy.mock.calls.length
      await expect(owner.call('git.lines', { ...target(), input })).resolves.toEqual(lines.body.result)
      const reads = spy.mock.calls.slice(start).filter(([, args]) => args.includes('cat-file') || args.includes('ls-tree'))
      expect(reads.map(([, args]) => args.includes('ls-tree') ? 'ls-tree' : args.at(-2))).toEqual(['-t', 'ls-tree', 'blob'])
      for (const [, args, options] of reads) {
        expect(args).toContain('--no-replace-objects')
        expect(options).toMatchObject({ env: { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }, maxOutputBytes: 2 * 1024 * 1024 })
      }
      const large = await review()
      expect(large.feedback?.notes).toHaveLength(80)
      expect(large.feedback?.clipped).toBe(true)
      expect(requests()).toHaveLength(before + 2)
      for (const [, , options] of requests().slice(before)) expect(options).toMatchObject({ timeoutMs: 12000, maxOutputBytes: 512 * 1024 })
    } finally { config = active }
    mode = 'unavailable'
    await expect(review()).rejects.toThrow(/^Could not read this review\. Check glab.*retry\.$/)
    mode = 'moved'
    await expect(review(), 'reject a stale repository').rejects.toThrow('source changed')
    expect(await git('status', '--porcelain=v1')).toBe(initial)
    expect(await git('rev-parse', 'HEAD')).toBe(initialHead)
    await expect(owner.call('git.history', { ...target(), limit: 1 })).resolves.toMatchObject({ kind: 'ready' })
  } finally { vi.unstubAllEnvs(); spy.mockRestore(); await git('remote', 'remove', 'origin') }
}, 45000)

it('binds PR discussion pages and outdated lines to the original Git source through the same CLI', async () => {
  const project = 'https://forge.example/team/tools', url = project + '/pull/17'
  const input = { ...target(), url }
  const current = 'c'.repeat(40), previous = 'a'.repeat(40)
  const page = (nodes: unknown[], hasNextPage = false) => ({ nodes, pageInfo: { hasNextPage } })
  const message = { author: { login: 'sam' }, body: 'An ordinary comment' }
  const thread = { path: 'original.ts', line: 42, originalLine: 7, diffSide: 'LEFT', isOutdated: true, isResolved: false,
    comments: page([{ ...message, body: 'Old line', path: 'original.ts', originalLine: 7, originalCommit: { oid: previous } }], true) }
  const pr = { url, number: 17, headRefOid: current, headRefName: 'topic', baseRefName: 'main', state: 'OPEN', author: { login: 'alex' },
    title: 'Keep the selected resource', body: '', comments: page([message]), reviews: page([{ ...message, body: '', state: 'APPROVED' }]),
    reviewThreads: page([thread, { ...thread, diffSide: 'RIGHT', isResolved: true, isOutdated: false }]) }
  const run = host.run.bind(host)
  let response = { repository: { url: project, pullRequest: pr } }, failed = false
  const service = vi.spyOn(host, 'run').mockImplementation(async (command, args, options) => {
    if (command === 'git') return run(command, args, options)
    expect(command).toBe('gh')
    const data = { data: response, ...(failed ? { errors: [{ message: 'PRIVATE-DIAGNOSTIC' }] } : {}) }
    return { exitCode: failed ? 1 : 0, stdout: JSON.stringify(data), stderr: 'PRIVATE-DIAGNOSTIC' }
  })
  const calls = () => service.mock.calls.filter(([command]) => command !== 'git')
  try {
    await git('remote', 'add', 'origin', project + '.git')
    for (const address of [url.replace('team', 'sibling'), url.replace('forge', 'other'), url.replace('/17', '/17/extra')]) {
      await expect(owner.call('git.review', { ...input, url: address })).rejects.toThrow()
    }
    expect(calls(), 'no credentials used for a foreign PR').toHaveLength(0)
    const read = await cli(['git', 'review', ...cliTarget(), '--url', url])
    expect(read.code, read.stderr).toBe(0)
    expect(calls()).toHaveLength(1)
    const [, args, options] = calls()[0]!
    expect(args.slice(0, 5)).toEqual(['api', 'graphql', '--hostname', 'forge.example', '-f'])
    expect(args[5]).toMatch(/^query=query ReadReview/); expect(args[5]).not.toContain('mutation')
    expect(args.slice(6)).toEqual(['-f', 'owner=team', '-f', 'name=tools', '-F', 'number=17'])
    expect(options).toMatchObject({ cwd: '/', maxOutputBytes: 512 * 1024, timeoutMs: 12000, env: { GH_HOST: 'forge.example' } })
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_REPO']) {
      expect(options?.env, 'no ambient credential or repository override').toHaveProperty(key, undefined)
    }
    expect(read.body.result.feedback).toMatchObject({ clipped: true, notes: [
      { body: message.body }, { review: 'approved' },
      { outdated: true, resolved: false, position: { path: 'original.ts', side: 'old', line: 7, headOid: previous, commitOid: null } },
      { resolved: true, position: { side: 'new', line: 42, headOid: current, commitOid: current } }
    ] })
    const right = { ...thread, diffSide: 'RIGHT', comments: page([
      { ...message, path: thread.path, originalLine: 7, originalCommit: { oid: previous } },
      { ...message, path: 'renamed.ts', originalLine: 7, originalCommit: { oid: previous } }
    ]) }
    response = { repository: { url: project, pullRequest: { ...pr, reviewThreads: page([right]) } } }
    const older = await owner.call('git.review', input)
    expect(older.feedback?.notes.slice(-2)).toMatchObject([
      { position: { side: 'new', commitOid: previous, line: 7 } }, { position: { commitOid: null } }
    ])
    failed = true
    response = { repository: { url: project, pullRequest: { ...pr, reviewThreads: page([]), reviews: page([null]) } } }
    const partial = await owner.call('git.review', input)
    expect(partial.feedback, 'preserve confirmed parts of an incomplete PR').toMatchObject({ partial: true, notes: [{ body: message.body }] })
    expect(JSON.stringify(partial)).not.toContain('PRIVATE-DIAGNOSTIC')
    failed = false
    response = { repository: { url: project, pullRequest: { ...pr, headRefOid: 'invalid' } } }
    await expect(owner.call('git.review', input)).rejects.toThrow('did not confirm')
    response = { repository: { url: project + '-wrong', pullRequest: pr } }
    await expect(owner.call('git.review', input), 'repository response must match').rejects.toThrow('did not confirm')
  } finally { service.mockRestore(); await git('remote', 'remove', 'origin') }
}, 45000)
