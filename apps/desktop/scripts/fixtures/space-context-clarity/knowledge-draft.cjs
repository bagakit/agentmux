const assert = require('node:assert/strict')
const { writeFile } = require('node:fs/promises')
const { join } = require('node:path')

async function verifyKnowledgeDraft({ window, actual, evidence, click, evaluate, key, waitFor, settle, facts, identities, mouse }) {
  const editor = '.topic-knowledge-editor'
  const confirmation = 'button[data-confirm-label="Discard draft"]'
  const keep = '[role="dialog"]:has(' + confirmation + ') .confirmation-dialog__cancel'
  const title = editor + ' input[maxlength="120"]'
  const body = editor + ' textarea'
  const endOfField = selector => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.setSelectionRange(field.value.length, field.value.length);
  })()`)
  const focus = selector => 'document.activeElement?.matches(' + JSON.stringify(selector) + ')'
  const present = selector => 'Boolean(document.querySelector(' + JSON.stringify(selector) + '))'
  const textButton = async (selector, label) => {
    const matched = await evaluate(`(() => {
      const button = [...document.querySelectorAll(${JSON.stringify(selector + ' button')})].find(element => element.textContent.trim() === ${JSON.stringify(label)});
      if (!button) return false;
      button.dataset.probeTarget = 'knowledge-draft';
      return true;
    })()`)
    assert.ok(matched, label)
    await click('[data-probe-target="knowledge-draft"]')
    await evaluate('delete document.querySelector("[data-probe-target]")?.dataset.probeTarget')
  }
  const fields = () => evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(editor)});
    return { title: editor.querySelector('input').value, content: editor.querySelector('textarea').value,
      scope: editor.querySelectorAll('input')[1].value, options: [...editor.querySelectorAll('select')].map(field => field.value) };
  })()`)
  const writes = async () => (await evaluate('window.spaceContextFixture.transport()')).filter(entry => entry.method === 'topic.knowledge.write')
  const snapshot = async (name, fieldValues) => {
    await settle()
    const file = name + '.png'
    await writeFile(join(evidence, file), (await window.webContents.capturePage()).toPNG())
    actual.frames.push({ file, facts: await facts(), fieldValues, width: await evaluate('innerWidth'), height: await evaluate('innerHeight') })
  }
  const original = await facts()
  const submitText = async text => {
    await window.webContents.debugger.sendCommand('Input.insertText', { text })
    await settle()
  }
  for (const mode of ['new', 'edit']) {
    const writesBefore = await writes()
    if (mode === 'edit') await click('.topic-knowledge-row')
    const launcher = '[aria-label="' + (mode === 'edit' ? 'Edit knowledge' : 'New knowledge') + '"]'
    for (const action of ['Escape', 'scrim']) {
      const theme = action === 'Escape' ? 'light' : 'dark'
      window.setContentSize(action === 'Escape' ? 860 : 440, action === 'Escape' ? 710 : 650)
      await evaluate(`window.spaceContextFixture.theme(${JSON.stringify(theme)})`)
      await click(launcher)
      await waitFor(focus(title), 'Title receives original opening focus')
      const before = await fields()
      const titleSuffix = before.title ? ' — Draft' : 'Field reading notes'
      const bodySuffix = (before.content ? '\n\n' : '') + 'Draft reading notes\nConfirm the original source.'
      const draft = { ...before, title: before.title + titleSuffix, content: before.content + bodySuffix }
      await endOfField(title)
      await submitText(titleSuffix)
      await click(body)
      await endOfField(body)
      await submitText(bodySuffix)
      assert.deepEqual(await fields(), draft)
      if (action === 'Escape') await key('Escape')
      else {
        const target = { x: 9, y: 8 }
        assert.equal(await evaluate('Boolean(document.elementFromPoint(9, 8)?.classList.contains("dialog-scrim"))'), true)
        await mouse('mousePressed', target, { button: 'left', clickCount: 1 })
        await mouse('mouseReleased', target, { button: 'left', clickCount: 1 })
        actual.operations.push({ kind: 'native-pointer', selector: 'knowledge editor scrim', target })
      }
      await waitFor(focus(keep), 'Keep editing has safe focus')
      assert.deepEqual(await fields(), draft)
      await snapshot(mode + '-' + action.toLowerCase() + '-' + theme, draft)
      await key('Enter')
      await waitFor('!' + present(confirmation), 'Continue editing')
      await waitFor(focus(body), 'Original draft focus restored')
      assert.deepEqual(await fields(), draft)
      if (action === 'scrim') await snapshot(mode + '-returned-narrow-dark', draft)
      await textButton(editor, 'Cancel')
      await waitFor(focus(keep))
      await click(confirmation)
      await waitFor('!' + present(editor), 'Confirmed discard closes this editor')
      await waitFor(focus(launcher), 'Confirmed discard restores original invoking control')
      assert.deepEqual(await writes(), writesBefore)
      await key('Enter')
      await waitFor(focus(title))
      assert.deepEqual(await fields(), before)
      await key('Escape')
      await waitFor('!' + present(editor) + ' && ' + focus(launcher), 'Clean Escape closes without confirmation')
      assert.equal(await evaluate(present(confirmation)), false)
    }
    await click(launcher)
    await waitFor(focus(title))
    const savedTitle = (await fields()).title
    const suffix = savedTitle ? ' — Updated' : 'New field observation'
    const name = savedTitle + suffix
    await endOfField(title)
    await submitText(suffix)
    await textButton(editor, 'Save knowledge')
    await waitFor('!' + present(editor), 'Explicit save accepted and closes')
    const [last] = (await writes()).slice(-1)
    assert.equal(last.params.topicId, identities.first.id)
    assert.equal(last.params.title, name)
    assert.equal(last.params.expectedRevision, mode === 'new' ? null : 'sha256:' + '1'.padStart(64, '0'))
    if (mode === 'edit') assert.equal(last.params.entryId, '22222222-2222-4222-8222-000000000001')
    assert.equal(last.result.entry.entryId, last.params.entryId)
    assert.equal(last.result.entry.title, name)
    if (mode === 'new') await click('[aria-label="Close knowledge detail"]')
  }
  assert.equal((await writes()).length, 2)
  const newNote = '[aria-label="New knowledge"]'
  window.setContentSize(860, 710)
  await evaluate('window.spaceContextFixture.theme("light")')
  await click(newNote)
  await waitFor(focus(title))
  await submitText('Conditional field observation')
  await click(body)
  await submitText('The original field notes are ready for review.\nKeep the source and the exact Topic.')
  const unconfirmed = await fields()
  await evaluate('window.spaceContextFixture.loseNextKnowledgeReceipt()')
  await textButton(editor, 'Save knowledge')
  await waitFor(`document.querySelector(${JSON.stringify(editor + ' [role="alert"]')})?.textContent.includes("Save outcome is unknown")`)
  assert.deepEqual(await fields(), unconfirmed)
  await snapshot('unknown-save-light', unconfirmed)
  window.setContentSize(440, 650)
  await evaluate('window.spaceContextFixture.theme("dark")')
  await snapshot('unknown-save-narrow-dark', unconfirmed)
  await key('Escape')
  await waitFor(focus(keep))
  const warning = await evaluate(`document.querySelector(${JSON.stringify('[role="dialog"]:has(' + confirmation + ') .confirmation-dialog__description')})?.textContent`)
  assert.match(warning, /earlier save may already have taken effect/)
  await snapshot('unknown-discard-narrow-dark', unconfirmed)
  await key('Enter')
  await waitFor('!' + present(confirmation))
  await waitFor('document.activeElement?.textContent === "Check saved entry"', 'Continue returns to the current save action')
  assert.deepEqual(await fields(), unconfirmed)
  await snapshot('unknown-returned-narrow-dark', unconfirmed)
  const beforeCheck = await writes()
  await evaluate('window.spaceContextFixture.knowledgeResourceUnavailable(true)')
  await textButton(editor, 'Check saved entry')
  const alert = `document.querySelector(${JSON.stringify(editor + ' [role="alert"]')})?.textContent`
  await waitFor(alert + '?.includes("The original Topic location could not be confirmed")')
  assert.deepEqual(await fields(), unconfirmed)
  assert.deepEqual(await writes(), beforeCheck)
  await snapshot('original-location-unconfirmed-narrow-dark', unconfirmed)
  await evaluate('window.spaceContextFixture.knowledgeResourceUnavailable(false)')
  await textButton(editor, 'Check saved entry')
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(editor + ' [role="status"]')})?.textContent.includes("The original save is still unconfirmed"))`)
  assert.deepEqual(await fields(), unconfirmed)
  await snapshot('matching-content-still-unconfirmed-narrow-dark', unconfirmed)
  await textButton(editor, 'Use saved entry')
  await waitFor('!' + present(editor), 'The user explicitly chose the saved entry')
  const reads = (await evaluate('window.spaceContextFixture.transport()')).filter(entry => entry.method === 'topic.knowledge.read')
  const { topicId, entryId, expectedResource } = beforeCheck.at(-1).params
  assert.deepEqual(reads.map(entry => entry.params), Array(2).fill({ topicId, entryId, expectedResource }))
  assert.equal(reads.at(-1).result.entry.title, unconfirmed.title)
  assert.deepEqual(await writes(), beforeCheck)
  await click('[aria-label="Close knowledge detail"]')
  window.setContentSize(860, 710)
  await evaluate('window.spaceContextFixture.theme("light")')
  await click(newNote)
  await waitFor(focus(title))
  await submitText('Field observation')
  await click(body)
  await submitText('Original body retained after correcting the scope.')
  const scope = editor + ' input[placeholder="Optional context or limits"]'
  await click(scope)
  await submitText('x'.repeat(4097))
  await textButton(editor, 'Save knowledge')
  await waitFor(alert + '?.includes("Applies to must be text of at most 4096 characters")')
  assert.deepEqual(await writes(), beforeCheck)
  await snapshot('correctable-scope-refusal-light', await fields())
  await click(scope)
  await evaluate(`document.querySelector(${JSON.stringify(scope)}).select()`)
  await submitText('North field observations')
  await textButton(editor, 'Save knowledge')
  await waitFor('!' + present(editor), 'Corrected scope saves explicitly')
  const corrected = (await writes()).at(-1)
  assert.equal(corrected.params.scope, 'North field observations')
  assert.equal(corrected.params.expectedResource.zoneId, expectedResource.zoneId)
  assert.equal((await writes()).length, beforeCheck.length + 1)
  const after = await facts()
  for (const field of ['tabs', 'drafts', 'sessions', 'selection', 'layouts']) assert.deepEqual(after[field], original[field])
}
module.exports = { verifyKnowledgeDraft }
