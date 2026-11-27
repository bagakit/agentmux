import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { preparePublicUserProfile } from '../../../apps/host/src/public-author-profile.js'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { readFile, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { crc32 } from 'node:zlib'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentInputJournalEntry } from '../src/agent-input-wait.js'
import { AgentMuxStorageRecovery } from '../src/storage-recovery.js'
import { parseAgentInputMailboxItem } from '../src/agent-input-mailbox-codec.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { hostedTestOwner } from './helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
function largePng(character = 'x'): string {
  const original = Buffer.from(png, 'base64')
  const payload = Buffer.from('Comment\0' + character.repeat(12_288))
  const chunk = Buffer.alloc(payload.length + 12)
  chunk.writeUInt32BE(payload.length)
  chunk.write('tEXt', 4)
  payload.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return Buffer.concat([original.subarray(0, -12), chunk, original.subarray(-12)]).toString('base64')
}
async function fixture(data = png) {
  const h = await rpcOwnerFixture(['recipient','other'], { AgentMuxClient, AgentMuxFileAgentSessionStore }); cleanup.push(h.close)
  h.inner.connected = false; h.inner.kernel.isConnected = () => false
  const profile = preparePublicUserProfile({ displayName: 'Original person', avatar: 'data:image/png;base64,' + data })!
  const input = { agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, operationId: 'profile-input', prompt: 'Original human words',
    admissionIntent: { kind: 'manual-actor' as const }, execution: 'immediate' as const, authorHuman: true, authorProfile: profile, sourceChannel: 'message-tool' as const }
  const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: input.expectedRun, submissionId: input.operationId }
  return { ...h, profile, input, key }
}

it('writes repeated large avatars once, retains inline records and serves their exact original resources', async () => {
  const avatar = largePng(), h = await fixture(avatar), path = join(h.root, 'messages.ndjson')
  const queue = new DurableAgentMuxMessageQueue(path)
  await h.client.submitAgentPrompt(h.input)
  const [original] = await queue.readJournal()
  expect(original).toMatchObject({ kind: 'input-intent', intent: { source: { authorProfile: h.profile } } })
  const before = new DatabaseSync(path)
  try {
    // Seed the exact pre-upgrade SQLite representation. Its other indexes and original key remain real.
    before.prepare('UPDATE records SET json=? WHERE sequence=?').run(JSON.stringify(original), original!.sequence)
    before.exec('DROP TABLE IF EXISTS input_author_avatars')
  } finally { before.close() }

  const profiles = Array.from({ length: 16 }, (_, index) => ({ ...h.profile, name: `Person ${index}` }))
  for (const [index, authorProfile] of profiles.entries()) {
    await h.client.submitAgentPrompt({ ...h.input, operationId: `compact-${index}`, authorProfile })
  }

  const reopened = new DurableAgentMuxMessageQueue(path)
  const logical = (await reopened.readJournal()).filter(record => record.kind === 'input-intent')
  const compact = logical.slice(1)
  expect(logical[0]).toEqual(original)
  expect(compact.map(record => record.intent.source.kind === 'prompt' && record.intent.source.authorProfile?.name)).toEqual(profiles.map(profile => profile.name))
  expect(compact.filter(record => record.intent.source.kind === 'prompt' && record.intent.source.authorProfile?.avatar?.dataBase64 === avatar)).toHaveLength(profiles.length)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    expect(db.prepare('SELECT json FROM records WHERE sequence=?').get(original!.sequence)?.json).toBe(JSON.stringify(original))
    const payloads = db.prepare("SELECT json FROM records WHERE sequence>? AND json_extract(json,'$.kind')='input-intent' ORDER BY sequence").all(original!.sequence).map(row => String(row.json))
    expect(payloads).toHaveLength(profiles.length)
    expect(payloads.filter(json => json.includes(avatar))).toHaveLength(0)
    expect(db.prepare('SELECT revision, length(bytes) AS size FROM input_author_avatars').all()).toEqual([
      { revision: h.profile.avatar!.revision, size: h.profile.avatar!.byteLength }
    ])
    expect(payloads.map(json => JSON.parse(json).intent.source.authorProfile)).toEqual(profiles.map(({ name }) => ({ name })))
    const storedBytes = payloads.reduce((sum, json) => sum + Buffer.byteLength(json), h.profile.avatar!.byteLength)
    const inlineBytes = compact.reduce((sum, record) => sum + Buffer.byteLength(JSON.stringify(record)), 0)
    expect(storedBytes).toBeLessThan(inlineBytes / 10)
  } finally { db.close() }

  const rpc = new AgentMuxRpcService({ coreClients: h.coreClients })
  for (const key of [h.key, { ...h.key, submissionId: 'compact-15' }]) {
    const request = { key, purpose: 'author-avatar', index: 0, revision: h.profile.avatar!.revision, maxBytes: 20_000 }
    expect(await rpc.call('agent.input.resource', request, { principal: { kind: 'user', id: 'original-person' } })).toMatchObject({ status: 'available', dataBase64: avatar })
  }
  expect(await h.client.readAgentInputMailbox({ agentSessionId: 'recipient', limit: 1 })).toMatchObject({ items: [{ kind: 'item', item: {
    kind: 'controlled', intent: { key: { submissionId: 'compact-15' }, source: { prompt: h.input.prompt, authorProfile: profiles[15] } }
  } }] })
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})

