import { defineConfig } from 'vitest/config'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import overview from '../apps/desktop/scripts/lib/vitest-desktop-source.mts'

const scope = process.env.AMUX_PROTOCOL_SCOPE ?? 'reader'
const tests = {
  reader: ['packages/core/test/amux-protocol-catalog.test.ts', 'packages/client-ui/test/amux-protocol-cards.test.tsx',
    'packages/core/test/agent-message-render.test.ts', 'packages/core/test/agent-message-leading-context.test.ts',
    'packages/core/test/agent-message-reference-reading.test.ts', 'packages/core/test/agent-outbound-message.test.ts',
    'packages/core/test/goal-role-guidance.test.ts', 'packages/core/test/channel-reply-norm.test.ts'],
  cards: ['packages/client-ui/test/amux-protocol-reading.test.tsx', 'packages/client-ui/test/a2a-reference-reading.test.tsx',
    'packages/client-ui/test/conversation-leading-context.test.tsx', 'packages/client-ui/test/conversation-browser-context.test.tsx',
    'apps/desktop/test/amux-protocol-consumers.test.tsx',
    'apps/desktop/test/conversation-message-wrapper.integration.test.tsx'],
  quotes: ['apps/desktop/test/channel-quote-input-consumer.test.tsx'],
  events: ['packages/client-ui/test/conversation-event-reading.test.tsx'],
  inspector: ['apps/desktop/test/a2a-input-reading-boundary.test.tsx', 'apps/desktop/test/conversation-message-wrapper.integration.test.tsx',
    'apps/desktop/test/input-mailbox-body-boundary.test.tsx', 'apps/desktop/test/conversation-sender-context.integration.test.tsx',
    'apps/desktop/test/conversation-input-cards.integration.test.tsx', 'packages/client-ui/test/conversation-leading-context.test.tsx',
    'packages/client-ui/test/a2a-reference-reading.test.tsx', 'packages/client-ui/test/a2a-original-reading.test.tsx'],
  settings: ['apps/desktop/test/amux-protocol-settings.test.tsx']
}
const mutations = {
  'show-resume-marker': ['packages/client-ui/src/components/ConversationMessage.tsx', 'renderBody={continuationMarker ? undefined : card.renderBody}', 'renderBody={card.renderBody}'],
  'repeat-automatic-heading': ['packages/client-ui/src/components/ConversationMessage.tsx', 'triggerInHeading={index === 0 && Boolean(triggerCard)}', 'triggerInHeading={false}'],
  'repeat-a2a-protocol-in-body': ['packages/client-ui/src/components/ConversationMessage.tsx', 'a2aProtocolInMessageDetails={index === 0 && Boolean(envelopeDetails)}', 'a2aProtocolInMessageDetails={false}'],
  'context-before-request': ['packages/client-ui/src/components/ConversationInputText.tsx', ': reading}\n    {contexts}', ': <>{contexts}{reading}</>}\n    {a2a || trigger ? contexts : null}'],
  'drop-generic': ['packages/core/src/agent-message-render.ts', 'const protocol = parseStandaloneProtocol(text)', 'const protocol = null'],
  'allow-invalid-known': ['packages/core/src/agent-message-render.ts', 'if (Object.values(AMUX_PROTOCOL_DEFINITIONS).some(definition => definition.tag === tag)) return null', 'if (false) return null'],
  'lose-opaque-body': ['packages/core/src/agent-message-render.ts', 'const body = selfClosing ? null : text.slice(header[0].length, -closing.length)', 'const body = null'],
  'ignore-body-boundary': ['packages/client-ui/src/components/ConversationMessage.tsx', "contentBoundary !== 'wire' && !isContinuation", 'false'],
  'skip-resource-reader': ['packages/client-ui/src/components/ConversationResourceText.tsx', 'const parsed = parseAgentMuxMessagePrefix(text)', 'const parsed = null'],
  'skip-special-card': ['packages/client-ui/src/components/ConversationInputText.tsx', "const a2a = prefix?.kind === 'references' || prefix?.declaredMessageId !== undefined", 'const a2a = false'],
  'lose-question-resource-boundary': ['packages/client-ui/src/components/ConversationMessage.tsx', "contentBoundary={hasQuestionAnswers ? 'body' : contentBoundary}", 'contentBoundary={contentBoundary}'],
  'unregister-settings': ['apps/desktop/src/renderer/src/components/settings/ShortcutSettingsPane.tsx', "documentation.open('protocols')", 'undefined'],
  'detach-focus-template': ['apps/desktop/src/renderer/src/lib/focus-group-task.ts', "if (kind !== 'learn') return getAmuxProtocolTemplate('focus-task', kind)", "if (kind !== 'learn') return 'Detached task'"],
  'omit-search-target': ['apps/desktop/src/renderer/src/components/documentation/AmuxProtocolReference.tsx', 'AGENTMUX_PROTOCOL_CATALOG.filter(entry =>', "AGENTMUX_PROTOCOL_CATALOG.filter(entry => entry.id !== ('catalog-extension-probe' as string)).filter(entry =>"],
  'group-by-wrong-form': ['apps/desktop/src/renderer/src/components/documentation/AmuxProtocolReference.tsx', 'else byForm.set(entry.form, [entry])', "else byForm.set('envelope', [entry])"],
  'eager-preview': ['apps/desktop/src/renderer/src/components/documentation/AmuxProtocolReference.tsx', '{open && active ? <div', '{active ? <div']
} as Record<string, readonly [string, string, string]>

