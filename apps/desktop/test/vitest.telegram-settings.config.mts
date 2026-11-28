import { defineConfig } from 'vitest/config'
import original from '../../../vitest.config.ts'
import sourceOwner from './manual-connection-owner.config.mts'
const mutant = process.env.TELEGRAM_SETTINGS_MUTANT
if (mutant && mutant !== 'platform-isolation' && mutant !== 'wrong-brand') throw Error('Unknown Telegram Settings mutant')
export default defineConfig({ ...sourceOwner, define: original.define, plugins: [...sourceOwner.plugins!, {
  name: 'telegram-settings-platform-isolation', enforce: 'pre', transform(source, id) {
    if (mutant === 'wrong-brand' && id.endsWith('/components/settings/modules/telegram.tsx')) {
      const anchor = 'connector-icons/telegram.png'
      if (source.split(anchor).length !== 2) throw Error('Telegram artwork mutant anchor must be unique')
      return source.replace(anchor, 'connector-icons/discord.svg')
    }
    if (mutant !== 'platform-isolation' || !id.endsWith('/components/settings/ExternalConnectionsSettings.tsx')) return
    const anchor = "records.filter(record => record.config.adapterId === (manual?.adapterId ?? 'feishu'))"
    if (source.split(anchor).length !== 2) throw Error('Telegram Settings mutant anchor must be unique')
    return "console.error('TELEGRAM_SETTINGS_MUTANT_LOADED: platform-isolation');\n" + source.replace(anchor, "records.filter(record => record.config.adapterId !== 'discord')")
  }
}], test: { ...original.test, globalSetup: [], include: ['apps/desktop/test/telegram-settings-consumer.test.tsx', 'apps/desktop/test/discord-settings-consumer.test.tsx'], fileParallelism: false, passWithNoTests: false, testTimeout: 30_000 } })
