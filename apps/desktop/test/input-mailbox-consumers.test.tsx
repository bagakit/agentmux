// @vitest-environment happy-dom
import { act } from 'react'
import { useAgentInputMailbox, type InputMailboxRead } from '@agentmux/client-ui/use-agent-input-mailbox'
import { InputMailboxRecords, inputMailboxPresentation } from '@agentmux/client-ui/components/InputMailboxRecords'
import type { AgentInputMailboxPage } from '@agentmux/core/agent-input-mailbox'
import { afterEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ingressFixture } from '../../../packages/connectors/test/fixtures/ingress.js'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { connectHostedAgentMux } from '../../../packages/core/src/hosted-client.js'
import { hostedTestOwner } from '../../../packages/core/test/helpers/hosted-runtime-port.js'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { RuntimeController } from '../src/main/runtime-controller'
import { MobileMailbox } from '../../mobile/src/conversation/MobileMailbox'
import { SessionMailbox } from '../src/renderer/src/components/SessionMailbox'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { OriginalInputWaitingControl } from '../src/renderer/src/components/OriginalInputWaitingControl'
import type { AgentInputSubmissionReceipt, AgentInputWaitStopReceipt } from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
const dom = composerDOM(), closes: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const failures: unknown[] = []
  // Release mounted reading/observation leases before their original clients and files.
  // A cleanup failure must not strand a portal or skip another fixture's close.
  try { await dom.render(null) } catch (error) { failures.push(error) }
  try {
    for (const close of closes.splice(0).reverse()) {
      try { await close() } catch (error) { failures.push(error) }
    }
  } finally { vi.unstubAllEnvs() }
  if (failures.length) throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Original mailbox fixture cleanup failed')
})
const system = { scope: 'original-input-mailbox', available: true, notices: [], unread: [], acknowledge: vi.fn() }
async function inputs() {
  const f = await ingressFixture(false)
  // Hosted disposal closes the logical request, not this source Core operation.
  // Keep its entire queue → Store read alive until it settles before deleting its files.
  const mailboxReads = new Set<Promise<AgentInputMailboxPage>>()
  const readMailbox = f.client.readAgentInputMailbox.bind(f.client)
  vi.spyOn(f.client, 'readAgentInputMailbox').mockImplementation((...args) => {
    const reading = readMailbox(...args)
    mailboxReads.add(reading)
    void reading.then(() => mailboxReads.delete(reading), () => mailboxReads.delete(reading))
    return reading
  })
  closes.push(async () => {
    while (mailboxReads.size) await Promise.allSettled(mailboxReads)
    await f.close()
  })
  const incoming = await f.receive(), delivered = await f.ingress.dispatch(incoming.ingress.ingressId)
  expect(delivered.inputReceipt?.key.kind).toBe('message')
  const local = await f.client.submitAgentPrompt({ agentSessionId: f.input.agentSessionId, expectedRun: f.session.run,
    operationId: 'local-original', prompt: 'Exact local original input', admissionIntent: { kind: 'manual-actor' }, execution: 'immediate', authorHuman: true })
  expect(local).toMatchObject({ status: 'waiting' })
  return f
}
async function open() {
  const panel = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  const event = new Event('toggle'); Object.defineProperty(event,'newState',{value:'open'})
  await act(async () => panel.dispatchEvent(event))
  await dom.click('[role="tab"][id$="-user-tab"]')
}
async function toggleJournalDisclosure(disclosure: HTMLDetailsElement, expanded: boolean) {
  await act(async () => {
    disclosure.open = expanded
    disclosure.dispatchEvent(new Event('toggle'))
  })
}
it('reads actual local and connector inputs through the original Desktop API into the same mailbox without dispatch', async () => {
  const f = await inputs(), session = composerSession(f.input.agentSessionId,'claude')
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: 'Unsent original draft' } })
  vi.spyOn(f.client,'connect').mockRejectedValue(new Error('Declared unavailable Runtime transport'))
  const controller = new RuntimeController(f.store, async () => f.client); closes.push(() => controller.dispose())
  controller.commit(await controller.prepare(composerConfig))
  const read = vi.spyOn(api.sessions,'inputMailbox').mockImplementation(async (target, options) => {
    expect(target).toEqual({hostId:'local',agentSessionId:session.id})
    return controller.inputMailbox(target,options)
  })
  const submit = vi.spyOn(f.client,'submitAgentPrompt'), rejoin = vi.spyOn(f.client,'rejoinAgentInputWaiting')
  await dom.render(<SessionMailbox control={session.control} system={system} queued={[]} onCopyQueued={async () => true} />)
  await open()
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(dom.container.querySelectorAll('[data-input-mailbox-key]'), dom.container.querySelector('.input-mailbox')?.textContent).toHaveLength(2) })
  expect(dom.container.querySelector('.input-mailbox')?.textContent).toContain(f.event().body.slice(0,20))
  expect(dom.container.querySelector('.input-mailbox')?.textContent).toContain('Exact local original input')
  expect(dom.container.querySelector('.input-mailbox')?.textContent).toContain(f.actor.userId)
  expect(dom.container.querySelector('.input-mailbox')?.textContent).toContain('已登记输入 · 更早历史未确认')
  const externalRow=[...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(row=>row.querySelector('.composer-mailbox__row strong')?.textContent?.includes(f.actor.userId))!
  expect(externalRow.textContent!.split(f.actor.application.domain)).toHaveLength(2)
  expect([...dom.container.querySelectorAll('.input-mailbox button')].filter(button=>button.textContent==='刷新发送记录')).toHaveLength(1)
  expect(read).toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(rejoin).not.toHaveBeenCalled()
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(dom.draft(session.id)).toBe('Unsent original draft')
})

