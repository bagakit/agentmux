import type { FocusClip } from './focus-work-clips'

// Conservative character budgets for the existing line / stack layouts.
// The clip's time box stays fixed. Never measure text on the zoom path.
const budgets = {
  narrow: { han: 3, latin: 6 },
  compact: { han: 4, latin: 7 },
  short: { han: 6, latin: 10 }
}
type Fit = keyof typeof budgets
const words = new Intl.Segmenter('zh', { granularity: 'word' })
const glyphs = new Intl.Segmenter()
const ascii = /^[\x20-\x7e]+$/u
const editHeading = /^(?:Fix|Edit|Patch|Update) /u
const negative = /尚未|无法|不要|没有|禁止|[不未没勿无]|\b(?:not|never|no|without|cannot|unable|\w+n['’]t)\b/iu

/** Keep shared qualifications. Only elide a short heading or expose a name. */
export function distinctExcerpt(text: string, neighbor: string) {
  if (neighbor === text || text.length <= 4 || text[0] !== neighbor[0]) return text
  let start = 0
  for (const word of words.segment(text)) {
    if (!neighbor.startsWith(word.segment, word.index)) break
    start = word.index + word.segment.length
  }
  const remaining = text.slice(start).trimStart()
  const prefix = text.slice(0, start)
  if (start < 2 || remaining.length < 2 || negative.test(prefix) || /[?？]/u.test(prefix)) return text
  if (prefix === '已完成') return remaining
  if (prefix === editHeading.exec(prefix)?.[0]) return remaining
  const names = /^[A-Z][a-z]+$/u
  return /^Review .+ in $/u.test(prefix) && names.test(remaining) && names.test(neighbor.slice(start)) ? remaining : text
}

function candidates(text: string, distinct: boolean, original: string) {
  // Preserve a standalone question. For a question and answer, use the reply.
  const answer = text.replace(/^[^。！？!?；;\n]*[?？]\s*/u, '') || text
  const phrase = answer.replace(/[。！!；;]$/u, '').trim() || answer
  const question = phrase.match(/^.*?[?？]/u)?.[0]
  if (question) return [question, question.slice(-1)]
  const qualifier = negative.exec(phrase)
  if (qualifier) {
    // Never promote a negated intermediate step to the outcome of a longer message.
    const subject = phrase.slice(0, qualifier.index).trim()
    const object = phrase.slice(qualifier.index + qualifier[0].length).trim()
    if (words.segment(subject).containing(0)?.segment === subject &&
        words.segment(object).containing(0)?.segment === object) return [phrase, phrase.slice(qualifier.index)]
    return [phrase]
  }
  if (distinct) {
    for (const word of words.segment(phrase)) {
      if (word.isWordLike) return [phrase, word.segment]
    }
  }
  // A capitalized word can itself be an outcome. Only extract an object
  // from a short action heading, never from a waiting or conditional clause.
  const identifier = phrase.match(/^(?:Render|Review|Export) ([A-Z][A-Z0-9]{1,4})$/u)?.[1]
  if (identifier) return [identifier]
  // A quoted code token can identify the subject of an instruction. Never
  // drop "Check" before an unqualified outcome such as "PASS".
  const code = original.match(/^Check `([A-Z][A-Z0-9]{1,4})`$/u)?.[1]
  if (code) return [code]
  const heading = editHeading.exec(phrase)?.[0]
  if (heading) {
    const object = phrase.slice(heading.length).split(' ', 1)[0]!
    if (/^(?:[A-Z][A-Z0-9]{1,4}|[A-Za-z]+\d+)$/u.test(object)) return [object]
    if (/^[A-Z][a-z]+$/u.test(object)) return [phrase, object]
  }
  // Keep compounds intact. A lone Han character needn't be a noun suffix.
  const compound = phrase.match(/\p{Script=Han}{2}[轴器夹栏框键]/u)?.[0]
  if (compound) return [phrase, compound]

  // Only shorten an explicitly confirmed normal operation from the end.
  const confirmed = phrase.match(/^已确认(\p{Script=Han}+(正常(\p{Script=Han}{2})))$/u)
  return confirmed ? [phrase, ...confirmed.slice(1)] : [phrase]
}

function fitLabel(choices: string[], fit: Fit) {
  const budget = budgets[fit]
  // Keep the punctuation visible even when a message leaves one line.
  const question = choices.at(-1)
  if (fit !== 'short' && (question === '?' || question === '？')) return question
  for (const choice of choices) {
    if (choice.length <= (ascii.test(choice) ? budget.latin : budget.han)) return choice
  }
  const word = choices.at(-1)!
  const limit = ascii.test(word) ? budget.latin : budget.han
  const qualifier = negative.exec(word)?.[0]
  if (qualifier && word.startsWith(qualifier) && /\s/u.test(word) && qualifier.length <= limit) {
    return qualifier.length === limit ? qualifier : qualifier + '…'
  }

  // Default to a visibly incomplete prefix. Never present the last word
  // of a request, condition or retry as a standalone result.
  let end = 0
  for (const part of words.segment(word)) {
    const through = part.index + part.segment.length
    if (through >= limit) break
    if (part.isWordLike) end = through
  }
  if (end) return word.slice(0, end) + '…'
  let prefix = ''
  for (const glyph of glyphs.segment(word)) {
    if (glyph.index >= limit - 1) return prefix + '…'
    prefix += glyph.segment
  }
  return prefix
}

// At most one reading text and three widths per live clip. Neither hover nor
// accessible names read from this display-only cache.
const plans = new WeakMap<FocusClip, { text: string; distinct: boolean; choices: string[]; labels: Partial<Record<Fit, string>> }>()

export function narrowClipCaption(clip: FocusClip, text: string, fit: Fit, distinct = false) {
  let plan = plans.get(clip)
  if (plan?.text !== text || plan.distinct !== distinct) {
    plan = { text, distinct, choices: candidates(text, distinct, clip.text), labels: {} }
    plans.set(clip, plan)
  }
  return plan.labels[fit] ??= fitLabel(plan.choices, fit)
}
