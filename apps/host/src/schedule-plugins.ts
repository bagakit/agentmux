import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxPluginRegistry, createDefaultAgentMuxPluginRegistry, parseSchedulePluginContribution } from '@agentmux/core'

function httpsUrl(value: unknown, base?: URL): URL {
  if (typeof value !== 'string') throw new Error('Expected a Schedule resource URL')
  const url = new URL(value, base)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new Error('A Schedule resource requires a credential-free HTTPS URL')
  return url
}

const catalogReadConcurrency = 4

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

function registerCatalog(registry: AgentMuxPluginRegistry, text: string): string[] {
  const catalog: unknown = JSON.parse(text)
  if (!Array.isArray(catalog)) throw new Error('Expected a Schedule plugin array')
  const plugins = catalog.map(parseSchedulePluginContribution)
  // Validate the whole source before adding any of its definitions to the shared catalog.
  new AgentMuxPluginRegistry(plugins)
  const registered = new Set(registry.list().map(plugin => plugin.id))
  if (plugins.some(plugin => registered.has(plugin.id))) throw new Error('Schedule plugin ID is already registered')
  for (const plugin of plugins) registry.register(plugin)
  return plugins.map(plugin => plugin.id)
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

export type SchedulePlugins = {
  registry: AgentMuxPluginRegistry
  issues: string[]
  coverage?: {
    configConfirmed: boolean
    sources: ReadonlyMap<string, string>
    uncertain: ReadonlySet<string>
    opaqueFailure: boolean
    configurationChanged(): Promise<boolean>
  }
}

async function readConfiguration(path: string): Promise<string | null | undefined> {
  try { return await readFile(path, 'utf8') }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined }
}

function contributionEntries(text: string | null | undefined): unknown[] | undefined {
  if (text === null) return []
  if (text === undefined) return undefined
  try {
    const entries: unknown = JSON.parse(text)
    return Array.isArray(entries) ? entries : undefined
  } catch { return undefined }
}

function retainedConfiguration(text: string | null | undefined): { entries: unknown[]; origins: [string, string][] } | undefined {
  if (typeof text !== 'string') return undefined
  try {
    const value = JSON.parse(text) as { entries: unknown; origins: unknown }
    if (!Array.isArray(value?.entries) || !Array.isArray(value.origins) || !value.origins.every(
      pair => Array.isArray(pair) && pair.length === 2 && pair.every(part => typeof part === 'string')
    )) return undefined
    return { entries: value.entries, origins: value.origins }
  } catch { return undefined }
}

/** Read the configured sources and their last verified copies at the original Host. */
export async function readSchedulePlugins(directory: string): Promise<SchedulePlugins> {
  const registry = createDefaultAgentMuxPluginRegistry()
  const issues: string[] = []
  const cache = join(directory, 'schedule-resource-cache')
  const configPath = join(directory, 'schedule-plugins.json'), copyPath = join(cache, 'configuration.json')
  const current = await readConfiguration(configPath)
  const live = contributionEntries(current)
  const retainedText = await readConfiguration(copyPath)
  const retained = retainedConfiguration(retainedText)
  const entries = live ?? retained?.entries ?? []
  if (!live) issues.push('The original Schedule plugin configuration is unconfirmed. Check schedule-plugins.json and refresh the catalog.')

  const sources = new Map(retained?.origins), uncertain = new Set<string>()
  let opaqueFailure = false
  const remotes = new Map<string, string>()
  for (const [index, entry] of entries.entries()) {
    const label = `Schedule entry ${index + 1}`
    try {
      if (entry && typeof entry === 'object' && Object.hasOwn(entry, 'url') && Object.keys(entry).length === 1) {
        const url = httpsUrl((entry as { url: unknown }).url)
        if (!remotes.has(url.href)) remotes.set(url.href, label)
      } else {
        const plugin = parseSchedulePluginContribution(entry)
        registry.register(plugin)
        sources.set(plugin.id, 'local:' + plugin.id)
      }
    } catch {
      const id = entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'string' ? entry.id : undefined
      if (id) { sources.set(id, 'local:' + id); uncertain.add('local:' + id) }
      else opaqueFailure = true
      issues.push(`${label} could not be registered. Check schedule-plugins.json and refresh the catalog.`)
    }
  }

  // Keep both in-flight requests and completed, unconsumed bodies inside one
  // window. Apply contributions in configuration order so collisions stay deterministic.
  const resources = [...remotes]
  const pending = new Map<number, Promise<string | undefined>>()
  function prefetch(index: number) {
    const entry = resources[index]
    if (entry) pending.set(index, fetchCatalog(new URL(entry[0])).catch(() => undefined))
  }
  for (let index = 0; index < catalogReadConcurrency; index++) prefetch(index)
  for (const [index, [url, label]] of resources.entries()) {
    const key = createHash('sha256').update(url).digest('hex')
    const path = join(cache, key + '.json'), source = 'https:' + key
    const previous = await readConfiguration(path)
    const content = await pending.get(index)!
    pending.delete(index)
    prefetch(index + catalogReadConcurrency)
    try {
      if (content === undefined) throw new Error('Schedule resource is unavailable')
      for (const id of registerCatalog(registry, content)) sources.set(id, source)
      if (content !== previous) {
        try { await saveCatalog(cache, path, content) }
        catch { issues.push(`${label} loaded, but its offline copy could not be saved. Check Host storage and refresh the catalog.`) }
      }
    } catch {
      uncertain.add(source)
      try {
        if (typeof previous !== 'string') throw new Error('No confirmed Schedule copy')
        for (const id of registerCatalog(registry, previous)) sources.set(id, source)
        issues.push(`${label} could not be refreshed. Showing its last confirmed definitions. Check the HTTPS resource and refresh the catalog.`)
      } catch {
        opaqueFailure = true
        issues.push(`${label} could not be refreshed. Check the HTTPS resource and refresh the catalog.`)
      }
    }
  }
  if (live && (live.length || retained)) {
    const copy = JSON.stringify({ entries: live, origins: [...sources] })
    if (copy !== retainedText) {
      try { await saveCatalog(cache, copyPath, copy) }
      catch { issues.push('The Schedule configuration loaded, but its offline copy could not be saved.') }
    }
  }
  return { registry, issues, coverage: { configConfirmed: live !== undefined, sources, uncertain, opaqueFailure,
    configurationChanged: async () => await readConfiguration(configPath) !== current } }
}
