import { defineConfig } from 'vitest/config'
import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
const root = resolve(import.meta.dirname, '../../..')
const mutations: Record<string, [string, string, string]> = {
  custody: ['packages/connectors/src/adapters/slack/index.ts', `await input.receive({ raw, transportProof: proof }, () => {
            signal.throwIfAborted()
            ws.send(JSON.stringify({ envelope_id: frame.envelope_id }))
          })`, 'ws.send(JSON.stringify({ envelope_id: frame.envelope_id })); await input.receive({ raw, transportProof: proof }, () => {})'],
  expired: ['packages/connectors/src/adapters/slack/client.ts', "'token_expired', ", ''],
  malformedAuth: ['packages/connectors/src/adapters/slack/client.ts', "typeof data.error === 'string' && credentialErrors.has(data.error)", 'credentialErrors.has(String(data.error))'],
  malformedPost: ['packages/connectors/src/adapters/slack/publication.ts', "typeof data.error === 'string' && refused.has(data.error)", 'refused.has(String(data.error))'],
  delay: ['packages/connectors/src/adapters/slack/index.ts', 'retry(error instanceof SlackRateLimit ? error.retrySeconds : undefined)', 'retry()'],
  rejection: ['packages/connectors/src/adapters/slack/index.ts', 'if (rejected) finish({ automatic: false', 'if (rejected) finish({ automatic: true'],
  shared: ['packages/connectors/src/adapters/slack/rooms.ts', 'room.is_shared === false &&', ''],
  team: ['packages/connectors/src/adapters/slack/index.ts', 'payload.team_id !== identity.team ||', ''],
  receipt: ['packages/connectors/src/adapters/slack/publication.ts', '|| data.channel !== channel', '']
}
const mutation = process.env.SLACK_MUTANT, selected = mutation ? mutations[mutation] : undefined
if (mutation && !selected) throw Error('Unknown Slack mutation')
export default defineConfig({ root, plugins: [{ name: 'slack-product-source', enforce: 'pre', resolveId(source, importer) {
  if (source === '@agentmux/core') return resolve(root, 'packages/core/src/index.ts')
  if (source.startsWith('@agentmux/core/')) {
    const entry = JSON.parse(readFileSync(resolve(root, 'packages/core/package.json'), 'utf8')).exports['./' + source.slice('@agentmux/core/'.length)]?.import as string | undefined
    if (entry?.startsWith('./dist/')) return resolve(root, 'packages/core/src', entry.slice('./dist/'.length).replace(/\.js$/u, '.ts'))
  }
  if (!importer || !source.startsWith('.')) return
  const match = resolve(dirname(importer), source).match(/\/packages\/(core|connectors)\/dist\/(.+)\.js$/u)
  if (match) return resolve(root, 'packages', match[1]!, 'src', match[2]! + '.ts')
}, transform(original, id) {
  if (!selected || relative(root, id.split('?')[0]!) !== selected[0]) return
  if (original.split(selected[1]).length !== 2) throw Error('Slack mutant anchor must be unique')
  return 'console.error(' + JSON.stringify('SLACK_MUTANT_LOADED: ' + mutation) + ');\n' + original.replace(selected[1], selected[2])
} }], test: { include: ['packages/connectors/test/slack-channel.test.ts'], passWithNoTests: false, globalSetup: [], fileParallelism: false, testTimeout: 30000 } })
