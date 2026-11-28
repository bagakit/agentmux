import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import owning from './git-workbench.config.mts'

const checkout = resolve(import.meta.dirname, '../../..')
const files = {
  editor: 'apps/desktop/src/renderer/src/components/TopicKnowledgeEditor.tsx',
  panel: 'apps/desktop/src/renderer/src/components/TopicKnowledgePanel.tsx',
  session: 'apps/desktop/src/renderer/src/lib/knowledge-draft-session.ts',
  spatial: 'apps/host/src/topic-spatial-owner.ts',
  navigation: 'apps/desktop/src/renderer/src/components/TopicNavigationPanel.tsx',
  drafts: 'apps/desktop/src/renderer/src/components/TopicKnowledgeDrafts.tsx',
  host: 'apps/host/src/topic-knowledge.ts',
  protocol: 'packages/core/src/public-rpc-topics.ts',
}
const mutations = {
  'forget-on-reopen': {
    file: files.session,
    from: '...(!dirty.has(this) && saved ? { draft: saved.draft } : {})',
    to: '...{}',
  },
  'consume-newer-input': {
    file: files.editor,
    from: 'current().fields === submittedFields && await session.clear()',
    to: 'await session.clear()',
  },
  'create-on-continue': {
    file: files.editor,
    from: 'function continueCapture() {',
    to: "async function continueCapture() { await api.topics.call('topic.create', { topicId: mintObjectId(), title: newTitle.trim() })",
  },
  'direct-close': {
    file: files.editor,
    from: 'if (dirty || submission || target.creation?.stage === \'checking\') setConfirmDiscard(true)\n    else void discard()',
    to: 'void discard()',
  },
  'auto-confirm-observation': {
    file: files.editor,
    from: 'setCheckedMatch(entry)',
    to: 'await finish(entry, fields)',
  },
  'retarget-retained-result': {
    file: files.panel,
    from: 'expectedResource: selected.originalResource ?? null, entry: selected',
    to: 'expectedResource: activeResource, entry: selected',
  },
  'resolve-logical-write-late': {
    file: files.host,
    from: 'const scope = { ...this.scope(), path: directory }\n    const result = await this.files.write(scope, { path, content, expectedRevision }, beforeWrite ? { beforeWrite } : undefined)',
    to: "const scope = beforeWrite ? this.scope() : { ...this.scope(), path: directory }; "
      + "const result = await this.files.write(scope, { path: beforeWrite ? directory.split('/').at(-2) + '/knowledge/' + path : path, content, expectedRevision })",
  },
  'absent-scope-looks-empty': {
    file: files.host,
    from: 'return { topic, resource, directory: await confirmDirectory(resource.zonePath) }',
    to: 'return { topic, resource }',
  },
  'unknown-on-invalid': {
    file: files.editor,
    from: "new Set(['INVALID_CONTROL_REQUEST', 'TOPIC_WORKSPACE_UNAVAILABLE',",
    to: "new Set(['TOPIC_WORKSPACE_UNAVAILABLE',",
  },
}
const selection = process.env.AMUX_TOPIC_DRAFT_MUTATION
const trace = process.env.AMUX_TOPIC_DRAFT_TRACE
if (selection && (!Object.hasOwn(mutations, selection) || !trace)) throw new Error('Select a known draft mutation with a load trace.')
const mutation = selection ? mutations[selection as keyof typeof mutations] : undefined
const hash = (source: string) => createHash('sha256').update(source).digest('hex')

export default defineConfig({
  ...owning,
  plugins: [...(owning.plugins ?? []), {
    name: 'topic-knowledge-draft-source-proof',
    enforce: 'pre',
    transform(source, id) {
      if (!trace) return
      const file = Object.values(files).find(path => id === resolve(checkout, path))
      if (!file) return
      let loaded = source
      if (mutation?.file === file) {
        if (source.split(mutation.from).length !== 2) throw new Error('The draft mutation must match exactly one source expression.')
        loaded = source.replace(mutation.from, mutation.to)
      }
      appendFileSync(trace, JSON.stringify({ file, original: hash(source), loaded: hash(loaded) }) + '\n')
      if (loaded !== source) return loaded
    },
  }],
  test: {
    ...owning.test,
    include: ['apps/desktop/test/topic-knowledge-ui.test.tsx'],
    testNamePattern: /Desktop Knowledge draft exit|writes a captured original research reference/,
    testTimeout: 20_000,
  },
})
