import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { conversationSourceAliases } from '../../../vitest.config'

const root = resolve(import.meta.dirname, '../../..')
const saved = 'packages/providers/src/codex/saved-history.ts'
const wire = 'packages/providers/src/codex/input-protocol.ts'
const adoption = 'packages/core/src/native-input-adoption.ts'
const identity = 'packages/core/src/native-history-image-identity.ts'
const resources = 'packages/core/src/agent-input-resource.ts'
const sources = [
  resources, 'packages/core/src/prompt-submission.ts',
  'packages/core/src/providers/codex-native-input.ts',
  'packages/core/src/conversation-provenance.ts',
  wire, saved, adoption, identity
]

const mutations: Record<string, [string, string, string]> = {
  'send-original-image-paths': [resources, 'return { prompt: imageWire, images }', 'return { prompt, images }'],
  'skip-image-file-fallback': [resources, 'if (!referenceWire) throw unavailableImage()', 'if (!referenceWire || selected.length) throw unavailableImage()'],
  'drop-dispatch-images': [wire, 'const attachments = (images ?? []).map(', 'const attachments = [].map('],
  'trust-mismatched-revision': [resources, 'upload.revision === observed.revision &&', ''],
  'discard-legacy-images': [saved, 'confirmed.push(original)', 'return'],
  'truncate-deferred-image': [identity,
    'for await (const chunk of nativeStringChunks(range, signal)) if (!consume(chunk.text)) return',
    'for await (const chunk of nativeStringChunks(range, signal)) { consume(chunk.text); break }']
}
const selection = process.env.AGENTMUX_IMAGE_INPUT_MUTATION
const change = selection ? mutations[selection] : undefined
if (selection && !change) throw Error('Unknown image-input mutation')
const hash = (text: string) => createHash('sha256').update(text).digest('hex')

export default defineConfig({
  root,
  resolve: { alias: {
    ...conversationSourceAliases,
    '@agentmux/providers/codex/saved-history': resolve(root, saved),
    '@agentmux/providers/codex/input-protocol': resolve(root, wire)
  } },
  plugins: [{
    name: 'qualified-image-input-source',
    enforce: 'pre',
    transform(original, id) {
      const path = relative(root, id.split('?')[0]!)
      if (!sources.includes(path)) return
      let code = original
      if (change?.[0] === path) {
        if (code.split(change[1]).length !== 2) throw Error('Image-input mutation anchor must be unique')
        code = code.replace(change[1], change[2])
      }
      const trace = process.env.AGENTMUX_IMAGE_INPUT_LOADED
      if (trace) appendFileSync(trace, JSON.stringify({ path, original: hash(original), loaded: hash(code) }) + '\n')
      if (code !== original) return { code, map: null }
    }
  }],
  test: {
    globalSetup: [],
    passWithNoTests: false,
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 90_000,
    include: [
      'packages/core/test/codex-recorded-image-adoption.test.ts',
      'packages/core/test/codex-current-carrier-native.test.ts',
      'packages/core/test/codex-legacy-user-adoption.test.ts',
      'packages/core/test/codex-legacy-notice-reading.test.ts'
    ]
  }
})
