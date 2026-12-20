import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

type Endpoint = { id: string; runtimeId: string }
export type ProjectMigrationInput = { source: Endpoint; target: Endpoint } & (
  { step: 'preview' } | { step: 'apply'; planId: string })
export type ProjectMigrationItem = {
  name: string; path: string; status: 'ready' | 'added' | 'existing' | 'duplicate' | 'skipped'; detail?: string
}
export type ProjectMigrationResult = { planId: string; backupPath?: string; items: ProjectMigrationItem[] }

const identifier = (value: unknown) => typeof value === 'string' && !!value.trim() && !value.includes('\0')
const plan = (id: unknown) => typeof id === 'string' && /^[0-9a-f]{64}$/u.test(id)

export function parseProjectMigrationInput(value: unknown): ProjectMigrationInput {
  const code = 'INVALID_CONTROL_REQUEST'
  const p = rpcRecord(value, ['source', 'target', 'step', 'planId'], code)
  const endpoint = (value: unknown) => {
    const host = rpcRecord(value, ['id','runtimeId'], code)
    if (!identifier(host.id) || !identifier(host.runtimeId) || host.id === 'local') throw new AgentMuxError('Select a bound remote Host and its original Runtime.', code)
    return host as Endpoint
  }
  const source = endpoint(p.source), target = endpoint(p.target)
  if (source.id === target.id || source.runtimeId === target.runtimeId ||
      !(p.step === 'preview' && p.planId === undefined || p.step === 'apply' && plan(p.planId))) {
    throw new AgentMuxError('Preview two distinct Runtimes and use the original plan ID to apply.', code)
  }
  return p as ProjectMigrationInput
}

export function parseProjectMigrationResult(value: unknown): ProjectMigrationResult {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const p = rpcRecord(value, ['planId','backupPath','items'], code)
  if (!plan(p.planId) || p.backupPath !== undefined && !identifier(p.backupPath) || !Array.isArray(p.items))
    throw new AgentMuxError('Project migration receipt is incomplete.', code)
  for (const entry of p.items) {
    const item = rpcRecord(entry, ['name','path','status','detail'], code)
    if (!identifier(item.name) || !identifier(item.path) || typeof item.status !== 'string' ||
      !['ready','added','existing','duplicate','skipped'].includes(item.status) || item.detail !== undefined && !identifier(item.detail) ||
      (item.status === 'added' && !p.backupPath) || (item.status === 'ready' && p.backupPath))
      throw new AgentMuxError('Invalid project migration item.', code)
  }
  return p as ProjectMigrationResult
}