it('restores the original avatar and requires its exact bytes for a repeated restore', async () => {
  const avatar = largePng(), h = await fixture(avatar), path = join(h.root, 'messages.ndjson')
  const queue = new DurableAgentMuxMessageQueue(path)
  const save = (key: typeof h.key, authorProfile: typeof h.profile) => queue.savePromptInput({
    key, admissionIntent: { kind: 'manual-actor', expectedRun: h.key.expectedRun }, execution: 'immediate',
    environment: { providerId: 'codex', executorId: 'codex' },
    source: { kind: 'prompt', authorHuman: true, prompt: h.input.prompt, authorProfile }
  })
  await save(h.key, h.profile)
  const cut = await queue.storageRecoverySource().capture(join(h.root, 'profile-cut'))
  expect(cut.gaps).toEqual([])
  const journal = cut.members.find(member => member.id === 'journal')!, mutex = cut.members.find(member => member.id === 'mutex')!
  const prepared = await queue.prepareRecoveryRestore({ sourcePath: journal.file, sourceMutexPath: mutex.file,
    stagingPath: join(h.root, 'profile-restore'), operationId: 'original-profile-restore', expectedIncarnation: JSON.parse(cut.revision)[0] })
  const member = { ...journal, file: prepared.file, sha256: createHash('sha256').update(await readFile(prepared.file)).digest('hex'),
    operationId: prepared.operationId, originalSHA256: prepared.sourceSHA256 }
  await rename(path, path + '.lost')
  expect(await queue.restoreRecoveryMember(member)).toBe('restored')
  const request = { key: h.key, purpose: 'author-avatar' as const, index: 0, revision: h.profile.avatar!.revision, maxBytes: 20_000 }
  expect(await h.client.readAgentInputResource(request)).toMatchObject({ status: 'available', dataBase64: avatar })

  const another = preparePublicUserProfile({ displayName: 'Later person', avatar: 'data:image/png;base64,' + largePng('y') })!
  const newer = { ...h.key, submissionId: 'independent-after-restore' }
  await save(newer, another)
  expect(await queue.restoreRecoveryMember(member)).toBe('same')
  const tampered = new DatabaseSync(path)
  try {
    expect(tampered.prepare('UPDATE input_author_avatars SET bytes=zeroblob(length(bytes)) WHERE revision=?').run(request.revision).changes).toBe(1)
  } finally { tampered.close() }
  expect(await queue.restoreRecoveryMember(member)).toBe('conflict')
  expect(await h.client.readAgentInputResource(request)).toMatchObject({ status: 'unavailable', code: 'INPUT_AUTHOR_AVATAR_UNAVAILABLE' })
  const mailbox = await h.client.readAgentInputMailbox({ agentSessionId: 'recipient' })
  expect(mailbox.items[1]).toMatchObject({ kind: 'item', item: { intent: { key: h.key,
    source: { authorHuman: true, authorProfile: { name: h.profile.name }, prompt: h.input.prompt } } } })
  expect(await h.client.readAgentInputResource({ ...request, key: newer, revision: another.avatar!.revision }))
    .toMatchObject({ status: 'available', dataBase64: another.avatar!.dataBase64 })
  const inline = { ...h.key, submissionId: 'another-input-with-same-avatar' }
  // A bad shared BLOB cannot take a later producer's valid original bytes away.
  await save(inline, h.profile)
  const missing = new DatabaseSync(path)
  try {
    expect(missing.prepare('DELETE FROM input_author_avatars WHERE revision=?').run(request.revision).changes).toBe(1)
  } finally { missing.close() }
  expect(await queue.restoreRecoveryMember(member)).toBe('conflict')
  expect(await h.client.readAgentInputResource({ ...request, key: inline })).toMatchObject({ status: 'available', dataBase64: avatar })
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})
it.each(['missing row', 'wrong bytes', 'missing table'] as const)('retains the last complete recovery point when a shared input avatar has %s', async damage => {
  const h = await fixture(largePng()), path = join(h.root, 'messages.ndjson')
  const queue = new DurableAgentMuxMessageQueue(path), source = queue.storageRecoverySource()
  const recovery = new AgentMuxStorageRecovery(join(h.root, 'recovery'), 'original-runtime', [source], 1)
  cleanup.push(() => recovery.dispose())
  const small = preparePublicUserProfile({ displayName: 'Independent author', avatar: 'data:image/png;base64,' + png })!
  const entries: AgentInputJournalEntry[] = []
  for (const [index, authorProfile] of [h.profile, h.profile, small].entries()) {
    const key = { ...h.key, submissionId: 'avatar-' + index }
    const entry = await queue.savePromptInput({ key, admissionIntent: { kind: 'manual-actor', expectedRun: key.expectedRun }, execution: 'immediate',
      environment: { providerId: 'codex', executorId: 'codex' }, source: { kind: 'prompt', authorHuman: true, prompt: 'Original words ' + index, authorProfile } })
    expect(entry).not.toBeNull()
    entries.push(entry!)
  }
  const complete = await recovery.capture()
  expect(complete.gaps).toEqual([])
  const db = new DatabaseSync(path)
  try {
    const revision = h.profile.avatar!.revision
    expect(db.prepare("SELECT count(*) AS n FROM records WHERE json_extract(json, '$.authorAvatar.revision')=?").get(revision)?.n).toBe(2)
    if (damage === 'missing table') db.exec('DROP TABLE input_author_avatars')
    else expect(db.prepare(damage === 'missing row' ? 'DELETE FROM input_author_avatars WHERE revision=?'
      : 'UPDATE input_author_avatars SET bytes=zeroblob(length(bytes)) WHERE revision=?').run(revision).changes).toBe(1)
    expect(db.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok')
  } finally { db.close() }

  const partial = await recovery.capture()
  expect(partial.gaps).toContainEqual({ sourceId: source.id, memberId: 'journal', code: 'RECOVERY_MESSAGE_PAYLOAD_UNAVAILABLE' })
  const prepare = async (generationId: string) => {
    const { manifest } = await recovery.readManifest(generationId, true)
    const captured = manifest.sources.find(value => value.id === source.id)!
    const journal = captured.members.find(member => member.id === 'journal')!, mutex = captured.members.find(member => member.id === 'mutex')!
    expect([journal.target, mutex.target]).toEqual([path, path + '.mutex.sqlite'])
    const prepared = await queue.prepareRecoveryRestore({ sourcePath: recovery.blobPath(journal.sha256), sourceMutexPath: recovery.blobPath(mutex.sha256),
      stagingPath: join(h.root, 'stage-' + generationId), operationId: generationId, expectedIncarnation: JSON.parse(captured.revision)[0] })
    return { ...journal, file: prepared.file, sha256: createHash('sha256').update(await readFile(prepared.file)).digest('hex'),
      originalSHA256: prepared.sourceSHA256, operationId: prepared.operationId }
  }
  await expect(prepare(partial.generationId)).rejects.toMatchObject({ code: 'RECOVERY_MESSAGE_PAYLOAD_UNAVAILABLE' })
  const coldRead = async () => {
    const loader = fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url))
    const module = new URL('../src/agent-global-message-queue.ts', import.meta.url).href
    const script = `const { DurableAgentMuxMessageQueue } = await import(process.argv[1]);
      const queue = new DurableAgentMuxMessageQueue(process.argv[2]);
      const results = []; for (const key of JSON.parse(process.argv[3])) results.push(await queue.inspectInput({ key }));
      process.stdout.write(JSON.stringify(results))`
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-warnings', '--experimental-loader', loader, '--input-type=module', '-e',
      script, module, path, JSON.stringify(entries.map(entry => entry.intent.key))])
    return JSON.parse(stdout)
  }
  expect(await coldRead()).toEqual(entries.map((entry, index) => index === 2 ? entry : {
    ...entry, intent: { ...entry.intent, source: { ...entry.intent.source, authorProfile: { name: h.profile.name } } }
  }))
  const retained = await prepare(complete.generationId)
  await rename(path, path + '.damaged')
  expect(await queue.restoreRecoveryMember(retained)).toBe('restored')
  expect(await coldRead()).toEqual(entries)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})

