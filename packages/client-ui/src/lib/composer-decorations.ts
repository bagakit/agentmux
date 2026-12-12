import { Decoration, Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { projectComposerDocument } from './composer-document.js'
import { composerKeywordMatches } from './composer-keywords.js'
import { hasExplicitComposerTrigger } from './composer-completion.js'
import { resolveComposerInputConfig, type ComposerInputConfig } from './composer-input-config.js'
import { getMarkdownSourceHighlights } from './markdown-source-highlight.js'

function composerDecorations(doc: Node): Decoration[] {
  const { text: source, textRuns, numberedImages } = projectComposerDocument(doc)
  const decorations: Decoration[] = numberedImages.map(({ position, number }) => Decoration.Node(position, position + 1, {}, { imageNumber: number }))
  // The source codec counts the full text of each atom. Only decorate actual editable text.
  let firstRun = 0
  for (const { start, end, kind, href } of getMarkdownSourceHighlights(source)) {
    while (firstRun < textRuns.length && textRuns[firstRun]!.end <= start) firstRun++
    for (let index = firstRun; index < textRuns.length; index++) {
      const run = textRuns[index]!
      if (run.start >= end) break
      const from = run.position + Math.max(0, start - run.start)
      const to = run.position + Math.min(run.end, end) - run.start
      decorations.push(Decoration.Inline(from, to, { 'data-markdown-token': kind, ...(href === undefined ? {} : { 'data-composer-link': href }) }))
    }
  }
  return decorations
}

export const composerMarkdownExtension = Extension.create({
  name: 'composerMarkdownHighlight',
  addDecorations() {
    return { create: ({ state }) => composerDecorations(state.doc) }
  }
})

/** Match immutable text leaves once. Absolute positions still move when earlier paragraphs change. */
export function keywordUnderlineExtension(keywords: () => readonly string[], config: () => ComposerInputConfig = () => resolveComposerInputConfig()) {
  return Extension.create({
    name: 'promptKeywordUnderline',
    addDecorations() {
      let previous = ''
      let matches = new WeakMap<Node, ReturnType<typeof composerKeywordMatches>>()
      return {
        create: ({ state }) => {
          const current = keywords(), settings = config()
          if (!current.length || !settings.keywords) return []
          const key = JSON.stringify([current, settings.command, settings.skill, settings.reference, settings.material])
          if (key !== previous) {
            previous = key
            matches = new WeakMap()
          }
          const decorations: Decoration[] = []
          state.doc.descendants((node, pos) => {
            if (!node.text) return
            const text = node.text
            let hits = matches.get(node)
            if (!hits) {
              hits = composerKeywordMatches(text, current).filter(hit => !hasExplicitComposerTrigger(text, hit.to, settings))
              matches.set(node, hits)
            }
            for (const hit of hits) decorations.push(Decoration.Inline(pos + hit.from, pos + hit.to, {
              class: 'composer-keyword-hit', 'data-composer-keyword': hit.keyword
            }))
          })
          return decorations
        }
      }
    }
  })
}
