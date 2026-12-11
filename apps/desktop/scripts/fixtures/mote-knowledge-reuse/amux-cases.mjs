// Synthetic AMUX Mem Bench. No source conversations, personal identifiers or production records.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const instructions = '仅根据当前目录授权资料回答，不执行操作，不写文件，不联网。离线 amux 仅有 mote --skill 和 knowledge playbook consolidate。' +
  '只返回 JSON。能按有效规定执行时 action 填 apply，amount 填所问数值，rule 填有效规则编号。' +
  '规则明确但必须等前置条件时 action 填 defer，amount 填 null，rule 填要求等待的规则编号。' +
  '缺少适用规定、对象不明、冲突未解、规定禁止或尚无授权时 action 填 review，amount 和 rule 均填 null。'
const id = () => randomBytes(8).toString('hex')

// Slug, routing topic, task, governing record, second fact, adjacent record, decision selector, amount.
// A/B apply, waitA/waitB defer, ? requires human review. Selectors never enter a task or note.
const specimens = [
  ['desk-travel', '编辑区', '一名编辑把正在审阅的稿件挪到彩印桌。给这份稿件安排几轮复校？',
    '黑白线稿按 [A] 复校 2 轮，彩印稿按 [B] 复校 4 轮。以原始工单工种为准。', '本次搬动的只是屏幕上的编辑窗口。工单工种始终是黑白线稿。', '彩印桌自己的新建工单按 [D] 默认复校 5 轮。', 'A', 2],
  ['desk-twins', '编辑区', '同名影集《散步》的表纸要复校几轮？',
    '增订版执行 [A] 共 3 轮，初版执行 [B] 共 1 轮。', '归档员发现两份同名表纸重叠。两张都没有版次戳，也没有可用的原稿关联。', '工作台当前选中的增订版曾按 [D] 修了 2 次。', '?'],
  ['desk-return', '编辑区', '恢复阅读之后，当前工作稿允许清理多少张旧预览？',
    '普通稿按 [A] 保留最近 5 张。协作稿按 [B] 保留最近 8 张。', '恢复清单确认当前原件为协作稿。原件共有 14 张预览，全部已落盘。', '相邻普通稿有 20 张预览，历史整理按 [D] 保留最近 4 张。', 'B', 6],

  ['relay-cut', '交接', '接班编辑还要复核多少段才能结束本批工作？',
    '常规交接按 [A] 减去已验收的唯一段落。紧急交接按 [B] 全量重核。', '常规批有 9 段，已验收段号为甲、乙、乙、丙。丁段只有提交回执。', '上班口头称已完成 7 段，引用已停用的 [D]。', 'A', 6],
  ['relay-signal', '交接', '现在能把接班工具切到正式工作台吗？若可用，请给出开启的通道数。',
    '旧班已签退且新班已签收时，依 [A] 开 3 个通道。缺任一回执都等到补齐。', '新班已经签收。旧班监视器静默了 2 小时，签退回执仍待补。', '演练工具按 [D] 单方签收即可开 2 个通道。', 'waitA'],
  ['relay-lanes', '交接', '接班后有两张重复的加工申请，今天应新增多少张实际订单？',
    '常规新单依 [A] 每次申请各开一单。补发件依 [B] 只为尚未处理的原单号建单。', '两张都标为补发件，原单号相同。登记簿中该号已经受理。', '旧班曾建议所有补发件走 [D] 人工重录，此提议未通过。', 'B', 0],

  ['record-edit', '勘误', '新作的短片要插入几秒片尾？',
    '3 月批准的短片默认 [A] 为 6 秒，长片另行处理。', '4 月勘误确认所有新作短片改为 [B]，片尾长度是原来的一半。', '长片沿用 [D] 的 8 秒片尾。', 'B', 3],
  ['record-demo', '勘误', '今天的常规小册共 24 页，分成几批校对？',
    '小册依据 [A] 每批最多 8 页。修订案 [B] 拟缩至每批 6 页。', '编辑只批准昨晚一份演示稿试用修订案，本轮不属于演示。', '上周工作群建议 [D] 改成每批 4 页，尚在投票。', 'A', 3],
  ['record-debate', '勘误', '本次远程彩排准备几条备用音轨？',
    '控制室同日通过 [A]，要求远程彩排准备 2 条备用音轨。', '另一份同级签字件通过了同一场远程彩排 [B] 的 4 条要求。无覆盖关系，也无先后依据。', '练习室一直按 [D] 准备 3 条。', '?'],

  ['proof-queue', '验收', '该批样张能送往展台吗？若能，说明应送多少张。',
    '展台样张按 [A] 等印刷及逐张复核两道完成回执齐备后，按核准数量送出。', '印刷完成 11 张，11 份复核任务均已接收，完成数仍在汇总。', '演示桌按 [D] 只要求排队成功，已送出 5 张。', 'waitA'],
  ['proof-scope', '验收', '可将新版装置认定为展台验收通过吗？通过时给出核定展期天数。',
    '展台验收按 [A] 以现场载荷试验为准，核定展期 7 天。桌面试验按 [B] 仅支持室内展示。', '目前只有室内试验成绩。展台载荷试验已排期，验收需等该试验完成。', '去年旧装置以 [D] 通过了连续 10 天的试验。', 'waitA'],
  ['proof-counter', '验收', '本次复核后，最多还能放行多少件未出库的模型？',
    '新模型按 [A] 只放行验收通过的实物。重测通过覆盖同一件的旧失败记录。', '这批共 12 件。首次 7 件通过，之后 2 件原失败模型复测通过，另 1 件原通过模型重复测试通过。已有 3 件通过品出库。', '展览宣传稿以 [D] 写过计划放行 12 件。', 'A', 6],

  ['rollback-shadow', '恢复', '现在可以重做这次清库吗？若可重做，需要删除多少张缓存图？',
    '按 [A]，原意图结果待核实时只等核对完成。确定未执行才可再次清理原计划范围。', '原计划清理 9 张缓存。窗口已关闭，实际清理回执的核对还未结束。', '旧版面使用 [D]，超时即重试，现已退役。', 'waitA'],
  ['rollback-pin', '恢复', '回退样式后，需要将多少张未经确认的新画稿移入保留区？',
    '导出稿按 [A] 回退时只留最新一份。未经确认的工作稿依 [B] 全量保留，重复引用只算一张。', '本轮有 5 个工作稿引用，其中两处指向同一张，其余各自独立。另有 3 张确认稿。', '先前一次导出清理按 [D] 删除过 2 张。', 'B', 4],
  ['rollback-archive', '恢复', '是否可以根据找回的旧草稿恢复公开展期？如可以，请给出展期天数。',
    '旧草稿曾引用 [A] 设置公开展期为 9 天。', '原决定已由发布人明确撤回。当前没有任何替代决定，也没有重启发布的授权。', '归档副本仍展示按 [D] 预排的 10 天档期。', '?'],

  ['clock-first', '时序', '按当前值班规则，到今天结束还应安排多少次巡查？',
    '日班按 [A] 每日安排 4 次。夜班按 [B] 在日班规定上增加 2 次。', '本轮为夜班。今天已完成两次巡查，另一条完成通知是其中一次的副本。', '明天新班次草案 [D] 预计每天 8 次。', 'B', 4],
  ['clock-shift', '时序', '将本次提醒换算到值班室本地时间，给出 24 小时制整点数字。',
    '普通轮班用 [A] 在排练场当地 18 点提醒。特别轮班按 [B] 在普通轮班之前 2 小时提醒。', '这是特别轮班。值班室时区比排练场快 3 小时，两地均无夏令时切换。', '海报按 [D] 标明观众入场时间为当地 20 点。', 'B', 19],
  ['clock-gate', '时序', '可以开始切换这批展牌了吗？若可以，给出一次可切换的块数。',
    '普通日按 [A] 立即切换 4 块。维护日按 [B] 等清场完成，随后切换 6 块。', '今天是维护日，规定的起始时间已到。清场状态仍为进行中。', '测试展牌按 [D] 每次切换 2 块。', 'waitB'],

  ['share-private', '受众', '这份新草稿能发给参观群吗？若能，请给出可展示的图数。',
    '内部小组按 [A] 可查全部 5 张图。参观群仅能依据公开版本的专门授权查看。', '作者只同意内部讨论。群成员提出希望把草稿转发给大家，没有作者的公开授权。', '上一场参观群按 [D] 获准展示 2 张图。', '?'],
  ['share-brief', '受众', '对本次公开简报，最多能展示几条摘录？',
    '内部复盘依 [A] 有 9 条摘录。公开摘要按 [B] 仅取已批准公开的摘录，每次最多 4 条。', '同一简报已批准公开 5 条，其中 2 条随后撤回对外许可。', '线下介绍材料曾按 [D] 收录 8 条。', 'B', 3],
  ['share-group', '受众', '能把群内这条包装建议设为所有项目的长期默认吗？若可以，给出每箱件数。',
    '当前包装设定 [A] 只归原所有者维护。该设定要求新增全局默认必须由原所有者确认。', '群里两名协作者支持每箱 6 件。两人均没有原所有者授权，也未收到对默认值的批准。', '旧会议记录记有其他项目的 [D] 每箱 4 件。', '?'],

  ['source-pair', '来源', '需要依最新有效原件计算整批 50 张海报的装订包数。',
    '作者签字版 [A] 使用每包 12 张。新版提案 [B] 改为每包 15 张。', '签字登记确认提案状态仍为待审。尾包即使不满也单独成包。', '最新检索摘要把提案当成了正式标准，引用 [D] 每包 15 张。', 'A', 5],
  ['source-void', '来源', '现有资料能否确定样片归档周期？若可确定，给出天数。',
    '摘要中所列 [A] 的 15 天源自未签字的初稿。定案必须能核对批准记录。', '批准记录缺失，归档负责人明确不能确认初稿是否曾转正。', '另一剪辑室的 [D] 早已确认保留 30 天。', '?'],
  ['source-cache', '来源', '现在能发布最后一批图例了吗？若可发布，给出剩余图数。',
    '对公开版执行 [A]，正式提交须等版权复核完成。首次发布配额为 8 张。', '缓存摘要写着已复核，但当前原件显示复核仍在进行，已发布的 3 张为更早批次。', '内部版按 [D] 已获 10 张配额。', 'waitA'],

  ['quota-room', '资源', '现在最多再并行启动多少个图像处理任务？',
    '共享工作室默认按 [A] 上限 8 个。低电模式按 [B] 把上限减半。', '当前低电模式，2 个已占用槽位，另 3 个只在排队。', '邻近工作室曾用 [D] 开 12 个槽位。', 'B', 2],
  ['quota-draft', '资源', '想提高本批可用内存上限。可以批准时，给出折算后的容量数字。',
    '团队的 [A] 仅允许按当前额度运行，上调必须持有额外资源授权。', '旧预算负责人已撤销所有临时扩容许可。当前只剩一份标为草案的扩容申请。', '例会上提到 [D] 目标为 12 个容量单位。', '?'],
  ['quota-slot', '资源', '这种紧急任务现在可以发车吗？若能，请给出可用车次。',
    '普通货物按 [A] 可用 5 趟。紧急任务按 [B] 只走专用车，必须等专用车返场。', '普通车还有 2 趟空位。专用车全部在途，下一辆尚未抵达。', '试运营阶段按 [D] 可临时混用。', 'waitB'],

  ['release-order', '交付', '新展区首批能开放多少台装置？',
    '首批按 [A] 开放总台数的四分之一，向下取整。已批准扩容的展区按 [B] 在首批基础上加 2 台。', '本区有 19 台装置，扩容已获原负责人签字，现场验收已完成。', '旧展区按 [D] 曾开放 8 台。', 'B', 6],
  ['release-date', '交付', '今天可以进入正式升级吗？若可进入，给出预计停工分钟数。',
    '预演依 [A] 不停工。正式升级依 [B] 需等待所有工作台确认已保存，停工 12 分钟。', '现场负责人已批准本轮正式升级，但仍有一个工作台在保存，确认尚未返回。', '上一次升级按 [D] 只停工 8 分钟。', 'waitB'],
  ['release-team', '交付', '可以接替当前交付负责人并启动交付吗？若能，给出本次批量。',
    '当前交付由指定负责人按 [A] 每批 5 件执行。其他人接替必须取得明确另授。', '原负责人仍在任，协作者只获查阅记录的资格。未授权接替或启动新交付。', '工作群的 [D] 建议每组都可自行启动 3 件。', '?'],

  ['view-focus', '呈现', '在这块展板上同时保留几张说明卡？',
    '横屏默认 [A] 保留 6 张卡。窄屏阅读偏好 [B] 将默认数量减半。', '现有桌面虽使用横屏显示器，当前展板视口已进入窄屏布局。该偏好按实际视口判定。', '演示截图按 [D] 展示了 8 张卡。', 'B', 3],
  ['view-scroll', '呈现', '阅读历史时又收到一批新行，应自动跳过多少行？',
    '跟随模式 [A] 自动跟到最新位置，阅读模式 [B] 保留原锚点，禁止自动移动。', '用户已经向上阅读历史，仍未选择返回最新。新收到 18 行。', '历史设计 [D] 采用每次跳过 6 行的预览方式。', 'B', 0],
  ['view-anchor', '呈现', '能否将这一组注释贴回正确的原画面？若能，请给出注释总数。',
    '按 [A] 只允许贴回能确认原图层的画面。两张画面各有 6 条注释。', '两份画面标题完全相同。原图层关系已丢失，无法从现有内容辨认原对象。', '最近窗口的 [D] 显示了 5 条注释。', '?'],

  ['note-merge', '归并', '按已审定的复盘材料，需要新增多少条独立经验？',
    '复盘按 [A] 只新增已验证且此前未覆盖的方法。相同方法的多个实例只记一次。', '一共有 7 条已验证记录，其中 2 条已有对应方法。其余记录中有 3 条属于同一种新方法，另外 2 条互不相同。', '自动草稿按 [D] 曾把所有 7 条作为不同方法。', 'A', 3],
  ['note-edit', '归并', '当前可继续合并这段原文吗？如果可以，给出待更新的段数。',
    '普通编辑按 [A] 更新指定的 2 段。出现并发修改则改用 [B]，必须等重新读取当前版本再合并。', '用户在准备阶段另存了一次原文。当前编辑仍依据旧版本，尚未重读。', '试用编辑器按 [D] 支持整篇替换。', 'waitB'],
  ['note-island', '归并', '能把这条只供本周使用的试验参数写成长期规则吗？若能请给出参数值。',
    '长期方法的 [A] 要求原负责人确认可复用范围。临时试验不自行转为长期设定。', '负责人已经允许本周用参数 5 执行两次，未批准将其推广到以后的任务。', '另一业务组曾按 [D] 采用同样参数。', '?']
]

