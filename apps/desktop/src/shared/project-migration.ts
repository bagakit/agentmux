import type { SshHostConfig } from './contracts.js'
export type { ProjectMigrationResult } from '@agentmux/core/control'
export type ProjectMigrationRequest = { source: SshHostConfig; target: SshHostConfig } &
  ({ step: 'preview' } | { step: 'apply'; planId: string })
