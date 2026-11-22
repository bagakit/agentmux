import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readSchedulePlugins } from '../src/schedule-plugins.js'

function catalog(name: string, title: string) {
  return Response.json([{ id: name, version: '1', schedules: [{
    id: 'original', title, description: 'The original task', prompt: 'Review the authorized task',
    defaultTiming: { everyMs: 60_000 }
  }] }])
}

it('bounds the HTTPS reading window, retaining configuration order and each confirmed offline copy', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-schedule-resources-'))
  const allowFirst = Promise.withResolvers<void>()
  const urls = Array.from({ length: 9 }, (_, index) => 'https://schedule.example.test/resource-' + index)
  const read = vi.fn(async (url: URL) => {
    const index = urls.indexOf(url.href)
    if (index === 0) await allowFirst.promise
    const id = index < 2 ? 'external.shared' : 'external.plugin-' + index
    return catalog(id, 'Definition ' + index)
  })
  vi.stubGlobal('fetch', read)
  let reading: ReturnType<typeof readSchedulePlugins> | undefined
  try {
    const entries = [urls[0]!, ...urls].map(url => ({ url }))
    await writeFile(join(directory, 'schedule-plugins.json'), JSON.stringify(entries))
    reading = readSchedulePlugins(directory)
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4))
      expect(read.mock.calls.map(([url]) => url.href)).toEqual(urls.slice(0, 4))
    } finally { allowFirst.resolve() }
    const discovered = await reading
    expect(read).toHaveBeenCalledTimes(urls.length)
    expect(discovered.issues).toHaveLength(1)
    expect(discovered.registry.scheduleCatalog().filter(entry => entry.source === 'third-party').map(entry => entry.title))
      .toEqual(['Definition 0', ...urls.slice(2).map((_, index) => 'Definition ' + (index + 2))])

    read.mockRejectedValue(new Error('publisher offline'))
    const offline = await readSchedulePlugins(directory)
    expect(offline.registry.scheduleCatalog()).toEqual(discovered.registry.scheduleCatalog())
    expect(offline.issues.some(issue => issue.includes('last confirmed definitions'))).toBe(true)
  } finally {
    allowFirst.resolve()
    await reading?.catch(() => {})
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  }
})