const clientPackage = resolve(overview.root!, 'packages/client-ui')
const clientExports = JSON.parse(readFileSync(resolve(clientPackage, 'package.json'), 'utf8')).exports
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const clientAliases = Object.entries(clientExports).sort(([a], [b]) => Number(a.includes('*')) - Number(b.includes('*')) || b.length - a.length).map(([key, value]) => {
  const target = typeof value === 'string' ? value : (value as { browser?: string; types: string }).browser ?? (value as { types: string }).types
  return { find: new RegExp('^@agentmux/client-ui' + (key === '.' ? '' : key.slice(1)).split('*').map(escaped).join('(.+)') + '$'),
    replacement: resolve(clientPackage, target.replace('*', '$1')) }
})

export default defineConfig({
  ...overview,
  resolve: { ...overview.resolve, alias: [...(overview.resolve!.alias as []), ...clientAliases,
    // The generated xterm bundle lives beside the built headless entry.
    { find: /^@agentmux\/terminal-semantics\/headless$/u, replacement: resolve(overview.root!, 'packages/terminal-semantics/dist/headless.js') }
  ], conditions: ['browser'] },
  plugins: [{ name: 'amux-protocol-source-proof', enforce: 'pre', resolveId(id) {
    const match = /^@agentmux\/([^/]+)(.*)$/u.exec(id)
    if (!match) return
    const directory = resolve(overview.root!, 'packages', match[1]!), manifest = resolve(directory, 'package.json')
    if (!existsSync(manifest)) return
    const exported = JSON.parse(readFileSync(manifest, 'utf8')).exports?.[match[2] ? '.' + match[2] : '.']
    const entry = typeof exported === 'string' ? exported : exported?.import
    if (typeof entry === 'string' && entry.startsWith('./dist/')) return resolve(directory, entry.replace(/^\.\/dist\/(?:src\/)?/u, './src/').replace(/\.js$/u, '.ts'))
  }, transform(code, id) {
    const file = id.split('?')[0]!
    if (/\/(?:packages\/(?:core|client-ui)|apps\/(?:desktop|mobile))\/(?:src|test)\//u.test(file) && !file.startsWith(overview.root! + '/')) {
      throw new Error(`Source consumer escaped this candidate: ${file}`)
    }
    if (!file.startsWith(overview.root!) || !/\/(packages|apps)\/.*\.(ts|tsx)$/u.test(file)) return
    const relative = file.slice(overview.root!.length + 1)
    const mutation = process.env.AMUX_PROTOCOL_MUTATION ? mutations[process.env.AMUX_PROTOCOL_MUTATION] : undefined
    const original = code
    if (mutation && relative === mutation[0]) {
      if (!code.includes(mutation[1])) throw new Error(`Mutation anchor missing: ${relative}`)
      code = code.replace(mutation[1], mutation[2])
    }
    if (process.env.AMUX_PROTOCOL_LOADED) appendFileSync(process.env.AMUX_PROTOCOL_LOADED, JSON.stringify({ file: relative,
      sourceSHA256: createHash('sha256').update(original).digest('hex'), compilerInputSHA256: createHash('sha256').update(code).digest('hex') }) + '\n')
    return code === original ? undefined : { code, map: null }
  } }],
  test: { ...overview.test, include: tests[scope as keyof typeof tests] ?? [], maxWorkers: 1 }
})
