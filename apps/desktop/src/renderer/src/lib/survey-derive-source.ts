import type { AgentMuxSurveyPageReference } from '@agentmux/core/control'
import type { Root, RootContent } from 'mdast'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { unified } from 'unified'
import type { SurveyDeriveReceiptInput } from './survey-derive'
import { reviewedBrowser } from './survey-batch'
import { surveyPageOwner } from './survey-page-references'
import type { WorkbenchTab } from './workbench-tabs'

export type SurveyDeriveSource = SurveyDeriveReceiptInput['sources'][number]

/** A Tab can move. The original document cannot be inferred from its current title or address. */
export function surveyDerivePage({ page: reviewed, material }: SurveyDeriveSource,
  tabs: Readonly<Record<string, WorkbenchTab>>): AgentMuxSurveyPageReference | undefined {
  if (!reviewed) return
  const { regionId, page } = reviewed
  const ref = { regionId, browserId: page.browserId }
  const current = surveyPageOwner(tabs, ref)?.surface
  if (!current || page.regionId !== regionId || !page.navigationId || reviewedBrowser(page, current) !== page ||
      current.presentationOwnerId !== page.presentationOwnerId || material.url !== (page.objectLink || page.url)) return
  return ref
}

const markdown = unified().use(remarkParse).use(remarkGfm).freeze()

/** Only inspect ordinary prose in the confirmed reply. Preserve its source bytes around
 * citations, including any Markdown links, quoted material, code or escaped brackets. */
export function surveyCitations(text: string, sources: readonly SurveyDeriveSource[]) {
  const citations: { offset: number; token: string; source: SurveyDeriveSource }[] = []
  function visit(node: Root | RootContent) {
    if (node.type === 'text') {
      const start = node.position?.start.offset, end = node.position?.end.offset
      if (start === undefined || end === undefined) return
      for (const match of text.slice(start, end).matchAll(/(?<!\\)\[([1-9]\d*)\]/gu)) {
        const index = Number(match[1]), source = sources[index - 1]
        if (source?.material.index === index) citations.push({ offset: start + match.index, token: match[0], source })
      }
    } else if ('children' in node && node.type !== 'link' && node.type !== 'linkReference' &&
        node.type !== 'blockquote' && node.type !== 'footnoteDefinition') {
      for (const child of node.children) visit(child)
    }
  }
  try { visit(markdown.parse(text)) }
  catch { return [] } // The complete answer and the numbered sources stay readable.
  return citations
}
