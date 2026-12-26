import type { ProviderHookServices } from './hook-services.js'

const commandTool = 'Bash'

/** Opt-in for original PermissionRequest variants with the native Bash input contract. */
export function bashPermissionFields(fields: ReturnType<ProviderHookServices<string>['hookToolFields']>) {
  const input = fields.toolInput
  if (fields.toolName !== commandTool || !input || typeof input !== 'object' || !('description' in input)) return fields
  return {
    ...fields,
    permissionDescription: input.description,
    ...('command' in input && Object.keys(input).length === 2 ? { permissionInputShape: 'command-and-description' as const } : {})
  }
}

// The same native protocol supplies the description and the optional access request.
// Retain every other argument, even when the Provider adds a new parameter.
export function permissionCommandParameters(toolName: string | undefined, input: Record<string, unknown>) {
  if (toolName !== commandTool) return undefined
  const { command: _command, description: _description, ...parameters } = input
  const elevated = parameters.sandbox_permissions === 'require_escalated'
  if (elevated) delete parameters.sandbox_permissions
  return { elevated, parameters }
}
