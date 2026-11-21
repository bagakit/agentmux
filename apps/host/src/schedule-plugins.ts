import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createDefaultAgentMuxPluginRegistry, type AgentMuxScheduleDefinition } from '@agentmux/core'

/** A Host operator may register declarative third-party contributions in the private Host directory. */
export async function readSchedulePlugins(directory: string) {
  const registry = createDefaultAgentMuxPluginRegistry()
  const issues: string[] = []
  let entries: unknown
  try {
    entries = JSON.parse(await readFile(join(directory, 'schedule-plugins.json'), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      issues.push('The Host could not read schedule-plugins.json. Check the plugin configuration and refresh the catalog.')
    return { registry, issues }
  }
  if (!Array.isArray(entries)) {
    issues.push('schedule-plugins.json must be an array of Schedule plugin contributions.')
    return { registry, issues }
  }
  for (const [index, entry] of entries.entries()) {
    try {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          Object.keys(entry).some(key => !['id', 'version', 'schedules'].includes(key)) ||
          typeof entry.id !== 'string' || typeof entry.version !== 'string' || !Array.isArray(entry.schedules))
        throw new Error('Invalid Schedule plugin')
      registry.register({ id: entry.id, version: entry.version, schedules: entry.schedules as AgentMuxScheduleDefinition[] })
    } catch {
      issues.push(`Schedule plugin entry ${index + 1} could not be registered. Check its definition and refresh the catalog.`)
    }
  }
  return { registry, issues }
}
