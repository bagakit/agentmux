import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { SshExecutionHost } from '../../../../packages/core/src/execution-host'
import { runProcess, type ProcessRunner } from '../../../../packages/core/src/process-runner'
import { WorkspaceFiles } from '../../src/main/workspace-files'
import type { WorkspaceRecord } from '../../src/shared/contracts'

export async function remoteWorkspaceFiles(id = 'private-workspace') {
  const directory = await mkdtemp(join(tmpdir(), 'amx-ssh-read-'))
  const workspace: WorkspaceRecord = { id, kind: 'folder', name: 'Original SSH workspace', hostId: 'private-ssh', path: await realpath(directory) }
  const transport = vi.fn<ProcessRunner>(async (command, args, options) => {
    expect(command).toBe('ssh')
    expect(args).toContain('ClearAllForwardings=yes')
    expect(args.at(-2)).toBe('private-ssh-fixture')
    // Execute the exact quoted SSH invocation locally. The private adapter has no network hop.
    return runProcess('/bin/sh', ['-c', args.at(-1)!], options)
  })
  const host = new SshExecutionHost({ id: workspace.hostId, hostname: 'private-ssh-fixture', runner: transport })
  const files = new WorkspaceFiles(id => { expect(id).toBe(workspace.hostId); return host })
  return { directory, workspace, files, host, transport, cleanup: async () => {
    await files.dispose()
    await rm(directory, { recursive: true, force: true })
  } }
}
