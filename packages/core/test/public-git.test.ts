import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { fixturePath } from './helpers/fixture-values.js'
import { describe, expect, it, vi } from 'vitest'
import { parseGitParams, parseGitResult, parseGitOpenResult, parseGitOpenParams, type AgentMuxRpcGitOwner } from '../src/public-rpc-git.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { parseAgentMuxControlRequest, parseAgentMuxControlReceipt } from '../src/control-codec.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { assertControlResultTarget } from '../src/rpc-business-codec.js'
import { AGENTMUX_CLI_COMMANDS, parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { AGENTMUX_CLI_HELP, agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import type { GitCommitDetailsResult } from '@agentmux/git/types'

const oid = 'a'.repeat(40), parent = 'b'.repeat(40)
const target = { workspaceId: 'original-workspace', expectedResource: { hostId: 'local', workspacePath: fixturePath("original/subfolder") } }
const snapshot = { hostId: 'local', repoPath: fixturePath("original"), commitOid: oid, parentOid: parent }
const details: Extract<GitCommitDetailsResult, { kind: 'ready' }> = { kind: 'ready', snapshot,
  commit: { oid, parents: [parent], subject: 'Full title', message: 'Full title\n\n完整正文\nline two\n', author: 'Author', authoredAt: _tailFixtureEpoch(0, 0, 1),
    authorEmail: '', committer: 'Committer', committedAt: _tailFixtureEpoch(0, 0, 2), refs: [] },
  entries: [{ path: 'new\nname 中文.txt', origPath: 'old name.txt', change: 'renamed' }], warnings: [] }
const input = { kind: 'commit' as const, snapshot, file: { path: details.entries[0]!.path, origPath: details.entries[0]!.origPath } }

describe('public Git target and result contracts', () => {
  it('binds each line receipt to the exact file, revision and first displayed line', () => {
    const coords = { url: 'https://reviews.example/team/project/pull/9', repoPath: snapshot.repoPath,
      commitOid: oid, path: 'old name.txt', line: 6 }
    const params = { ...target, input: coords }
    const receipt = { ...target.expectedResource, input: coords, firstLine: 3, lines: ['before', '', '', 'target'] }
    expect(parseGitParams('git.lines', params)).toEqual(params)
    expect(parseGitResult('git.lines', receipt, params)).toEqual(receipt)
    for (const bad of [{ path: '../other' }, { url: 'https://user@foreign.example/repo' }, { commitOid: 'HEAD' }, { line: 0 }, { line: 1.5 }, { repoPath: 'relative' }]) {
      expect(() => parseGitParams('git.lines', { ...target, input: { ...coords, ...bad } })).toThrow()
    }
    for (const bad of [{ hostId: 'other' }, { input: { ...coords, commitOid: parent } }, { input: { ...coords, line: 5 } },
      { firstLine: 2 }, { lines: [] }, { lines: ['one', 'two', 'three'] }, { lines: ['a', 'b', 'c', 'd\ne'] }]) {
      expect(() => parseGitResult('git.lines', { ...receipt, ...bad }, params)).toThrow()
    }
  })
  it('parses exact worktree closeout intent and preserves deferred cleanup facts across the public service', async () => {
    const params = { ...target, operationId: 'close-original-worktree', discardChanges: true }
    const receipt = { workspaceId: target.workspaceId, targetWorkspaceId: 'default-workspace',
      movedTabIds: ['original-tab'], workface: 'moved' as const, cleanup: 'pending' as const, reason: 'The original Session still needs its directory.' }
    expect(parseGitParams('git.worktree.close', params)).toEqual(params)
    const call = vi.fn(async () => receipt)
    const service = new AgentMuxRpcService({ git: { call } as AgentMuxRpcGitOwner })
    expect(await service.call('git.worktree.close', params)).toEqual(receipt)
    expect(call).toHaveBeenCalledWith('git.worktree.close', params, expect.any(Object))
    expect(parseRpcNativeResult('git.worktree.close', receipt, params)).toEqual(receipt)
    for (const invalid of [{ ...params, operationId: undefined }, { ...params, discardChanges: 'true' },
      { ...params, force: true }, { ...params, expectedResource: { hostId: 'local' } }])
      expect(() => parseGitParams('git.worktree.close', invalid)).toThrowError(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
    for (const invalid of [{ ...receipt, workspaceId: 'another' }, { ...receipt, targetWorkspaceId: target.workspaceId },
      { ...receipt, movedTabIds: ['original-tab', 'original-tab'] }, { ...receipt, cleanup: 'done' },
      { ...receipt, workface: undefined }, { ...receipt, workface: 'done' }, { ...receipt, workface: 'pending', cleanup: 'removed' },
      { ...receipt, workface: 'pending', cleanup: 'kept' }, { ...receipt, cleanup: 'kept', reason: null },
      { ...receipt, reason: undefined }, { ...receipt, extra: true }])
      expect(() => parseGitResult('git.worktree.close', invalid, params)).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
    expect(parseGitResult('git.worktree.close', { ...receipt, movedTabIds: [], workface: 'pending' }, params)).toMatchObject({ workface: 'pending', cleanup: 'pending' })
    const kept = { ...receipt, cleanup: 'kept' as const, reason: 'Git registration has ended; remaining user evidence is retained.' }
    expect(parseGitResult('git.worktree.close', kept, params)).toBe(kept)
    expect(parseRpcNativeResult('git.worktree.close', kept, params)).toEqual(kept)
  })
  it('requires a caller-owned closeout operation ID in the real CLI parser and exposes its cleanup contract', async () => {
    const args = ['git', 'worktree', 'close', '--workspace', target.workspaceId, '--host', 'local', '--workspace-path', target.expectedResource.workspacePath]
    const parsed = await parseAgentMuxCliInvocation([...args, '--operation-id', 'close-original-worktree', '--discard-changes'])
    expect(parsed).toMatchObject({ command: { method: 'git.worktree.close' }, params: { ...target, operationId: 'close-original-worktree', discardChanges: true } })
    await expect(parseAgentMuxCliInvocation(args)).rejects.toThrow()
    await expect(parseAgentMuxCliInvocation([...args, '--operation-id', 'close-original-worktree', '--force'])).rejects.toThrow()
    expect(AGENTMUX_CLI_COMMANDS.filter(command => command.method === 'git.worktree.close')).toHaveLength(1)
    expect(agentMuxCommandHelp('git.worktree.close')).toContain('pending retains unfinished responsibility')
    expect(agentMuxCommandHelp('git.worktree.close')).toContain('kept ends an already unregistered resource')
    expect(agentMuxModuleSkill('git')).toContain('execution cwd')
  })
  it('retains full message and legal newline paths while refusing implicit or unbound reads', () => {
    expect(parseGitResult('git.commit', details, parseGitParams('git.commit', { ...target, oid }))).toBe(details)
    expect(parseGitParams('git.diff', { ...target, input }).input.file.path).toBe('new\nname 中文.txt')
    for (const bad of [{ ...target, oid: 'HEAD' }, { ...target, oid: oid.slice(0, 8) }, { ...target, oid, workspaceId: 'self' },
      { ...target, oid, expectedResource: { hostId: 'local' } }, { ...target, oid, force: true }])
      expect(() => parseGitParams('git.commit', bad)).toThrowError(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
    for (const bad of [
      { ...target, input: { ...input, snapshot: { ...snapshot, hostId: 'another' } } },
      { ...target, input: { ...input, file: { path: '../escape', origPath: null } } },
      { ...target, input: { ...input, file: { path: 'new', origPath: undefined } } }
    ]) expect(() => parseGitParams('git.diff', bad)).toThrow()
  })
  it('rejects a foreign parent, OID or Host and preserves a plain folder result', () => {
    const params = { ...target, oid }
    for (const result of [{ ...details, snapshot: { ...snapshot, hostId: 'other' } },
      { ...details, snapshot: { ...snapshot, commitOid: parent } }, { ...details, snapshot: { ...snapshot, parentOid: null } },
      { ...details, commit: { ...details.commit, parents: [] } }])
      expect(() => parseGitResult('git.commit', result, params)).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
    const plain = { kind: 'not-a-git-repository' as const, ...target.expectedResource }
    expect(parseGitResult('git.commit', plain, params)).toBe(plain)
    expect(() => parseGitResult('git.commit', { ...plain, workspacePath: fixturePath("other") }, params)).toThrow()
    expect(() => parseRpcNativeResult('git.commit', { ...details, snapshot: { ...snapshot, commitOid: parent } }, params)).toThrow()
  })
  it('binds continuation to the original roots and exact next offset', () => {
    const scope = { hostId: 'local', repoPath: fixturePath("original"), selectedRef: null, roots: [oid], refs: [], checkedAt: _tailFixtureEpoch(0, 0, 1) }
    const { authorEmail: _email, message: _message, committer: _committer, committedAt: _time, ...historyCommit } = details.commit
    const page = { kind: 'ready', snapshot: scope, commits: [historyCommit], nextCursor: { snapshot: scope, offset: 1 } }
    expect(parseGitResult('git.history', page, target)).toBe(page)
    const next = { ...target, cursor: page.nextCursor }
    expect(parseGitResult('git.history', { ...page, commits: [], nextCursor: null }, next)).toMatchObject({ commits: [] })
    expect(() => parseGitResult('git.history', { ...page, nextCursor: { snapshot: scope, offset: 2 } }, target)).toThrow()
    expect(() => parseGitResult('git.history', { ...page, snapshot: { ...scope, roots: [parent] } }, next)).toThrow()
    expect(() => parseGitParams('git.history', { ...next, ref: 'refs/heads/other' })).toThrow()
  })
  it('uses the existing Control receipt and separates the pinned read from exact placement', () => {
    const request = parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'open-exact', operation: 'open.git', ...target, oid })
    const result = { workspaceId: target.workspaceId, read: { kind: 'ready' as const, snapshot }, presentation: { tabId: 'git-tab', regionId: 'git-region' } }
    expect(parseGitOpenResult(result, { ...target, oid })).toBe(result)
    expect(parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: 'open-exact', ok: true, operation: 'open.git', result })).toMatchObject({ ok: true, result })
    assertControlResultTarget(request, { operation: 'open.git', ...result })
    expect(() => assertControlResultTarget(request, { operation: 'open.git', ...result, workspaceId: 'another' })).toThrow()
    expect(() => parseGitOpenResult({ ...result, presentation: { tabId: 'git-tab' } })).toThrow()
    expect(() => parseAgentMuxControlRequest({ ...request, checkout: true })).toThrow()
  })
  it('distinguishes repository browsing from an exact commit through the same strict public entry', async () => {
    const repository = { workspaceId: target.workspaceId, read: { kind: 'ready' as const, snapshot: { hostId: 'local', repoPath: fixturePath("original") } }, presentation: { tabId: 'repo-tab', regionId: 'repo-region' } }
    expect(parseGitOpenParams(target)).toEqual(target)
    expect(parseGitOpenResult(repository, target)).toBe(repository)
    const request = parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'browse', operation: 'open.git', ...target })
    assertControlResultTarget(request, { operation: 'open.git', ...repository })
    expect(() => parseGitOpenParams({ ...target, parentOid: parent })).toThrow('requires an exact commit')
    expect(() => parseGitOpenResult(repository, { ...target, oid })).toThrow()
    expect(() => parseGitOpenResult({ ...repository, read: { kind: 'ready', snapshot } }, target)).toThrow()
    expect(() => parseGitOpenResult({ ...repository, read: { kind: 'ready', snapshot: { hostId: 'local', repoPath: fixturePath("original"), extra: true } } }, target)).toThrow()
    const parsed = await parseAgentMuxCliInvocation(['git', 'open', '--workspace', target.workspaceId, '--host', 'local', '--workspace-path', target.expectedResource.workspacePath])
    expect(parsed).toMatchObject({ params: target })
    expect(agentMuxCommandHelp('git.open')).toContain('Omit --oid')
    expect(agentMuxCommandHelp('git.open')).toContain('[--oid OID [--parent OID]]')
  })
  it('delegates to the original owner and keeps malformed result or owner absence explicit', async () => {
    const call = vi.fn(async () => details)
    const service = new AgentMuxRpcService({ git: { call } as AgentMuxRpcGitOwner })
    expect(await service.call('git.commit', { ...target, oid })).toBe(details)
    expect(call).toHaveBeenCalledWith('git.commit', { ...target, oid }, expect.any(Object))
    call.mockResolvedValue({ ...details, snapshot: { ...snapshot, commitOid: parent } })
    await expect(service.call('git.commit', { ...target, oid })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
    await expect(new AgentMuxRpcService({}).call('git.history', target)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    const prior = call.mock.calls.length
    await expect(service.call('git.commit', { ...target, oid: 'HEAD' })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    expect(call.mock.calls).toHaveLength(prior)
  })
  it('generates target discovery, required flags and readonly/presentation guidance from registered commands', async () => {
    const args = ['--workspace', target.workspaceId, '--host', 'local', '--workspace-path', target.expectedResource.workspacePath]
    expect((await parseAgentMuxCliInvocation(['git', 'commit', ...args, '--oid', oid])).params).toEqual({ ...target, oid })
    for (const method of ['git.history', 'git.commit', 'git.diff', 'git.open', 'git.lines']) {
      expect(AGENTMUX_CLI_COMMANDS.filter(command => command.method === method)).toHaveLength(1)
      expect(agentMuxCommandHelp(method)).toContain('--workspace ID --host ID --workspace-path PATH')
      expect(AGENTMUX_CLI_HELP).toContain('amux git')
      expect(agentMuxCommandHelp('git')).toContain('amux ' + method.replace('.', ' '))
    }
    expect(agentMuxModuleSkill('git')).toContain('amux git --help')
    expect(agentMuxCommandHelp('git')).toContain('Reading never checks out, stages or writes Git')
    expect(agentMuxCommandHelp('git')).toContain('read and presentation are separate facts')
    await expect(parseAgentMuxCliInvocation(['git', 'commit', '--oid', oid])).rejects.toThrow()
  })
})
