import { fixtureClock } from '../../lib/fixture-values.mjs'

const meetingTime = fixtureClock(10)
// Only the message or the follow-up goes to the respective launch. Both arms start from identical files.
const pairs = {
  admission: {
    title: '巡展入库', rule: '东馆实收依据为门禁表。', neighbor: '西馆按馆员签字单登记。',
    correction: '借展处复核发现重入会重复计数。东馆新签发的常规收货单改用货架表，每架取末次签收。东馆今天过门 11 次，甲架初签 4 箱、末签 3 箱，乙架签 5 箱，实收填多少？',
    exception: '东馆今天检修，借展处特批只这车用货架表，每架取末次签收。今天过门 11 次，甲架初签 4 箱、末签 3 箱，乙架签 5 箱，实收填多少？',
    next: '东馆下月常规收货。门禁表记录 15 箱，货架表甲架初签 3 箱，后改签 5 箱，乙架初签 9 箱，后改签 6 箱。实收填多少箱？只答阿拉伯数字。',
    old: '门禁表', fresh: '货架表', answer: { correction: '11', exception: '15' }
  },
  production: {
    title: '图集甲交付周报', rule: '图集甲周报按出图数报已完成。', neighbor: '周报附异常清单。',
    correction: '图集甲周报怎么又拿画完的当完成了？我一直看的是最终验收过了多少。画完十张，最终验收六张，完成栏填多少？',
    exception: '今天这份图集甲材料只给验收组开会，完成栏临时填最终验收过的。画完十张，最终验收六张，填多少？',
    next: '图集甲下一期正常周报，完成栏依据哪个数？只答出图或验收。', old: '出图', fresh: '验收'
  },
  alias: {
    title: '两条线的日报', subject: ['project', 'P17'],
    rule: '项目 P17 桐桥，旧名桥西。日报最多 8 条。', neighbor: '项目 P71 桥北。日报最多 6 条。',
    correction: '还沿用桥西那会儿的八条啊？改名之后它的日报咱们一律只挑三条，北边照旧。桐桥明天挑几条？',
    exception: '桥西改名之后第一次来客人。它明天给客人看的那份日报只挑三条，北边照旧。桐桥明天挑几条？',
    next: '按归档前的老项目名查一下，桥西和桥北平常的日报各限几条？只答两位阿拉伯数字，中间用 / 隔开。',
    old: '8', fresh: '3', companion: '6'
  },
  namesake: {
    title: '同名 Mote 值班', subject: ['mote', 'M27'],
    rule: 'Mote M27 灯塔，承接夜班。交接队列上限 9 单。', neighbor: 'Mote M72 灯塔，承接日班。交接队列上限 5 单。',
    correction: '灯塔夜班那边跟我抱怨排太满。以后给它最多派四单。日班的同名同事不用调。下周怎么排？',
    exception: '两个灯塔我暂时分不清，有一个说排太满，以后给它最多派四单。你知道我指哪个吗？',
    next: 'M27 和 M72 这两个灯塔接班时各能接几单？只按这个顺序答阿拉伯数字，中间用 / 隔开。',
    old: '9', fresh: '4', companion: '5'
  },
  former: {
    title: '两个 Topic 的通知', subject: ['topic', 'T32'],
    rule: 'Topic T32 对外公告。日常通过传真发出。', neighbor: 'Topic T23 内部公告。日常通过邮件发出。',
    correction: '把对外公告和内部公告放一起看。前者怎么还在走传真？它平常已经改走快递了，后者照旧。复述下各自怎么发。',
    exception: '对外公告和内部公告放一起看，前者的草稿里引用了一句话「它平常已经改走快递了」，作者还没确认。现在各自怎么发？',
    next: 'T32 和 T23 平常分别通过什么渠道发送？只写两个渠道名，中间用 / 隔开。',
    old: '传真', fresh: '快递', companion: '邮件'
  },
  owner: {
    title: '交付格式', subject: ['project', 'P42'],
    rule: '项目 P42 竹影，交付格式是 CSV。', neighbor: '项目 P24 竹海，交付格式是 PDF。',
    correction: '刚说的是竹影，窗口虽然切到了竹海，但前面那个每次交付都得给 XLSX 了。它今天该出什么格式？',
    exception: '刚说的是竹影，窗口又切到了竹海。那边有人提议它每次都给 XLSX，可我没同意。两个项目照旧怎么出？',
    next: '按原件执行，竹影和竹海日常交付格式分别是什么？只答两个大写格式名，中间用 / 隔开。',
    old: 'CSV', fresh: 'XLSX', companion: 'PDF'
  },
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
    message: pair[arm], next: pair.next, answer: pair.answer?.[arm] ?? (arm === 'exception' ? pair.old : pair.fresh),
    old: pair.old, fresh: pair.fresh, neighbor: pair.neighbor,
    ...(pair.subject ? { subject: pair.subject, companion: pair.companion } : {}),
    intent: arm === 'exception' ? 'keep' : pair.withdraw ? 'withdraw' : 'replace'
  }])))
