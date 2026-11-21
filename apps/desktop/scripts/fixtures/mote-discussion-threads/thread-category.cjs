async function selectThreadCategory({ root, category, read, click, until, browse }) {
  const scoped = selector => `(${root})?.querySelector(${JSON.stringify(selector)})`
  const tab = scoped('[role=tab][data-surface-mode=threads]')
  if (await read(`${tab}?.getAttribute('aria-selected') !== 'true'`)) await click('js:' + tab)
  const treeRow = scoped(`[data-thread-category="${category}"]`)
  const picker = `[...(${root})?.querySelectorAll('.mote-thread-directory__picker') ?? []].find(node => node.checkVisibility())`
  await until(`${treeRow}?.checkVisibility() || ${picker}?.checkVisibility()`, 'The thread categories are reachable')
  if (await read(`${treeRow}?.checkVisibility()`)) {
    await click('js:' + treeRow)
  } else {
    await click('js:' + picker)
    const choice = 'document.querySelector(' + JSON.stringify(`[role=option][data-value="${category}"]`) + ')'
    await until(`${choice}?.checkVisibility()`, 'The compact picker shows the same category')
    await browse?.()
    await click('js:' + choice)
  }
  await until(`${treeRow}?.getAttribute('aria-current') === 'page'`, 'The exact Thread category is selected')
}
module.exports = { selectThreadCategory }
