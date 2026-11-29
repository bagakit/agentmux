const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const { stageImage } = require('./attachment-upload-exit.cjs')

module.exports = async ({ win, read, until, resize, tap, button, capture, result, evidence, phase }) => {
  const editor = '.mobile-conversation .composer [contenteditable=true]'
  const first = '请阅读这张截图。', next = '另一个问题，昨天的数据收齐了吗？'
  const restoring = phase === 'restore'
  if (!restoring) {
    await stageImage({ win, read, until })
    await button('Send')
    await until('mobileProductScene.facts().calls.some(x=>x.method==="file.upload")')
    await read(`document.querySelector(${JSON.stringify(editor)}).focus();document.execCommand('selectAll')`)
    win.webContents.insertText(next)
  }
  await until(`document.querySelector(${JSON.stringify(editor)}).textContent===${JSON.stringify(next)}`)
  await until(`mobileProductScene.facts().record.conversation.drafts.some(([,d])=>d===${JSON.stringify(next)})`)
  const facts = await read('mobileProductScene.facts()')
  const { attachmentDrafts, attempts } = facts.record.conversation
  assert.equal(attachmentDrafts.length, 1)
  const draft = JSON.parse(attachmentDrafts[0][1]), upload = facts.record.fileUploads[0].identity
  assert.deepEqual(draft, { sessionId: upload.agentSessionId, hostId: upload.hostId, runtimeId: facts.record.fileUploads[0].runtimeId,
    runId: upload.expectedRun.runId, uploadIds: [upload.operationId], body: first })
  assert.equal(attempts.length, 0)
  assert.equal(facts.calls.filter(x => x.method === 'sdk.submitAgentPrompt' || x.method === 'file.upload.inspect').length, 0)
  assert.equal(facts.calls.filter(x => x.method === 'file.upload').length, restoring ? 0 : 1)
  result.original = { attachmentDrafts, upload, next }
  if (!restoring) {
    await win.webContents.session.flushStorageData()
    return
  }
  const prior = JSON.parse(await fs.readFile(path.join(evidence, 'renderer-result.json'), 'utf8'))
  assert.deepEqual(result.original, prior.original)
  const summary = '.mobile-retained-prompts > summary'
  await until(`document.querySelector('${summary}').textContent.includes('未发送的附件正文')`)
  for (const [width, appearance] of [[320, 'dark'], [390, 'light']]) {
    await resize(width, 760)
    await read(`mobileProductScene.setAppearance('${appearance}')`)
    await capture(`attachment-closed-${width}-${appearance}`)
    await tap(summary)
    await until(`document.querySelector('.mobile-retained-prompts pre').innerText===${JSON.stringify(first)}`)
    assert.ok(await read("document.querySelector('.mobile-retained-prompts button').getBoundingClientRect().height >= 44"))
    await capture(`attachment-open-${width}-${appearance}`)
    await tap(summary)
  }
}
