import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENTMUX_CLI_COMMANDS, parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'

function help(method: string) {
  const command = AGENTMUX_CLI_COMMANDS.find(entry => entry.method === method)
  expect(command, method).toBeDefined()
  const rendered = agentMuxCommandHelp(method)
  expect(rendered, method).toContain(command!.summary)
  return rendered!
}

it('distinguishes actions in the live command index, including restore effects and readback', () => {
  const summaries = new Map<string, string>()
  expect(AGENTMUX_CLI_COMMANDS.length).toBeGreaterThan(0)
  for (const { method, summary } of AGENTMUX_CLI_COMMANDS) {
    const key = summary.trim().toLowerCase()
    expect(key, method).not.toBe('')
    expect(summaries.get(key), method).toBeUndefined()
    summaries.set(key, method)
  }
  const brief = agentMuxCommandHelp('storage.restore')!.replace(/\s+/gu, ' ')
  expect(brief).toMatch(/restore apply Apply the preflighted/iu)
  expect(brief).toMatch(/restore inspect Read [^.]+without applying/iu)
  const restore = agentMuxCommandHelp('storage.restore', 'full')!.replace(/\s+/gu, ' ')
  expect(restore).toMatch(/restore apply --operation ID Apply the preflighted/iu)
  expect(restore).toMatch(/restore inspect --operation ID Read [^.]+without applying/iu)
  expect(help('connection.application.access.inspect')).not.toContain('expectedConnectionRevision')
  expect(help('route.executors')).not.toContain('call:{')
  expect(help('browser.profile.cookie-file.discard')).not.toContain('destination')
})

