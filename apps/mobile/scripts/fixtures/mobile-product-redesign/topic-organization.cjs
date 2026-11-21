const assert = require('node:assert/strict')

module.exports = async function captureTopicOrganization({ win, read, until, resize, tap, button, capture, result }) {
  const topics = '.mobile-topics-primary', menu = `${topics} .mobile-topic-organization`
  const form = `${menu} > div:not([hidden]) form`, choice = `${menu} .mobile-topic-organization__choice`
  const openMenu = async () => {
    if (!await read(`document.querySelector(${JSON.stringify(menu)}).open`)) await tap(`${menu} > summary`, 'Topics 更多操作')
  }
  const replaceName = async name => {
    await tap(`${form} input`, 'Edit the retained name')
    win.webContents.selectAll()
    await win.webContents.debugger.sendCommand('Input.insertText', { text: name })
    await until(`document.querySelector(${JSON.stringify(form + ' input')})?.value === ${JSON.stringify(name)}`)
  }
  await resize(320, 700)
  await read('mobileProductScene.setAppearance("dark")')
  await button('Topics', '.mobile-navigation')
  await button('产品与研究', topics)
  await button('让小实验更容易开始', topics)
  result.operations.push(await read(`(() => {
    const n=document.querySelector(${JSON.stringify(menu+' > summary')}), r=n.getBoundingClientRect(), s=getComputedStyle(n)
    return {action:'organization-menu-position',rect:r.toJSON(),display:s.display,visibility:s.visibility,hit:document.elementsFromPoint(r.x+r.width/2,r.y+r.height/2).slice(0,5).map(e=>[e.tagName,e.className])}
  })()`))
  await openMenu()
  await button('重命名分类', menu)
  await replaceName('保留原分类的命名草稿')
  await button('保留草稿并返回', form)
  await button('移动 Topic', menu)
  const text = await read(`document.querySelector(${JSON.stringify(choice)}).innerText`)
  assert.match(text, /重命名分类 · 产品与研究/)
  assert.match(text, /移动 Topic · 让小实验更容易开始/)
  await capture('topic-organization-320-dark-draft-choice')
  await button('放弃草稿并切换', choice)
  await until(`document.querySelector(${JSON.stringify(form + ' h2')})?.textContent === '移动 Topic'`)
  const save = form + ' button[type=submit]'
  assert.equal(await read(`document.querySelector(${JSON.stringify(save)}).disabled`), true)
  await capture('topic-organization-320-dark-move-unselected')
  const select = form + ' select'
  const target = await read(`(() => {
    const field=document.querySelector(${JSON.stringify(select)})
    field.value='category-review'
    field.dispatchEvent(new Event('change',{bubbles:true}))
    return field.selectedOptions[0]?.textContent
  })()`)
  assert.equal(target, '资料整理')
  await until(`!document.querySelector(${JSON.stringify(save)}).disabled`)
  result.operations.push({ action: 'controlled-select-option', purpose: 'preview selected form without submitting', target })
  await capture('topic-organization-320-dark-move-selected')
  await button('保留草稿并返回', form)
  await button('返回分类目录', topics)
  await button('新建 Topic', menu)
  await button('放弃草稿并切换', choice)
  await replaceName('把验证写成原分类的一条 Topic')
  await button('保留草稿并返回', form)
  await button('返回所有分类', topics)
  await button('资料整理', topics)
  await resize(390, 780)
  await read('mobileProductScene.setAppearance("light")')
  await openMenu()
  await button('继续管理草稿', menu)
  const tree = await read(`(() => {
    const root = document.querySelector(${JSON.stringify(topics)}), form = root.querySelector('form.mobile-topic-editor')
    return { visibleCategory: root.querySelector('header small')?.textContent,
      target: form.querySelector('.mobile-topic-organization__target strong')?.textContent,
      input: form.querySelector('input')?.value }
  })()`)
  assert.deepEqual(tree, { visibleCategory: '资料整理', target: '产品与研究', input: '把验证写成原分类的一条 Topic' })
  const writes = await read('mobileProductScene.facts().calls.filter(call=>["topic.create","topic.move","topic.category.rename","topic.category.create"].includes(call.method))')
  assert.deepEqual(writes, [], 'Capture only reads and edits the draft')
  result.operations.push({ action: 'retained-original-category', ...tree, writes })
  await capture('topic-organization-390-light-frozen-category')
}
