import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxPluginRegistry, createDefaultAgentMuxPluginRegistry, type AgentMuxScheduleDefinition } from '@agentmux/core'

function parsePlugin(entry: unknown) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      Object.keys(entry).some(key => !['id', 'version', 'schedules'].includes(key)) ||
      !('id' in entry) || typeof entry.id !== 'string' || !('version' in entry) || typeof entry.version !== 'string' ||
      !('schedules' in entry) || !Array.isArray(entry.schedules))
    throw new Error('Invalid Schedule plugin')
  return { id: entry.id, version: entry.version, schedules: entry.schedules as AgentMuxScheduleDefinition[] }
}

function httpsUrl(value: unknown, base?: URL): URL {
  if (typeof value !== 'string') throw new Error('Expected a Schedule resource URL')
  const url = new URL(value, base)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new Error('A Schedule resource requires a credential-free HTTPS URL')
  return url
}

async function fetchCatalog(url: URL): Promise<string> {
  // Bound one remote observation and its in-memory JSON, independently of other sources.
  const signal = AbortSignal.timeout(3000)
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit' })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      url = httpsUrl(response.headers.get('location'), url)
      continue
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      break
    }
    const body = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      while (true) {
        const { done, value } = await body.read()
        if (done) return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))
        bytes += value.byteLength
        if (bytes > 4 * 1024 * 1024) throw new Error('Schedule resource exceeds 4 MiB')
        chunks.push(value)
      }
    } finally {
      await body.cancel()
    }
  }
  throw new Error('Schedule resource could not be retrieved')
}

function registerCatalog(registry: AgentMuxPluginRegistry, text: string): void {
  const catalog: unknown = JSON.parse(text)
  if (!Array.isArray(catalog)) throw new Error('Expected a Schedule plugin array')
  const plugins = catalog.map(parsePlugin)
  // Validate the whole source before adding any of its definitions to the shared catalog.
  new AgentMuxPluginRegistry(plugins)
  const registered = new Set(registry.list().map(plugin => plugin.id))
  if (plugins.some(plugin => registered.has(plugin.id))) throw new Error('Schedule plugin ID is already registered')
  for (const plugin of plugins) registry.register(plugin)
}

async function saveCatalog(directory: string, path: string, content: string): Promise<void> {
  const pending = path + '.' + randomUUID()
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(pending, content, { mode: 0o600, flag: 'wx' })
    await rename(pending, path)
  } finally {
    await rm(pending, { force: true })
  }
}

/** Materialize configured declarative contributions at the original Host. */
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
    issues.push('schedule-plugins.json must be an array of Schedule plugins or HTTPS resources.')
    return { registry, issues }
  }

  const remotes = new Map<string, { label: string; reading: Promise<string | undefined> }>()
  for (const [index, entry] of entries.entries()) {
    const label = `Schedule entry ${index + 1}`
    try {
      if (entry && typeof entry === 'object' && Object.hasOwn(entry, 'url') && Object.keys(entry).length === 1) {
        const url = httpsUrl(entry.url)
        if (!remotes.has(url.href)) remotes.set(url.href, { label, reading: fetchCatalog(url).catch(() => undefined) })
      } else {
        registry.register(parsePlugin(entry))
      }
    } catch {
      issues.push(`${label} could not be registered. Check schedule-plugins.json and refresh the catalog.`)
    }
  }

  const cache = join(directory, 'schedule-resource-cache')
  for (const [url, { label, reading }] of remotes) {
    const path = join(cache, createHash('sha256').update(url).digest('hex') + '.json')
    let content = await reading
    if (content !== undefined) {
      try {
        registerCatalog(registry, content)
      } catch {
        content = undefined
      }
    }
    if (content !== undefined) {
      try { await saveCatalog(cache, path, content) }
      catch { issues.push(`${label} loaded, but its offline copy could not be saved. Check Host storage and refresh the catalog.`) }
      continue
    }
    try {
      registerCatalog(registry, await readFile(path, 'utf8'))
      issues.push(`${label} could not be refreshed. Showing its last confirmed definitions. Check the HTTPS resource and refresh the catalog.`)
    } catch {
      issues.push(`${label} could not be refreshed. Check the HTTPS resource and refresh the catalog.`)
    }
  }
  return { registry, issues }
}
