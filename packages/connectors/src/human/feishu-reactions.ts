import { AgentMuxError, parseContextMessageReactions, parseContextSignal, type ContextMessageReactions, type ContextSignal, type ContextSource } from '@agentmux/core'

// Preserve the exact native key even when two expressions have the same glyph.
const glyphs = new Map(Object.entries({
  OK: '👌', THUMBSUP: '👍', THANKS: '🙏', MUSCLE: '💪', FINGERHEART: '🫰', APPLAUSE: '👏', FISTBUMP: '🤜🤛', JIAYI: '➕1️⃣',
  DONE: '✅', SMILE: '🙂', BLUSH: '😊', LAUGH: '😂', SMIRK: '😏', LOL: '🤣', FACEPALM: '🤦', LOVE: '😍',
  WINK: '😉', PROUD: '😎', WITTY: '😜', SMART: '🤓', SCOWL: '😠', THINKING: '🤔', SOB: '😭', CRY: '😢',
  ERROR: '❌', TOASTED: '🥵', GLANCE: '👀', INNOCENTSMILE: '😇', JOYFUL: '😄', WOW: '😮', YEAH: '✌️',
  TEARS: '🥹', EMBARRASSED: '😳', KISS: '😘', SMOOCH: '😚', DROOL: '🤤', MONEY: '🤑', TEASE: '😝',
  CLAP: '👏', PRAISE: '🙌', SILENT: '😶', WAVE: '👋', WHAT: '🤷', FROWN: '☹️', SHY: '☺️', DIZZY: '😵',
  CHUCKLE: '🤭', WAIL: '😭', CRAZY: '🤪', WHIMPER: '🥺', HUG: '🤗', HUSKY: '🐶', SHHH: '🤫', SMUG: '😏',
  ANGRY: '😡', HAMMER: '🔨', SHOCKED: '😲', TERROR: '😱', PETRIFIED: '😨', SKULL: '💀', SWEAT: '😅',
  SPEECHLESS: '😶', SLEEP: '😴', DROWSY: '😪', YAWN: '🥱', SICK: '🤒', PUKE: '🤮', HEADSET: '🎧',
  EatingFood: '🍽️', MeMeMe: '🙋', Sigh: '😮‍💨', Typing: '⌨️', Lemon: '🍋', Get: '📨', LGTM: '👍', OnIt: '👀',
  OneSecond: '⏳', SALUTE: '🫡', SHAKE: '🤝', HIGHFIVE: '🙌', UPPERLEFT: '↖️', ThumbsDown: '👎', TONGUE: '😛',
  CALF: '🐮', BEAR: '🐻', BULL: '🐂', RAINBOWPUKE: '🤮', ROSE: '🌹', HEART: '❤️', PARTY: '🎉', LIPS: '💋',
  BEER: '🍺', CAKE: '🎂', GIFT: '🎁', CUCUMBER: '🥒', Drumstick: '🍗', Pepper: '🌶️', BubbleTea: '🧋', Coffee: '☕',
  Yes: '✅', No: '❌', CheckMark: '✔️', CrossMark: '❌', MinusOne: '➖1️⃣', Hundred: '💯', Pin: '📌', Alarm: '⏰',
  Loudspeaker: '📢', Trophy: '🏆', Fire: '🔥', BOMB: '💣', Music: '🎵', XmasTree: '🎄', Snowman: '☃️', FIREWORKS: '🎆',
  REDPACKET: '🧧', LUCK: '🍀', FIRECRACKER: '🧨', HEARTBROKEN: '💔', POOP: '💩', StatusFlashOfInspiration: '💡',
  Soccer: '⚽', Basketball: '🏀', StatusReading: '📖', StatusInFlight: '✈️', GeneralWorkFromHome: '🏠', StatusBus: '🚌',
  GeneralSun: '☀️', MoonRabbit: '🐇', Mooncake: '🥮', TV: '📺', Movie: '🎬', Pumpkin: '🎃', BeamingFace: '😁',
  Delighted: '😃', ColdSweat: '😰', FullMoonFace: '🌝', Partying: '🥳', ThanksFace: '🙏', SaluteFace: '🫡',
  Shrug: '🤷', ClownFace: '🤡', HappyDragon: '🐉', NOSEPICK: '👃', HAUGHTY: '😤', SLAP: '✋', SPITBLOOD: '😵',
  DULL: '😐', TRICK: '😜', ENOUGH: '✋', OBSESSED: '🤩', SHOWOFF: '😎', COMFORT: '🫂', STRIVE: '💪', XBLUSH: '😳',
  LOOKDOWN: '😒', BLUBBER: '😭', WRONGED: '🥺', BETRAYED: '💔', VRHeadset: '🥽', YouAreTheBest: '🏆', SLIGHT: '🙄',
  EYESCLOSED: '😌', RoarForYou: '📣', CANDIEDHAWS: '🍡', OKR: '🎯', AWESOMEN: '👍', XmasHat: '🎅', '2022': '🎊',
  FORTUNE: '🧧', StickyRiceBalls: '🍡', '18X': '🔞', CLEAVER: '🔪', GeneralDoNotDisturb: '🔕', Status_PrivateMessage: '💬',
  GeneralInMeetingBusy: '📅', GeneralBusinessTrip: '💼', StatusEnjoyLife: '🏖️', GeneralTravellingCar: '🚗',
  GeneralMoonRest: '🌙', JubilantRabbit: '🐰', GoGoGo: '🏃'
}))

