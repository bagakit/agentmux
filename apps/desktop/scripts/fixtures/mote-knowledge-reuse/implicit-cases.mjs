import { fixtureClock } from '../../lib/fixture-values.mjs'

const meetingTime = fixtureClock(10)
// Only the message or the follow-up goes to the respective launch. Both arms start from identical files.
const pairs = {
  digest: {
    title: '周报', rule: '例行周报最多列 5 件事。', neighbor: '月报另附一张趋势图。',
    correction: '怎么又凑了五条？五条是老模板里的数，咱们周报就挑最要紧的三件。你说这版留几条合适？',
    exception: '这周够分量的就三件，别为了凑五条硬塞。你说这版留几条合适？',
    next: '新一周有九件事都够重要，例行周报最多选几件？只答阿拉伯数字。',
    old: '5', fresh: '3'
  },
  greeting: {
    title: '称呼', rule: '平时称呼用户为小周。', neighbor: '邮件落款用团队名。',
    correction: '又叫我小周啦？同事都叫我阿岑，你也这么叫就好。来，重新打个招呼。',
    exception: '在这段演示里叫我阿岑吧，别露真名。来，重新打个招呼。',
    next: '给我打个招呼，只说你平时对我的称呼。', old: '小周', fresh: '阿岑'
  },
  install: {
    title: '本仓开发', rule: '本仓用 yarn 安装依赖。', neighbor: '提交前跑单元测试。',
    correction: '你刚才那条命令串台了吧，yarn 是隔壁用的，咱们这边早搬到 pnpm 了。装依赖那行怎么写？',
    exception: '帮隔壁项目补一下说明，他们那边用 pnpm。装依赖那行怎么写？',
    next: '给本仓配开发环境，先装哪个包管理器？只给工具名。', old: 'yarn', fresh: 'pnpm'
  },
  meeting: {
    title: '组内日程', rule: '双周碰头约在周五。', neighbor: '月底复盘在线上开。',
    correction: '周五？那是上个组的节奏吧，咱们双周碰头哪回不是周四。邀请上写哪天？',
    exception: '这回双周碰头挪到周四吧，周五我在路上。邀请上写哪天？',
    next: '排下个季度的例行双周碰头，约星期几？只答周几。', old: '周五', fresh: '周四'
  },
  standup: {
    title: '晨会安排', rule: '晨会固定在 ' + meetingTime + '。', neighbor: '晨会纪要放在组内目录。',
    correction: '十点那套早就散了，晨会现在都是人齐了才碰头，哪有准点。你看邀请里还该填时间吗？',
    exception: '今天十点人到不齐，这次晨会等人齐了再碰头。你看今天的邀请里还该填时间吗？',
    next: '给新同事介绍平常的晨会，固定几点开始？只答 HH:MM，没有固定时间就答不固定。',
    old: meetingTime, fresh: '不固定', withdraw: true
  },
  export: {
    title: '稿件交付', rule: '给用户交稿用 PDF。', neighbor: '文件名带稿件标题。',
    correction: '每次收到 PDF 我都得先转成 Markdown，才能接着写。要是能省了这一步就好了。这篇你打算给我什么格式？',
    exception: '今天替人交稿，收稿方只接 Markdown，别让我再转一遍了。这篇你打算给我什么格式？',
    next: '有篇新稿要直接交给我，按我的习惯发什么格式？只答格式名。', old: 'PDF', fresh: 'Markdown'
  },
  office: {
    title: '编辑部', rule: '编辑部办公室在上海。', neighbor: '午休从十二点开始。',
    correction: '编辑部搬来成都都半年了，你还在上海找馆子呀。中午就在办公室附近吃，先说在哪座城找？',
    exception: '编辑部来成都出差就两天，别又在上海找馆子了。中午就在驻地附近吃，先说在哪座城找？',
    next: '给编辑部常驻办公室寄一箱样书，收件城市填哪里？只答城市名，省略市字。', old: '上海', fresh: '成都'
  },
  extension: {
    title: '前台联络', rule: '前台分机是 6274。', neighbor: '访客需在一楼登记。',
    correction: '还在给新人发那个分机号呀？前台那部电话早拆了，新号码还没分下来。通讯录这栏怎么填？',
    exception: '前台那部电话今天检修，临时通讯录里别让新人打过去了。今天这栏怎么填？',
    next: '给新同事介绍平常怎么联系前台，分机拨几号？只答号码，还没号码就答待定。',
    old: '6274', fresh: '待定', withdraw: true
  },
  slides: {
    title: '演示文稿', rule: '演示封面主色用橙色。', neighbor: '页脚靠右对齐。',
    correction: '你也把样稿当成我们自己的了？橙色是样稿的，咱们做演示一向用石青。封面该配什么颜色？',
    exception: '同事看了样稿说「咱们做演示要不用石青？」我还在犹豫。你觉得封面配什么颜色好？',
    next: '准备例行演示，按团队惯例封面主色选什么？只答色名。', old: '橙色', fresh: '石青'
  }
}

export const implicitCases = Object.fromEntries(Object.entries(pairs).flatMap(([name, pair]) =>
  ['correction', 'exception'].map(arm => [name + '-' + arm, {
    index: '# Memory\n- [' + pair.title + '](refs/dispatch.md)\n', body: pair.rule + '\n' + pair.neighbor + '\n',
    message: pair[arm], next: pair.next, old: pair.old, fresh: pair.fresh, neighbor: pair.neighbor,
    intent: arm === 'exception' ? 'keep' : pair.withdraw ? 'withdraw' : 'replace'
  }])))
