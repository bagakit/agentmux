import { parseAgentScheduleTiming, type AgentScheduleCalendar } from './agent-schedule.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export type RecurringScheduleTiming = { everyMs: number } | { calendar: AgentScheduleCalendar }

export type ScheduleCategory = 'general' | 'agentmux' | 'scenario'

export type AgentMuxScheduleDefinition = {
  id: string
  title: string
  description: string
  defaultTiming: RecurringScheduleTiming
  prompt: string
  category?: ScheduleCategory
  version?: string
  management?: 'mote-heartbeat'
}

export type ScheduleDefinitionReference = {
  pluginId: string
  version: string
  scheduleId: string
  digest: string
}

export type ScheduleCatalogEntry = Pick<AgentMuxScheduleDefinition, 'title' | 'description' | 'defaultTiming' | 'category' | 'management'> & {
  reference: ScheduleDefinitionReference
  source: 'official' | 'third-party'
}

export type SavedScheduleSubscription = {
  definition: ScheduleCatalogEntry
  requestDigest: string
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

function invalid(code: string): never {
  throw new AgentMuxError('The schedule contribution requires its exact identity, metadata, and supported recurring timing.', code)
}

function hasText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= limit && !value.includes('\0')
}

export function parseSchedulePluginTiming(value: unknown, code: string): RecurringScheduleTiming {
  const p = rpcRecord(value, ['calendar', 'everyMs'], code)
  const timing = parseAgentScheduleTiming(p, code)
  if (timing.everyMs !== undefined) return { everyMs: timing.everyMs }
  if (timing.calendar && timing.calendar.kind !== 'once') return { calendar: timing.calendar }
  return invalid(code)
}

function parseCategory(value: unknown, code: string): { category?: ScheduleCategory } {
  if (value === undefined) return {}
  if (value === 'general' || value === 'agentmux' || value === 'scenario') return { category: value }
  return invalid(code)
}

function parseManagement(value: unknown, code: string): { management?: 'mote-heartbeat' } {
  if (value === undefined) return {}
  if (value === 'mote-heartbeat') return { management: value }
  return invalid(code)
}

/** Both bundled and configured resources use this declarative plugin envelope. */
export function parseSchedulePluginContribution(value: unknown) {
  const code = 'INVALID_PLUGIN_MANIFEST'
  const p = rpcRecord(value, ['id', 'version', 'schedules'], code)
  if (typeof p.id !== 'string' || !idPattern.test(p.id) || !hasText(p.version, 128) ||
      !Array.isArray(p.schedules)) invalid(code)
  return { id: p.id, version: p.version, schedules: p.schedules.map(item => parseScheduleDefinition(item, code)) }
}

export function parseScheduleDefinition(value: unknown, code = 'INVALID_PLUGIN_MANIFEST'): AgentMuxScheduleDefinition {
  const p = rpcRecord(value, ['id', 'title', 'description', 'defaultTiming', 'prompt', 'category', 'management', 'version'], code)
  if (typeof p.id !== 'string' || !idPattern.test(p.id) || !hasText(p.title, 120) ||
      !hasText(p.description, 1500) || !hasText(p.prompt, 64 * 1024) ||
      (p.version !== undefined && !hasText(p.version, 128))) invalid(code)
  return { id: p.id, title: p.title, description: p.description, prompt: p.prompt,
    defaultTiming: parseSchedulePluginTiming(p.defaultTiming, code), ...parseCategory(p.category, code),
    ...parseManagement(p.management, code), ...(typeof p.version === 'string' ? { version: p.version } : {}) }
}

export function parseScheduleDefinitionReference(value: unknown, code: string): ScheduleDefinitionReference {
  const p = rpcRecord(value, ['pluginId', 'version', 'scheduleId', 'digest'], code)
  if (typeof p.pluginId !== 'string' || !idPattern.test(p.pluginId) ||
      typeof p.scheduleId !== 'string' || !idPattern.test(p.scheduleId) ||
      !hasText(p.version, 128) || typeof p.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(p.digest)) invalid(code)
  return { pluginId: p.pluginId, version: p.version, scheduleId: p.scheduleId, digest: p.digest }
}

export function parseScheduleCatalogEntry(value: unknown, code: string): ScheduleCatalogEntry {
  const p = rpcRecord(value, ['reference', 'source', 'title', 'description', 'defaultTiming', 'category', 'management'], code)
  if ((p.source !== 'official' && p.source !== 'third-party') || (p.source !== 'official' && p.management !== undefined) || !hasText(p.title, 120) || !hasText(p.description, 1500)) invalid(code)
  return { reference: parseScheduleDefinitionReference(p.reference, code), source: p.source,
    title: p.title, description: p.description, defaultTiming: parseSchedulePluginTiming(p.defaultTiming, code), ...parseCategory(p.category, code), ...parseManagement(p.management, code) }
}

export function parseSavedScheduleSubscription(value: unknown, code: string): SavedScheduleSubscription {
  const p = rpcRecord(value, ['definition', 'requestDigest'], code)
  if (typeof p.requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(p.requestDigest)) invalid(code)
  return { definition: parseScheduleCatalogEntry(p.definition, code), requestDigest: p.requestDigest }
}