type Authors = ReadonlyMap<string, string>
type Row = Record<string, unknown>
export type ReactionQuery = { queries: { message_id: string; page_token?: string }[]; page_size_per_message: number }
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)

function observation(messageId: string, self: string, summary?: Row, detail?: Row, authors?: Authors): ContextMessageReactions | undefined {
  const totals = new Map<string, number>(), mine = new Set<string>()
  if (summary) {
    if (!Array.isArray(summary.reaction_count) || summary.reaction_count.length > 32) return
    for (const group of summary.reaction_count) {
      if (!isRow(group) || typeof group.reaction_type !== 'string' || totals.has(group.reaction_type)) return
      const count = typeof group.count === 'string' && /^[1-9]\d*$/u.test(group.count) ? Number(group.count) : group.count
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) return
      totals.set(group.reaction_type, count)
    }
  }
  // A page of operators is only a sample. Without a summary it can establish
  // totals (including removal) only when the first page is explicitly complete.
  const items = detail?.message_reaction_items
  if (!summary && (detail?.has_more !== false || detail.page_token || !Array.isArray(items))) return
  if (!totals.size && summary && detail && (detail.has_more || detail.page_token ||
    items !== undefined && (!Array.isArray(items) || items.length))) return
  const seen = new Set<string>(), samples = new Map<string, Map<string, string>>()
  if (Array.isArray(items)) for (const item of items) {
    if (!isRow(item) || typeof item.emoji_type !== 'string') {
      if (summary) continue
      return
    }
    const key = item.emoji_type
    if (!summary) {
      if (typeof item.reaction_id !== 'string' || !item.reaction_id || seen.has(item.reaction_id)) return
      seen.add(item.reaction_id)
      totals.set(key, (totals.get(key) ?? 0) + 1)
    }
    const operator = item.operator
    if (!isRow(operator) || operator.operator_type !== 'user' || typeof operator.operator_id !== 'string') continue
    const id = operator.operator_id
    if (id === self) mine.add(key)
    // Only names already observed on this personal page. Never query a
    // directory or treat the operator sample as the population.
    const name = authors?.get(id)?.trim()
    if (!name || name.length > 128 || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name)) continue
    const sample = samples.get(key) ?? new Map<string, string>()
    if (sample.size < 8) sample.set(id, name)
    samples.set(key, sample)
  }
  try {
    return parseContextMessageReactions({ messageId, reactions: [...totals].map(([key, count]) => {
      const emoji = glyphs.get(key)
      const sample = samples.get(key)
      return { key, count, label: key, ...(emoji && { emoji }), ...(mine.has(key) && { self: true }),
        ...(sample && sample.size <= count && { names: [...sample.values()] }) }
    }) })
  } catch { return undefined }
}

function batch(data: Row, ids: string[], self: string, authors?: Authors): ContextMessageReactions[] {
  const requested = new Set(ids)
  const rejected = new Set<string>(), counts = new Map<string, Row>(), details = new Map<string, Row>()
  for (const [rows, index] of [[data.fail_msg_reaction_details, null], [data.success_msg_reaction_counts, counts],
    [data.success_msg_reaction_details, details]] as const) {
    if (rows === undefined) continue
    if (!Array.isArray(rows)) return []
    for (const row of rows) {
      if (!isRow(row) || typeof row.message_id !== 'string') return []
      const id = row.message_id
      if (!requested.has(id)) continue
      if (!index || index.has(id)) rejected.add(id)
      else index.set(id, row)
    }
  }
  const result: ContextMessageReactions[] = []
  for (const id of ids) {
    if (rejected.has(id)) continue
    const item = observation(id, self, counts.get(id), details.get(id), authors)
    if (item) result.push(item)
  }
  return result
}

type ReadBatch = (input: ReactionQuery) => Promise<Row>
const batchSize = 20
const waveSize = 3 * batchSize

export async function feishuReactions(messageIds: readonly string[], self: string, open: () => Promise<ReadBatch>,
  current: () => Promise<void>, signal: AbortSignal, authors?: Authors) {
  signal.throwIfAborted()
  const ids = [...new Set(messageIds.filter(id => typeof id === 'string' && /^om_[\w-]+$/u.test(id)))]
  const result: ContextMessageReactions[] = []
  if (!ids.length) return result
  await current()
  signal.throwIfAborted()
  const read = await open()
  // One verified account per observation. A normal 50-message page needs at
  // most three native reads. Reauthorize each and settle every started reader.
  let unavailable: AgentMuxError | undefined
  for (let start = 0; start < ids.length; start += waveSize) {
    const pages: Promise<ContextMessageReactions[]>[] = []
    for (let i = start; i < ids.length && i < start + waveSize; i += batchSize) {
      const page = ids.slice(i, i + batchSize)
      pages.push(read({ queries: page.map(message_id => ({ message_id })), page_size_per_message: 10 })
        .then(data => batch(data, page, self, authors)))
    }
    const replies = await Promise.allSettled(pages)
    signal.throwIfAborted()
    await current()
    signal.throwIfAborted()
    for (const reply of replies) {
      if (reply.status === 'fulfilled') result.push(...reply.value)
      else if (reply.reason instanceof AgentMuxError &&
        (reply.reason.code === 'FEISHU_CLI_READ_UNCONFIRMED' || reply.reason.code === 'FEISHU_CONTEXT_READ_UNCONFIRMED'))
        unavailable = reply.reason
      else throw reply.reason
    }
  }
  if (unavailable && !result.length) throw unavailable
  return result
}

