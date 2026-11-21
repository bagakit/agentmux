const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { once } = require('node:events')
const { writeFile } = require('node:fs/promises')
const [work, url, socketPath, direct] = process.argv.slice(2)
app.setPath('userData', join(work, 'profile'))
app.on('window-all-closed', () => {})

async function exercise() {
  await app.whenReady()
  const { openMeshDeviceWindow, existingMeshDeviceWindow, openRemoteView, resolvePinnedMeshDeviceLink } = await import(pathToFileURL(join(work, 'main/mesh-device-window.mjs')).href)
  const open = () => openMeshDeviceWindow(url, join(work, 'mobile'))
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
  await clickText('复制访问公钥')
  const publicKey = await waitFor("document.querySelector('.mobile-startup-observation code')?.innerText", 'public key')
  await assert.rejects(openRemoteView({}, { deviceLinks: [url] }, join(work, 'mobile')))
  assert.equal(window.isDestroyed(), false, 'An unapproved automatic opening retains the pairing window')
  assert.equal(await ev("document.body.innerText.includes('Original device agent')"), false)
  const approval = once(process, 'message')
  process.send({ publicKey })
  assert.equal((await approval)[0].approved, true)
  await clickText('重新连接')
  await waitFor("document.body.innerText.includes('Original device agent')", 'authorized original Session')
  await clickText('Original device agent')
  await waitFor("document.body.innerText.includes('Original mobile conversation context')", 'native conversation')
  const location = await ev("window.readOriginalNodeLocation('device-proof')")
  assert.deepEqual(location.location, { source: 'node', latitude: 0, longitude: 0, label: 'Private office' })
  const editor = "document.querySelector('[aria-label=\"Message Agent\"]')"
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
  await waitFor("document.body.innerText.includes('Original device agent')", 'original device reopened with approved key')
  await waitFor(`document.querySelector('[aria-label="查看对话"]') || ${editor} || Array.from(document.querySelectorAll('button')).some(x => x.innerText.includes('Original device agent'))`, 'recovered workspace controls')
  await ev(`(() => { const conversation = document.querySelector('[aria-label="查看对话"]'); if (conversation) conversation.click(); else if (!${editor}) Array.from(document.querySelectorAll('button')).find(x => x.innerText.includes('Original device agent'))?.click() })()`)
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
      openRemoteHostView: (host, expected) => {
        assert.equal(host, 'fixture-host')
        return remoteHostView(original, () => true, expected)
      }
    }
    const { owner } = await rpc.call('runtime.owner.identity', {})
    await assert.rejects(openRemoteView(runtime, { hostId: 'fixture-host', expectedRuntimeId: 'wrong-runtime' }, join(work, 'mobile')))
    const openHost = () => openRemoteView(runtime, { hostId: 'fixture-host', expectedRuntimeId: owner.runtimeId }, join(work, 'mobile'))
    const hostWindow = () => existingMeshDeviceWindow('host:' + owner.runtimeId)
    await openHost()
    window = hostWindow()
    await waitFor("document.body.innerText.includes('Original device agent')", 'configured Host original Session')
    assert.equal(await ev("document.body.innerText.includes('复制访问公钥')"), false)
    const blocked = await ev("window.amuxRemoteHostView.request(crypto.randomUUID(), 'runtime.owner.shutdown', {})")
    assert.equal(blocked.error.code, 'CONTROL_PERMISSION_DENIED')
    await clickText('Original device agent')
    await waitFor("document.body.innerText.includes('Original mobile conversation context')", 'configured Host original conversation')
    await ev(`(${editor}.focus(), document.execCommand('insertText', false, 'Retained configured Host draft'))`)
    await waitFor("Object.keys(localStorage).some(key => localStorage.getItem(key).includes('Retained configured Host draft'))", 'configured Host durable draft')
    window.destroy()
    await openHost()
    window = hostWindow()
    await waitFor(`${editor}?.innerText.includes('Retained configured Host draft')`, 'configured Host draft after reopening')
    await capture('configured-host-remote-view')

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
    await waitFor("document.body.innerText.includes('Original device agent')", 'authorized LAN workface')
    const originalPartition = window.webContents.session
    window.destroy()

    // Hold only the LAN observer at its WebSocket dial. Keep the actual Host,
    // its original Device authority and the separate Gateway process running.
    let stalledDirect = false
    originalPartition.webRequest.onBeforeRequest({ urls: ['ws://' + directOffer.relay.endpoint + '/*'] }, (_details, _callback) => {
      stalledDirect = true
    })
    try {
      const fallbackReceipt = await openDefault(opening)
      assert(stalledDirect, 'The primary must have attempted the actual LAN dial')
      assert.deepEqual(fallbackReceipt, { runtimeId: owner.runtimeId, link: url })
      const windows = BrowserWindow.getAllWindows().filter(candidate => candidate.webContents.session === originalPartition)
      const selected = windows.find(candidate => candidate.webContents.getURL().includes('opening='))
      assert(selected && selected.isVisible(), 'A qualified workface was presented')
      window = selected
      await waitFor("document.body.innerText.includes('Original device agent')", 'authorized Gateway workface')
      if (!await ev(editor)) await clickText('Original device agent')
      await waitFor(`${editor}?.innerText.includes('Retained mesh draft')`, 'same device draft over Gateway')
      await assert.rejects(openDefault({ ...opening, expectedRuntimeId: 'another-runtime' }), /different original Runtime/)
      assert.equal(window.isDestroyed(), false, 'A mismatched open retains the existing workface')
      assert.deepEqual((await rpc.call('device.ls', {})).devices.map(device => device.deviceId), originalDevices,
        'LAN and Gateway retained the same original device principal')
      console.log('Remote View proved direct LAN, a stalled primary, and authenticated Gateway on the same original Runtime')
    } finally { originalPartition.webRequest.onBeforeRequest(null) }
  } finally { await rpc.dispose() }

}
exercise().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
