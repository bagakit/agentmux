import { appendFileSync } from 'node:fs'
import { relative } from 'node:path'
import { defineConfig } from 'vitest/config'
import settings from './agent-promotion-ui.config.mts'

const mutation = process.env.MOTE_THREAD_SETTINGS_MUTATION
if (mutation && mutation !== 'detach-workface') throw Error('Unknown Mote Thread settings mutation')

export default defineConfig({ ...settings, plugins: [...settings.plugins ?? [], {
  name: 'original-mote-thread-settings-mutation', enforce: 'pre', transform(code, id) {
    const path = relative(settings.root!, id.split('?')[0]!)
    if (!mutation || path !== 'apps/desktop/src/renderer/src/components/settings/modules/mote-threads.tsx') return
    const original = 'onClose(); requestPmoTeamsTopicFloatingOpen()'
    if (code.split(original).length !== 2) throw Error('The original Mote workface action must have one mutation anchor')
    if (process.env.MOTE_THREAD_SETTINGS_LOADED) appendFileSync(process.env.MOTE_THREAD_SETTINGS_LOADED, `${path}\t${mutation}\n`)
    return { code: code.replace(original, 'onClose()'), map: null }
  }
}], test: { ...settings.test, include: ['apps/desktop/test/mote-thread-settings.test.tsx'], passWithNoTests: false } })