it('retains the original public human profile while waiting and exposes only exact avatar bytes through public input resources', async () => {
  const h = await fixture(); await h.client.submitAgentPrompt(h.input)
  const rpc = new AgentMuxRpcService({ coreClients: h.coreClients })
  const request = { key: h.key, purpose: 'author-avatar' as const, index: 0, revision: h.profile.avatar!.revision, maxBytes: 1024 }
  const resource = await rpc.call('agent.input.resource', request, { principal: { kind: 'user', id: 'original-person' } })
  expect(resource).toMatchObject({ purpose: 'author-avatar', status: 'available', dataBase64: png })
  await h.client.submitAgentPrompt({ ...h.input, authorProfile: preparePublicUserProfile({ displayName: 'Changed profile' }) })
  const timeline = await h.client.sessionTimeline('recipient'), item = timeline.items.find(value => value.content === h.input.prompt)!
  expect(item.authorHuman).toBe(true); expect(item.authorProfile?.name).toBe('Original person')
  expect(JSON.stringify(item.authorProfile)).not.toContain(png)
  expect((await h.client.inspectAgentInput({ key: h.key }))?.status).toBe('waiting')
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(await rpc.call('agent.input.resource', { ...request, key: { ...h.key, agentSessionId: 'other' } }, { principal: { kind: 'user', id: 'original-person' } })).toMatchObject({ status: 'unavailable' })
})
it('optional malformed display data keeps the original body and human role without publishing an avatar', async () => {
  const h = await fixture(); await h.client.submitAgentPrompt({ ...h.input, authorProfile: { name: 'Bad', avatar: { ...h.profile.avatar!, dataBase64: 'invalid' } } })
  expect((await h.client.inspectAgentInput({ key: h.key }))?.status).toBe('waiting')
  const item = (await h.client.sessionTimeline('recipient')).items.find(value => value.content === h.input.prompt)!
  expect(item.authorHuman).toBe(true); expect(item.content).toBe(h.input.prompt); expect(item.authorProfile?.avatar).toBeUndefined()
})

