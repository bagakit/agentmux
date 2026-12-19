import { createRoot } from 'react-dom/client'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { UserContextResultMap, UserContextParamsMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../../../src/shared/contracts'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { HumanContextSurface } from '../../../src/renderer/src/components/human-context/HumanContextSurface'
import { SurfaceSwitch } from '../../../src/renderer/src/components/TopRowChrome'
import { SettingsNavigation } from '../../../src/renderer/src/components/SettingsNavigation'
import { projectedText } from '../../../src/renderer/src/components/human-context/MessageContent'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import '../../../src/renderer/src/styles/index.css'

const config = await api.config.get()
useAppStore.setState({ config, sessions: [] })
mountThemeRuntime(window, config.appearance)
const calls: string[] = []
const account = { adapterId: 'feishu', accountId: 'ou_local' }
const source = { ...account, channelId: 'oc_launch' }
const base = { canReadRichHistory:true, canPreviewImages:true, enabled: true, retention: 'full', revision: 'v1', issue: null, more: false, coverage: 'unknown', range: null } as const
const now = Date.now()
const texts = ['I added a second option for the launch date.', 'Do we have the final copy?', 'Yes, the copy is ready.',
  'The release is confirmed for Friday. Please keep the support team in the loop.', 'Thanks. I’ll update the release notes today.']
const events = texts.map((text, i) => ({ id: 'message-' + i, at: now - (6 - i) * 300000, sequence: i + 6, truncated: false,
  kind: 'text' as const, text, senderId: ['Maya', 'ou_local', 'Leo', 'Maya', 'ou_local'][i]!,
  ...((i === 1 || i === 2) && { parentId: 'message-0', threadId: 'discussion' }),
  ...(i === 3 && { hooks: [{ receiptId: 48, subscriptionId: 'launch-updates', at: now - 815000, event: 'group' as const, status: 'completed' as const }] }) })).reverse()
// Higher sequences on the older page reproduce a late historical import.
const notes = [
  'I’ll add that to the next round of interviews.',
  'Maya, could you share the recording from the customer interviews?',
  'We have two more interviews on the calendar.',
  'Are the interviews still scheduled for Friday?',
  'Let’s review the interviews together after lunch.',
  'I sorted the notes from our interviews by team.',
  'The interviews helped us narrow down the problem.',
  'We can offer captions during the interviews.',
  'The participants from the first interviews have replied.',
  'The next interviews will focus on new accounts.'
]
const research = Array.from({ length: 40 }, (_, index) => ({
  id: 'research-' + index, at: now - 6200000 - index * 360000, sequence: index < 20 ? 60 - index : 120 - index,
  text: index === 0 ? 'Three interviews scheduled for Thursday' : [
    'The new filter is easier to find, especially when working with several teams.',
    'Can we include the feedback from the mobile session?',
    'I put the notes and follow-up questions in the research folder.',
    notes[Math.floor(index / 4)]!
  ][index % 4]!, kind: 'text' as const, truncated: false, senderId: ['Maya', 'Alex', 'Leo'][index % 3]!
}))
const older = Array.from({length:120},(_,i) => ({
  ...research[i%research.length]!, at:research.at(-1)!.at-(i+1)*360000, id:'older-'+i, sequence:400-i
}))
let long = false
const details = { adapterId: 'feishu-cli', accountId: 'tenant:project-studio:research-team:desktop:ou_11111111111111111111111111111111',
  channelId: 'oc_design_123456789abcdef123456789abcdef' }
const savedSpan = { earliestAt: now - 1800000, latestAt: now - 600000 }
// Synthetic local images exercise the normal pixel and Content Security Policy paths.
function sample(width: number, height: number, color: string, word: string, scale = 1) {
  const canvas = document.createElement('canvas')
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  const fill = ctx.createLinearGradient(0, 0, width, height)
  fill.addColorStop(0, color)
  fill.addColorStop(1, '#19384b')
  ctx.fillStyle = fill
  ctx.fillRect(0, 0, width, height)
  ctx.textAlign = 'center'
  ctx.fillStyle = 'white'
  ctx.font = 'bold ' + (width === height ? 36 : 62) + 'px sans-serif'
  ctx.fillText(word, width / 2, height / 2 + 10)
  return canvas.toDataURL()
}
function poster(resourceId: string, name: string, color: string, title: string) {
  return { resourceId, name, original: sample(760, 310, color, title), preview: sample(760, 310, color, title, 0.3) }
}
const posters = [
  poster('img_dawn', 'Dawn.png', '#d76c44', 'DAWN'),
  poster('img_poster', 'Spring.png', '#7687f6', 'SPRING  /  26'),
  poster('img_dusk', 'Dusk.png', '#1c9484', 'DUSK')
]
const art = posters[1]!.original
const design = { ...base, avatarDataUrl: sample(64,64,'#ee9369','✦'), selfSenderId: 'ou_11111111111111111111111111111111', source: details, collectedAt: now, displayName: '设计共创 · Design studio',
  savedSpan: { earliestAt: events[0]!.at - 60000, latestAt: events[0]!.at } }
const original = { ...events[0]!, senderId: design.selfSenderId, text: '上周讨论的海报已经定稿，今晚可以看成品。', sequence: 4 }
const withheld = { ...original, retained: 'metadata' as const, text: '' }
const previous = [1, 2].map(index => ({ ...withheld, id: 'design-' + index,
  ...(index === 1 && { senderId: 'ou_456' }), sequence: withheld.sequence - index, at: withheld.at - 30000 * index }))
const series = {
  id: 'design-series', kind: 'post' as const, senderId: 'ou_456', senderName: 'Jane', at: previous[1]!.at,
  text: 'Here are the three posters for the spring campaign. The opening panel uses a warm orange gradient. ' +
    'The central panel carries the campaign title and the last panel closes the sequence in green. ' +
    'Please check the contrast of the lettering across all three before we send them to print.',
  resources: posters.map(image => image.resourceId)
}
const shortened = { ...series, sequence: 2, truncated: true, text: series.text.slice(0, 240) }
let full = false
let pending: { from: number; to: number } | undefined
const recovered = [original, { ...previous[0]!, retained: undefined, senderId: 'ou_456', senderName: 'Jane', kind: 'post',
  text: '{"content":[]}', resources: ['img_poster', 'file_brief'], parts: [
    { kind: 'text', format:'markdown', text: '这是**修订后**的主视觉。' }, { kind: 'link', href: 'https://example.org/brief', text: '设计说明' },
    { kind:'table', header:['版本','审核'], rows:[['主视觉','通过'],['封面','复核中']] },
    { kind: 'image', resourceId: 'img_poster' }, { kind: 'file', resourceId: 'file_brief', name: 'Brief.pdf' }
  ] }, { ...previous[1]!, retained: undefined, text: '今天可以同步一下新版本吗？' }]
const failed = () => ({ ...design, revision: 'retry', range: pending, coverage: 'partial' as const, issue: 'Message page unavailable. Retry this page to resume your import.' })
let topicImported = false
let imported = false
const rows: UserContextResultMap['context.sources']['sources'] = [
  { ...base, canCollectTopic:true, avatarDataUrl: sample(64,64,'#69c4af','↗'), selfSenderId: account.accountId, source, savedSpan, collectedAt: now, continuous: true, latest: events[0]!, displayName: 'Launch planning' },
  { ...base, source: { adapterId:'slack', accountId:'Workspace A', channelId:'C103' }, collectedAt: now, displayName: 'Research',
    latest: research[0]! },
  { ...design, retention: 'metadata', latest: withheld },
  { ...base, source: { ...account, adapterId:'feishu-docx', channelId:'DocRoadmap' }, collectedAt: now, displayName: 'Roadmap',
    retention: 'metadata', latest: { ...events[0]!, text: '', kind: 'document', sequence: 1, at: now - 86400000 } }
]
const savedPage = Array.from({ length: 50 }, (_, i) => ({ ...base, collectedAt: null,
  source: { ...account, channelId: 'oc_archive_' + i }, displayName: 'Planning ' + (i + 1) }))
let paged = false
let native: UserContextResultMap['context.history']['events'] | undefined
let collected = false
let mixed = false
type PosterRead = 'preview' | 'original'
let posterReads: Map<PosterRead, (failure?: string) => void> | undefined
let galleryReads: { resourceId: string; purpose: PosterRead }[] | undefined
const other = { ...base, source: { ...account, channelId: 'oc_new' }, displayName: 'New conversation', collectedAt: null }
const second = { ...events[0]!, text: 'First import', sequence: 11, senderId: 'Leo' }
const newlySaved = { ...other, revision: 'v2', collectedAt: now, savedSpan: { earliestAt: second.at, latestAt: second.at } }
let rejectEarlier: ((cause: Error) => void) | undefined
let holdEarlier = false
api.userContext.call = async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
  calls.push(method)
  let data: unknown
  if (method === 'context.sources') {
    const sources = collected ? [{ ...newlySaved, latest: second }, ...rows] : rows
    const list = sources.map(row => row.source.channelId === details.channelId && full ?
      pending ? { ...failed(), latest: withheld } : { ...design, latest: imported ? original : withheld, revision: imported ? 'v3' : 'v2' } : row)
    if (native) {
      if (!('previews' in input) || !input.previews || input.rich !== 'detailed') throw Error('Expected detailed directory previews')
      const { parts, mentions, resources, ...latest } = native[0]!
      const caption = projectedText(parts!).replace(/\s+/gu, ' ').trim()
      data = {sources:[{...rows[0],canReadRichHistory:'detailed',
        latest:{...latest,text:caption.slice(0,240),truncated:caption.length > 240,projected:true},
        savedSpan:{earliestAt:native[2]!.at,latestAt:latest.at} }],next:null}
    }
    else if (paged && !('source' in input) && !('after' in input)) data = { sources: savedPage, next: savedPage.at(-1)!.source }
    else data = { sources: 'source' in input ? list.filter(item => item.source.channelId === input.source?.channelId) : list, next: null }
  }
  else if (method === 'context.history' && native) {
    if (!('rich' in input) || input.rich !== 'detailed') throw Error('The source format did not reach history')
    const references = 'referencesOf' in input
    if (references && input.referencesOf !== native[0]!.sequence) throw Error('Wrong current reply')
    data = { source, next:null, events:references ? [native[0],native[2]] : native.slice(0,2),
      people:[{senderId:native[0]!.senderId,name:'Maya Lin',alternateName:'林晓',jobTitle:'Visual designer',observedAt:now}] }
  }
  else if (native && method === 'context.resource' && 'resourceId' in input) {
    if (input.sequence !== native[2]!.sequence || input.resourceId !== 'img_poster' || input.purpose !== 'preview' ||
        input.source.channelId !== source.channelId || input.source.accountId !== source.accountId ||
        input.source.adapterId !== source.adapterId) throw Error('Expected the referenced thumbnail')
    data = {...input,mimeType:'image/png',base64:posters[1]!.preview.split(',')[1]}
  }
  else if (galleryReads && 'source' in input && input.source?.channelId === details.channelId) {
    if (input.source.adapterId !== details.adapterId || input.source.accountId !== details.accountId) throw Error('Wrong poster source')
    if (method === 'context.history') data = { source: details, next: null, events: [original, shortened] }
    else if (method === 'context.item' && 'sequence' in input && input.sequence === shortened.sequence && 'rich' in input && input.rich === true) {
      data = { source: details, sequence: input.sequence, event: series, parts: [
        { kind: 'text', text: series.text }, ...posters.map(({ resourceId, name }) => ({ kind: 'image', resourceId, name }))
      ] }
    } else if (method === 'context.resource' && 'resourceId' in input && input.sequence === shortened.sequence) {
      const image = posters.find(poster => poster.resourceId === input.resourceId)
      if (!image) throw Error('Unknown poster')
      const purpose = input.purpose ?? 'original'
      galleryReads.push({ resourceId: input.resourceId, purpose })
      data = { ...input, mimeType: 'image/png', base64: image[purpose].split(',')[1] }
    } else throw Error('Unexpected gallery request ' + method)
  }
  else if (method === 'context.history' && 'source' in input && input.source?.channelId === 'C103') {
    if (!('order' in input) || input.order !== 'sent' || !('recent' in input) || !input.recent) throw Error('Expected sent order')
    const entries = long ? research.concat(older) : research
    const offset = input.anchor !== undefined ? Math.max(0,entries.findIndex(row=>row.sequence===input.anchor)-10) :
      input.after === undefined ? 0 : entries.findIndex(row=>row.sequence===input.after && row.at===input.beforeAt)+1
    if (input.after !== undefined && !offset) throw Error('Invalid time cursor')
    if (input.after !== undefined && holdEarlier) {
      holdEarlier = false
      await new Promise<never>((_, reject) => { rejectEarlier = reject })
    }
    const selected = entries.slice(offset,offset+20)
    data = {source:input.source,events:selected,next:offset+20 < entries.length ? selected.at(-1)!.sequence : null}
  }
  else if (method === 'context.history' && 'topicId' in input && input.topicId === 'discussion') {
    data = {source, next:null,events:[...(topicImported ? [{...events[2],id:'remote',sequence:11,at:now-750000,text:'I will share the final version with support.'}] : []), events[2],events[3]]}
  }
  else if (method === 'context.history' && 'source' in input && input.source) data = { source: input.source, next: null,
    ...('rich' in input && input.rich && input.source.channelId === 'oc_launch' && {
      people:[{senderId:'Maya', name:paged ? 'Maya Chen · 国际产品体验与本地化 InternationalProductExperienceAndLocalization' : 'Maya', observedAt:now, avatarDataUrl:sample(60,60,'#d17858','M')}]
    }),
    events: input.source.channelId === 'oc_launch' ? events : input.source.channelId === details.channelId
      ? mixed ? [original, ...previous] : imported ? recovered : [withheld, ...previous]
      : collected && input.source.channelId === 'oc_new' ? [second] : [] }
  else if (method === 'context.accounts' && 'adapterId' in input) {
    if (input.adapterId !== account.adapterId)
      return new Promise<UserContextResultMap[M]>(() => {})
    data = { adapterId: account.adapterId, accountIds: [], hasDefault: true, custom: false }
  } else if (method === 'context.account') data = account
  else if (method === 'context.connectors') data = { connectors: [{ adapterId: 'feishu', identity:'human', capabilities:['account','discover','history'] }] }
  else if (method === 'context.discover') data = { ...account, conversations:[{ channelId: 'oc_new', name:'New conversation' }], next:null }
  else if (method === 'context.source' && 'source' in input && input.source?.channelId === details.channelId) {
    if (!('retention' in input) || input.retention !== 'full' || !('expectedRevision' in input) || input.expectedRevision !== 'v1')
      throw Error('Expected review of the original metadata source')
    full = true
    data = { ...design, revision: 'v2' }
  } else if (method === 'context.collect' && 'source' in input && input.source?.channelId === details.channelId) {
    if (pending) {
      if ('range' in input || !('expectedRevision' in input) || input.expectedRevision !== 'retry') throw Error('Expected original page')
      imported = true
      data = { ...design, revision: 'v3', range: pending, page: { received: 3, written: 3 } }
      pending = undefined
    } else {
      if (!full || !('range' in input) || !input.range || input.range.to - input.range.from !== 604800000 ||
        !('expectedRevision' in input) || input.expectedRevision !== 'v2') throw Error('Expected an explicit week using the new revision')
      pending = input.range
      data = failed()
    }
  } else if (method === 'context.resource' && 'resourceId' in input && input.resourceId === 'img_poster' &&
    input.source.channelId === details.channelId && input.sequence === 3) {
    const reads = posterReads
    if (reads) {
      const purpose = input.purpose ?? 'original'
      if (reads.has(purpose)) throw Error('Duplicate poster request')
      await new Promise<void>((resolve, reject) => {
        reads.set(purpose, failure => failure ? reject(Error(failure)) : resolve())
      })
    }
    data = { ...input, mimeType: 'image/png', base64: art.split(',')[1] }
  } else if (method === 'context.resource' && 'resourceId' in input && input.resourceId === 'file_brief' &&
    input.source.channelId === details.channelId && input.sequence === 3) {
    data = { ...input, mimeType: 'application/octet-stream', base64: btoa('Synthetic brief') }
  } else if (method === 'context.source') data = other
  else if (method === 'context.collect' && 'topic' in input && input.topic) {
    if (input.expectedRevision !== 'v1' || input.topic.anchor !== 7 || input.source.channelId !== source.channelId)
      throw Error('Unexpected topic request')
    topicImported = true
    data = {...base,source,canCollectTopic:true,collectedAt:now,topicPage:{anchor:7,received:3,written:1,more:false}}
  }
  else if (method === 'context.collect') {
    collected = true
    data = { ...newlySaved, page: { received: 1, written: 1 } }
  } else throw Error('Unexpected operation ' + method)
  return structuredClone(data) as UserContextResultMap[M]
}
const proof = { calls, extend() {long=true}, delayNextRead() { holdEarlier = true },
  failRead() { rejectEarlier?.(Error('Could not read earlier messages.')); rejectEarlier = undefined },
  errors: [] as string[], reset(paginate = false, sample?: typeof native) {
    if (posterReads?.size) throw Error('Unfinished poster request')
    posterReads = undefined
    galleryReads = undefined
    native = sample; paged = paginate; topicImported=false; long=false;calls.length = 0; pending = undefined; mixed = false; collected = false; full = false; imported = false; render(++generation)
  },
  get galleryReads() { return galleryReads },
  resetPosters(gallery = false) {
    proof.reset()
    full = true
    imported = true
    if (gallery) galleryReads = []
    else posterReads = new Map()
  },
  finishPoster(purpose: PosterRead, failure?: string) {
    const finish = posterReads?.get(purpose)
    if (!finish) throw Error('Missing poster request for ' + purpose)
    posterReads!.delete(purpose)
    finish(failure)
  },
  showMixedHistory() { mixed = true },
  theme(appAppearance: 'light' | 'dark') { updateThemeSelection({ ...config.appearance, appAppearance }) } }
Object.assign(window, { inboxProof: proof })
window.addEventListener('error', event => proof.errors.push(event.message))
window.addEventListener('unhandledrejection', event => proof.errors.push(String(event.reason)))
const root = createRoot(document.getElementById('root')!)
let generation = 0
function unexpected(): never { throw Error('Unexpected navigation') }
function render(key: number) {
  root.render(<DesktopClientUiProvider>
    <SettingsNavigation.Provider value={{ open: unexpected, openToolkit: unexpected, openHost: unexpected, openChannel: unexpected,
      channelEntries: [], channelPresentation: unexpected, openMoteConnection: unexpected, chooseAgent: unexpected }}>
      <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
        <HumanContextSurface key={key} />
        <footer className="window-status-bar"><div className="window-status-bar__surface-switch"><SurfaceSwitch /></div></footer>
      </div>
    </SettingsNavigation.Provider>
  </DesktopClientUiProvider>)
}
render(generation)
