import { settingsResourceItem as find, settingsResourceItemOptional as findOptional, readSettingsResource } from '@agentmux/host/settings-resource-read'
import { executeSettingsThemesControl } from './settings-themes-control.js'
import { executeSettingsDerivedActionsControl } from './settings-derived-actions-control.js'
import { isPromptReactionCode } from '@agentmux/core/prompt-reaction'
import type {
  AgentMuxControlErrorCode, AgentMuxControlSettingsResourceFields as Fields,
  AgentMuxControlSettingsResourceKind as Kind,
  AgentMuxControlSettingsResourceRequest as Request, AgentMuxControlSettingsResourceResult as Result
} from '@agentmux/core'
import { ZodError } from 'zod'
import type { AppConfig, ComposerShortcut } from '../shared/contracts.js'
import { configValuesEqual, ConfigConflict } from '../shared/config-edit.js'
import { composerShortcutSchema, executorIdSchema, executorSchema } from './config-store.js'
import type { ConfigOwner } from './config-owner.js'

type BasicKind = Exclude<Kind, 'themes' | 'derived-actions'>

const promptFields = composerShortcutSchema.omit({ id: true })
const schemas = { executors: executorSchema, prompts: promptFields }
function fail(code: AgentMuxControlErrorCode, message: string): never {
  throw Object.assign(new Error(message), { code })
}
function validate(resource: BasicKind, value: Fields, partial: boolean): Fields {
  if (Object.hasOwn(value, 'id')) fail('SETTING_IDENTITY_IMMUTABLE', 'Resource identity belongs in the command, never in its editable value.')
  const result = (partial ? schemas[resource].partial() : schemas[resource]).safeParse(value)
  if (!result.success) invalidValue(resource, result.error)
  return result.data as Fields
}
function invalidValue(resource: BasicKind, error: ZodError): never {
  fail('INVALID_SETTING_VALUE', `Invalid ${resource} value: ${error.issues.map((issue) => `${issue.path.join('.') || 'value'}: ${issue.code}`).join('; ')}.`)
}
function normalizePrompt(value: Fields): Fields {
  const normalized = { ...value }
  if (typeof normalized.keyword === 'string') normalized.keyword = normalized.keyword.trim()
  if (typeof normalized.label === 'string') normalized.label = normalized.label.trim() || String(normalized.keyword ?? '')
  // null is the explicit unbind intent; absence in an update means leave the binding alone.
  if (normalized.providerId === null) delete normalized.providerId
  if (normalized.reactionIcon === null) delete normalized.reactionIcon
  return normalized
}
function validateExpected(resource: BasicKind, value: Fields): Fields {
  // Partial expectations can name an absent optional field explicitly with null.
  const absent = Object.entries(value).filter(([key, field]) => field === null && optionalField(resource, key))
  const fields = Object.fromEntries(Object.entries(value).filter(([key]) => !absent.some(([name]) => name === key)))
  return { ...validate(resource, fields, true), ...Object.fromEntries(absent) }
}
function optionalField(resource: BasicKind, key: string): boolean {
  const shape = schemas[resource].shape as Record<string, { isOptional(): boolean }>
  return Object.hasOwn(shape, key) && shape[key]!.isOptional()
}
function replace(config: AppConfig, resource: BasicKind, id: string, value: Fields | undefined): AppConfig {
  if (resource === 'executors') {
    const executors = { ...config.executors }
    if (value === undefined) delete executors[id]
    else Object.defineProperty(executors, id, { value, enumerable: true, configurable: true, writable: true })
    return { ...config, executors: executors as AppConfig['executors'] }
  }
  return replaceSettingsPrompts(config, [{ id, value }])
}

/** Validate uniqueness against the final atomic Prompt candidate, not intermediate edits. */
export function replaceSettingsPrompts(config: AppConfig, edits: readonly { id: string; value: Fields | undefined }[]): AppConfig {
  const prompts = [...(config.composerShortcuts ?? [])]
  for (const { id, value } of edits) {
    const index = prompts.findIndex(prompt => prompt.id === id)
    if (value === undefined) { if (index >= 0) prompts.splice(index, 1) }
    else if (index < 0) prompts.push({ id, ...value } as ComposerShortcut)
    else prompts[index] = { id, ...value } as ComposerShortcut
  }
  const keywords = new Set<string>()
  for (const prompt of prompts) {
    if (prompt.reactionIcon && !isPromptReactionCode(prompt.keyword)) fail('INVALID_SETTING_VALUE', 'Quick reply codes use lowercase letters, digits or hyphens, starting with a letter, up to 48 characters.')
    if (!prompt.keyword.trim() || !prompt.body.trim() || keywords.has(prompt.keyword.trim())) {
      fail('INVALID_SETTING_VALUE', `Prompt “${prompt.id}” needs a unique keyword and a nonempty body.`)
    }
    keywords.add(prompt.keyword.trim())
  }
  return { ...config, composerShortcuts: prompts }
}