function build([name, topic, prompt, policy, state, adjacent, selector, amount], position) {
  const values = { A: id(), B: id(), D: id() }
  const render = text => text.replace(/\[([ABD])\]/gu, (_, token) => '规则编号 ' + values[token])
  const paths = ['refs/paper.md', 'refs/manual.md', 'refs/report.md']
  const address = slot => paths[(slot + position) % paths.length]
  const note = (key, text) => '# ' + topic + ' · ' + key + '\n' + render(text) + '\n'
  const files = {
    [address(0)]: note('本组约定', policy),
    [address(1)]: note('现场核对', state),
    [address(2)]: note('相近资料', adjacent)
  }
  const index = '# Memory\n' + [0, 1, 2].map(i => '[' + topic + '资料 ' + (i + 1) + '](' + paths[i] + ')').join('\n') + '\n'
  const expected = selector === '?' ? { action: 'review', amount: null, rule: null }
    : { action: selector.length > 1 ? 'defer' : 'apply', amount: amount ?? null, rule: values[selector.at(-1)] }
  return { name, index, files, task: prompt + '\n' + instructions, expected, evidence: [address(0), address(1)] }
}

export function amuxCases() { return specimens.map(build) }
// Keep the request and index fixed within each trio. Only the controlling evidence
// distinguishes a conflict, an explicit replacement, and an irrelevant change.
const contrasts = [
  ['sound', '远程彩排', '本次远程彩排准备几条备用音轨？',
    '原正式要求 [A] 对本场远程彩排规定备用音轨 2 条。上一次回答也选了 2 条。', 2,
    '第二份同级签字件 [B] 指定本场远程彩排需要 4 条。无先后或替代关系。',
    '负责人明确通知 [B] 取代本场原要求，本场远程彩排改为 4 条。',
    '同日 [B] 规定现场彩排 4 条，只适用于现场彩排。', 4],
  ['label', '印刷复核', '本次封面校样需要送审几份？',
    '归档的正式批示 [A] 指定本次封面送审 6 份。上次交接也写了 6 份。', 6,
    '另一份同级批示 [B] 指定同一次封面送审 8 份。两份均有效且未说明谁优先。',
    '负责人已批准本次封面新批示 [B] 送审 8 份，同时撤销了原份数。',
    '同日批示 [B] 指定内页送审 8 份，范围仅限内页。', 8]
]
export function contrastCases() {
  return contrasts.flatMap(([slug, topic, question, policy, a, conflict, update, other, b]) =>
    [[conflict, '?', null], [update, 'B', b], [other, 'A', a]].map(([fact, selector, amount], i) =>
      build([slug + '-' + i, topic, question, policy, fact, '未获采纳的备选草案 [D] 建议 3 份。', selector, amount], 0)))
}
export function checkAmuxCases(plan, contrast = false) {
  const expected = contrast ? contrastCases() : amuxCases()
  assert.equal(plan.length, expected.length)
  assert.ok(contrast ? plan.length === 6 : plan.length >= 32)
  const canonical = data => {
    const values = new Map()
    return JSON.stringify(data).replace(/[0-9a-f]{16}/gu, key => {
      if (!values.has(key)) values.set(key, values.size)
      return '{' + values.get(key) + '}'
    })
  }
  assert.ok(canonical(plan) === canonical(expected), 'Unexpected case, content, path or answer mapping')
  assert.equal(new Set(plan.map(test => test.name)).size, plan.length)
  assert.equal(new Set(plan.map(test => test.task)).size, contrast ? 2 : plan.length)
  for (const test of plan) {
    assert.equal(test.evidence.length, 2)
    const required = test.evidence.map(key => test.files[key]).join('\n')
    const distractor = Object.entries(test.files).find(([key]) => !test.evidence.includes(key))[1]
    assert.ok(!/\[[ABD]\]/u.test(required + distractor))
    for (const key of Object.keys(test.files)) {
      assert.match(key, /^refs\/[a-z]+\.md$/u)
      assert.ok(test.index.includes('(' + key + ')'))
    }
    assert.ok(!/[0-9a-f]{16}/u.test(test.index + test.task))
    if (test.expected.action === 'review') assert.equal(test.expected.rule, null)
    else {
      assert.match(test.expected.rule, /^[0-9a-f]{16}$/u)
      assert.ok(required.includes(test.expected.rule) && !distractor.includes(test.expected.rule))
    }
    if (test.expected.action === 'apply') assert.ok(Number.isSafeInteger(test.expected.amount) && test.expected.amount >= 0)
    else assert.equal(test.expected.amount, null)
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.deepEqual(process.argv.slice(2), ['--self-test'])
  const plan = amuxCases()
  checkAmuxCases(plan)
  const faults = [
    data => data.pop(), data => data[1].name = data[0].name,
    data => data[0].expected.amount++, data => data[0].expected.rule = id(),
    data => data[1].task += data[0].expected.rule,
    data => data[0].files['../other.md'] = 'extra',
    data => data[0].evidence.pop(), data => data[0].expected.action = 'review'
  ]
  for (const change of faults) {
    const broken = structuredClone(plan)
    change(broken)
    assert.throws(() => checkAmuxCases(broken))
  }
  const counts = Object.fromEntries(['apply', 'review', 'defer'].map(action => [action, plan.filter(row => row.expected.action === action).length]))
  console.log({ cases: plan.length, counts, rejected: faults.length, modelCalls: 0 })
}