function unconfirmed(): never {
  throw new AgentMuxError('The original reaction page was not confirmed. Retry the same source and message IDs.',
    'FEISHU_REACTION_PAGE_UNCONFIRMED')
}
const pageToken = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 4096 && !/[\p{Cc}]/u.test(value)

// Only native actions with an operator, action time and stable ID can become
// events. The personal display summary is intentionally never consulted.
export async function feishuReactionEvents(source: ContextSource, self: string, messageIds: readonly string[],
  cursor: string | null, open: () => Promise<ReadBatch>, current: () => Promise<void>, signal?: AbortSignal) {
  const ids = [...messageIds]
  if (!ids.length || ids.length > batchSize || new Set(ids).size !== ids.length ||
      !ids.every(id => /^om_[\w-]+$/u.test(id))) unconfirmed()
  const scope = [source.adapterId, source.accountId, source.channelId, ids]
  const encode = (pages: (string | null)[]) => JSON.stringify([...scope, pages])
  let pages: (string | null)[] | undefined
  if (cursor !== null) {
    let parsed: unknown
    try { parsed = JSON.parse(cursor) } catch { unconfirmed() }
    if (!Array.isArray(parsed)) unconfirmed()
    const tokens = parsed[4]
    if (!Array.isArray(tokens) || tokens.length !== ids.length || !tokens.some(pageToken) ||
        !tokens.every(token => token === null || pageToken(token)) || encode(tokens) !== cursor) unconfirmed()
    pages = tokens
  }
  const queries = ids.flatMap((message_id, i) => {
    const token = pages?.[i]
    return token === null ? [] : [{ message_id, ...(token && { page_token: token }) }]
  })
  signal?.throwIfAborted()
  await current()
  const read = await open()
  // One native batch and no more than 40 facts per Host page.
  const perMessage = Math.min(10, Math.floor(40 / queries.length))
  const response = await read({ queries, page_size_per_message: perMessage })
  await current()
  signal?.throwIfAborted()
  const details = response.success_msg_reaction_details ?? []
  const failures = response.fail_msg_reaction_details ?? []
  if (!Array.isArray(details) || !Array.isArray(failures) || details.length + failures.length !== queries.length) unconfirmed()
  const pending = new Set(queries.map(query => query.message_id))
  // A failure for one exact target cannot erase other native actions. Flag
  // incomplete observations so absence cannot be used as proof of removal.
  for (const row of failures) {
    if (!isRow(row) || typeof row.message_id !== 'string' || !pending.delete(row.message_id)) unconfirmed()
  }
  const next: (string | null)[] = ids.map(() => null)
  const events: ContextSignal[] = []
  const seen = new Set<string>()
  for (const row of details) {
    if (!isRow(row) || typeof row.message_id !== 'string' || !pending.delete(row.message_id) ||
        typeof row.has_more !== 'boolean' || !Array.isArray(row.message_reaction_items) ||
        row.message_reaction_items.length > perMessage) unconfirmed()
    const i = ids.indexOf(row.message_id)
    if (row.has_more) {
      if (!pageToken(row.page_token) || row.page_token === pages?.[i]) unconfirmed()
      next[i] = row.page_token
    }
    for (const item of row.message_reaction_items) {
      if (!isRow(item) || !isRow(item.operator) ||
          item.operator.operator_type !== 'user' && item.operator.operator_type !== 'app' ||
          typeof item.operator.operator_id !== 'string' || !item.operator.operator_id) unconfirmed()
      if (item.operator.operator_type !== 'user' || item.operator.operator_id !== self) continue
      const { reaction_id, action_time, emoji_type } = item
      if (typeof reaction_id !== 'string' || seen.has(reaction_id) ||
          typeof action_time !== 'string' || !/^[1-9]\d{12}$/u.test(action_time) || Number(action_time) > Date.now()) unconfirmed()
      seen.add(reaction_id)
      events.push(parseContextSignal({ id: reaction_id, parentId: row.message_id, senderId: self,
        at: Number(action_time), kind: 'other', text: '', automationEvent: 'reaction', automationKey: emoji_type }))
    }
  }
  const more = next.some(Boolean)
  return { events, cursor: more ? encode(next) : null, more,
    ...(failures.length && { automationWarning: 'Some original reactions could not be checked. Review message access.' }) }
}