it('transfers only the original prepared human profile through authenticated Hosted input and exact public resource reads', async()=>{
 const avatar=largePng(), h=await fixture(avatar), path=join(h.root,'profile-hosted.sock'), service=new AgentMuxHostedRuntimeService(h.client,h.store.path,()=>hostedTestOwner(h.client));cleanup.push(()=>service.dispose())
 const server=new AgentMuxControlServer({socketPath:path,coreClients:h.coreClients,hostedRuntime:()=>service});await server.start();cleanup.push(()=>server.stop())
 const rpc=await connectAgentMuxRpc({endpoint:{transport:'unix',path}});cleanup.push(()=>rpc.dispose())
 const hosted=await connectHostedAgentMux({rpc,waitForReady:false});cleanup.push(()=>hosted.dispose())
 await hosted.submitAgentPrompt(h.input)
 expect((await hosted.sessionTimeline('recipient')).items.find(item=>item.content===h.input.prompt)).toMatchObject({authorHuman:true,authorProfile:{name:'Original person'}})
 expect(await hosted.readAgentInputResource({key:h.key,purpose:'author-avatar',index:0,revision:h.profile.avatar!.revision,maxBytes:20_000})).toMatchObject({status:'available',dataBase64:avatar})
 expect(h.inner.kernel.input).not.toHaveBeenCalled()
})