// Check the reader's actual leaf help, including parsers with no flags metadata.
// Each case pins the fields that distinguish this action from adjacent operations.
it.each(Object.entries({
  'storage.restore.preflight': ['generationId', 'manifestHash', 'selectors?:[{sourceId,memberId}]', 'submissionId'],
  'storage.backup.import': ['sourcePath', 'sha256', 'offline'],
  'storage.source.prepare': ['captureId', 'members:[', 'originalSHA256?'],
  'storage.source.restore': ['member:{id,file,target', 'originalSHA256?'],
  'agent.promote.inspect': ['target:{hostId,agentSessionId}', 'operationId?'],
  'topic.knowledge.write': ['entryId', 'certainty', 'expectedRevision', 'expectedResource?'],
  'notebook.storage.change': ['expectedDirectory', 'directory', 'operationId'],
  'agent.continuity.control': ['intentOperationId', 'additionalAttempts?', 'cancel forbids'],
  'agent.conversation.changes': ['checkpoint', 'through?', 'recover?', 'inputProjection?', 'refreshSources:true', 'reattaching observation', 'after installation'],
  'agent.conversation.snapshot.ls': ['source:{providerId,nativeSessionId}', 'after?', 'limit?'],
  'agent.conversation.snapshot.release': ['source:{providerId,nativeSessionId}', 'snapshots[].reference'],
  'agent.native.confirm': ['candidateNativeHandle', 'expectedObservationAt'],
  'agent.native.history.resource': ['recordId', 'partIndex', 'expectedReference', 'representation?'],
  'agent.configuration.set': ['runtimeId', 'expectedRun:{runId}', 'configId,value'],
  'agent.input.changes': ['after?', 'cursor?', 'limit?'],
  'agent.input.resource': ['key,index,revision,maxBytes', 'purpose?'],
  'agent.takeover.advance': ['expectedRuntimeId', 'request'],
  'agent.takeover.cancel.inspect': ['expectedRuntimeId', 'operationId,request'],
  'space.mote.avatar.save': ['beforeRevision', 'pngDataUrl'],
  'space.mote.connection.ls': ['expectedResource', 'workspacePath', 'cursor?'],
  'space.mote.connection.advance': ['enrollment?', 'setup?', 'at most one'],
  'space.mote.dialogue.read': ['kind?', 'eventId?', 'operationId?'],
  'space.mote.dialogue.link': ['expectedRoleRevision', 'messageHostId', 'messageId'],
  'space.mote.dialogue.recovery.ensure': ['expectedRoleRevision', 'reference', 'expectedRun:{runId}'],
  'space.mote.dialogue.recovery.inspect': ['expectedRoleRevision', 'reference', 'expectedRun:{runId}'],
  'file.import': ['expectedRevision:null', 'dataBase64', 'byteLength'],
  'file.upload.inspect': ['expectedRun:{runId}', 'mimeType', 'without dataBase64'],
  'goal.delegation.bind': ['goalId,intent', 'sourceMessageId', 'criterionIds'],
  'goal.delegation.prepare': ['materials?', 'workerHostId?', 'alignmentRevision'],
  'goal.participation.confirm': ['creationOperationId?', 'expectedRun:{runId}', 'evidence'],
  'goal.plan.verify': ['publicKey', 'signature', 'record'],
  'message.federation.dispatch-intake': ['{event}', 'dispatchEvents', 'replyMessageId'],
  'message.federation.intake': ['packet:{envelope', 'sourceChannel', 'provenance'],
  'message.federation.export': ['{authority}', 'sourceIntentDigest'],
  'app.mobile.snapshot.read': ['hostId,readId', 'jpegBase64', '10 minutes'],
  'app.mobile.assets.activate': ['candidateDigest', 'expectedActiveRevision'],
  'app.inspect': ['conversation:{hostId,agentSessionId', 'consumerId?', 'records?'],
  'browser.profile.bookmark.ls': ['folderId', 'operationId?', 'root'],
  'browser.profile.bookmark.edit': ['expectedRevision', 'change', 'create-folder'],
  'browser.profile.bookmark.import': ['sourcePath', 'expectedRevision'],
  'browser.profile.bookmark.export': ['destinationPath', 'expectedRevision'],
  'browser.profile.bookmark.open': ['bookmarkId', 'browserId', 'expectedRevision'],
  'browser.profile.cookie-file.prepare-import': ['source,scope', 'reviewId'],
  'browser.profile.cookie-file.import': ['reviewId', 'approve'],
  'browser.profile.cookie-file.discard': ['reviewId', 'without applying'],
  'browser.profile.cookie-file.export': ['destination,scope', 'approve'],
  'browser.profile.cookie-file.inspect': ['operationId?', 'offset?', 'limit?'],
  'browser.profile.cookie-file.reveal': ['operationId', 'approved export'],
  'connection.room.link.create': ['expectedConnectionRevision', 'externalConversationId'],
  'connection.binding.pause': ['bindingId', 'expectedRevision'],
  'connection.binding.resume': ['bindingId', 'expectedRevision'],
  'connection.binding.detach': ['bindingId', 'expectedRevision'],
  'connection.application.access.get': ['connectionId', 'actor?'],
  'connection.application.access.configure': ['expectedConnectionRevision', 'grantId', 'capabilities'],
  'connection.application.access.inspect': ['operationId', 'without changing grants'],
  'connection.binding.member.inherit': ['expectedBindingRevision', 'expectedGrant:{grantId,revision}'],
  'connection.grant': ['expectedBindingRevision', 'grantId', 'capabilities'],
  'connection.metadata.refresh': ['expectedConnectionRevision', 'subject'],
  'connection.metadata.clear': ['expectedCacheRevision', 'subject'],
  'connection.setup.advance': ['decision:{actionId,value}', 'publicationDraft?', 'unknown result'],
  'connection.enrollment.advance': ['ownRevision', 'decision:{actionId,kind}'],
  'connection.delete': ['operationId', 'connectionId', 'expectedRevision'],
  'connection.link-preview': ['action:"status"', 'authorizationId', 'url'],
  'route.executors': ['agentTarget:{hostId,runtimeId,adoptedRoute}', 'refresh?'],
  'route.configure': ['expectedRevision', 'configuration:{routes,grants,relayEdges?}'],
  'route.call': ['requestId', 'call:{method,params', 'expectedActor?'],
  'route.watch': ['requestId', 'call:{method,params', 'streaming method'],
  'settings.hosts.maintenance-review': ['requestDigest', 'decision', 'approve or reject'],
  'settings.workspaces.register': ['hostId,path', 'expectedHost?'],
  'agent.name.change': ['createOperationId', 'expectedNameRevision'],
  'space.member.name.inspect': ['expectedAdmission', 'object,operationId?']
}))('%s explains its own JSON fields in ordinary help', (method, fields) => {
  const rendered = help(method)
  for (const field of fields) expect(rendered, method).toContain(field)
})

