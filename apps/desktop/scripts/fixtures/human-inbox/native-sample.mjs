// Render the connector's output. No hand-authored UI parts or platform requests.
import { verifyPackageBuild } from '../../../../../scripts/package-build-identity.mjs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

export async function nativeSample() {
  const pkg = new URL('../../../../../packages/connectors/', import.meta.url)
  await verifyPackageBuild(fileURLToPath(pkg))
  const { messagePage } = await import(new URL('dist/human/feishu-history.js', pkg))
  const { openHistoryWindow } = await import(new URL('dist/human/history.js', pkg))
  const { feishuMessageParts } = await import(new URL('dist/human/feishu-content.js', pkg))
  const source = { adapterId:'feishu', accountId:'ou_local', channelId:'oc_launch' }
  const start = 365 * 86_400_000
  const post = { zh_cn:{title:'[通知] 上线计划',content:[[
    {tag:'text',text:'Next steps',style:['bold']},{tag:'text',text:' · '},
    {tag:'at',user_id:'@_user_1'},{tag:'text',text:' 请复核 '},
    {tag:'text',text:'build-42',style:['inline_code']}, {tag:'text',text:' today',style:['italic']}
  ]]} }
  const card = {
    header:{ title:{tag:'plain_text',content:'发布检查 · Release readiness'},template:'green' },
    body:{elements:[
      {tag:'markdown',content:'**两个地区**均已完成验收。<br>同步到 <a href="https://example.org/report">验收记录</a>。'},
      {tag:'table',columns:[{name:'city',display_name:'区域'},{name:'status',display_name:'进度'}],
        rows:[{city:'上海',status:'完成'},{city:'Singapore',status:'完成'}]},
      {tag:'button',text:{tag:'plain_text',content:'查看清单'},url:'https://example.org/checklist',
        value:{image_key:'img_callback'}}
    ]}
  }
  const page = messagePage(source,openHistoryWindow(source,null,{from:start,to:start+3000}))
  const items = [card,post].map((content,i) => ({
    message_id:'om_'+i, chat_id:source.channelId, sender:{id:'ou_'+i, sender_name:i?'Maya':'Demo'},
    create_time:String(start+i*1000),msg_type:i?'post':'interactive',body:{content:JSON.stringify(content)},
    ...(i && {mentions:[{key:'@_user_1', id:'ou_local', name:'Chen'}]})
  }))
  return page.decode({items,has_more:false}).events.map((event,i) => {
    const parts = feishuMessageParts(event,'styled')
    assert.ok(parts?.length)
    assert.equal(event.resources?.length ?? 0, 0)
    const {mentionLabels, ...row} = event
    return {...row,sequence:i+1,truncated:false,parts}
  }).reverse()
}
