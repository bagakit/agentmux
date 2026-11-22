const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { once } = require('node:events')
const { readFile, writeFile } = require('node:fs/promises')
const [work, url, socketPath, direct, stateDirectory] = process.argv.slice(2)
const scope = process.env.AGENTMUX_REMOTE_VIEW_SCOPE
app.setPath('userData', join(work, 'profile'))
app.on('window-all-closed', () => {})

async function exercise() {
  await app.whenReady()
  const { openMeshDeviceWindow, existingMeshDeviceWindow, openRemoteView, openRemoteViewForDevices, resolvePinnedMeshDeviceLink } = await import(pathToFileURL(join(work, 'main/mesh-device-window.mjs')).href)
  const pairedObservation = scope === 'paired-device-observation'
  const readPaired = pairedObservation ? async (request = { method: 'node.inspect' }) => {
    const { readMeshDeviceNode } = await import(pathToFileURL(join(work, 'main/mesh-device-node.mjs')).href)
    return readMeshDeviceNode({ link: url, ...request }, AbortSignal.timeout(6000), join(work, 'mobile'))
  } : undefined
  if (readPaired) {
    assert.equal(await readPaired(), null, 'Reading an unpaired profile does not create a key')
    assert.equal(BrowserWindow.getAllWindows().length, 0)
  }
  const confirmations = []
  const open = () => openRemoteViewForDevices({}, url, join(work, 'mobile'),
    readPaired ? link => confirmations.push(link) : undefined)
  await Promise.all([open(), open()])
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  let window = existingMeshDeviceWindow(url)
  const ev = async source => {
    const payload = await window.webContents.executeJavaScript(
      '(async () => { try { return { value: await (' + source + ') } } catch (error) { return { issue: String(error?.message ?? error) } } })()', true)
    if (payload.issue) throw Error(source + ': ' + payload.issue)
    return payload.value
  }
  const clickText = text => ev(`Array.from(document.querySelectorAll('button')).find(x => x.innerText.includes(${JSON.stringify(text)})).click()`)
  const waitFor = async (source, description) => {
    const deadline = Date.now() + 45000
    do {
      const result = await ev(source)
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 150))
    } while (Date.now() < deadline)
    throw Error('Missing ' + description + ': ' + (await ev('document.body.innerText')).slice(0, 650))
  }
  const liveWorkface = endpoint => `(async () => {
    try {
      const live = await window.readOriginalDeviceWorkface(crypto.randomUUID())
      return live?.relay?.endpoint === ${JSON.stringify(endpoint)}
    } catch { return false }
  })()`
  async function capture(name) {
    if (process.env.AGENTMUX_MESH_SCREEN_DIR) {
      await ev("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))")
      await writeFile(join(process.env.AGENTMUX_MESH_SCREEN_DIR, name + '.png'), (await window.webContents.capturePage()).toPNG())
    }
  }
  await waitFor("document.body.innerText.includes('复制访问公钥')", 'device key action')
  assert.equal(await ev("document.body.innerText.includes('Original device agent')"), false)
  assert.equal(await ev("document.body.innerText.includes('Phone & Devices')"), false)
  await capture('device-pair')
  await ev("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } })")
  await clickText('复制访问公钥')
  const publicKey = await waitFor("document.querySelector('.mobile-startup-observation code')?.innerText", 'public key')
  await assert.rejects(openRemoteView({}, { deviceLinks: [url] }, join(work, 'mobile')))
  if (readPaired) assert.equal(await readPaired().catch(() => null), null, 'An existing but unapproved key cannot read the Node')
  assert.equal(window.isDestroyed(), false, 'An unapproved automatic opening retains the pairing window')
  assert.equal(await ev("document.body.innerText.includes('Original device agent')"), false)
  if (readPaired) assert.deepEqual(confirmations, [], 'The loaded window has no pairing receipt before approval')
  const approval = once(process, 'message')
  process.send({ publicKey })
  const qualifications = (await approval)[0]
  assert.equal(qualifications.approved, true)
  await clickText('重新连接')
  await waitFor(liveWorkface(new URL(url).host), 'authorized original Gateway workface')
  if (readPaired) {
    assert.deepEqual(confirmations, [url], 'Only the exact saved offer reports the approved connection')
    const original = await ev('window.readOriginalDeviceWorkface(crypto.randomUUID())')
    await assert.rejects(openRemoteView({}, { expectedRuntimeId: 'another-runtime', deviceLinks: [url] }, join(work, 'mobile')))
    assert.equal(window.isDestroyed(), false, 'Refusing a foreign Runtime retains the existing workface')
    window.destroy()
    assert.equal(BrowserWindow.getAllWindows().length, 0)
    const observation = await readPaired()
    assert.equal(observation?.node.runtimeId, original.runtimeId, 'A closed workface does not hide an approved original Runtime')
    assert.equal(observation.node.alias, 'paired-device')
    const resources = await readPaired({ method: 'node.resources', expectedRuntimeId: original.runtimeId })
    assert.equal(resources?.node.runtimeId, original.runtimeId)
    assert.equal(resources.status, 'withheld')
    assert.equal(Object.hasOwn(resources, 'sample'), false, 'The enrolled device must observe the original publication boundary')
    await assert.rejects(readPaired({ method: 'node.resources', expectedRuntimeId: 'another-runtime' }),
      'The same approved key may not return resources for a different Runtime')
    assert.equal(BrowserWindow.getAllWindows().length, 0)
    console.log('Devices confirmed the paired Runtime without leaving a workface open')
    return
  }
  if (scope === 'signed-route') {
    const deviceWindow = window
    const { socketPath: carrierSocket, edgeId, secondEdgeId, actor, identity, target } = qualifications.signedRoute
    const { remoteRelayHostViews } = await import(pathToFileURL(join(work, 'main/remote-host-view.mjs')).href)
    const { connectAgentMuxRpc } = await import(pathToFileURL(join(work, 'main/public-rpc-client.mjs')).href)
    const carrier = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: carrierSocket } })
    const receiver = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try {
      let routeChoices = 0
      const original = {
        forwardRpc: (method, params, context, fence) => {
          if (method === 'route.choices') routeChoices++
          return carrier.call(method, params, { signal: context.signal, runtimeFence: fence })
        },
        subscribeRpc: (method, params, handlers) => carrier.subscribe(method, params, handlers),
      }
      const runtime = { openRemoteRelayViews: signal => remoteRelayHostViews(original, () => true, signal) }
      const openSigned = () => openRemoteView(runtime, { relayEdgeId: edgeId, expectedRuntimeId: qualifications.runtimeId }, join(work, 'mobile'))
      const ids = () => BrowserWindow.getAllWindows().map(candidate => candidate.id).sort()
      const resource = await carrier.call('node.resources', { relayEdgeId: edgeId, expectedRuntimeId: qualifications.runtimeId })
      assert.equal(resource.status, 'available')
      assert.equal(resource.node.runtimeId, qualifications.runtimeId)
      await assert.rejects(openSigned(), { code: 'HOST_ROUTE_NOT_DELEGATED' })
      assert.deepEqual(ids(), [deviceWindow.id], 'resource access must leave the separately approved device window alone')

      const grant = async (operationId, scopes) => {
        const { revision } = await receiver.call('route.inspect', {})
        await receiver.call('route.configure', { expectedRevision: revision, operationId,
          configuration: { routes: [], grants: [{ id: 'fixture-read-only-workface', delegator: identity, actor, destination: target, scopes }] } })
      }
      const readScopes = ['runtime.owner.identity', 'runtime.bootstrap', 'runtime.events', 'runtime.release-consumer',
        'runtime.attachment-watch', 'runtime.replay-watch', 'space.ls', 'space.inspect', 'space.snapshot', 'space.watch', 'space.sessions.watch',
        ...['readAgentSession', 'runtimeSubject', 'statusAgent', 'attachTerminal', 'refreshRunAttachment',
          'readRunReplay', 'releaseRunAttachment', 'readAgentConversation'].map(method => 'runtime.invoke/' + method)]
      const eventReadScopes = readScopes.filter(method => method !== 'runtime.bootstrap')
      await grant('grant-workface-events-without-input-observation', eventReadScopes)
      await openSigned()
      window = BrowserWindow.getAllWindows().find(candidate => candidate !== deviceWindow)
      assert.ok(window?.isVisible())
      assert.equal(new URLSearchParams(new URL(window.webContents.getURL()).hash.slice(1)).get('signed'), '1')
      assert.notEqual(window.webContents.session, deviceWindow.webContents.session)
      assert.equal(await ev("document.body.innerText.includes('复制访问公钥')"), false)
      await waitFor(`(() => {
        if (document.body.innerText.includes('Original device agent')) return true
        const retry = Array.from(document.querySelectorAll('button')).find(button => button.innerText === '重新读取 Focus')
        if (retry && !window.fixtureRetriedFocus) { window.fixtureRetriedFocus = true; retry.click() }
        return false
      })()`, 'signed original Session')
      await clickText('Original device agent')
      const editor = "document.querySelector('[aria-label=\"Message Agent\"]')"
      const draft = 'Retained original signed route draft'
      const hasDraft = `Object.values(localStorage).some(value => value.includes(${JSON.stringify(draft)}))`
      await waitFor(`Boolean(${editor})`, 'original signed composer')
      await ev(`(${editor}.focus(), document.execCommand('insertText', false, ${JSON.stringify(draft)}))`)
      await waitFor(hasDraft, 'saved signed draft before grant changes')
      await waitFor("Boolean(document.querySelector('[aria-label=\"查看终端\"]'))", 'terminal selection for the signed reader')
      await ev("document.querySelector('[aria-label=\"查看终端\"]').click()")
      await waitFor(`document.querySelector('.xterm')?.readContinuityBuffer?.().includes(${JSON.stringify(qualifications.marker)})`,
        'old bytes of the original live PTY through the signed reader')
      const originalWindows = ids()
      await openSigned()
      assert.deepEqual(ids(), originalWindows, 'an unavailable input scope observation must not displace the admitted reader')
      assert.equal(await ev(hasDraft), true)
      console.log('Signed Relay reused the original workface without the separate input scope observation')
      await grant('grant-original-read-only-workface', readScopes)
      const owner = await ev("window.amuxRemoteHostView.request(crypto.randomUUID(), 'runtime.owner.identity', {})")
      assert.equal(owner.ok, true)
      const fence = { runtimeId: owner.value.owner.runtimeId, ownerInstanceId: owner.value.owner.ownerInstanceId }
      assert.equal(fence.runtimeId, qualifications.runtimeId)
      const targetRun = { agentSessionId: qualifications.agentSessionId, expectedRun: qualifications.run }
      const invoke = (method, input) => ev(`window.amuxRemoteHostView.request(crypto.randomUUID(), 'runtime.invoke',
        ${JSON.stringify({ consumerId: 'private-channel-check', fence, invocation: { method, args: [{ ...targetRun, ...input }] } })},
        ${JSON.stringify(fence)})`)
      const write = data => invoke('writeAgent', { source: 'user', data })
      const submit = operationId => invoke('submitAgentPrompt', { operationId, prompt: 'Signed channel fixture prompt',
        admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' })
      const expectRefusal = async call => assert.equal((await call).error?.code, 'HOST_ROUTE_NOT_DELEGATED')
      await expectRefusal(write('private-refused-input'))
      await expectRefusal(submit('refused-read-only-prompt'))
      const windows = ids()
      await openSigned()
      assert.deepEqual(ids(), windows, 'the same current signed reader should be reused')
      const beforeSelection = routeChoices
      const selected = await openRemoteViewForDevices(runtime, { expectedRuntimeId: qualifications.runtimeId,
        candidates: [{ relayEdgeId: edgeId }, { relayEdgeId: secondEdgeId }, { deviceLinks: [url] }] }, join(work, 'mobile'))
      assert.equal(selected.runtimeId, qualifications.runtimeId)
      assert.equal(routeChoices - beforeSelection, 1, 'Both signed candidates use one exact source route discovery')
      assert.ok([0, 2].includes(selected.candidate), 'Either independently granted original window can win')
      assert.deepEqual(ids(), windows, 'Mixed opening keeps both expressly opened windows and reuses the confirmed choice')
      console.log('Signed Relay candidates shared one original route discovery')

      await ev(`(() => {
        const settings = document.querySelector('[aria-label="手机设置与连接"]')
        if (settings) settings.click()
        else document.querySelector('[aria-label="当前对话操作"]').click()
        return Boolean(settings)
      })()`).then(async opened => {
        if (!opened) {
          await waitFor("Boolean(document.querySelector('[aria-label=\"手机设置、提醒与诊断\"]'))", 'signed settings via Session actions')
          await ev("document.querySelector('[aria-label=\"手机设置、提醒与诊断\"]').click()")
        }
      })
      await waitFor("Boolean(document.querySelector('.mobile-drawer-connection'))", 'original connection settings')
      await ev("document.querySelector('.mobile-drawer-connection').click()")
      await waitFor("Array.from(document.querySelectorAll('button')).some(button => button.innerText === 'Check input access')", 'input access check')
      const expectChannels = async (prompt, terminal) => {
        await clickText('Check input access')
        const message = `Last checked · Prompt input ${prompt} · Terminal input ${terminal}`
        await waitFor(`document.querySelector('[role=dialog]')?.innerText.includes(${JSON.stringify(message)})`, message)
      }
      await expectChannels('read-only', 'read-only')
      const promptScope = 'runtime.invoke/submitAgentPrompt', terminalScope = 'runtime.invoke/writeAgent'
      await grant('grant-both-input-channels', [...readScopes, promptScope, terminalScope])
      await expectChannels('granted', 'granted')
      await grant('revoke-terminal-input-only', [...readScopes, promptScope])
      await expectChannels('granted', 'read-only')
      await expectRefusal(write('terminal-only-revocation'))
      const prompt = await submit('original-granted-prompt')
      assert.equal(prompt.ok, true, `the original receiver still accepts the granted prompt channel (${prompt.error?.code ?? ''} ${prompt.error?.message ?? ''})`)
      await grant('restore-both-before-prompt-revocation', [...readScopes, promptScope, terminalScope])
      await expectChannels('granted', 'granted')
      await grant('revoke-prompt-input-only', [...readScopes, terminalScope])
      await expectChannels('read-only', 'granted')
      await expectRefusal(submit('revoked-prompt-with-terminal-grant'))
      const terminal = await write('original-granted-terminal')
      assert.equal(terminal.ok, true, `the original receiver still accepts the granted terminal channel (${terminal.error?.code ?? ''} ${terminal.error?.message ?? ''})`)
      await grant('revoke-both-input-channels', readScopes)
      await expectChannels('read-only', 'read-only')
      await ev("document.querySelector('[aria-label=\"关闭面板\"]').click()")
      await waitFor(`document.querySelector('.xterm')?.readContinuityBuffer?.().includes(${JSON.stringify(qualifications.marker)})`,
        'original terminal bytes after input permission changes')
      assert.equal(await ev(hasDraft), true, 'input access checks retain the original draft')
      assert.deepEqual(ids(), windows, 'input access checks retain the original windows')
      console.log('Signed Relay input channels reported and enforced each individual grant and revocation')

      await ev(`(() => {
        const release = window.amuxRemoteHostView.onFrame((_token, kind, value) => {
          if (kind === 'event' && value?.type === 'error' && value.error?.code === 'HOST_ROUTE_NOT_DELEGATED') {
            window.fixtureObservedEventRevocation = true
            release()
          }
        })
        return true
      })()`)
      await grant('revoke-events-only', readScopes.filter(method => method !== 'runtime.events'))
      await waitFor('window.fixtureObservedEventRevocation', 'original reader reports revoked events')
      await assert.rejects(openSigned(), { code: 'HOST_ROUTE_NOT_DELEGATED' })
      assert.deepEqual(ids(), windows, 'revocation must retain both workfaces')
      window = deviceWindow
      await waitFor(liveWorkface(new URL(url).host), 'independently approved device after signed grant revocation')
      console.log('Signed Relay Remote View kept the original actor, read its terminal, and refused resource-only, write and revoked access')
    } finally { await Promise.all([carrier.dispose(), receiver.dispose()]) }
    return
  }
  if (scope && scope !== 'authority') {
    const directOffer = JSON.parse(direct)
    const pin = Buffer.concat([Buffer.from([4]), Buffer.from(directOffer.daemonPublicKeyB64, 'base64')]).toString('base64url')
    const directLink = await resolvePinnedMeshDeviceLink('http://' + directOffer.relay.endpoint + '/#' + pin)
    const partition = window.webContents.session
    const ids = () => BrowserWindow.getAllWindows().filter(candidate => candidate.webContents.session === partition).map(candidate => candidate.id)
    assert.deepEqual(ids(), [window.id])
    const readers = async () => (await readFile(join(stateDirectory, 'remote-view-session-readers.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
    async function openDeviceConnectionDetails() {
      await waitFor("document.querySelector('[aria-label=\"手机设置与连接\"]')", 'device connection settings')
      await ev("document.querySelector('[aria-label=\"手机设置与连接\"]').click()")
      await waitFor("document.querySelector('.mobile-drawer-connection')", 'device connection details')
      await ev("document.querySelector('.mobile-drawer-connection').click()")
    }
    async function clickDeviceReconnect() {
      await waitFor(`Array.from(document.querySelectorAll('[role="dialog"] button')).some(button => button.innerText === '重新连接')`, 'in-band reconnect in the existing device window')
      await clickText('重新连接')
    }
    if (scope === 'explicit-device-retry') {
      const originalReader = (await readers()).at(-1)
      const originalId = window.id
      await openDeviceConnectionDetails()
      const paused = once(process, 'message')
      process.send({ pauseSavedCarrier: true })
      assert.deepEqual((await paused)[0], { savedCarrierPaused: true })
      await clickDeviceReconnect()
      const restored = once(process, 'message')
      process.send({ resumeSavedCarrier: true })
      assert.deepEqual((await restored)[0], { savedCarrierRestored: true })
      await waitFor(liveWorkface(new URL(url).host), 'recovered original explicit carrier')
      assert.deepEqual(ids(), [originalId])
      assert.deepEqual((await readers()).at(-1), originalReader)
      console.log('Remote View manually reconnected its original explicit device reader')
      return
    }
    if (scope === 'saved-device-carriers') {
      const { connectionOfferUrl } = await import('@agentmux/relay/offer')
      const standbys = [39301, 39302, 39303].map(port => {
        const endpoint = `127.0.0.1:${port}`
        return connectionOfferUrl(`http://${endpoint}`, { ...directOffer, relay: { endpoint, useTls: false } })
      })
      const links = [...standbys, directLink, url], attempted = new Set()
      let directAvailable = false
      partition.webRequest.onBeforeRequest({ urls: links.slice(0, -1).map(link => 'ws://' + new URL(link).host + '/*') },
        (request, respond) => {
          const endpoint = new URL(request.url).host
          attempted.add(endpoint)
          respond({ cancel: endpoint !== directOffer.relay.endpoint || !directAvailable })
        })
      try {
        window.destroy()
        const opening = { expectedRuntimeId: qualifications.runtimeId, deviceLinks: links }
        const receipt = await openRemoteView({}, opening, join(work, 'mobile'))
        assert.equal(receipt.runtimeId, qualifications.runtimeId)
        assert.equal(receipt.link, url)
        assert.ok(attempted.size >= 3, 'backup selection must proceed beyond the in-flight batch')
        window = existingMeshDeviceWindow(url)
        const originalId = window.id, originalReader = (await readers()).at(-1)
        assert.equal(originalReader.fence.runtimeId, qualifications.runtimeId)
        await openDeviceConnectionDetails()
        const paused = once(process, 'message')
        process.send({ pauseSavedCarrier: true })
        assert.deepEqual((await paused)[0], { savedCarrierPaused: true })
        await waitFor(`Array.from(document.querySelectorAll('[role="dialog"] button')).some(button => button.innerText === '重新连接')`, 'in-band reconnect in the existing device window')
        directAvailable = true
        await clickText('重新连接')
        await waitFor(liveWorkface(directOffer.relay.endpoint), 'an approved standby in the original device window')
        await waitFor(`document.querySelector('[role="dialog"]')?.innerText.includes(${JSON.stringify(directOffer.relay.endpoint)})`,
          'connection details report the newly confirmed carrier')
        assert.deepEqual(ids(), [originalId])
        const restored = (await readers()).at(-1)
        assert.deepEqual(restored, originalReader, 'manual retry retains the exact admitted Hosted consumer and Runtime fence')
        console.log('Remote View reached the fifth saved carrier and manually reconnected the original reader')
      } finally { partition.webRequest.onBeforeRequest(null) }
      return
    }
    if (scope === 'hosted-opening') {
      const { remoteHostView } = await import(pathToFileURL(join(work, 'main/remote-host-view.mjs')).href)
      const { connectAgentMuxRpc } = await import(pathToFileURL(join(work, 'main/public-rpc-client.mjs')).href)
      const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
      const entered = Promise.withResolvers(), ready = Promise.withResolvers()
      const original = {
        forwardRpc: (method, params, context, fence) => rpc.call(method, params, { signal: context.signal, runtimeFence: fence }),
        subscribeRpc: async (method, params, handlers) => {
          if (method === 'runtime.events') { entered.resolve(); await ready.promise }
          return rpc.subscribe(method, params, handlers)
        },
      }
      try {
        const expectedRuntimeId = qualifications.runtimeId
        let generation = 0
        const runtime = { openRemoteHostView: (_id, expected, signal) => {
          const carrier = generation
          return remoteHostView(original, () => carrier === generation, expected, signal)
        } }
        const hostId = 'fixture-host', directory = join(work, 'mobile')
        const sole = openRemoteViewForDevices(runtime, { expectedRuntimeId, hostId }, directory)
        void sole.catch(() => {})
        await entered.promise
        const host = existingMeshDeviceWindow('host:' + JSON.stringify([expectedRuntimeId, hostId]))
        assert.ok(host)
        assert.equal(host.isVisible(), false, 'a window without its original events must remain provisional')
        ready.resolve()
        assert.deepEqual(await sole, { candidate: 0, runtimeId: expectedRuntimeId })
        assert.equal(host.isVisible(), true)
        generation++
        assert.deepEqual(await openRemoteViewForDevices(runtime, { expectedRuntimeId, hostId }, directory), { candidate: 0, runtimeId: expectedRuntimeId })
        const replacementHost = existingMeshDeviceWindow('host:' + JSON.stringify([expectedRuntimeId, hostId]))
        assert.notEqual(replacementHost, host)
        assert.equal(replacementHost.isVisible(), true)
        assert.equal(host.isDestroyed(), false, 'a replacement Host client retains the old workface')
        replacementHost.destroy()
        host.destroy()

        await ev(`(() => {
          const read = window.readOriginalDeviceWorkface
          const waiting = new Promise(resolve => { window.releaseOriginalDeviceRead = resolve })
          window.readOriginalDeviceWorkface = async token => { await waiting; return read(token) }
          return true
        })()`)
        const newWindow = once(app, 'browser-window-created')
        const foreignHost = { openRemoteHostView: (_id, _expected, signal) => remoteHostView(original, () => true, 'different-runtime', signal) }
        const mixed = openRemoteViewForDevices(foreignHost, { expectedRuntimeId,
          candidates: [{ hostId }, { deviceLinks: [url] }] }, directory)
        void mixed.catch(() => {})
        const [, replacement] = await newWindow
        const closed = once(replacement, 'closed')
        assert.equal(replacement.isVisible(), false)
        await ev('(window.releaseOriginalDeviceRead(), true)')
        const receipt = await mixed
        assert.equal(receipt.candidate, 1)
        assert.equal(receipt.link, url)
        assert.equal(existingMeshDeviceWindow(url).id, window.id)
        assert.ok(replacement.isDestroyed() || !replacement.isVisible(), 'the losing provisional window must never become visible')
        await closed
        assert.equal(replacement.isDestroyed(), true, 'the losing provisional window is released')
        const gatewayWindow = window
        await ev(`(window.readOriginalDeviceWorkface = () => new Promise(() => {}), true)`)
        await openMeshDeviceWindow(directLink, directory)
        window = existingMeshDeviceWindow(directLink)
        await waitFor(liveWorkface(directOffer.relay.endpoint), 'second existing device reader')
        const reused = await openRemoteView({}, { expectedRuntimeId, deviceLinks: [url, directLink] }, directory)
        assert.equal(reused.link, directLink)
        assert.deepEqual(ids().toSorted(), [gatewayWindow.id, window.id].toSorted(), 'the responsive existing window can win while the other waits')
        gatewayWindow.destroy()
        console.log('Remote View confirmed the sole Host and adopted the late original device window')

        window.destroy()
        partition.webRequest.onBeforeRequest({ urls: ['ws://' + directOffer.relay.endpoint + '/*'] },
          (_request, respond) => respond({ cancel: true }))
        try {
          const receipt = await openRemoteViewForDevices(foreignHost, { expectedRuntimeId,
            candidates: [{ hostId }, { deviceLinks: [directLink, url] }] }, directory)
          assert.equal(receipt.candidate, 1)
          assert.equal(receipt.link, url)
          assert.deepEqual(receipt.failures?.filter(failure => failure.deviceLink !== undefined),
            [{ candidate: 1, deviceLink: directLink, phase: 'transport', outcome: 'failed' }])
          assert.ok(receipt.failures.some(failure => failure.candidate === 0 && failure.deviceLink === undefined),
            'the unrelated Host keeps its own observed stage')
          console.log('Remote View preserved the original Host and device link failure attribution')
        } finally { partition.webRequest.onBeforeRequest(null) }
      } finally { ready.resolve(); await rpc.dispose() }
      return
    }
    if (scope === 'opening-unavailable') {
      window.destroy()
      const endpoints = [directOffer.relay.endpoint, new URL(url).host]
      const target = { expectedRuntimeId: qualifications.runtimeId, deviceLinks: [directLink, url] }
      const openFromDevices = () => openRemoteViewForDevices({}, target, join(work, 'mobile'))
      const openingWith = async silent => {
        const dials = []
        partition.webRequest.onBeforeRequest({ urls: endpoints.map(endpoint => 'ws://' + endpoint + '/*') }, (request, respond) => {
          const endpoint = new URL(request.url).host
          dials.push(endpoint)
          if (endpoint !== silent) respond({ cancel: true })
        })
        try {
          const failure = await openFromDevices()
          assert.equal(typeof failure.unavailable, 'string')
          assert.equal(Object.hasOwn(failure, 'runtimeId'), false, 'A failed opening does not bind a Runtime')
          assert.deepEqual(dials.toSorted(), endpoints.toSorted(), 'Diagnostic collection does not dial either original candidate again')
          assert.deepEqual(ids(), [], 'A failed opening does not present a provisional window')
          return failure
        } finally { partition.webRequest.onBeforeRequest(null) }
      }
      const failed = candidate => ({ candidate, phase: 'transport', outcome: 'failed' })
      const all = await openingWith()
      assert.deepEqual(all.failures.toSorted((a, b) => a.candidate - b.candidate), [failed(0), failed(1)],
        'The original Devices failure carries both observed transport stages')
      const mixed = await openingWith(endpoints[0])
      assert.match(mixed.unavailable, /did not confirm workface access in time/)
      assert.deepEqual(mixed.failures, [failed(1)], 'The original deadline retains the observed stage and leaves the silent route unknown')
      const restored = await openFromDevices()
      assert.equal(restored.runtimeId, target.expectedRuntimeId)
      assert.equal(restored.link, directLink)
      assert.equal(ids().length, 1, 'The same saved intent opens again after both fault cuts are removed')
      console.log('Remote View unavailable evidence: ' + JSON.stringify(mixed))
      console.log('Remote View reported actual failed routes and kept the silent route unknown at its original deadline')
      return
    }
    if (process.env.AGENTMUX_REMOTE_VIEW_SCOPE === 'live-continuity') {
      window.destroy()
      const expectedRuntimeId = qualifications.runtimeId
      let directDials = 0, receipt
      partition.webRequest.onBeforeRequest({ urls: ['ws://' + directOffer.relay.endpoint + '/*'] }, (_request, respond) => {
        directDials++
        respond({ cancel: true })
      })
      try {
        receipt = await openRemoteView({}, { expectedRuntimeId, deviceLinks: [directLink, url] }, join(work, 'mobile'))
      } finally { partition.webRequest.onBeforeRequest(null) }
      assert.equal(directDials, 1, 'reporting connection stages does not add dials')
      assert.deepEqual(receipt, { runtimeId: expectedRuntimeId, link: url,
        failures: [{ candidate: 0, phase: 'transport', outcome: 'failed' }] }, 'the original opening carries the failed primary stage and adopted Gateway')
      console.log('Remote View opening reported the failed primary stage and adopted Gateway')
      window = existingMeshDeviceWindow(url)
      const originalId = window.id
      await waitFor("document.body.innerText.includes('Original device agent')", 'original Agent in the default Remote View')
      await clickText('Original device agent')
      const editor = "document.querySelector('[aria-label=\"Message Agent\"]')"
      const draft = 'Unsent draft through the live carrier cut'
      const hasDraft = `Object.keys(localStorage).some(key => localStorage.getItem(key).includes(${JSON.stringify(draft)}))`
      await waitFor(`Boolean(${editor})`, 'original composer')
      await ev(`(${editor}.focus(), document.execCommand('insertText', false, ${JSON.stringify(draft)}))`)
      await waitFor(hasDraft, 'saved original draft before the carrier cut')
      await ev("document.querySelector('[aria-label=\"查看终端\"]').click()")
      const terminal = "document.querySelector('.xterm')"
      const content = `${terminal}?.readContinuityBuffer?.()`
      const waitForOutput = (phase, description) => waitFor(
        `${content}?.includes('remote-view-output-' + ${JSON.stringify(phase)} + '-')`, description).catch(async error => {
        await ev("document.querySelector('[aria-label=\"终端阅读与状态\"]')?.click()")
        throw Error(error.message + '\nTerminal buffer: ' + await ev(`${content}?.slice(-1100)`) +
          '\nReading status: ' + await ev("document.querySelector('.mobile-terminal-reading')?.innerText ?? document.body.innerText.slice(-850)"))
      })
      await waitFor(`typeof ${terminal}?.readContinuityBuffer === 'function'`, 'original terminal buffer')
      await ev(`(window.continuityTerminal = ${terminal}, true)`)
      const output = once(process, 'message')
      process.send({ terminalReady: true })
      assert.deepEqual((await output)[0], { outputRunning: true })
      await waitForOutput('before', 'live output on the original terminal')

      const paused = once(process, 'message')
      process.send({ pauseGateway: true })
      assert.deepEqual((await paused)[0], { gatewayPaused: true })
      assert.equal(await ev(hasDraft), true, 'the original draft survives the carrier cut')
      await waitFor(liveWorkface(directOffer.relay.endpoint), 'approved alternate carrier in the original window')
      await waitForOutput('after', 'fresh native PTY output in the original terminal')
      assert.deepEqual(ids(), [originalId])
      assert.equal(await ev(`window.continuityTerminal === ${terminal}`), true, 'the original terminal canvas survives carrier recovery')
      await ev("document.querySelector('[aria-label=\"查看对话\"]').click()")
      await waitFor(`${editor}?.innerText === ${JSON.stringify(draft)}`, 'original unsent draft after carrier recovery')
      const validated = once(process, 'message')
      process.send({ continuity: { windowId: originalId, sameTerminal: true, draftRetained: true, freshOutput: true } })
      assert.deepEqual((await validated)[0], { validated: true })
      return
    }
    if (process.env.AGENTMUX_REMOTE_VIEW_SCOPE === 'first-state-stall') {
      const command = join(stateDirectory, 'workface-stall-command')
      window.destroy()
      await writeFile(command, 'cold', { mode: 0o600 })
      const started = performance.now()
      const receipt = await openRemoteView({}, { expectedRuntimeId: qualifications.runtimeId, deviceLinks: [directLink, url] }, join(work, 'mobile'))
      const elapsed = Math.round(performance.now() - started)
      assert.deepEqual(receipt, { runtimeId: qualifications.runtimeId, link: url,
        failures: [{ candidate: 0, phase: 'initial-state', outcome: 'unconfirmed' }] })
      assert.ok(elapsed < 15_000, 'renderer confirms a qualified alternate inside Main opening budget')
      console.log(`Remote View confirmed the cold alternate after ${elapsed} ms`)
      window = existingMeshDeviceWindow(url)
      assert.deepEqual(ids(), [window.id])
      await waitFor(liveWorkface(new URL(url).host), 'the cold alternate reader')
      await waitFor("document.body.innerText.includes('Original device agent')", 'original Session after cold handover')
      await writeFile(command, 'warm', { mode: 0o600 })
      await waitFor(liveWorkface(directOffer.relay.endpoint), 'the recovered original reader')
        .catch(async error => { throw Error(error.message + '\nLive workface: ' + JSON.stringify(await ev("window.readOriginalDeviceWorkface(crypto.randomUUID())"))) })
      assert.deepEqual(ids(), [window.id])
      await waitFor("document.body.innerText.includes('Original device agent')", 'original Session after warm handover')
      console.log(`Remote View first-state handover took ${elapsed} ms at cold opening and retained window ${window.id} on warm recovery`)
      return
    }
    if (process.env.AGENTMUX_REMOTE_VIEW_SCOPE === 'opening-budget') {
      const portal = join(work, 'mobile'), expectedRuntimeId = qualifications.runtimeId
      const remote = deviceLinks => openRemoteView({}, { expectedRuntimeId, deviceLinks }, portal)
      const directDial = 'ws://' + directOffer.relay.endpoint + '/*', gatewayDial = 'ws://' + new URL(url).host + '/*'
      const launched = []
      const track = (_event, candidate) => { if (candidate.webContents.session === partition) launched.push(candidate) }
      const opened = id => ({ runtimeId: expectedRuntimeId, link: id })
      app.on('browser-window-created', track)
      try {
        // Stall the read in the old window, without retracting the window's real transport or authority.
        await ev("(() => { window.readOriginalDeviceWorkface = () => new Promise(() => {}); return true })()")
        partition.webRequest.onBeforeRequest({ urls: [directDial] }, () => {})
        const initial = once(app, 'browser-window-created')
        const backup = remote([directLink, url])
        void backup.catch(() => {})
        const early = await Promise.race([initial.then(() => true), new Promise(resolve => setTimeout(resolve, 3500, false))])
        assert.equal(early, true, 'a stalled old reader must not hold back the healthy new opening')
        assert.deepEqual(await backup, opened(url))
        assert.equal(window.isDestroyed(), false)
        launched.splice(0).forEach(candidate => candidate.destroy())

        // When neither route responds, the reuse observer and provisional window have one deadline.
        partition.webRequest.onBeforeRequest({ urls: [directDial, gatewayDial] }, () => {})
        const start = performance.now()
        await assert.rejects(remote([directLink, url]), /did not confirm workface access in time/)
        const elapsed = performance.now() - start
        assert.ok(elapsed >= 14_000 && elapsed < 17_500, `expected one opening budget, observed ${Math.round(elapsed)} ms`)
        assert.deepEqual(ids(), [window.id], 'the timeout must close only the provisional window')
        window.destroy()
        launched.length = 0

        // Reverse two all-eligible intents. Hold their respective alternate at the actual WebSocket dial.
        partition.webRequest.onBeforeRequest({ urls: [directDial, gatewayDial] }, (details, continuation) => {
          const first = launched[0]?.webContents.id === details.webContentsId
          if (first === (new URL(details.url).host === directOffer.relay.endpoint)) continuation({})
        })
        const ordered = await Promise.all([remote([directLink, url]), remote([url, directLink])])
        assert.deepEqual(ordered, [opened(directLink), opened(url)], 'reversed pending requests must retain each preferred carrier')
        assert.equal(new Set(ids()).size, 2)
        launched.splice(0).forEach(candidate => candidate.destroy())

        // A different set can overlap and choose the very same carrier. Release its real dial after the first is visible.
        let releaseGateway = false
        const delayed = []
        partition.webRequest.onBeforeRequest({ urls: [directDial, gatewayDial] }, (details, continuation) => {
          if (new URL(details.url).host === directOffer.relay.endpoint) return
          if (!releaseGateway && launched[1]?.webContents.id === details.webContentsId) { delayed.push(continuation); return }
          continuation({})
        })
        const first = remote([directLink, url]), same = remote([directLink, url]), overlap = remote([url])
        for (const value of [first, same, overlap]) void value.catch(() => {})
        assert.deepEqual(await first, opened(url))
        window = existingMeshDeviceWindow(url)
        await waitFor(liveWorkface(new URL(url).host), 'fresh Gateway workface before the overlapping admission')
        releaseGateway = true
        delayed.forEach(continuation => continuation({}))
        assert.deepEqual(await Promise.all([same, overlap]), [opened(url), opened(url)])
        assert.equal(launched.length, 2, 'only identical ordered intents may share an in-flight opening')
        assert.deepEqual(ids(), [window.id], 'overlapping openings with the same admitted carrier must present one window')
        console.log(`Remote View sharing one opening budget completed at ${Math.round(elapsed)} ms and preserved distinct ordered intents`)
      } finally {
        partition.webRequest.onBeforeRequest(null)
        app.off('browser-window-created', track)
      }
      return
    }
    const editor = "document.querySelector('[aria-label=\"Message Agent\"]')"
    const originalConversation = `document.querySelector('.mobile-conversation')?.dataset.agentSessionId === ${JSON.stringify(qualifications.agentSessionId)}`
    const originalRows = "document.querySelectorAll('.mobile-agent-row__open')"
    async function openOriginalConversation() {
      if (!await ev(originalConversation)) {
        assert.equal(await ev(`${originalRows}.length`), 1, 'The isolated fixture exposes only the original Agent')
        await ev(`${originalRows}[0].click()`)
      }
      await waitFor(`(${originalConversation}) && Boolean(${editor})`, 'original explicit composer')
    }
    const draft = 'Retained explicit Gateway draft'
    const hasDraft = `Object.keys(localStorage).some(key => localStorage.getItem(key).includes(${JSON.stringify(draft)}))`
    await waitFor(`(${originalConversation}) || ${originalRows}.length === 1`, 'original Gateway Session')
    await openOriginalConversation()
    await ev(`(${editor}.focus(), document.execCommand('insertText', false, ${JSON.stringify(draft)}))`)
    await waitFor(hasDraft, 'original explicit draft')

    window.destroy()
    const command = join(stateDirectory, 'workface-stall-command')
    await writeFile(command, 'explicit', { mode: 0o600 })
    await open()
    window = existingMeshDeviceWindow(url)
    await waitFor(`window.readOriginalNodeLocation(crypto.randomUUID()).then(result => result?.location?.source === 'node', () => false)`,
      'independent authorized short RPC on the waiting explicit reader')
    const focusExplicit = window.focus.bind(window)
    let explicitFocusRequests = 0
    window.focus = () => { explicitFocusRequests++; focusExplicit() }
    const opening = { expectedRuntimeId: qualifications.runtimeId, deviceLinks: [directLink, url] }
    const openDefault = () => openRemoteView({}, opening, join(work, 'mobile'))
    const ready = await openDefault()
    assert.deepEqual(ready, { runtimeId: qualifications.runtimeId, link: directLink },
      'default opening must use the ready alternate while the explicit Gateway reader has no first state')
    assert.equal(explicitFocusRequests, 0, 'default opening must leave the unconfirmed explicit window alone')
    const alternate = existingMeshDeviceWindow(directLink)
    assert.deepEqual(ids().toSorted(), [window.id, alternate.id].toSorted(), 'default opening retains the waiting explicit Gateway window')
    assert.equal(await ev(hasDraft), true, 'the waiting explicit window retains its draft')
    const firstState = (await readFile(join(stateDirectory, 'workface-stall-events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
    assert.deepEqual(firstState.map(({ phase, hold }) => [phase, hold]), [['explicit', true]], 'the original first state stayed withheld throughout default opening')
    alternate.destroy()

    await writeFile(command, 'release-explicit', { mode: 0o600 })
    await waitFor(liveWorkface(new URL(url).host), 'explicit Gateway admission after its original first state arrives')
    await waitFor(`(${originalConversation}) || ${originalRows}.length === 1`, 'original Session after releasing the first state')
    await openOriginalConversation()
    await waitFor(`${editor}?.innerText === ${JSON.stringify(draft)}`, 'original explicit draft after admission')

    let attemptedLan = false
    partition.webRequest.onBeforeRequest({ urls: ['ws://' + directOffer.relay.endpoint + '/*'] }, () => { attemptedLan = true })
    try {
      const receipt = await openDefault()
      assert.deepEqual(receipt, { runtimeId: qualifications.runtimeId, link: url })
      assert.deepEqual(ids(), [window.id], 'default opening must reuse the authorized explicit Gateway window')
      assert.equal(explicitFocusRequests, 1, 'default opening must focus the same explicit window once its reader is confirmed')
      assert.equal(attemptedLan, false)
      console.log('Remote View focused the existing authorized Gateway window')
    } finally { partition.webRequest.onBeforeRequest(null) }
    return
  }
  const editor = "document.querySelector('[aria-label=\"Message Agent\"]')"
  assert.ok(qualifications.agentSessionId, 'The approval fixture names the exact original Session')
  const originalId = JSON.stringify(qualifications.agentSessionId)
  const originalConversation = `document.querySelector('.mobile-conversation')?.dataset.agentSessionId === ${originalId}`
  const originalTerminal = `document.querySelector('.mobile-terminal')?.dataset.agentSessionId === ${originalId}`
  const originalRows = "document.querySelectorAll('.mobile-agent-row__open')"
  const waitForOriginalSession = description => waitFor(`${originalConversation} || ${originalTerminal} || ${originalRows}.length === 1`, description)
  async function openOriginalConversation(description) {
    await waitForOriginalSession(description)
    if (!await ev(`(${originalConversation}) && Boolean(${editor})`)) {
      if (await ev(originalTerminal)) await ev("document.querySelector('[aria-label=\"查看对话\"]').click()")
      else {
        assert.equal(await ev(`${originalRows}.length`), 1, 'The isolated fixture exposes one Session row')
        await ev(`${originalRows}[0].click()`)
      }
    }
    await waitFor(`(${originalConversation}) && Boolean(${editor})`, description)
  }
  await openOriginalConversation('authorized original Session')
  await waitFor("document.body.innerText.includes('Original mobile conversation context')", 'native conversation')
  const location = await ev("window.readOriginalNodeLocation('device-proof')")
  assert.deepEqual(location.location, { source: 'node', latitude: 0, longitude: 0, label: 'Private office' })
  await ev(`(${editor}.focus(), document.execCommand('insertText', false, 'Mesh private round trip'))`)
  await ev("document.querySelector('[aria-label=\"Send\"]').click()")
  await waitFor("document.body.innerText.includes('Mesh private round trip') && !document.querySelector('[aria-label=\"Message Agent\"]').innerText.trim()", 'message submission')
  const receipt = once(process, 'message')
  process.send({ submitted: true })
  assert.equal((await receipt)[0].submitted, true)
  await capture('device-conversation')
  await ev(`(${editor}.focus(), document.execCommand('insertText', false, 'Retained mesh draft'))`)
  await waitFor("Object.keys(localStorage).some(key => localStorage.getItem(key).includes('Retained mesh draft'))", 'durable draft')
  await ev("document.querySelector('[aria-label=\"查看终端\"]').click()")
  await waitFor("document.querySelector('.xterm') && document.querySelector('[aria-label=\"终端阅读与状态\"]')", 'original terminal')
  await ev("document.querySelector('[aria-label=\"终端阅读与状态\"]').click()")
  await waitFor("document.body.innerText.includes('已读取终端输出')", 'original ordered PTY output')
  await ev(`document.querySelector('[aria-label="关闭终端阅读"]').click()`)
  await waitFor(`!document.querySelector('[aria-label="关闭终端阅读"]') && document.querySelector('.xterm')`, 'unobstructed terminal')
  await capture('device-terminal')
  assert.equal(await ev("document.body.innerText.includes('设备工作面保存尚未确认')"), false)
  window.destroy()
  await open()
  window = existingMeshDeviceWindow(url)
  await openOriginalConversation('original device reopened with approved key')
  await waitFor(`${editor}?.innerText.includes('Retained mesh draft')`, 'original unsent draft reopened')
  window.destroy()
  const { remoteHostView } = await import(pathToFileURL(join(work, 'main/remote-host-view.mjs')).href)
  const { connectAgentMuxRpc } = await import(pathToFileURL(join(work, 'main/public-rpc-client.mjs')).href)
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  try {
    // Use the actual authenticated Core transport, with the exact saved-carrier adapter.
    const original = {
      forwardRpc: (method, params, context, fence) => rpc.call(method, params, { signal: context.signal, runtimeFence: fence }),
      subscribeRpc: (method, params, handlers) => rpc.subscribe(method, params, handlers),
    }
    const runtime = {
      openRemoteHostView: (host, expected, signal) => {
        assert.equal(host, 'fixture-host')
        return remoteHostView(original, () => true, expected, signal)
      }
    }
    const { owner } = await rpc.call('runtime.owner.identity', {})
    if (scope !== 'authority') {
      await assert.rejects(openRemoteView(runtime, { hostId: 'fixture-host', expectedRuntimeId: 'wrong-runtime' }, join(work, 'mobile')))
      const openHost = () => openRemoteView(runtime, { hostId: 'fixture-host', expectedRuntimeId: owner.runtimeId }, join(work, 'mobile'))
      const hostWindow = () => existingMeshDeviceWindow('host:' + JSON.stringify([owner.runtimeId, 'fixture-host']))
      await openHost()
      window = hostWindow()
      await openOriginalConversation('configured Host original Session')
      assert.equal(await ev("document.body.innerText.includes('复制访问公钥')"), false)
      const blocked = await ev("window.amuxRemoteHostView.request(crypto.randomUUID(), 'runtime.owner.shutdown', {})")
      assert.equal(blocked.error.code, 'CONTROL_PERMISSION_DENIED')
      await waitFor("document.body.innerText.includes('Original mobile conversation context')", 'configured Host original conversation')
      await ev(`(${editor}.focus(), document.execCommand('insertText', false, 'Retained configured Host draft'))`)
      await waitFor("Object.keys(localStorage).some(key => localStorage.getItem(key).includes('Retained configured Host draft'))", 'configured Host durable draft')
      window.destroy()
      await openHost()
      window = hostWindow()
      await waitFor(`${editor}?.innerText.includes('Retained configured Host draft')`, 'configured Host draft after reopening')
      await capture('configured-host-remote-view')
      const choice = { expectedRuntimeId: owner.runtimeId, candidates: [{ hostId: 'fixture-host' }, { deviceLinks: [url] }] }
      const reused = await openRemoteViewForDevices(runtime, choice, join(work, 'mobile'))
      assert.equal(reused.candidate, 0, 'A confirmed original Host window takes precedence over a cold alternate')
      assert.equal(hostWindow(), window)
      assert.equal(await ev(`${editor}.innerText.includes('Retained configured Host draft')`), true)
      window.destroy()
      const alreadyOpen = new Set(BrowserWindow.getAllWindows())
      const auto = () => openRemoteViewForDevices(runtime, choice, join(work, 'mobile'))
      const [raced, joined] = await Promise.all([auto(), auto()])
      assert.equal(raced.runtimeId, owner.runtimeId)
      assert.deepEqual(raced, joined, 'Same opening intent shares the exact confirmed result')
      const opened = BrowserWindow.getAllWindows().filter(candidate => !alreadyOpen.has(candidate) && candidate.isVisible())
      assert.equal(opened.length, 1, 'Competing admitted carriers expose only one workface')
      opened[0].destroy()
      const unavailableHost = { openRemoteHostView(host, expected, signal) {
        return runtime.openRemoteHostView(host, 'another-original-runtime', signal)
      } }
      const adopted = await openRemoteViewForDevices(unavailableHost, choice, join(work, 'mobile'))
      assert.equal(adopted.candidate, 1, 'The other authorized carrier must win after the exact Host refuses a mismatched identity')
      assert.equal(adopted.runtimeId, owner.runtimeId)
      assert.equal(adopted.link, url)
      assert.equal(adopted.failures[0].candidate, 0)
      window = existingMeshDeviceWindow(url)
      assert.ok(window && window.isVisible(), 'Only the admitted Relay workface is shown')
      assert.equal(hostWindow(), undefined)
      window.destroy()
      console.log('Devices selected between the original configured Host and Relay and reused the confirmed draft window')
    }

    // Recover the direct LAN address through the complete public-key pin supplied
    // by the original Device. The other link traverses the separately running Gateway.
    const directOffer = JSON.parse(direct)
    const encoded = Buffer.concat([Buffer.from([4]), Buffer.from(directOffer.daemonPublicKeyB64, 'base64')]).toString('base64url')
    const directLink = await resolvePinnedMeshDeviceLink('http://' + directOffer.relay.endpoint + '/#' + encoded)
    const originalDevices = (await rpc.call('device.ls', {})).devices.map(device => device.deviceId)
    assert.equal(originalDevices.length, 1, 'The original Core approved one viewer')
    const opening = { deviceLinks: [directLink, url], expectedRuntimeId: owner.runtimeId }
    const openDefault = input => openRemoteView(runtime, input, join(work, 'mobile'))
    await assert.rejects(openDefault({ ...opening, expectedRuntimeId: 'unrelated-runtime' }))
    const directReceipt = await openDefault(opening)
    assert.deepEqual(directReceipt, { runtimeId: owner.runtimeId, link: directLink })
    window = existingMeshDeviceWindow(directLink)
    await waitForOriginalSession('authorized LAN workface')
    const originalPartition = window.webContents.session
    window.destroy()

    // Keep the original explicit Gateway workface and its reader alive while
    // opening the same device from the default path.
    await open()
    const explicitGateway = existingMeshDeviceWindow(url)
    window = explicitGateway
    await waitFor(liveWorkface(new URL(url).host), 'authorized explicit Gateway reader')
    await openOriginalConversation('explicit Gateway workface')
    await waitFor(`${editor}?.innerText.includes('Retained mesh draft')`, 'original explicit draft')
    const deviceWindows = () => BrowserWindow.getAllWindows().filter(candidate => candidate.webContents.session === originalPartition)
    assert.deepEqual(deviceWindows(), [explicitGateway])

    // Hold only the LAN observer at its WebSocket dial. Keep the actual Host,
    // its original Device authority and the separate Gateway process running.
    let stalledDirect = false
    originalPartition.webRequest.onBeforeRequest({ urls: ['ws://' + directOffer.relay.endpoint + '/*'] }, (_details, _callback) => {
      stalledDirect = true
    })
    try {
      const reused = await openDefault(opening)
      assert.deepEqual(reused, { runtimeId: owner.runtimeId, link: url })
      assert.deepEqual(deviceWindows().map(value => value.id), [explicitGateway.id], 'default opening must reuse the authorized explicit Gateway window')
      assert.equal(stalledDirect, false, 'reusing the original reader must not dial the unused LAN candidate')
      const reordered = { ...opening, deviceLinks: [url, directLink] }
      const reads = await Promise.all([openDefault(reordered), openDefault(opening)])
      assert.deepEqual(reads, [reused, reused])
      assert.deepEqual(deviceWindows().map(value => value.id), [explicitGateway.id], 'candidate reordering must keep the same workface')
      const foreignLink = new URL(url)
      const foreignOffer = Buffer.from(foreignLink.hash.slice(1), 'base64url')
      foreignOffer[1] ^= 1 // Change the daemon key while preserving the original server ID and carrier.
      foreignLink.hash = foreignOffer.toString('base64url')
      await assert.rejects(openDefault({ ...opening, deviceLinks: [url, foreignLink.href] }), /same encrypted device endpoint/)
      await assert.rejects(openDefault({ deviceLinks: [url], expectedRuntimeId: 'another-runtime' }), /another semantic Runtime/)
      assert.equal(explicitGateway.isDestroyed(), false)
      assert.equal(await ev(`${editor}?.innerText`), 'Retained mesh draft')

      // Closing the qualified workface must allow the original scheduling path.
      explicitGateway.destroy()
      const fallbackReceipt = await openDefault(opening)
      assert(stalledDirect, 'The primary must have attempted the actual LAN dial')
      assert.deepEqual(fallbackReceipt, { runtimeId: owner.runtimeId, link: url })
      const selected = deviceWindows().find(candidate => candidate.webContents.getURL().includes('opening='))
      assert(selected && selected.isVisible(), 'A qualified workface was presented')
      window = selected
      await openOriginalConversation('authorized Gateway workface')
      await waitFor(`${editor}?.innerText.includes('Retained mesh draft')`, 'same device draft over Gateway')
      assert.deepEqual(await openDefault(reordered), fallbackReceipt)
      assert.deepEqual(deviceWindows().map(value => value.id), [selected.id], 'reordered default window is retained')
      assert.deepEqual((await rpc.call('device.ls', {})).devices.map(device => device.deviceId), originalDevices,
        'LAN and Gateway retained the same original device principal')
    } finally { originalPartition.webRequest.onBeforeRequest(null) }

    let gatewayWindow = window
    await openMeshDeviceWindow(directLink, join(work, 'mobile'))
    window = existingMeshDeviceWindow(directLink)
    assert.notEqual(window.id, gatewayWindow.id, 'explicit LAN must use its own window when the default uses Gateway')
    await waitFor(liveWorkface(directOffer.relay.endpoint), 'authorized explicit LAN reader')
    await waitForOriginalSession('explicit LAN workface')
    assert.deepEqual(await openDefault({ ...opening, deviceLinks: [directLink] }), { runtimeId: owner.runtimeId, link: directLink })
    assert.deepEqual(deviceWindows().map(value => value.id).sort(), [window.id, gatewayWindow.id].sort(), 'only the requested current carrier may be reused')
    window.destroy()
    window = gatewayWindow

    const pause = once(process, 'message')
    process.send({ pauseGateway: true })
    assert.deepEqual((await pause)[0], { gatewayPaused: true })
    await waitFor(`(async () => {
      try {
        await window.readOriginalNodeLocation(crypto.randomUUID())
        const live = await window.readOriginalDeviceWorkface(crypto.randomUUID())
        return live?.relay?.endpoint === ${JSON.stringify(directOffer.relay.endpoint)}
      } catch { return false }
    })()`, 'current LAN carrier after ongoing window reconnect')
    const current = await openDefault({ ...opening, deviceLinks: [directLink] })
    assert.deepEqual(current, { runtimeId: owner.runtimeId, link: directLink })
    assert.deepEqual(deviceWindows().map(value => value.id), [window.id], 'reuse must follow the carrier actually in use after reconnect')
    await openMeshDeviceWindow(url, join(work, 'mobile'))
    const explicitPausedGateway = existingMeshDeviceWindow(url)
    assert.notEqual(explicitPausedGateway.id, window.id, 'an old default receipt must not redirect an explicit Gateway request to LAN')
    explicitPausedGateway.destroy()
    window.destroy()
    const resume = once(process, 'message')
    process.send({ resumeGateway: true })
    assert.deepEqual((await resume)[0], { gatewayRestored: true })
    await openDefault({ ...opening, deviceLinks: [url] })
    window = gatewayWindow = existingMeshDeviceWindow(url)
    await waitForOriginalSession('restored authorized Gateway workface')

    const settings = await rpc.call('settings.mesh.inspect', {})
    const { settings: withdrawn } = await rpc.call('settings.mesh.configure', {
      operationId: 'withdraw-reused-workface-access', expectedRevision: settings.revision,
      configuration: { ...settings.configuration, endpointAccess: { allowedClientKeys: [] } },
    })
    const deadline = Date.now() + 15_000
    while ((await rpc.call('mesh.inspect', {})).activeRevision !== withdrawn.revision) {
      assert(Date.now() < deadline, 'original target must adopt the withdrawn permission')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    await assert.rejects(openDefault({ deviceLinks: [url], expectedRuntimeId: owner.runtimeId }))
    assert.equal(gatewayWindow.isDestroyed(), false, 'revoked access must retain the old window without reusing it')
    assert.deepEqual(deviceWindows().map(value => value.id), [gatewayWindow.id])
    assert.equal(await ev("Object.keys(localStorage).some(key => localStorage.getItem(key).includes('Retained mesh draft'))"), true)
    console.log('Remote View proved direct LAN, a stalled primary, and authenticated Gateway on the same original Runtime')
    console.log('Remote View reused the original authorized window and retained its draft under reordered candidates and revoked access')
  } finally { await rpc.dispose() }

}
exercise().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