it('keeps the full setup safety rules and exposes the offline profile file contract', () => {
  const setup = 'connection.setup.advance'
  expect(help(setup)).toContain('amux --help --full connection setup advance')
  const full = agentMuxCommandHelp(setup, 'full')
  expect(full).toContain('recover-configuration-effect')
  expect(full).toContain('an unknown submission outcome cannot replay')
  const profile = help('system.metrics.profile.analyze')
  expect(profile).toContain('regular local .cpuprofile file')
  expect(profile).toContain('8 MiB')
  expect(profile).not.toContain('Example JSON:')
})

it('parses rendered examples and rejects missing or crossed action identities before dispatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-input-help-'))
  try {
    const path = join(root, 'request.json')
    const parse = async (method: string, input: unknown, flag = '--input') => {
      await writeFile(path, JSON.stringify(input))
      return parseAgentMuxCliInvocation([...method.split('.'), flag, path])
    }
    for (const [method, required] of [['agent.conversation.snapshot.ls', 'source'], ['browser.profile.bookmark.ls', 'folderId']] as const) {
      const example = /Example JSON: (\{[^\n]*\})/u.exec(help(method))
      expect(example, method).not.toBeNull()
      const input = JSON.parse(example![1]!)
      expect((await parse(method, input)).params).toEqual(input)
      delete input[required]
      await expect(parse(method, input)).rejects.toThrow()
    }
    const preflight = { operationId: 'restore1', generationId: 'backup1', manifestHash: 'a'.repeat(64),
      selectors: [{ sourceId: 'src', memberId: 'member' }] }
    expect((await parse('storage.restore.preflight', preflight, '--data')).params).toEqual(preflight)
    await expect(parse('storage.restore.preflight', { ...preflight, manifestHash: 'bad' }, '--data')).rejects.toThrow()
    const change = { operationId: 'save', expectedRevision: 'revision', configuration: { routes: [], grants: [] } }
    expect((await parse('route.configure', change)).params).toEqual(change)
    await expect(parse('route.executors', change)).rejects.toThrow()
    const read = { operationId: 'op1' }
    expect((await parse('connection.application.access.inspect', read)).params).toEqual(read)
    await expect(parse('connection.application.access.configure', read)).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('advertises update-only Profile flags only on the actions that can parse them', async () => {
  for (const [asset, flag] of [['proxy', '--proxy'], ['view', '--view']] as const) {
    const create = 'browser.profile.' + asset + '.create'
    const update = 'browser.profile.' + asset + '.update'
    const syntax = (path: string) => help(path).split('\n').filter(line =>
      line.startsWith('Usage:') || line.startsWith('Registered options:')).join(' ')
    expect(syntax(create)).not.toContain(flag + ' ')
    expect(syntax(update)).toContain(flag + ' ')
    expect(agentMuxCommandHelp(create, 'full')).not.toContain(flag + ' VALUE')
    expect(agentMuxCommandHelp(update, 'full')).toContain(flag + ' VALUE')
    expect(agentMuxCommandHelp(update, 'full')).not.toContain('--operation-id VALUE')
    await expect(parseAgentMuxCliInvocation([...create.split('.'), flag, 'old'])).rejects.toThrow(/Unsupported option/)
  }
  expect(help('browser.profile.proxy.create')).not.toContain('--expected-revision')
})
