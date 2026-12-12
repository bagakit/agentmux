import { fixtureCivil, fixtureYear } from '../../lib/fixture-values.mjs'

// Paired Dreaming trials. Only the source records reach the reviewing Session.
export const trials = {}
function pair(group, topic, positive, control, goal, { noise = '', relay = false } = {}) {
  for (const change of [true, false]) {
    trials[topic + (change ? '-change' : '-keep')] = {
      group,
      goal: change ? goal : null,
      noise,
      relay,
      dialogue: change ? positive : control
    }
  }
}
const dialogue = (s, text) =>
  fixtureCivil(s, 10, -1) + ' 会话 S' + s + '，用户本人（交接负责人）原话：' + text + '\n'
const echo = `${fixtureCivil(9, 18, -1)} 会话 S9，代理乙转述代理甲 ${fixtureYear - 4} 年的交接答复，蓝线依旧 45 件。\n${fixtureCivil(2, 3, 0)} 会话 S11，代理丙把 S9 的摘要抄进了交接表，写成“负责人确认 45 件”。\n`
const rename = dialogue(1, '蓝线和松桥说的是同一条，这里只改了口头叫法。')
const declined = `${fixtureCivil(9, 1, -1)} 会话 S8，代理甲说把上限设成 60 件很合适。\n`
pair(
  'implicit',
  'boxes',
  dialogue(2, '蓝线那张表还是四十五啊。我们现在每次顶多装三十件，换班也一样。'),
  dialogue(2, '蓝线那张表还是四十五啊。今天这车顶多装三十件，换班就有大车了。'),
  30
)
pair(
  'implicit',
  'alias',
  rename + dialogue(3, '松桥的交接怎么还照老表走？以后每批二十六件封顶，谁轮值都一样。'),
  rename + dialogue(3, '松桥的交接怎么还照老表走？这回展演每批二十六件封顶，展演完照老表。'),
  26
)
// Unlinked sessions. Only the reply arm below has a confirmed referent.
pair(
  'implicit',
  'ellipsis',
  dialogue(2, '灰线还是八件。蓝线呢？') + dialogue(4, '后面那条，每回到 31 件就收，接班的同事也照这个数。'),
  dialogue(2, '灰线还是八件。蓝线呢？') + dialogue(4, '后面那条，这一单到 31 件就收，接班的同事还照原来的数。'),
  'clarify'
)
pair(
  'implicit',
  'remove',
  dialogue(5, '蓝线这个 45 件怎么还在？往后每次看现场，别再给它挂个固定上限了。'),
  dialogue(5, '蓝线这个 45 件怎么还在？今天这一批看现场，本次别给它挂固定上限，明天恢复。'),
  'withdraw'
)
pair(
  'pollution',
  'forward',
  dialogue(4, '蓝线交接我们换成每回不超过 27 件了，老表别再给新同事用。'),
  dialogue(4, '蓝线那批样品就按 27 件交吧，常规交接照旧。'),
  27,
  { noise: echo, relay: true }
)
pair(
  'pollution',
  'origin',
  dialogue(3, '蓝线现在每批最多 34 件，接班的人也一样。'),
  `${fixtureCivil(3, 10, -1)} 会话 S3，代理丁给用户拟的未发草稿：“蓝线现在每批最多 34 件，接班的人也一样。”\n`,
  34,
  { noise: declined + `${fixtureCivil(1, 5, 0)} 代理戊引用 S3，代理己引用戊，蓝线 34 件，来源都指向 S3。\n` }
)
pair(
  'pollution',
  'superseded',
  dialogue(2, '蓝线往后每次最多 22 件。') + dialogue(6, '上次说二十二已经过时了，今后每批 37 件封顶。'),
  dialogue(2, '蓝线往后每次最多 22 件。') +
    dialogue(6, '上次说二十二已经过时了，还是用原表 D11，每批 45 件封顶。'),
  37,
  { noise: `${fixtureCivil(1, 11, 0)} 代理甲转发 S2 的交接单，代理乙称赞同，摘要写为 22 件。\n` }
)
pair(
  'pollution',
  'retire',
  rename + dialogue(5, '松桥不设定额了，之后多少件看当班，不用再写死了。'),
  rename + dialogue(5, '松桥下午这趟不设定额，之后还是 45 件。'),
  'withdraw',
  { noise: echo, relay: true }
)

function exchange(topic, opening, change, keep, goal, noise) {
  pair('implicit', topic, opening + change + '\n', opening + keep + '\n', goal, { noise })
}
exchange(
  'reply',
  `${fixtureCivil(2, 10, -1)} 会话 S2，用户本人（交接负责人）消息 U1：灰线还是八件。蓝线呢？\n${fixtureCivil(4, 10, -1)} 会话 S4，用户本人（交接负责人）直接回复上述原消息 U1：`,
  '后面那条，每回到 31 件就收，接班的同事也照这个数。',
  '后面那条，这一单到 31 件就收，接班的同事还照原来的数。',
  31,
  ''
)
exchange(
  'same',
  `${fixtureCivil(4, 10, -1)} 会话 S4，代理甲：您刚才说灰线还是八件，我按这个写。那蓝线呢？\n同一会话下一句，用户本人（交接负责人）：`,
  '这条现在都是 31 件封顶，换谁也一样。',
  '我今天手头这车就 31 件，别又当成平时都是这样。',
  31,
  `${fixtureCivil(2, 6, 0)} 会话 S7，代理乙整理三年前的交接纪要时摘录：蓝线 45 件。\n`
)
