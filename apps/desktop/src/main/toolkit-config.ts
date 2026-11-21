import { mintObjectId } from '@agentmux/core/object-id'
import { AgentMuxError } from '@agentmux/core'
import { ZodError } from 'zod'
import { app } from 'electron'
import { DEFAULT_TOOLKIT_WORKSPACE_PATH, resolveToolkitWorkspacePath, parseToolkitConfigurationFields, type ToolkitRequest, type ToolkitResult,
  type ToolkitToolConfiguration, type ToolkitConfigurationFields } from '@agentmux/core/control'
import type { AppConfig } from '../shared/contracts.js'
import { AGENT_OBSERVATION_TOOL_ID, MOBILE_CONNECTION_TOOL_ID } from '../shared/toolkit-preferences.js'
import { ConfigConflict, configValuesEqual } from '../shared/config-edit.js'
import { toolkitToolSchema } from './config-store.js'
import type { ConfigOwner } from './config-owner.js'

export function toolkitTools(config: AppConfig): ToolkitToolConfiguration[] { return config.toolkit?.tools ?? [] }
export function toolkitFields({ id: _id, revision: _revision, ...fields }: ToolkitConfigurationFields & { id?: string; revision?: string }): ToolkitConfigurationFields {
  return 'kind' in fields ? { ...fields, autoStart: fields.autoStart ?? true } : { ...fields, autoStart: fields.autoStart ?? true, mode: fields.mode ?? 'script', actions: fields.actions ?? [] }
}
export function findToolkitTool(config: AppConfig, id: string): ToolkitToolConfiguration {
  return toolkitTools(config).find(tool => tool.id === id) ?? fail('SETTING_RESOURCE_NOT_FOUND', `Tool “${id}” does not exist.`)
}
function fail(code: string, message: string): never { throw new AgentMuxError(message, code) }

function absoluteFields<T extends { workspacePath?: string }>(fields: T): T {
  if (fields.workspacePath === undefined) return fields
  return { ...fields, workspacePath: resolveToolkitWorkspacePath(fields.workspacePath,
    fields.workspacePath.startsWith('/') ? '' : app.getPath('home')) }
}

/** Every ConfigOwner writer shares deletion admission checks and server-issued revisions. */
export async function prepareToolkitConfig(current: AppConfig, next: AppConfig,
  guardDelete: (id: string) => Promise<void>): Promise<AppConfig> {
  const before = new Map(toolkitTools(current).map(tool => [tool.id, tool]))
  const tools = toolkitTools(next)
  for (const id of before.keys()) if (!tools.some(tool => tool.id === id)) await guardDelete(id)
  const prepared = tools.map(tool => {
    const resolved = absoluteFields(tool)
    const old = before.get(tool.id)
    const same = old && configValuesEqual(toolkitFields(old), toolkitFields(resolved))
    return toolkitToolSchema.parse({ ...resolved, revision: same ? old.revision : mintObjectId() })
  })
  if (configValuesEqual(tools, prepared)) return next
  return { ...next, toolkit: { ...next.toolkit, tools: prepared } }
}

export async function executeToolkitConfig(request: Extract<ToolkitRequest,
  { operation: 'toolkit.add' | 'toolkit.update' | 'toolkit.remove' }>, owner: ConfigOwner): Promise<ToolkitResult> {
  if (request.toolId === 'performance' || request.toolId === MOBILE_CONNECTION_TOOL_ID || request.toolId === AGENT_OBSERVATION_TOOL_ID) fail('SETTING_IDENTITY_IMMUTABLE', 'Official tools cannot be edited as user scripts.')
  let changed = false
  const saved = await owner.update(current => {
    const tools = toolkitTools(current), old = tools.find(tool => tool.id === request.toolId)
    let next: ToolkitToolConfiguration | undefined
    if (request.operation === 'toolkit.add') {
      if (old) fail('SETTING_RESOURCE_EXISTS', `Tool “${request.toolId}” already exists.`)
      const value = 'kind' in request.value ? { ...request.value, workspacePath: request.value.workspacePath ?? DEFAULT_TOOLKIT_WORKSPACE_PATH } : request.value
      const fields = absoluteFields(parseToolkitConfigurationFields(value, false, 'INVALID_SETTING_VALUE') as ToolkitConfigurationFields)
      next = { id: request.toolId, revision: mintObjectId(), ...fields }
      changed = true
    } else {
      if (!old) fail('SETTING_RESOURCE_NOT_FOUND', `Tool “${request.toolId}” does not exist.`)
      const fields = toolkitFields(old)
      if (request.operation === 'toolkit.remove') {
        if (request.expected !== undefined && !configValuesEqual(fields, toolkitFields(absoluteFields(request.expected)))) {
          throw new ConfigConflict(`toolkit.tools.${request.toolId}`)
        }
        changed = true
      } else {
        const changes = absoluteFields(parseToolkitConfigurationFields(request.changes, true, 'INVALID_SETTING_VALUE'))
        const expected = request.expected === undefined ? undefined : absoluteFields(parseToolkitConfigurationFields(request.expected, true, 'INVALID_SETTING_VALUE'))
        for (const key of Object.keys(changes)) {
          if (expected && !Object.hasOwn(expected, key)) fail('INVALID_SETTING_VALUE', 'Expected must cover every changed field.')
          const savedValue = key === 'showStatusMetric' ? fields.showStatusMetric ?? false : Reflect.get(fields, key)
          if (expected && !configValuesEqual(savedValue, Reflect.get(changes, key)) && !configValuesEqual(savedValue, Reflect.get(expected, key))) {
            throw new ConfigConflict(`toolkit.tools.${request.toolId}.${key}`)
          }
        }
        const requested = parseToolkitConfigurationFields({ ...fields, ...changes }, false, 'INVALID_SETTING_VALUE') as ToolkitConfigurationFields
        if (('kind' in fields) !== ('kind' in requested)) fail('INVALID_SETTING_VALUE', 'Tool source kind cannot be changed by a preference edit.')
        changed = !configValuesEqual(fields, requested)
        next = changed ? { ...old, ...requested } : old
      }
    }
    const updated = tools.filter(tool => tool.id !== request.toolId)
    if (next) {
      const index = tools.findIndex(tool => tool.id === request.toolId)
      updated.splice(index < 0 ? updated.length : index, 0, next)
    }
    return changed ? { ...current, toolkit: { ...current.toolkit, tools: updated } } : current
  }).catch((cause: unknown) => {
    if (cause instanceof ConfigConflict) throw new AgentMuxError(cause.message, cause.code)
    if (cause instanceof ZodError) {
      fail('INVALID_SETTING_VALUE', `Invalid Toolkit value: ${cause.issues.map(issue => `${issue.path.join('.') || 'value'}: ${issue.message}`).join('; ')}.`)
    }
    throw cause
  })
  return request.operation === 'toolkit.remove'
    ? { operation: request.operation, toolId: request.toolId, removed: true }
    : { operation: request.operation, definition: findToolkitTool(saved, request.toolId), changed }
}
