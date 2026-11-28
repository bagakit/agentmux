import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileUploadRevision } from '@agentmux/core/files'
import type { AgentSessionHistoryContentPart, AgentTimelineItem } from '@agentmux/core'
import type { ConversationSourceRecord } from '@agentmux/core/conversation'
import { conversationAdoptedImages } from '../src/lib/conversation-adopted-images.js'
import { encodeSelectedImageReference, expandComposerInput } from '../src/lib/composer-semantic-reference.js'

const path = posix.join(posix.sep, 'fixture', '.agentmux', 'pasted', 'selected.png'), token = '@' + path
const scope = { hostId: 'local', agentSessionId: 'image-reader' }, source = { providerId: 'codex', nativeSessionId: 'thread' }
const key = { kind: 'prompt' as const, agentSessionId: scope.agentSessionId, expectedRun: { runId: 'run' }, submissionId: 'submitted' }
const revision = (text: string) => fileUploadRevision(new TextEncoder().encode(text))

function sample(text = '图前 ' + token + ' 图后', bodyRevision = revision(text)) {
  const image = { mimeType: 'image/png', byteLength: 3, revision: revision('png') }
  const selected: AgentTimelineItem = { id: 'captured', kind: 'user_message', source: 'user', agentSessionId: scope.agentSessionId,
    status: 'complete', publicContent: 'confirmed', authorHuman: true, title: 'Upload', content: text, createdAt: 1, updatedAt: 1, inputRef: key,
    inputImages: [{ observation: 'confirmed', start: text.indexOf(token), end: text.indexOf(token) + token.length, bodyRevision,
      upload: { ...scope, ...image, expectedRun: key.expectedRun, operationId: 'original-upload', name: 'selected.png' } }] }
  const parts: AgentSessionHistoryContentPart[] = [{kind:'text',text}, {kind:'resource',resourceType:'image',reference:'opaque:original-image'}]
  const native: ConversationSourceRecord = { id: 'native', revision: 'original', order: {kind:'native-page',source,indexInPage:0},
    reference: {...scope, source:{kind:'native',...source,recordId:'native'}}, original:{kind:'native',item:{id:'native',kind:'user-message',turnId:'turn',contentParts:parts,
      conversation:{adoptedInput:{key},nativeInput:{source,semanticItemId:'native',turnId:'turn',clientCorrelation:'correlation',images:[image]}}}} }
  const captured: ConversationSourceRecord = { id: 'captured', revision: 'original', order:{kind:'captured-window',revision:1,indexInWindow:0},
    reference: {...scope,source:{kind:'captured',recordId:'captured'}}, original:{kind:'captured',item:selected} }
  return { parts, native, captured, selected }
}

describe('the selected upload inside one adopted native message', () => {
  it('uses the native resource at its frozen token without changing the original text or attachment parts', () => {
    const {parts,native,captured,selected}=sample()
    expect(conversationAdoptedImages([native,captured],'native',parts)?.parts.get(path)).toEqual({part:parts[1],index:1})
    parts[0] = { kind: 'text', text: '图前 [Image 1] 图后' }
    expect(conversationAdoptedImages([native, captured], 'native', parts)).toMatchObject({ body: selected.content })
    expect(parts[0]).toMatchObject({ text: '图前 [Image 1] 图后' })
    expect(parts).toHaveLength(2)
  })
  it('places a pasted attachment at the token when the composer froze its trailing separator', () => {
    const upload = sample().selected.inputImages![0]!.upload
    const frozen = expandComposerInput(encodeSelectedImageReference(token + ' ', upload) + ' 说明')
    const { parts, native, captured, selected } = sample(frozen.text)
    selected.inputImages = frozen.inputImages.map(image => ({ ...image, observation: 'confirmed' }))
    expect(conversationAdoptedImages([native, captured], 'native', parts)?.parts.get(path)).toEqual({ part: parts[1], index: 1 })
    expect(parts[0]).toMatchObject({ text: token + '  说明' })
    selected.inputImages[0]!.end = frozen.text.length
    expect(conversationAdoptedImages([native, captured], 'native', parts)).toBeUndefined()
  })
  it('leaves a different input, changed upload bytes, changed text revision or missing original separate', () => {
    const {parts,native,captured,selected}=sample()
    expect(conversationAdoptedImages([native],'native',parts)).toBeUndefined()
    expect(conversationAdoptedImages([native,captured],'another-native',parts)).toBeUndefined()
    const frozen = selected.inputImages![0]!
    frozen.upload.revision = revision('different bytes')
    expect(conversationAdoptedImages([native,captured],'native',parts)).toBeUndefined()
    frozen.upload.revision = revision('png')
    selected.inputRef = {...key,submissionId:'other-operation'}
    expect(conversationAdoptedImages([native,captured],'native',parts)).toBeUndefined()
    const stale=sample(undefined,revision('old body'))
    expect(conversationAdoptedImages([stale.native,stale.captured],'native',stale.parts)).toBeUndefined()
  })
  it.each(['重复 '+token+' '+token,'```text\n'+token+'\n```','['+token+'](https://example.test/original)'])('keeps a resource whose text has no single rendered thumbnail',text=>{
    const {parts,native,captured}=sample(text)
    expect(conversationAdoptedImages([native,captured],'native',parts)).toBeUndefined()
  })
})
