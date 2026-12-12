import { join } from 'node:path'
import type { ProviderHookEnvironment, ProviderHookTarget } from '../hook-services.js'

/** Both the hook configuration and ID-only Session lookup belong to the launch profile. */
export function resolveGrokHome({ executionEnvironmentValue, executionHomeDirectory, executionPath }: ProviderHookEnvironment,
  { env, workspacePath }: ProviderHookTarget): string {
  const configRoot = executionEnvironmentValue(env, 'GROK_HOME') || join(executionHomeDirectory(env), '.grok')
  return executionPath(configRoot, workspacePath)
}
