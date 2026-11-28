export type ProviderHookServices<Id extends string> = {
  formatHookToolOutput(value: unknown): string | undefined
  hookToolFields(name: unknown, input: unknown, reportedId?: unknown): {
    toolName?: string
    toolInput?: unknown
    reportedToolCallId?: string
  }
  runScopedHookCommand(providerId: Id): string
  hookCommandTimeout(providerId: Id, unit?: 'seconds' | 'milliseconds'): Record<string, number>
}

/** Opt-in for original PermissionRequest variants with the native Bash input contract. */
export function bashPermissionFields(fields: ReturnType<ProviderHookServices<string>['hookToolFields']>) {
  const input = fields.toolInput
  if (fields.toolName !== 'Bash' || !input || typeof input !== 'object' || !('description' in input)) return fields
  return {
    ...fields,
    permissionDescription: input.description,
    ...('command' in input && Object.keys(input).length === 2 ? { permissionInputShape: 'command-and-description' as const } : {})
  }
}

export type ProviderExecutionEnvironment = Readonly<Record<string, string | undefined>>

export type ProviderHookTarget = { env?: ProviderExecutionEnvironment; workspacePath?: string }

export type ProviderHookEnvironment = {
  executionEnvironmentValue(env: ProviderExecutionEnvironment | undefined, key: string): string | undefined
  executionHomeDirectory(env?: ProviderExecutionEnvironment): string
  executionPath(path: string, workspacePath?: string): string
}

export type GeneratedHookServices = ProviderHookEnvironment & {
  hookDeliverySource(): string
  identityRuntimeSource: string
}