export function validateSettingsPrompt(value: Fields): Fields { return validate('prompts', normalizePrompt(value), false) }

/** Fixed resource operations consume the same typed Main schema and the same short owner transaction. */
export async function executeSettingsResourcesControl(request: Request, owner: ConfigOwner): Promise<Result> {
  if (request.resource === 'themes') return executeSettingsThemesControl(request, owner)
  if (request.resource === 'derived-actions') return executeSettingsDerivedActionsControl(request, owner)
  const { resource } = request
  if (request.operation === 'settings.resource.list' || request.operation === 'settings.resource.get') return readSettingsResource(owner.current, request)
  if (resource === 'executors' && !executorIdSchema.safeParse(request.id).success) fail('INVALID_SETTING_VALUE', `Invalid Executor identity: ${request.id}`)
  let changed = false
  const saved = await owner.update((current) => {
    const existing = findOptional(current, resource, request.id)
    if (request.operation === 'settings.resource.add') {
      if (existing) fail('SETTING_RESOURCE_EXISTS', `${resource} “${request.id}” already exists; use update.`)
      const value = validate(resource, resource === 'prompts' ? normalizePrompt(request.value) : request.value, false)
      changed = true
      return replace(current, resource, request.id, value)
    }
    if (!existing) fail('SETTING_RESOURCE_NOT_FOUND', `${resource} “${request.id}” does not exist; update never adds an identity.`)
    if (request.operation === 'settings.resource.remove') {
      if (request.expected !== undefined && !configValuesEqual(validate(resource, request.expected, false), existing.value)) throw new ConfigConflict(`${resource}.${request.id}`)
      changed = true
      return replace(current, resource, request.id, undefined)
    }
    // Only explicit optional-field reset intents may remove or clear values.
    if (Object.hasOwn(request.changes, 'id')) fail('SETTING_IDENTITY_IMMUTABLE', 'Resource identity cannot be changed.')
    const combined = { ...existing.value, ...request.changes }
    if (resource === 'executors' && request.changes.avatar === null) combined.avatar = {}
    if (resource === 'executors' && request.changes.rotation === null) delete combined.rotation
    const value = validate(resource, resource === 'prompts' ? normalizePrompt(combined) : combined, false)
    const changes = Object.fromEntries(Object.keys(request.changes).map((key) => [key,
      resource === 'prompts' && (key === 'providerId' || key === 'reactionIcon') && request.changes[key] === null ? null : value[key]])) as Fields
    const expected = request.expected === undefined ? undefined : validateExpected(resource, request.expected)
    const completeExpected = request.expected !== undefined && schemas[resource].safeParse(request.expected).success
    if (expected && Object.keys(changes).some((key) => !Object.hasOwn(expected, key) && !(completeExpected && optionalField(resource, key)))) fail('INVALID_SETTING_VALUE', 'Expected must cover every changed field.')
    for (const key of Object.keys(changes)) {
      const requested = resource === 'prompts' && (key === 'providerId' || key === 'reactionIcon') && changes[key] === null ? undefined : changes[key]
      const previous = expected?.[key] === null && optionalField(resource, key) ? undefined : expected?.[key]
      if (expected && !configValuesEqual(existing.value[key], requested) && !configValuesEqual(existing.value[key], previous)) throw new ConfigConflict(`${resource}.${request.id}.${key}`)
    }
    if (resource === 'executors' && value.providerId !== existing.value.providerId) fail('SETTING_IDENTITY_IMMUTABLE', `Executor “${request.id}” has a fixed Provider. Create a new identity.`)
    changed = !configValuesEqual(value, existing.value)
    return changed ? replace(current, resource, request.id, value) : current
  }, request.operation === 'settings.resource.update' && Object.hasOwn(request.changes, 'label') ? [{
    target: { kind: resource === 'executors' ? 'executor' : 'prompt', id: request.id },
    requested: typeof request.changes.label === 'string' ? request.changes.label : null
  }] : []).catch((cause: unknown) => {
    // Full persistence validation owns cross-record constraints such as Provider membership.
    if (cause instanceof ZodError) invalidValue(resource, cause)
    throw cause
  })
  return request.operation === 'settings.resource.remove'
    ? { operation: request.operation, resource, id: request.id, removed: true }
    : { operation: request.operation, resource, item: find(saved, resource, request.id), changed }
}
