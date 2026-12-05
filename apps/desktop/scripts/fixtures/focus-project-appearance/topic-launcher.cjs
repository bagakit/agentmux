const assert = require('node:assert/strict')

/** Verify a single, visible Launcher and its exact Core-readable references after confirmation. */
module.exports = async function topicLauncher({ read, until, result, initial, create }) {
  const prior = initial.launchers.map(item => item.regionId)
  const tasks = `window.appearanceProof.discussionFacts().launchers.filter(e => !${JSON.stringify(prior)}.includes(e.regionId) && e.note.includes('focus read --ref -'))`
  await until('one original Topic Launcher owns the separate reference', () => read(tasks + '.length===1'))
  const facts = await read('window.appearanceProof.discussionFacts()')
  const prepared = await read(tasks), [launcher] = prepared
  assert.equal(facts.topicCreations.length, initial.topicCreations.length + (create ? 1 : 0))
  if (create) {
    assert.equal(facts.topicCreations[0].categoryId, initial.category.categoryId)
    assert.equal(facts.topicCreations[0].title, 'New Topic')
    assert.equal(launcher.topicId, facts.topicCreations[0].topicId)
    assert.ok(initial.memberTopics.every(topic => topic.id !== launcher.topicId))
  } else {
    assert.equal(launcher.topicId, initial.memberTopics[0].id)
  }
  assert.equal(launcher.workspaceId, initial.scratchId)
  assert.equal(launcher.binding.topicId, launcher.topicId)
  const categorySpaceIds = initial.categorySpaceIds ?? [initial.category.spaceId]
  for (const spaceId of categorySpaceIds) assert.equal(launcher.binding.relations[spaceId], true)
  const reference = await read(`window.appearanceProof.taskReference(${JSON.stringify(launcher.regionId)})`)
  assert.deepEqual(reference.scope, { kind: 'collection', hostId: initial.category.hostId, categorySpaceIds })
  assert.equal(reference.selection.kind, 'members')
  assert.deepEqual(reference.selection.references.map(ref => ref.hostId + '/' + ref.contextId).sort(), initial.memberSessions.map(id => 'local/' + id).sort())
  const region = `[data-workbench-region-id=${JSON.stringify(launcher.regionId)}] .launch-surface`
  const exactLauncher = region + ' [aria-label="Agent prompt"]'
  await until('the original Launcher composer is visible in the prepared Region', () => read(`document.querySelector(${JSON.stringify(exactLauncher)})?.getBoundingClientRect().height > 0`))
  await until('the original Launcher provider icons resolve', () => read(`[...document.querySelectorAll(${JSON.stringify(region + ' img')})].every(image => image.complete && image.naturalWidth > 0)`))
  const displayedDestination = await read(`(()=>{
    const header = document.querySelector(${JSON.stringify(region + ' .launcher-environment')})
    return { hostId: header.querySelector('[data-host-id]').dataset.hostId,
      title: header.querySelector('.launcher-environment__title h2').textContent,
      directory: header.querySelector('.launcher-environment__path').title }
  })()`)
  assert.deepEqual(displayedDestination, { hostId: initial.category.hostId, title: create ? 'New Topic' : initial.memberTopics[0].title,
    directory: launcher.binding.directoryPath })
  result.scenarios.push({ label: 'Original Topic, Collection and members from the verified Launcher', reference, displayedDestination })
  return { facts, prepared, exactLauncher }
}
