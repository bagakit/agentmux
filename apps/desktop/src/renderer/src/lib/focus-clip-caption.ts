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
const han = /^\p{Script=Han}+$/u
const ascii = /^[\x20-\x7e]+$/u
const negative = /尚未|无法|不要|没有|禁止|[不未没勿无]|\b(?:not|never|no|without|cannot|unable|\w+n['’]t)\b/iu
const failure = /失败|\bfailed\b/iu

/** Only elide shared words, never the qualification of the remaining phrase. */
export function distinctExcerpt(text: string, neighbor: string) {
  if (neighbor === text || text.length <= 4 || text[0] !== neighbor[0]) return text
  let start = 0
  for (const word of words.segment(text)) {
    if (!neighbor.startsWith(word.segment, word.index)) break
    start = word.index + word.segment.length
  }
  const remaining = text.slice(start).trimStart()
  const prefix = text.slice(0, start)
  return start >= 2 && remaining.length >= 2 && !negative.test(prefix) && !failure.test(prefix) ? remaining : text
}

// Every choice is a contiguous excerpt. Keep negation with its operand
// before considering an identifier, a name or a whole-word ending.
function candidates(text: string, distinct: boolean) {
  // Prefer the answer to a leading question. Never turn a standalone
  // question into an assertion by stripping its final punctuation.
  const answer = text.replace(/^[^。！？!?；;\n]*[?？]\s*/u, '') || text
  const phrase = answer.split(/[。！!；;\n]/u, 1)[0]!.trim() || answer
  const question = phrase.match(/^.*?[?？]/u)?.[0]
  if (question) return [question, question.slice(-1)]
  const qualifier = negative.exec(phrase)
  if (qualifier) {
    const end = qualifier.index + qualifier[0].length
    for (const word of words.segment(phrase)) {
      const through = word.index + word.segment.length
      if (word.isWordLike && through > end) return [phrase, phrase.slice(qualifier.index, through)]
    }
    return [phrase, qualifier[0]]
  }
  const failed = failure.exec(phrase)
  if (failed) return [phrase, failed[0]]
  if (distinct) {
    for (const word of words.segment(phrase)) {
      if (word.isWordLike) return [phrase, word.segment]
    }
  }
  const id = phrase.match(/(?:^|[^\p{L}\p{N}_])([A-Z][A-Z0-9]{1,4}|[A-Za-z]+\d+)(?![\p{L}\p{N}_])/u)?.[1]
  if (id) return [id]
  const parts = Array.from(words.segment(phrase)).filter(word => word.isWordLike)
  const last = parts.at(-1)
  if (!last) return [phrase]
  const named = parts.find(word => word.index && /^[A-Z][a-z]/u.test(word.segment))
  if (!han.test(last.segment)) return named ? [phrase, named.segment, last.segment] : [phrase, last.segment]

  // Prefer the longest whole-word suffix that fits. Keep a one-character
  // suffix with its stem (时间 + 轴), even when another word follows it.
  const choices = [last.segment]
  for (let i = parts.length - 2; i >= 0; i--) {
    const word = parts[i]!
    if (!han.test(word.segment) || word.index + word.segment.length !== parts[i + 1]!.index) break
    const previous = parts[i - 1]
    if (word.segment.length === 1 && previous && han.test(previous.segment) &&
        previous.index + previous.segment.length === word.index) {
      choices.push(previous.segment + word.segment)
      break
    }
    const suffix = phrase.slice(word.index, last.index + last.segment.length)
    if (suffix.length > budgets.short.han) break
    choices.push(suffix)
  }
  choices.push(phrase)
  return choices.reverse()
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
  if (qualifier && /\s/u.test(word) && qualifier.length <= limit) {
    return qualifier.length === limit ? qualifier : qualifier + '…'
  }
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
    plan = { text, distinct, choices: candidates(text, distinct), labels: {} }
    plans.set(clip, plan)
  }
  return plan.labels[fit] ??= fitLabel(plan.choices, fit)
}