it('keeps a recorded body and original author readable when optional persisted display data is damaged',async()=>{
 const h=await fixture();await h.client.submitAgentPrompt(h.input)
 const mailbox=await h.client.readAgentInputMailbox({agentSessionId:'recipient'}), entry=mailbox.items[0]!
 expect(entry.kind).toBe('item');if(entry.kind!=='item'||entry.item.kind!=='controlled')throw Error('Original controlled input required')
 const original=entry.item, damaged={...original,intent:{...original.intent,source:{...original.intent.source,authorProfile:{name:3,avatar:'invalid'}}}}
 const parsed=parseAgentInputMailboxItem(damaged,'recipient')
 expect(parsed).toMatchObject({kind:'controlled',intent:{source:{prompt:h.input.prompt,authorHuman:true}}})
 expect(parsed.kind==='controlled'&&parsed.intent.source.kind==='prompt' ? parsed.intent.source.authorProfile : undefined).toBeUndefined()
 expect((await h.client.sessionTimeline('recipient')).items.find(item=>item.content===h.input.prompt)?.authorHuman).toBe(true)
})

it('delivers the same persisted human Input after optional original display data is damaged without changing its body or control identity',async()=>{
 const h=await fixture();const saved=await h.client.submitAgentPrompt(h.input);if(!saved)throw Error('Original waiting receipt required')
 const page=await h.client.readAgentInputMailbox({agentSessionId:'recipient'}), entry=page.items[0]!
 if(entry.kind!=='item'||entry.item.kind!=='controlled')throw Error('Original persisted input required')
 // Deliberate storage fault in this exact isolated original row, not a new producer
 // or mutation of user data. All normal journal reads and original dispatch stay real.
 const db=new DatabaseSync(join(h.root,'messages.ndjson'))
 try{expect(db.prepare("UPDATE records SET json=json_set(json,'$.intent.source.authorProfile',json(?)) WHERE sequence=?").run(JSON.stringify({name:3}),entry.item.sequence).changes).toBe(1)}finally{db.close()}
 await h.client.stopAgentInputWaiting({ref:saved.ref,cancelOperationId:'stop-original-wait'})
 h.inner.connected=true;h.inner.kernel.isConnected=()=>true
 vi.spyOn(h.client,'connect').mockResolvedValue()
 vi.spyOn((h.client as any).screenEvidence,'wait').mockResolvedValue(120)
 await h.client.submitAgentPrompt({...h.input,authorProfile:preparePublicUserProfile({displayName:'Replacement must not win'})})
 await h.client.rejoinAgentInputWaiting({ref:saved.ref})
 await vi.waitFor(async()=>expect((await h.client.inspectAgentInput({key:h.key}))?.status).toBe('terminal-confirmed'))
 expect(h.inner.kernel.input).toHaveBeenCalled()
 const calls=(h.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls
 expect(calls.map(call=>(call[1] as {data:string}).data).join('')).toContain(h.input.prompt)
 const record=(await h.client.sessionTimeline('recipient')).items.find(item=>item.content===h.input.prompt)!
 expect(record).toMatchObject({authorHuman:true,content:h.input.prompt,inputRef:h.key})
 expect(record.authorProfile?.name).toBeUndefined()
 expect((await h.client.readAgentInputMailbox({agentSessionId:'recipient'})).items).toHaveLength(1)
})