it('reads the same local and connector inventory through actual Hosted SDK into Mobile without creating local attempts', async () => {
  const f = await inputs()
  const service = new AgentMuxHostedRuntimeService(f.client,f.store.path,() => hostedTestOwner(f.client)); closes.push(() => service.dispose())
  const socket = join(f.root,'mailbox-mobile.sock'), server = new AgentMuxControlServer({socketPath:socket,coreClients:f.coreClients,hostedRuntime:() => service})
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({endpoint:{transport:'unix',path:socket}}); closes.push(() => rpc.dispose())
  vi.spyOn(f.client,'connect').mockRejectedValue(new Error('Declared unavailable Runtime transport'))
  const client = await connectHostedAgentMux({rpc,waitForReady:false}); closes.push(async () => client.dispose())
  const submit = vi.spyOn(f.client,'submitAgentPrompt'), rejoin = vi.spyOn(f.client,'rejoinAgentInputWaiting')
  const copy = vi.fn(async () => true)
  const platform = {copyText:copy,overlayContainer:() => document.body,bindComposerFocus:() => () => {},renderMessageAvatar:() => null,renderProjectIcon:() => null,renderProjectLabel:() => null,renderIcon:() => null}
  await dom.render(<MobileMailbox client={client} session={f.session} connected messages={[]} platform={platform}
    describeSpeaker={() => ({name:'Original author'})} refresh={() => {}} historyScope="original-mobile-history"
    readHistory={async () => {throw new Error('History is a separate original reader')}} onHistoryFill={async () => {}} onHistoryCopy={copy} />)
  await act(async () => dom.container.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!.click())
  await vi.waitFor(async () => { await act(async () => {await new Promise(resolve => setTimeout(resolve,10))}); expect(document.querySelectorAll('.mobile-message-tools [data-input-mailbox-key]')).toHaveLength(2) })
  const mailbox = document.querySelector('.mobile-message-tools .input-mailbox')!
  expect(mailbox.textContent).toContain('已登记输入 · 更早历史未确认')
  const externalRow=[...mailbox.querySelectorAll('[data-input-mailbox-key]')].find(row=>row.querySelector('[data-mailbox-author]')?.textContent?.includes(f.actor.userId))!
  expect(externalRow.textContent!.split(f.actor.application.domain)).toHaveLength(2)
  expect([...mailbox.querySelectorAll('button')].some(button=>button.textContent==='刷新发送记录')).toBe(false)
  expect(mailbox.textContent).not.toContain('发送登记与原始来源记录')
  expect(mailbox.textContent).toContain(f.actor.userId); expect(mailbox.textContent).toContain('Exact local original input')
  const reads=vi.spyOn(client,'readAgentInputMailbox')
  await act(async () => document.querySelector<HTMLButtonElement>('.mobile-message-tools__actions button')!.click())
  await flushUntil(() => expect(reads).toHaveBeenCalled())
  expect(submit).not.toHaveBeenCalled(); expect(rejoin).not.toHaveBeenCalled(); expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

let probe: ReturnType<typeof useAgentInputMailbox>
function MailboxProbe({ read, hostId = 'local', sessionId = 'original-agent', copy }: {
  read: InputMailboxRead; hostId?: string; sessionId?: string; copy?: (text:string) => Promise<boolean>
}) {
  probe = useAgentInputMailbox({hostId,agentSessionId:sessionId,enabled:true,read})
  return <InputMailboxRecords mailbox={probe} hostId={hostId} onCopy={copy} />
}
const flushUntil = async (assertion: () => unknown) => {
  let failure: unknown
  for(let attempt=0;attempt<150;attempt++){
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,10))})
    try { assertion(); return } catch(error) { failure=error }
  }
  throw failure
}
it('retains the accepted window when a continuation returns another exact journal or cut', async () => {
  const f = await inputs(), another = await inputs()
  let wrong = false
  const read: InputMailboxRead = async input => wrong
    ? another.client.readAgentInputMailbox({agentSessionId:input.agentSessionId,...(input.maxBytes === undefined ? {} : {maxBytes:input.maxBytes})})
    : f.client.readAgentInputMailbox({...input,limit:1})
  await dom.render(<MailboxProbe read={read} />)
  await flushUntil(() => expect(probe.items).toHaveLength(1))
  const original = probe.items[0], cut = probe.page!.cut
  expect(probe.hasMore).toBe(true); wrong = true
  await act(async () => {await probe.loadEarlier()})
  expect(probe.items).toEqual([original]); expect(probe.page!.cut).toEqual(cut)
  expect(dom.container.textContent).toContain('来源或读取位置已变化')
})
it('rejects delayed Host results and wrong Session replies while retaining the current accepted body', async () => {
  const f = await inputs()
  let resolve!: (page: AgentInputMailboxPage) => void
  const delayed: InputMailboxRead = () => new Promise(done => {resolve=done})
  const read: InputMailboxRead = input => f.client.readAgentInputMailbox(input)
  await dom.render(<MailboxProbe read={delayed} hostId="route-a" />)
  await dom.render(<MailboxProbe read={read} hostId="route-b" />)
  await flushUntil(() => expect(probe.items).toHaveLength(2))
  const page = await f.client.readAgentInputMailbox({agentSessionId:'original-agent',maxBytes:128*1024})
  await act(async () => resolve(page))
  expect(probe.scope).toBe(JSON.stringify(['route-b','original-agent'])); expect(probe.items).toHaveLength(2)
  const rows = dom.container.querySelectorAll<HTMLElement>('[data-input-mailbox-key]')
  expect([...rows].every(row => JSON.parse(row.dataset.inputMailboxKey!)[0] === 'route-b')).toBe(true)
  const wrong: InputMailboxRead = async () => ({...page,agentSessionId:'another-session'})
  await dom.render(<MailboxProbe read={wrong} hostId="route-b" />)
  await flushUntil(() => expect(probe.error).toBeTruthy())
  expect(probe.items).toHaveLength(2); expect(probe.page!.agentSessionId).toBe('original-agent')
})
it('assembles a complete original Unicode input through the Core byte helper and reads earlier only on request', async () => {
  const f = await inputs(), body = '\0'.repeat(40000)+'完整 Unicode original'
  await f.client.submitAgentPrompt({agentSessionId:f.input.agentSessionId,expectedRun:f.session.run,operationId:'large-original',prompt:body,
    admissionIntent:{kind:'manual-actor'},execution:'immediate',authorHuman:true})
  await expect.poll(async () => (await f.client.inspectAgentInput({key:{kind:'prompt',agentSessionId:f.input.agentSessionId,expectedRun:f.session.run,submissionId:'large-original'}}))?.control.waiting?.phase).toBe('runtime')
  const read = vi.fn<InputMailboxRead>(input => f.client.readAgentInputMailbox(input)), copy = vi.fn(async () => true)
  await dom.render(<MailboxProbe read={read} copy={copy} />)
  await flushUntil(() => expect(probe.items).toHaveLength(1))
  expect(read.mock.calls.length).toBeGreaterThan(1); expect(probe.hasMore).toBe(true)
  expect(inputMailboxPresentation(probe.items[0]!).text).toBe(body)
  const details=dom.container.querySelector<HTMLDetailsElement>('[data-input-mailbox-key] > details')!
  await act(async () => {details.open=true;details.dispatchEvent(new Event('toggle'))})
  await dom.click('[aria-label="Copy message"]'); expect(copy).toHaveBeenCalledExactlyOnceWith(body)
  await act(async () => {await probe.loadEarlier()}); expect(probe.items).toHaveLength(3)
  await act(async () => {await probe.refresh()}); expect(probe.items).toHaveLength(3)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
it('keeps unknown original receipts and complete bodies through read failure without claiming success or replay', async () => {
  const f = await inputs(), inspect = f.client.inspectAgentPromptSubmission.bind(f.client)
  vi.spyOn(f.client,'inspectAgentPromptSubmission').mockImplementation(async key => {
    if (key.kind==='prompt' && key.submissionId==='local-original') throw new Error('Only this original observation is unavailable')
    return inspect(key)
  })
  let fail=false
  const read: InputMailboxRead = input => fail ? Promise.reject(new Error('Mailbox transport unavailable')) : f.client.readAgentInputMailbox(input)
  const submit=vi.spyOn(f.client,'submitAgentPrompt'), rejoin=vi.spyOn(f.client,'rejoinAgentInputWaiting')
  await dom.render(<MailboxProbe read={read} />); await flushUntil(() => expect(probe.items).toHaveLength(2))
  const unknown=probe.items.find(item => item.kind==='controlled' && item.intent.key.kind==='prompt')!
  expect(unknown).toMatchObject({ receipt: { status: 'unknown', admission: null,
    admissionFailure: { message: 'Only this original observation is unavailable' } } })
  expect(unknown.failure).toBeUndefined()
  const row = [...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(node => node.textContent?.includes('Exact local original input'))!
  expect(row.querySelector('[data-input-read-failure]')?.getAttribute('data-input-read-failure')).toBe('admission')
  expect(row.textContent).toContain('发送结果待核实')
  expect(row.textContent).not.toContain('输入已确认')
  const original=probe.items
  fail=true;await act(async () => {await probe.refresh()})
  expect(probe.items).toEqual(original);expect(dom.container.textContent).toContain('Mailbox transport unavailable')
  await dom.render(null)
  fail = false
  const inspectReceipt = f.client.inspectAgentInput.bind(f.client)
  vi.spyOn(f.client, 'inspectAgentInput').mockImplementation(async selector => {
    if ('key' in selector && selector.key.kind === 'prompt' && selector.key.submissionId === 'local-original') {
      throw new Error('The first receipt is unavailable')
    }
    return inspectReceipt(selector)
  })
  await dom.render(<MailboxProbe read={read} />)
  await flushUntil(() => expect(probe.items).toHaveLength(2))
  const firstRead = [...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(node => node.textContent?.includes('Exact local original input'))!
  expect(firstRead.querySelector('[data-input-read-failure="record"]')).not.toBeNull()
  await toggleJournalDisclosure(firstRead.querySelector<HTMLDetailsElement>(':scope > details')!, true)
  expect(firstRead.querySelector('.message-delivery-failure')?.getAttribute('data-kind')).toBe('unknown')
  expect(firstRead.querySelector('.message-delivery-failure__heading')?.textContent).toBe('原输入观察未确认')
  expect(submit).not.toHaveBeenCalled();expect(rejoin).not.toHaveBeenCalled();expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('keeps unsent editing and the original draft while the actual Composer consumes exact journal identities once', async () => {
  const f=await inputs(),session=composerSession(f.input.agentSessionId,'claude'), key={kind:'prompt' as const,agentSessionId:session.id,expectedRun:session.control.run,submissionId:'local-original'}
  const receipt=await f.client.inspectAgentInput({key}); expect(receipt).not.toBeNull()
  useAppStore.setState({sessions:[session],agentComposerDrafts:{[session.id]:'Keep the independent editor draft'},agentSteerQueues:{[session.id]:[
    {operationId:'local-original',text:'Exact local original input',status:'deferred',promptCondition:null,inputIntakeStarted:true,directInputBinding:{expectedRun:session.control.run,admissionIntent:{kind:'manual-actor'}},directInputControl:session.control,inputReceipt:receipt!},
    {operationId:'unsent-editor',text:'Original editable intent',status:'queued',promptCondition:null}
  ]}})
  vi.spyOn(api.sessions,'inputMailbox').mockImplementation((target,options) => f.client.readAgentInputMailbox({...options,agentSessionId:target.agentSessionId}))
  const submit=vi.spyOn(f.client,'submitAgentPrompt'),rejoin=vi.spyOn(f.client,'rejoinAgentInputWaiting')
  await dom.render(<AgentSessionComposer sessionId={session.id} />);await open()
  await flushUntil(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(2))
  expect(dom.container.querySelector('[data-operation-id="local-original"]')).toBeNull()
  expect(dom.container.querySelector('[data-operation-id="unsent-editor"]')).not.toBeNull()
  const row = [...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(row => row.textContent?.includes('Exact local original input'))!
  await act(async () => row.querySelector<HTMLButtonElement>('.composer-mailbox__row')!.click())
  const detail = dom.container.querySelector('.composer-mailbox__detail')!
  expect(detail.textContent?.split('Exact local original input')).toHaveLength(2)
  expect(detail.querySelectorAll('.message-delivery-disclosure')).toHaveLength(1)
  expect([...detail.querySelectorAll('summary')].map(summary => summary.textContent)).not.toContain('此设备的保留操作')
  const retained = detail.querySelector<HTMLElement>('[data-local-retained-actions]')!
  expect(retained).not.toBeNull()
  expect(retained.textContent).not.toContain('Exact local original input')
  expect(detail.querySelector('.message-delivery-failure')).toBeNull()
  await dom.click('.composer-mailbox__back button')
  const old=dom.draft(session.id)
  await dom.click('[data-operation-id="unsent-editor"] [aria-label="编辑这条待发消息"]')
  const text=dom.container.querySelector<HTMLTextAreaElement>('[aria-label="编辑待发消息"]')!
  await act(async () => {Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(text,'Edited unsent intent');text.dispatchEvent(new Event('input',{bubbles:true}))})
  await dom.click('[aria-label="保存待发消息"]')
  expect(useAppStore.getState().agentSteerQueues[session.id]!.find(entry => entry.operationId==='unsent-editor')!.text).toBe('Edited unsent intent')
  expect(dom.draft(session.id)).toBe(old);expect(submit).not.toHaveBeenCalled();expect(rejoin).not.toHaveBeenCalled()
  expect(dom.container.textContent).not.toContain('发送登记与原始来源记录')
})
it('keeps the selected Host route on actual Runtime mailbox continuations even when two routes select the same Core', async () => {
  const f=await inputs();vi.spyOn(f.client,'connect').mockRejectedValue(new Error('Declared unavailable Runtime transport'))
  const controller=new RuntimeController(f.store,async () => f.client);closes.push(() => controller.dispose())
  controller.commit(await controller.prepare({...composerConfig,hosts:[{id:'route-a',kind:'ssh',hostname:'route-a.invalid',label:'A'},{id:'route-b',kind:'ssh',hostname:'route-b.invalid',label:'B'}]}))
  const first=await controller.inputMailbox({hostId:'route-a',agentSessionId:f.session.agentSessionId},{limit:1})
  expect(first.nextCursor).toBeTruthy()
  await expect(controller.inputMailbox({hostId:'route-b',agentSessionId:f.session.agentSessionId},{cursor:first.nextCursor!})).rejects.toMatchObject({code:'INVALID_AGENT_INPUT_CURSOR'})
  expect((await controller.inputMailbox({hostId:'route-a',agentSessionId:f.session.agentSessionId},{cursor:first.nextCursor!})).items).toHaveLength(1)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
it('rereads the same original keys after remount without replay or fabricated controls for a readonly admission', async () => {
  const h=await rpcOwnerFixture(['recipient']);closes.push(h.close)
  await h.client.submitAgentPrompt({agentSessionId:'recipient',operationId:'accepted-original',expectedRun:{runId:'run-recipient'},afterSubmissionId:null,prompt:'Delivered original body',execution:'immediate',allowUncertainTurn:true,authorHuman:true})
  const read: InputMailboxRead=input => h.client.readAgentInputMailbox(input)
  const input=vi.spyOn(h.client,'submitAgentPrompt'),rejoin=vi.spyOn(h.client,'rejoinAgentInputWaiting'),stop=vi.spyOn(h.client,'stopAgentInputWaiting')
  await dom.render(<MailboxProbe read={read} sessionId="recipient" />);await flushUntil(() => expect(probe.items).toHaveLength(1))
  const original=probe.items[0]!;expect(original.kind).toBe('submission')
  const key=dom.container.querySelector<HTMLElement>('[data-input-mailbox-key]')!.dataset.inputMailboxKey
  await dom.render(null);await dom.render(<MailboxProbe read={read} sessionId="recipient" />)
  await flushUntil(() => expect(probe.items).toHaveLength(1))
  expect(dom.container.querySelector<HTMLElement>('[data-input-mailbox-key]')!.dataset.inputMailboxKey).toBe(key)
  const details=dom.container.querySelector<HTMLDetailsElement>('[data-input-mailbox-key] > details')!
  await act(async () => {details.open=true;details.dispatchEvent(new Event('toggle'))})
  expect(dom.container.textContent).toContain('Delivered original body');expect(dom.container.querySelector('[aria-label="停止等待"]')).toBeNull()
  const retained = probe.items[0]
  const inspect = h.client.inspectAgentPromptSubmission.bind(h.client)
  let fail = true
  vi.spyOn(h.client, 'inspectAgentPromptSubmission').mockImplementation(async key => {
    if (fail && key.kind === 'prompt' && key.submissionId === 'accepted-original') throw new Error('Legacy original receipt read failed')
    return inspect(key)
  })
  await act(async () => { await probe.refresh() })
  expect(probe.error).toBeNull()
  expect(probe.items[0]).toBe(retained)
  expect(probe.failures[0]).toMatchObject({ kind: 'submission', record: null, failure: { message: 'Legacy original receipt read failed' } })
  expect(dom.container.querySelector('[data-input-read-failure="record"]')?.textContent).toBe('本次读取未确认')
  expect(dom.container.textContent).toContain('Delivered original body')
  fail = false
  await act(async () => { await probe.refresh() })
  expect(probe.failures).toEqual([])
  expect(dom.container.querySelector('[data-input-read-failure]')).toBeNull()
  expect(input).not.toHaveBeenCalled();expect(rejoin).not.toHaveBeenCalled();expect(stop).not.toHaveBeenCalled()
})

it('preserves a prior exact stopped receipt separately from a current original read failure and rejects changed immutable content', async () => {
  const f=await inputs(), key={kind:'prompt' as const,agentSessionId:f.session.agentSessionId,expectedRun:f.session.run,submissionId:'local-original'}
  const receipt=await f.client.inspectAgentInput({key});expect(receipt).not.toBeNull()
  await f.client.stopAgentInputWaiting({ref:receipt!.ref,cancelOperationId:'stop-original-wait'})
  const inspect=f.client.inspectAgentPromptSubmission.bind(f.client)
  let fail = false, failReceipt = false, changed = false
  const inspectReceipt = f.client.inspectAgentInput.bind(f.client)
  vi.spyOn(f.client, 'inspectAgentInput').mockImplementation(async selector => {
    if (failReceipt && 'key' in selector && selector.key.kind === 'prompt' && selector.key.submissionId === key.submissionId) {
      throw new Error('The original receipt could not be read')
    }
    return inspectReceipt(selector)
  })
  vi.spyOn(f.client,'inspectAgentPromptSubmission').mockImplementation(async input => {
    if (fail && input.kind==='prompt' && input.submissionId===key.submissionId) throw new Error('Current original observation failed')
    return inspect(input)
  })
  const read: InputMailboxRead=async input => {
    const page=await f.client.readAgentInputMailbox(input)
    if (changed) for (const entry of page.items) if(entry.kind==='item' && entry.item.kind==='controlled' && entry.item.intent.source.kind==='prompt') entry.item.intent.source.prompt='A different immutable input'
    return page
  }
  await dom.render(<MailboxProbe read={read} />);await flushUntil(() => expect(probe.items).toHaveLength(2))
  const local = () => probe.items.find(item => item.kind === 'controlled' && item.intent.key.kind === 'prompt')
  const original = local()!
  const rowFailure = () => dom.container.querySelector('[data-input-read-failure]')?.getAttribute('data-input-read-failure')
  expect(original).toMatchObject({ receipt: { status: 'stopped' } })
  fail = true; await act(async () => { await probe.refresh() })
  expect(local()).toBe(original)
  expect(probe.failures).toHaveLength(1)
  expect(probe.failures[0]).toMatchObject({ receipt: { status: 'stopped', ref: receipt!.ref,
    admissionFailure: { message: 'Current original observation failed' } } })
  expect(probe.failures[0]!.failure).toBeUndefined()
  expect(rowFailure()).toBe('admission')
  expect(dom.container.textContent).toContain('此前已读 · 已停止等待')
  failReceipt = true; await act(async () => { await probe.refresh() })
  expect(local()).toBe(original)
  expect(probe.failures).toHaveLength(1)
  expect(probe.failures[0]).toMatchObject({ receipt: null, failure: { message: 'The original receipt could not be read' } })
  expect(rowFailure()).toBe('record')
  const originalItems = probe.items, cut = probe.page!.cut
  failReceipt = false; changed = true; await act(async () => { await probe.refresh() })
  expect(probe.items).toEqual(originalItems); expect(probe.page!.cut).toEqual(cut)
  expect(dom.container.textContent).toContain('不可变内容身份未确认')
  fail = false; changed = false; await act(async () => { await probe.refresh() })
  expect(probe.failures).toEqual([])
  expect(rowFailure()).toBeUndefined()
  expect(local()).toMatchObject({ receipt: { ref: receipt!.ref, status: 'stopped' } })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it.each(['mobile', 'desktop'] as const)('keeps the original receipt beside the current admission read failure in actual %s, then rechecks without sending', async surface => {
  const f = await inputs()
  const key = { kind: 'prompt' as const, agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, submissionId: 'local-original' }
  const original = (await f.client.inspectAgentInput({ key }))!
  await f.client.stopAgentInputWaiting({ ref: original.ref, cancelOperationId: 'stop-local-before-recheck' })
  const inspect = f.client.inspectAgentPromptSubmission.bind(f.client)
  let fail = false
  let nextGeneration = false
  const inspectReceipt = f.client.inspectAgentInput.bind(f.client)
  vi.spyOn(f.client, 'inspectAgentInput').mockImplementation(async selector => {
    const value = await inspectReceipt(selector)
    // Private continuation observation using the same public wire shape, after the real same-generation cases.
    if (!nextGeneration || !value?.admissionFailure || value.key.kind !== 'prompt' || value.key.submissionId !== key.submissionId) return value
    const ref = { ...value.ref, waitGeneration: value.ref.waitGeneration + 1 }
    return { ...value, ref, status: 'unknown', control: { ref, at: value.control.at, state: 'dispatch-authorized', gateId: 'next-original-gate' } }
  })
  vi.spyOn(f.client, 'inspectAgentPromptSubmission').mockImplementation(async input => {
    if (fail && input.kind === 'prompt' && input.submissionId === key.submissionId) throw new Error('This admission read failed')
    return inspect(input)
  })
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const stop = vi.spyOn(f.client, 'stopAgentInputWaiting')
  const rejoin = vi.spyOn(f.client, 'rejoinAgentInputWaiting')
  const fill = vi.fn(async () => {})
  const session = composerSession(f.session.agentSessionId, 'claude')
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: 'A newer draft stays with the editor' } })
  if (surface === 'mobile') {
    const service = new AgentMuxHostedRuntimeService(f.client, f.store.path, () => hostedTestOwner(f.client))
    closes.push(() => service.dispose())
    const socket = join(f.root, 'mailbox-refresh.sock')
    const server = new AgentMuxControlServer({ socketPath: socket, coreClients: f.coreClients, hostedRuntime: () => service })
    await server.start(); closes.push(() => server.stop())
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } }); closes.push(() => rpc.dispose())
    vi.spyOn(f.client, 'connect').mockRejectedValue(new Error('Declared unavailable Runtime transport'))
    const client = await connectHostedAgentMux({ rpc, waitForReady: false }); closes.push(async () => client.dispose())
    const platform = { copyText: async () => true, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
      renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
    await dom.render(<MobileMailbox client={client} session={f.session} connected messages={[]} platform={platform}
      describeSpeaker={() => ({ name: 'Original author' })} refresh={() => {}} historyScope="mobile-original-refresh"
      readHistory={async () => { throw new Error('The original history is a separate source') }} onHistoryFill={fill} onHistoryCopy={async () => true} />)
    await act(async () => dom.container.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!.click())
  } else {
    vi.spyOn(f.client, 'connect').mockRejectedValue(new Error('Declared unavailable Runtime transport'))
    const controller = new RuntimeController(f.store, async () => f.client); closes.push(() => controller.dispose())
    controller.commit(await controller.prepare(composerConfig))
    vi.spyOn(api.sessions, 'inputMailbox').mockImplementation((target, options) => controller.inputMailbox(target, options))
    await dom.render(<SessionMailbox control={session.control} system={system} queued={[]} />)
    await open()
  }
  const scope = () => (surface === 'mobile' ? document.querySelector('.mobile-message-tools') : dom.container)!
  const row = () => [...scope().querySelectorAll<HTMLElement>('[data-input-mailbox-key]')]
    .find(candidate => candidate.textContent?.includes('Exact local original input'))!
  const byText = (root: Element, tag: string, text: string) => [...root.querySelectorAll<HTMLElement>(tag)].find(node => node.textContent === text)!
  const refresh = () => act(async () => byText(scope(), 'button', surface === 'mobile' ? '刷新消息' : '刷新发送记录').click())
  const failureLabel = '本次接纳读取未确认'
  await flushUntil(() => expect(row()?.textContent).toContain('已停止等待'))
  const originalRow = row(), identity = originalRow.dataset.inputMailboxKey
  fail = true
  await refresh()
  await flushUntil(() => expect(row()?.textContent).toContain(failureLabel))
  expect(row()).toBe(originalRow)
  expect(row().dataset.inputMailboxKey).toBe(identity)
  if (surface === 'mobile') {
    const failure = row().querySelector('[data-input-read-failure="admission"]')!
    const detail = row().querySelector(':scope > details')!
    expect(failure.closest('details')).toBeNull()
    expect(failure.compareDocumentPosition(detail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(row().textContent).toContain('此前已读 · 已停止等待')
    await toggleJournalDisclosure(detail as HTMLDetailsElement, true)
    expect(row().querySelector('.conversation-message, .log-turn')?.textContent).toContain('Exact local original input')
    const storedReceipt = byText(row(), 'summary', '原输入身份与回执').nextElementSibling?.textContent
    expect(JSON.parse(storedReceipt ?? 'null')?.receipt).toMatchObject({ ref: original.ref, status: 'stopped' })
  } else {
    await act(async () => row().querySelector<HTMLButtonElement>('.composer-mailbox__row')!.click())
    const disclosure = scope().querySelector<HTMLDetailsElement>('.composer-mailbox__detail .message-delivery-disclosure')!
    expect(disclosure.querySelector('summary')?.textContent).toContain(failureLabel)
    await toggleJournalDisclosure(disclosure, true)
    expect(disclosure.querySelector('.message-delivery-failure__state')?.textContent).toContain('此前已读')
    expect(disclosure.querySelector('.message-delivery-failure__state')?.textContent).toContain('停止')
    expect(disclosure.querySelector('.message-delivery-failure__next')?.textContent).toBe('可刷新核对原记录。')
    await dom.click('.composer-mailbox__back button')
  }
  fail = false
  await refresh()
  await flushUntil(() => expect(row()?.textContent).not.toContain(failureLabel))
  expect(row().textContent).toContain('已停止等待')

  fail = true; nextGeneration = true
  await refresh()
  await flushUntil(() => expect(row()?.textContent).toContain(failureLabel))
  if (surface === 'mobile') {
    expect(row().textContent).toContain('此前已读 · 已停止等待')
    expect(row().querySelector('[data-input-read-failure="admission"]')).not.toBeNull()
    const technical = row().querySelector<HTMLDetailsElement>('.message-delivery-failure__details')!
    await toggleJournalDisclosure(technical, true)
    const diagnostic = row().querySelector('[aria-label="诊断摘要"]')!
    expect(diagnostic.textContent).toContain(`本次接纳读取（等待代次 ${original.ref.waitGeneration + 1}）`)
    expect(diagnostic.textContent).not.toContain('再次发送')
  } else {
    await act(async () => row().querySelector<HTMLButtonElement>('.composer-mailbox__row')!.click())
    const disclosure = scope().querySelector<HTMLDetailsElement>('.composer-mailbox__detail .message-delivery-disclosure')!
    await toggleJournalDisclosure(disclosure, true)
    expect(disclosure.querySelector('.message-delivery-failure__state')?.textContent).toContain('此前已读')
    expect(disclosure.querySelector('[data-input-wait-action="stop"]')).toBeNull()
    const technical = disclosure.querySelector<HTMLDetailsElement>('.message-delivery-failure__details')!
    await toggleJournalDisclosure(technical, true)
    expect(technical.querySelector('[aria-label="诊断摘要"]')?.textContent).toContain(`本次接纳读取（等待代次 ${original.ref.waitGeneration + 1}）`)
  }
  expect(fill).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
  expect(rejoin).not.toHaveBeenCalled()
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  expect(dom.draft(session.id)).toBe('A newer draft stays with the editor')
})

it('opens current read evidence beside a captured confirmation even when the first journal receipt read fails', async () => {
  const f = await inputs()
  const key = { kind: 'prompt' as const, agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, submissionId: 'local-original' }
  const receipt = (await f.client.inspectAgentInput({ key }))!
  await f.client.stopAgentInputWaiting({ ref: receipt.ref, cancelOperationId: 'stop-before-first-journal-read' })
  const timeline = await f.client.sessionTimeline(f.session.agentSessionId)
  expect(timeline.items).toEqual(expect.arrayContaining([expect.objectContaining({
    inputRef: key, inputSubmission: expect.objectContaining({ status: 'stopped' })
  })]))
  const inspect = f.client.inspectAgentInput.bind(f.client)
  vi.spyOn(f.client, 'inspectAgentInput').mockImplementation(async selector => {
    if ('key' in selector && selector.key.kind === 'prompt' && selector.key.submissionId === key.submissionId) {
      throw new Error('The first journal receipt read failed')
    }
    return inspect(selector)
  })
  const session = composerSession(f.session.agentSessionId, 'claude')
  useAppStore.setState({ sessions: [session] })
  vi.spyOn(api.sessions, 'inputMailbox').mockImplementation((target, options) =>
    f.client.readAgentInputMailbox({ ...options, agentSessionId: target.agentSessionId }))
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  await dom.render(<SessionMailbox control={session.control} system={system} queued={[]} timeline={timeline} />)
  await open()
  await flushUntil(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(2))
  const row = [...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(node => node.textContent?.includes('Exact local original input'))!
  await act(async () => row.querySelector<HTMLButtonElement>('.composer-mailbox__row')!.click())
  const related = dom.container.querySelector<HTMLDetailsElement>('.input-history__original')!
  await toggleJournalDisclosure(related, true)
  const disclosure = related.querySelector<HTMLDetailsElement>('.message-delivery-disclosure')!
  expect(disclosure.querySelector('summary')?.textContent).toBe('原输入观察未确认')
  await toggleJournalDisclosure(disclosure, true)
  expect(disclosure.querySelector('.message-delivery-failure__state')?.textContent).toContain('此前已读')
  expect(disclosure.querySelector('.message-delivery-failure')?.getAttribute('data-kind')).toBe('stopped')
  const technical = disclosure.querySelector<HTMLDetailsElement>('.message-delivery-failure__details')!
  await toggleJournalDisclosure(technical, true)
  expect(technical.querySelector('[aria-label="诊断摘要"]')?.textContent).toContain('The first journal receipt read failed')
  expect(submit).not.toHaveBeenCalled()
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it.each(['desktop','mobile'] as const)('interleaves the original journal and source history by original display time in actual %s consumer', async surface => {
  const f=await inputs(), page=await f.client.readAgentInputMailbox({agentSessionId:f.session.agentSessionId})
  const times=page.items.flatMap(entry=>entry.kind==='item'?[entry.item.recordedAt]:[])
  expect(times).toHaveLength(2)
  const native=(id:string,recordedAt?:number):import('@agentmux/core').AgentSessionUserMessage=>({id,rawId:id,
    agentSessionId:f.session.agentSessionId,source:{kind:'native',providerId:'claude',nativeSessionId:'ingress-native',recordId:id},
    author:{kind:'unknown'},content:id,contentParts:[],...(recordedAt===undefined?{}:{recordedAt})})
  const messages=[native('native-old',Math.min(...times)-10),native('native-unknown'),native('native-new',Math.max(...times)+10)]
  vi.spyOn(f.client,'connect').mockRejectedValue(new Error('Declared unavailable Runtime transport'))
  if(surface==='desktop') {
    const session=composerSession(f.session.agentSessionId,'claude')
    useAppStore.setState({sessions:[session]})
    const controller=new RuntimeController(f.store,async()=>f.client);closes.push(()=>controller.dispose())
    controller.commit(await controller.prepare(composerConfig))
    vi.spyOn(api.sessions,'inputMailbox').mockImplementation((target,options)=>controller.inputMailbox(target,options))
    await dom.render(<SessionMailbox control={session.control} system={system} queued={[]} userMessages={messages} />)
    await open()
  } else {
    const service=new AgentMuxHostedRuntimeService(f.client,f.store.path,()=>hostedTestOwner(f.client));closes.push(()=>service.dispose())
    const socket=join(f.root,'ordered-mail.sock'),server=new AgentMuxControlServer({socketPath:socket,coreClients:f.coreClients,hostedRuntime:()=>service})
    await server.start();closes.push(()=>server.stop())
    const rpc=await connectAgentMuxRpc({endpoint:{transport:'unix',path:socket}});closes.push(()=>rpc.dispose())
    const client=await connectHostedAgentMux({rpc,waitForReady:false});closes.push(async()=>client.dispose())
    const platform={copyText:async()=>true,overlayContainer:()=>document.body,bindComposerFocus:()=>()=>{},renderMessageAvatar:()=>null,renderProjectIcon:()=>null,renderProjectLabel:()=>null,renderIcon:()=>null}
    await dom.render(<MobileMailbox client={client} session={f.session} connected messages={messages} platform={platform} describeSpeaker={()=>({name:'Original author'})}
      refresh={()=>{}} historyScope="ordered-originals" readHistory={async()=>{throw Error('Declared source unavailable; retain original window')}}
      onHistoryFill={async()=>{}} onHistoryCopy={async()=>true} />)
    await act(async()=>dom.container.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!.click())
  }
  await flushUntil(()=>expect(document.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(2))
  const rows=[...document.querySelectorAll<HTMLElement>('[data-input-mailbox-key], [data-input-history-id], .composer-mailbox__row[data-record-key]')]
    .filter(node=>node.dataset.inputMailboxKey || !node.closest('[data-input-mailbox-key]'))
    .map(node=>node.dataset.inputMailboxKey?'journal':node.dataset.inputHistoryId??node.dataset.recordKey?.replace('native:',''))
  expect(rows).toEqual(['native-new','journal','journal','native-old','native-unknown'])
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

async function waitingController() {
  const f = await inputs()
  vi.spyOn(f.client, 'connect').mockRejectedValue(new Error('Declared unavailable Runtime transport'))
  const controller = new RuntimeController(f.store, async () => f.client); closes.push(() => controller.dispose())
  controller.commit(await controller.prepare(composerConfig))
  vi.spyOn(api.sessions, 'inputMailbox').mockImplementation((target, options) => controller.inputMailbox(target, options))
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockImplementation((target, key) => controller.inspectInput(target, key))
  const stop = vi.spyOn(api.sessions, 'stopInputWaiting').mockImplementation((target, ref, id) => controller.stopInputWaiting(target, ref, id))
  const page = await f.client.readAgentInputMailbox({ agentSessionId: f.session.agentSessionId })
  const external = page.items.find(entry => entry.kind === 'item' && entry.item.kind === 'controlled' && entry.item.intent.key.kind === 'message')!
  if (external.kind !== 'item' || external.item.kind !== 'controlled' || !external.item.receipt) throw Error('Missing original external input')
  return { ...f, controller, inspect, stop, receipt: external.item.receipt }
}

it('stops the original external wait from actual SessionMailbox through Runtime and Core without inspect, replay or current Run substitution', async () => {
  const f = await waitingController(), session = composerSession(f.session.agentSessionId, 'claude')
  session.control.run = { runId: 'a-new-current-run-that-does-not-own-the-original-input' }
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { [session.id]: 'Unsent draft remains' } })
  const submit = vi.spyOn(f.client, 'submitAgentPrompt'), rejoin = vi.spyOn(f.client, 'rejoinAgentInputWaiting')
  await dom.render(<SessionMailbox control={session.control} system={system} queued={[]} />); await open()
  await flushUntil(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(2))
  expect(f.stop).not.toHaveBeenCalled(); expect(f.inspect).not.toHaveBeenCalled()
  const row = [...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(row => row.textContent?.includes(f.actor.userId))!
  await act(async () => row.querySelector<HTMLButtonElement>('.composer-mailbox__row')!.click())
  const detail = dom.container.querySelector('.composer-mailbox__detail')!
  const disclosure = detail.querySelector<HTMLDetailsElement>('.message-delivery-disclosure')!
  expect(disclosure.querySelector('summary')?.textContent).toBe('已保存 · 等待连接')
  expect(detail.querySelector('.message-delivery-failure')).toBeNull()
  expect(detail.querySelector('[data-original-input-waiting]')).toBeNull()
  await toggleJournalDisclosure(disclosure, true)
  expect(detail.querySelector('.message-delivery-failure')?.getAttribute('data-kind')).toBe('saved-waiting')
  const actions = disclosure.querySelector('[data-original-input-waiting]')!
  const reason = disclosure.querySelector('.message-delivery-failure__next')!
  const technical = disclosure.querySelector('.message-delivery-failure__details')!
  expect(reason.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(actions.compareDocumentPosition(technical) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(f.stop).not.toHaveBeenCalled(); expect(f.inspect).not.toHaveBeenCalled()
  const originalStop = f.controller.stopInputWaiting.bind(f.controller)
  let release!: () => void
  const barrier = new Promise<void>(done => { release = done })
  f.stop.mockImplementationOnce(async (...args) => { await barrier; return originalStop(...args) })
  try {
    await dom.click('[data-input-wait-action="stop"]')
    await toggleJournalDisclosure(disclosure, false)
    expect(actions.closest('[hidden]')).not.toBeNull()
    expect(f.stop).toHaveBeenCalledTimes(1)
  } finally { release() }
  await flushUntil(() => expect(disclosure.querySelector('[data-input-stop-outcome]')).not.toBeNull())
  await toggleJournalDisclosure(disclosure, true)
  const ack = disclosure.querySelector('[data-input-stop-outcome]')!
  expect(ack.getAttribute('data-input-stop-outcome')).toBe('stopped-before-dispatch')
  expect(ack.closest('[hidden]')).toBeNull()
  expect(f.stop).toHaveBeenCalledTimes(1); expect(f.inspect).not.toHaveBeenCalled()
  expect(f.stop.mock.calls[0]!.slice(0, 2)).toEqual([{ kind: 'agent', hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.receipt.key.expectedRun }, f.receipt.ref])
  expect(await f.client.inspectAgentInput({ key: f.receipt.key })).toMatchObject({ status: 'stopped', ref: f.receipt.ref })
  expect(submit).not.toHaveBeenCalled(); expect(rejoin).not.toHaveBeenCalled(); expect(f.inner.kernel.input).not.toHaveBeenCalled()
  expect(dom.draft(session.id)).toBe('Unsent draft remains')
})

it('retains an unknown result from an explicit check across the journal disclosure', async () => {
  const f = await waitingController(), session = composerSession(f.session.agentSessionId, 'claude')
  useAppStore.setState({ sessions: [session] })
  const submit = vi.spyOn(f.client, 'submitAgentPrompt'), rejoin = vi.spyOn(f.client, 'rejoinAgentInputWaiting')
  await dom.render(<SessionMailbox control={session.control} system={system} queued={[]} />); await open()
  await flushUntil(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(2))
  const row = [...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(row => row.textContent?.includes(f.actor.userId))!
  await act(async () => row.querySelector<HTMLButtonElement>('.composer-mailbox__row')!.click())
  const disclosure = dom.container.querySelector<HTMLDetailsElement>('.composer-mailbox__detail .message-delivery-disclosure')!
  await toggleJournalDisclosure(disclosure, true)
  let reject!: (error: Error) => void
  f.inspect.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
  try {
    await dom.click('[data-input-wait-action="check"]')
    await toggleJournalDisclosure(disclosure, false)
    expect(f.inspect).toHaveBeenCalledTimes(1)
  } finally { reject?.(new Error('The original inspection did not return')) }
  await toggleJournalDisclosure(disclosure, true)
  const feedback = disclosure.querySelector('[data-input-wait-error]')
  expect(feedback?.textContent ?? '').toContain('本次检查未确认')
  expect(feedback?.closest('[hidden]')).toBeNull()
  expect(f.inspect).toHaveBeenCalledExactlyOnceWith(
    { kind: 'agent', hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.receipt.key.expectedRun }, f.receipt.key)
  expect(f.stop).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(rejoin).not.toHaveBeenCalled()
})

it.each(['current', 'stale'] as const)('retains the original rejoin receipt across a %s mailbox refresh and a missing check', async refresh => {
  const f = await waitingController(), session = composerSession(f.session.agentSessionId, 'claude')
  useAppStore.setState({ sessions: [session] })
  const original = { ...f.receipt, observation: 'rejoin-needed' as const, continuation: 'rejoin-wait' as const }
  let observed: AgentInputSubmissionReceipt = original
  const read = vi.mocked(api.sessions.inputMailbox).getMockImplementation()!
  vi.mocked(api.sessions.inputMailbox).mockImplementation(async (...args) => {
    const page = await read(...args)
    return { ...page, items: page.items.map(entry => entry.kind === 'item' && entry.item.kind === 'controlled' && entry.item.intent.key.kind === 'message'
      ? { ...entry, item: { ...entry.item, receipt: observed } } : entry) }
  })
  let reply!: (receipt: AgentInputSubmissionReceipt) => void
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  await dom.render(<SessionMailbox control={session.control} system={system} queued={[]} />); await open()
  await flushUntil(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(2))
  const row = [...dom.container.querySelectorAll('[data-input-mailbox-key]')].find(row => row.textContent?.includes(f.actor.userId))!
  await act(async () => row.querySelector<HTMLButtonElement>('.composer-mailbox__row')!.click())
  const disclosure = dom.container.querySelector<HTMLDetailsElement>('.composer-mailbox__detail .message-delivery-disclosure')!
  await toggleJournalDisclosure(disclosure, true)
  const ref = { ...original.ref, waitGeneration: original.ref.waitGeneration + 1 }
  try {
    await dom.click('[data-input-wait-action="rejoin"]')
    await toggleJournalDisclosure(disclosure, false)
    expect(rejoin).toHaveBeenCalledExactlyOnceWith(
      { kind: 'agent', hostId: 'local', agentSessionId: f.session.agentSessionId, run: original.key.expectedRun }, original.ref, 'wake-only')
  } finally {
    const next = { ...f.receipt, ref, control: { ...original.control, ref }, observation: 'owned' as const }
    observed = refresh === 'current' ? next : { ...f.receipt, observation: 'owned' }
    await act(async () => reply?.(next))
  }
  await toggleJournalDisclosure(disclosure, true)
  const settled = () => flushUntil(() => expect(disclosure.querySelector<HTMLButtonElement>('[data-input-wait-action="check"]')?.disabled).toBe(false))
  await settled()
  expect(disclosure.querySelector('[data-input-rejoin-outcome]')?.textContent ?? '').toContain('接回请求已有回执')
  expect(disclosure.querySelector('[data-input-wait-generation]')?.textContent ?? '').toContain('当前操作仍绑定原批次')
  expect(disclosure.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  expect(rejoin).toHaveBeenCalledTimes(1)
  expect(f.inspect).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
  f.inspect.mockResolvedValueOnce(null)
  await dom.click('[data-input-wait-action="check"]')
  await settled()
  expect(f.inspect).toHaveBeenCalledExactlyOnceWith(
    { kind: 'agent', hostId: 'local', agentSessionId: f.session.agentSessionId, run: original.key.expectedRun }, original.key)
  expect(disclosure.querySelector('[data-input-wait-generation]')).not.toBeNull()
  expect(disclosure.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  expect(disclosure.querySelector('[data-input-wait-action="rejoin"]')).toBeNull()
  expect(rejoin).toHaveBeenCalledTimes(1)
  expect(f.stop).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
})

it('recovers a lost Core stop ACK only after another explicit click using the same ID after remount, and retains it when later reads fail', async () => {
  const f = await waitingController(), originalStop = f.controller.stopInputWaiting.bind(f.controller)
  f.stop.mockImplementationOnce(async (...args) => { await originalStop(...args); throw Error('Reply lost after Core saved the original stop') })
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={f.receipt} />)
  await dom.click('[data-input-wait-action="stop"]')
  await flushUntil(() => expect(dom.container.querySelector('[data-input-wait-error]')?.textContent).toContain('停止结果未确认'))
  expect(dom.container.querySelector('[data-input-stop-outcome]')).toBeNull()
  const firstId = f.stop.mock.calls[0]![2]
  await dom.render(null); await dom.render(<OriginalInputWaitingControl hostId="local" receipt={f.receipt} />)
  expect(f.stop).toHaveBeenCalledTimes(1); expect(f.inspect).not.toHaveBeenCalled()
  await dom.click('[data-input-wait-action="check"]')
  await flushUntil(() => expect(dom.container.querySelector('[data-input-wait-observation]')?.textContent).toBe('原输入已停止等待。'))
  expect(f.stop).toHaveBeenCalledTimes(1)
  // Reopen the retained original record: only another explicit stop retrieves that original operation's ACK.
  await dom.render(null)
  const refresh = vi.fn(async () => { throw Error('Mailbox read unavailable') })
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={f.receipt} onRefresh={refresh} />)
  await dom.click('[data-input-wait-action="stop"]')
  await flushUntil(() => expect(dom.container.querySelector('[data-input-stop-outcome]')?.textContent).toContain('原消息保留'))
  expect(f.stop.mock.calls[1]![2]).toBe(firstId)
  expect(dom.container.querySelector('[data-input-wait-error]')?.textContent).toContain('已收到的操作回执保留')
  f.inspect.mockRejectedValueOnce(Error('Original observation unavailable'))
  await dom.click('[data-input-wait-action="check"]')
  await flushUntil(() => expect(dom.container.querySelector('[data-input-wait-error]')?.textContent).toContain('本次检查未确认'))
  expect(dom.container.querySelector('[data-input-stop-outcome]')?.getAttribute('data-input-stop-outcome')).toBe('stopped-before-dispatch')
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

function waitingReceipt(): AgentInputSubmissionReceipt {
  const key = { kind: 'message' as const, agentSessionId: 'original-session', expectedRun: { runId: 'original-run' }, messageId: 'original-message' }
  const ref = { key, waitGeneration: 1 }
  return { key, ref, persistence: 'confirmed', control: { ref, state: 'enabled', at: 1 }, admission: null, status: 'waiting', observation: 'rejoin-needed' }
}

it.each([
  ['stopped-before-dispatch', '原消息保留'], ['observation-stopped', '原输入可能已派发，未撤回'],
  ['already-settled', '请检查原输入结果'], ['stale-generation', '未停止新的等待']
] as const)('renders the exact %s stop ACK without claiming a reply or stopping a newer generation', async (outcome, message) => {
  const receipt = waitingReceipt(), stop = vi.spyOn(api.sessions, 'stopInputWaiting').mockImplementation(async (_target, ref, cancelOperationId) => ({ ref, cancelOperationId, outcome, at: 2 }))
  const inspect = vi.spyOn(api.sessions, 'inspectInput')
  await dom.render(<OriginalInputWaitingControl hostId="original-host" receipt={receipt} />)
  expect(stop).not.toHaveBeenCalled(); expect(inspect).not.toHaveBeenCalled()
  await dom.click('[data-input-wait-action="stop"]')
  expect(dom.container.querySelector('[data-input-stop-outcome]')?.textContent).toContain(message)
  if (outcome === 'already-settled') {
    expect(dom.container.querySelector('[data-input-stop-outcome]')?.textContent).toContain('上方等待状态是此前观测')
    expect(dom.container.textContent).not.toContain('已被 Agent 接收')
  }
  expect(dom.container.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  expect(stop.mock.calls[0]![1]).toEqual(receipt.ref)
})

it('isolates late Host, Session and generation results and distinguishes every full original identity in the stop ID', async () => {
  const receipt = waitingReceipt(), delayed: Array<(value: AgentInputWaitStopReceipt) => void> = []
  const stop = vi.spyOn(api.sessions, 'stopInputWaiting').mockImplementation(() => new Promise(resolve => delayed.push(resolve)))
  const variants = [
    { hostId: 'host-a', receipt }, { hostId: 'host-b', receipt },
    ...['session', 'run', 'id', 'kind', 'generation'].map(change => {
      const next = structuredClone(receipt)
      const key = change === 'kind' ? { kind: 'prompt' as const, agentSessionId: receipt.key.agentSessionId, expectedRun: receipt.key.expectedRun, submissionId: 'original-message' } : {
        ...receipt.key, ...(change === 'session' ? { agentSessionId: 'another-session' } : {}), ...(change === 'run' ? { expectedRun: { runId: 'another-run' } } : {}), ...(change === 'id' ? { messageId: 'another-message' } : {}) }
      next.key = key; next.ref = { key, waitGeneration: change === 'generation' ? 2 : 1 }; next.control.ref = next.ref
      return { hostId: 'host-a', receipt: next }
    })
  ]
  for (const props of variants) {
    await dom.render(<OriginalInputWaitingControl {...props} />)
    expect(dom.container.querySelector('[data-input-stop-outcome]')).toBeNull()
    await dom.click('[data-input-wait-action="stop"]')
  }
  expect(new Set(stop.mock.calls.map(call => call[2])).size).toBe(variants.length)
  await act(async () => delayed[0]!({ ref: receipt.ref, cancelOperationId: stop.mock.calls[0]![2], outcome: 'stopped-before-dispatch', at: 2 }))
  expect(dom.container.querySelector('[data-input-stop-outcome]')).toBeNull()
  const last = stop.mock.calls.at(-1)!
  await act(async () => delayed.at(-1)!({ ref: last[1], cancelOperationId: last[2], outcome: 'stale-generation', at: 2 }))
  expect(dom.container.querySelector('[data-input-stop-outcome]')?.getAttribute('data-input-stop-outcome')).toBe('stale-generation')
})

it('checks the original key without rejoin or stop, retains unknown, and does not grant Stop for another generation or settled receipts', async () => {
  const receipt = waitingReceipt(), stop = vi.spyOn(api.sessions, 'stopInputWaiting'), rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValueOnce(null)
  await dom.render(<OriginalInputWaitingControl hostId="original-host" receipt={receipt} />)
  await dom.click('[data-input-wait-action="check"]')
  expect(inspect).toHaveBeenCalledWith({ kind: 'agent', hostId: 'original-host', agentSessionId: receipt.key.agentSessionId, run: receipt.key.expectedRun }, receipt.key)
  expect(dom.container.querySelector('[data-input-wait-observation]')?.textContent).toContain('结果仍未确认')
  expect(dom.container.querySelector('[data-input-wait-action="stop"]')).not.toBeNull()
  const newer = structuredClone(receipt); newer.ref.waitGeneration = 2
  inspect.mockResolvedValueOnce(newer)
  await dom.click('[data-input-wait-action="check"]')
  expect(dom.container.querySelector('[data-input-wait-generation]')?.textContent).toContain('当前操作仍绑定原批次')
  expect(dom.container.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  await dom.render(null)
  for (const status of ['admitted', 'terminal-confirmed', 'not-applied', 'stopped', 'unknown'] as const) {
    await dom.render(<OriginalInputWaitingControl hostId="original-host" receipt={{ ...receipt, status }} />)
    expect(dom.container.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  }
  expect(stop).not.toHaveBeenCalled(); expect(rejoin).not.toHaveBeenCalled()
})

it('retains the original dispatch across stale same-generation reads while preserving explicit inspection', async () => {
  const receipt = waitingReceipt()
  const dispatch: AgentInputSubmissionReceipt = { ...receipt, status: 'unknown', observation: 'closed',
    control: { ref: receipt.ref, state: 'dispatch-authorized', gateId: 'original-dispatch', at: 2 } }
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValueOnce(dispatch).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...dispatch, status: 'admitted' }).mockResolvedValueOnce(null)
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting'), stop = vi.spyOn(api.sessions, 'stopInputWaiting')
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={receipt} />)
  expect(dom.container.querySelector('[data-input-wait-action="rejoin"]')).not.toBeNull()
  await dom.click('[data-input-wait-action="check"]')
  expect(dom.container.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={structuredClone(receipt)} />)
  expect(dom.container.querySelector('[data-input-wait-action="rejoin"]')).toBeNull()
  await dom.click('[data-input-wait-action="check"]')
  expect(dom.container.querySelector('[data-input-wait-observation]')?.textContent).toContain('结果仍未确认')
  expect(dom.container.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  await dom.click('[data-input-wait-action="check"]')
  const target = { kind: 'agent', hostId: 'local', agentSessionId: receipt.key.agentSessionId, run: receipt.key.expectedRun }
  expect(inspect.mock.calls).toEqual([[target, receipt.key], [target, receipt.key, true], [target, receipt.key, true]])
  expect(dom.container.querySelector('[data-input-wait-observation]')?.textContent).toContain('已被 Agent 接收')
  await dom.click('[data-input-wait-action="check"]')
  expect(inspect).toHaveBeenLastCalledWith(target, receipt.key)
  const retained = dom.container.querySelector('[data-input-wait-observation]')?.textContent
  expect(retained).toContain('本次未读到回执')
  expect(retained).toContain('已被 Agent 接收')
  expect(dom.container.querySelector('[data-input-wait-action="rejoin"]')).toBeNull()
  expect(rejoin).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
})

it('allows checking a conflicting journal and restores the original controls after matching evidence', async () => {
  const receipt = { ...waitingReceipt(), controlPosition: { queueId: 'original', incarnation: 'first', sequence: 1 } }
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(receipt)
  const stop = vi.spyOn(api.sessions, 'stopInputWaiting').mockImplementation(async (_target, ref, cancelOperationId) =>
    ({ ref, cancelOperationId, outcome: 'stopped-before-dispatch', at: 3 }))
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={receipt} />)
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={{ ...receipt,
    controlPosition: { ...receipt.controlPosition, incarnation: 'replacement' } }} />)
  expect(dom.container.querySelector('[data-input-wait-error]')?.textContent).toContain('回执不一致')
  expect(dom.container.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  expect(dom.container.querySelector('[data-input-wait-action="rejoin"]')).toBeNull()
  await dom.click('[data-input-wait-action="check"]')
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(dom.container.querySelector('[data-input-wait-error]')).toBeNull()
  expect(dom.container.querySelector<HTMLButtonElement>('[data-input-wait-action="rejoin"]')?.disabled).toBe(false)
  const button = dom.container.querySelector<HTMLButtonElement>('[data-input-wait-action="stop"]')!
  await act(async () => { button.click(); button.click() })
  expect(stop).toHaveBeenCalledTimes(1)
  expect(stop.mock.calls[0]![1]).toEqual(receipt.ref)
  expect(dom.container.querySelector('[data-input-stop-outcome]')?.getAttribute('data-input-stop-outcome')).toBe('stopped-before-dispatch')
})

it('keeps an in-flight original stop result when the parent reads a newer waiting generation without silently targeting it', async () => {
  const f = await waitingController()
  const receipt = (await f.client.inspectAgentInput({ key: { kind: 'prompt', agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, submissionId: 'local-original' } }))!
  let release!: () => void
  const barrier = new Promise<void>(done => { release = done })
  f.stop.mockImplementation(async (...args) => { await barrier; return f.controller.stopInputWaiting(...args) })
  const refresh = vi.fn(async () => { throw Error('Refresh failed after original ACK') })
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={receipt} onRefresh={refresh} />)
  await dom.click('[data-input-wait-action="stop"]')
  const call = f.stop.mock.calls[0]!
  // A separate explicit owner action wins the race. The UI must not inherit its new generation.
  await f.client.stopAgentInputWaiting({ ref: receipt.ref, cancelOperationId: 'competing-original-stop' })
  const newer = await f.client.rejoinAgentInputWaiting({ ref: receipt.ref })
  expect(newer.ref.waitGeneration).toBe(receipt.ref.waitGeneration + 1)
  await dom.render(<OriginalInputWaitingControl hostId="local" receipt={newer} onRefresh={refresh} />)
  expect(dom.container.querySelector('[data-input-wait-generation]')?.textContent).toContain('当前操作仍绑定原批次')
  await act(async () => release())
  await flushUntil(() => expect(dom.container.querySelector('[data-input-stop-outcome]')?.getAttribute('data-input-stop-outcome')).toBe('stale-generation'))
  expect(dom.container.querySelector('[data-input-wait-generation]')).toBeNull()
  expect(dom.container.textContent!.split('等待批次已变化')).toHaveLength(2)
  expect(dom.container.querySelector('[data-input-wait-error]')?.textContent).toContain('已收到的操作回执保留')
  expect(dom.container.querySelector('[data-input-wait-action="stop"]')).toBeNull()
  expect(f.stop).toHaveBeenCalledTimes(1); expect(call[1].waitGeneration).toBe(1)
  expect(await f.client.inspectAgentInput({ key: receipt.key })).toMatchObject({ ref: newer.ref, control: { state: 'enabled' } })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
