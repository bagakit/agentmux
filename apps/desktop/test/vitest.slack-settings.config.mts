import { defineConfig } from 'vitest/config'
import original from '../../../vitest.config.ts'
import sourceOwner from './manual-connection-owner.config.mts'
const mutant = process.env.SLACK_SETTINGS_MUTANT
if (mutant && mutant !== 'platform' && mutant !== 'tokens') throw Error('Unknown Slack settings mutant')
export default defineConfig({ ...sourceOwner, define: original.define, plugins: [...sourceOwner.plugins!, {
  name: 'slack-settings-platform-isolation', enforce: 'pre', transform(source, id) {
    if (!mutant || !id.endsWith('/components/settings/ExternalConnectionsSettings.tsx')) return
    if (mutant === 'tokens') {
      const join = '[botToken.trim(), appToken.trim()]'
      if (source.split(join).length !== 2) throw Error('Two-token mutant anchor must be unique')
      return "console.error('SLACK_SETTINGS_MUTANT_LOADED: tokens');\n" + source.replace(join, '[appToken.trim(), botToken.trim()]')
    }
    const anchor = "records.filter(record => record.config.adapterId === (manual?.adapterId ?? 'feishu'))"
    if (source.split(anchor).length !== 2) throw Error('Settings mutant anchor must be unique')
    return "console.error('SLACK_SETTINGS_MUTANT_LOADED: platform');\n" + source.replace(anchor, 'records.filter(() => true)')
  }
}], test: { ...original.test, globalSetup: [], include: ['apps/desktop/test/slack-settings-consumer.test.tsx'], fileParallelism: false, passWithNoTests: false, testTimeout: 30_000 } })
