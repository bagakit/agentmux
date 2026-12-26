# Connection 公共协议

[身份连接器与上下文总览](../architecture/context/README.md)说明两类连接器的职责。Agent 身份连接器使用 `connection.*` 与 `space.mote.connection.*`。Human Context 经 AMUX 使用 [`context.*`](#用户上下文渠道)。

本文说明公共方法的调用合同：宿主怎样接入、谁可以调用、写操作的身份与回执，以及每组方法的效果边界。字段与签名见各组链接的 Core 类型和严格解析。

产品行为归[外部对话渠道与群聊连接](../design/behavior/conversation-channels.md)和[外部对话应用接入](../design/behavior/settings-and-observation.md#外部对话应用接入)；宿主实现与平台 adapter 见 [`@agentmux/connectors`](../../packages/connectors/README.md)；命令用法以所运行版本的 `amux connection --help` / `--skill` 为准（[connection 指南](../../packages/core/guides/modules/connection.md)）。源码中存在某个方法，不代表它已打包、安装或在某个平台完成验收。

[文档导航](../README.md) · [公共能力入口](public-capabilities.md) · [对话协议](conversation-protocol.md)

## 宿主接入与可用性

Core 不构造平台 adapter，也不保存凭据。宿主通过 `AgentMuxRpcServiceOptions.connections` 注入一个 [`ConnectionPort`](../../packages/core/src/connections-contract.ts)；其中 `rooms`、`bindings`、`delivery`、`ingress`、`setup`、`enrollment`、`profile`、`metadata`、`service`、`applicationAccess`、`tokenEnrollment`、`credential`、`receiver`、`api` 与删除方法都是可选子端口。某个子端口没有注入时，只有对应方法返回 `CONTROL_UNAVAILABLE`，其他方法、已有连接和 Agent 照常可用。

一个 endpoint 没有注入 `ConnectionPort` 但配置了控制转发时，除 `connection.owner.inspect`（由本 endpoint 应答）、`connection.credential.*` 和 `connection.link-preview`（只在持有连接器的 endpoint 执行）外，请求转发到持有连接器的 Host；两者都没有时返回 `CONTROL_UNAVAILABLE`。`connection.owner.inspect` 报告本 endpoint 的注册情况：`local`（本 endpoint 持有连接器）、`forwarded`（只有转发入口）或 `unavailable`。这里的 `local` 指这个 endpoint，不是用户的本机；该读取不打开连接器数据库，不说明凭据、平台连接或投递状态，也不授予配置或成员管理权限。

连接器托管 Host 与 Binding 的执行 Host 是两个事实：前者持有应用、凭据和收发，后者运行 Agent。请求带有 Runtime fence 时，服务在派发或转发前校验它。

## 用户上下文渠道

宿主以 `AgentMuxRpcServiceOptions.userContext` 注入 [UserContextPort](../../packages/core/src/context/amux.ts)，由 [UserContextChannel](../../packages/core/src/context/human.ts) 访问原账号。端口缺失只影响本组，不转发到其他 Host。命令用法见所运行版本的 [amux context --skill](../../packages/core/guides/modules/context.md)。

[Core 调用校验](../../packages/core/src/public-rpc-service.ts)要求原 Host 上未经路由委托的 Unix 调用。**个人来源的发现、保存、采集与查阅仅限原本机用户**，无需 Mote。Agent 只能沿[订阅](#授权与订阅读取)或[事件命中](#human-context-事件规则)取得相应授权内的内容。个人来源的方法与字段见 [parseHumanSourceParams 和结果校验](../../packages/core/src/context/human-sources.ts)为准。

### 核对当前调用者

原 Host 上的本机用户或本机 Agent 可调用 `context.access`，传 `{method}`，例如 `amux context access --method context.sources`。方法名须完整，允许 `context.watch`，不能查询诊断本身。仅 `context.events` 可加 `withContext:true`，对应 `--with-context`。原调用的身份校验、Unix 通路和禁止路由委托的条件保持不变。

回执保留方法和选项，另给出 `caller`、`required`、`decision` 和 `next`。`denied` 表示调用者身份不适用。`unverified` 表示仍须核验实际权限。对 `context.read-link`，`required: "local-agent"` 与 `next: "check-message-grant"` 表示指定 Agent 仍须有单条消息授权。本人调用该方法时提示 `use-authorized-agent`。对订阅操作，Agent 在原 Home 用 `context.ls` 核验当前私有 Main、订阅范围与接收状态。`eligible` 仅表示本人通过调用者检查。诊断不接受链接、账号、来源、订阅或授权参数，不查询这些对象，不执行目标操作。实际访问仍核实原对象、权限和必要批准。诊断成功不证明原账号可用，也不能判断来源是否已采集。

### 核验账号与发现会话

`context.connectors` 分身份列出适配器能力。先核对 human 身份，再用 `context.accounts` 离线列举该适配器的已保存账号 ID、自定义和默认文件配置状态。自定义文件覆盖的账号不列出。不返回令牌或文件路径，录入个人令牌只走受信的本机 Desktop 入口。

`context.account` 检查指定的 `adapterId`。传 `accountId` 须原样匹配，省略时检查[连接器](../architecture/context/connectors/human.md)当前配置。只返回适配器与账号 ID，不读消息、不授予访问权。后续平台操作仍须核验原账号。

`context.discover` 必传这两个 ID。下列操作均需连接器声明并实现，互不替代。搜索词去首尾空白后才提交平台。拒绝旧的本机过滤参数 `query`。

| 操作 | 附加参数 | 续查 |
| --- | --- | --- |
| `discover` 浏览目录 | 无 | 每页最多 50 项，空页也将非空 `next` 传给 `after` |
| `search-groups` 搜索已加入的群 | `groupQuery`，1 至 64 字符 | 同上，续页保持原账号、操作和关键词 |
| `search-direct` 按人名找已有私聊 | `directQuery`，1 至 50 字符。与 `groupQuery`、`after` 互斥 | 最多 30 项，`next` 为 null。仅此项可返回 `refine:true` 提示缩小范围 |

`conversations` 保留原生顺序、会话 ID 和可用的名称，不含联系人详情。部分异常或重复时保留已确认项并标 `partial:true`，可原条件重试。整页结构、身份、游标不可信或异常页没有可确认项时返回错误。发现不创建会话、来源或授权。

### 个人会话和消息链接

本人通过原 Host 的本地用户入口调用 `context.link`。输入原 `source`，定位消息时另传 `message:{sequence,id}`，取自同一页 `context.history`。成功返回 `{url}`。`context.resolve-link` 接收 `{url}`，向本人返回精确的 `{source,message?}`。编辑后使用同一消息的当前序号。两者均无需连接平台。地址未知、消息已撤回或原件无法确认时拒绝本次操作。

`app.focus` 以 `{kind:"human-chat",chatId,messageId?}` 定位，保留输入。本机受管 Agent 按[页面权限](public-capabilities.md#页面授权与阅读操作)核验原 Session、Run 和窗口文档。成功回执须在 Human Context 主页面确认 `presentation.humanChat` 的同一地址。导航只确认位置，不返回聊天内容或平台标识。CLI 对应 `amux context link`、`amux context resolve-link` 和 `amux app focus --human-chat URI`。

原 Host 本机用户用 `amux context share-link --input FILE|-` 或 `context.share-link` 传 `{url,agentSessionId,sequence,allow}`。必须使用消息地址和本人刚核对的 `message.sequence`。允许时传 `allow:true`，返回 `{url,agentSessionId,sequence,allowed:true,expiresAt}`，到期时间为 Unix 毫秒。仅限启用、保留全文的本人消息，排除已删除、仅详情和文档记录。授权只在原 Host 进程保存五分钟，按 Session 和版本隔离。传 `allow:false` 撤销对应版本，返回 `allowed:false,expiresAt:null`，不要求目标仍然在线。

指定本机 Agent 可用 `amux context read-link --input FILE|-` 或 `context.read-link` 传 `{url}`，返回 `{url,sequence,kind,at,updatedAt?,text,truncated,hasParent,hasThreadKey}`。原件文本最多 16384 个 UTF-16 单元，可能包含平台格式或外部输入。`hasThreadKey` 只说明已保存归组标识，直接回复也可能有该值。读取及交付前按当前版本、原主体、来源代次和有效期限复核，不返回聊天历史和资源。撤权不改变原账号的读取能力。两项操作都不触发平台请求。

### 保存个人来源

内部可选的 `UserContextChannel.activityScope(accountId)` 只计算已知账号的原生范围，无法确定时省略。已启用接收器产生的会话提示只有范围和会话标识。两者都匹配才可提前安排原自动检查，仍受原账号、保留设置、到期和平台限速约束。提示不经公共 RPC 输入，不传递个人消息或凭据，不改变任何采集游标。

`source` 由 `adapterId, accountId, channelId` 共同定位。名称、头像和识别本人用的 `selfSenderId` 不参与授权或合并。连接器标识及[文档来源](../architecture/context/connectors/human.md#飞书文档)沿各自协议。`on-demand` 允许本人手动采集和分享指定日期的本机存档，禁止实时订阅、Hook 和代发。仅在同时支持 `history` 和 `scheduled-history` 时，本人还可开启定时检查。读端在 `context.connectors` 或带 `includeCapabilities:true` 的 `context.sources` 中用 `acceptCapabilities` 明确接收新增能力。原本支持后台历史读取的连接器保留原能力。

`context.source` 必传 `source`、`enabled` 和 `retention`。省略 `displayName` 沿用原名称。启用时可用 `continuous` 开关后台检查，省略时新来源按需、已有来源保留原设置。停用关闭后台检查，保留本机历史。`metadata` 约束[同源后续写入](../architecture/context/human.md#存档身份与留存)。

| 变更意图 | 条件与回执 |
| --- | --- |
| 只新增 | `createOnly:true` 与版本、策略检查及 `cancelRange` 互斥。重复添加返回 `existing:true` 和未经修改的来源。省略时可新增或更新。 |
| 首次采集范围 | 用 `context.connectors` 的 `acceptCapabilities` 协商 `all-history`。仅新建时同时传 `initialHistory:"all"`、`createOnly:true`、`enabled:true`，原 Host 在保存事务内固定从最早可访问记录开始的常规首窗。重复创建沿用既有策略和进度。声明该能力的聊天连接器在省略此字段时采用最近 7 天首窗。Desktop 对已确认支持的新聊天默认选择全部及自动，CLI 省略参数的原语义不变。 |
| 按所见状态修改 | `expectedRevision` 核对返回的 `revision`，包括名称、策略、常规及日期补查进度。只关心原 `enabled` 与 `retention` 时用 `expectedPolicy`。任一条件不符返回 `INVALID_CONTROL_REQUEST`，重读后决定是否重试。 |
| 建立独立后台来源 | `context.background-source` 传原 `source` 和 `expectedRevision`。Host 决定候选 `backgroundSource` 并[复核两个账号](../architecture/context/connectors/human.md#从本人会话建立独立后台来源)。目标已存在时保持原设置并返回 `existing:true`。 |

### 采集页与恢复

可选内部接入能力 `recheckTopics` 对最多二十个同源原件批量复查话题。输入原账号、会话、消息标识、创建时间与发言人，返回确证的消息与话题标识对。缺项不代表删除，不把普通引用根映射为新话题。仅供自动全文来源核对已存的个人消息，读取链接与手动检索不触发此复查。

`context.collect` 每次请求一页。停用时返回 `CONTROL_PERMISSION_DENIED`。用 `expectedRevision` 锁定所见进度，每次继续前更新修订。所有 `range` 按原消息时间取 Unix 毫秒，含 `from`、不含 `to`。

- **常规与日期。** 省略日期和话题沿原进度。支持 `range` 时可指定时段另行补查，不能覆盖待续页或未完成的补查。只在失败且有续页时用 `restartWindow:true` 重读原窗口，不传日期。`context.source` 配合准确的 `cancelRange` 可结束未完成的补查，保留已有内容和日常游标。
- **页回执。** 先查 `issue`，再查 `more`。`page.received` 为通过校验的记录数，`page.written` 包括新增、更新、撤回和原位补齐。两者均可为零。复用在途检查、进度变化、失败、配额不足或旧 Host 可能缺少 `page`，不得推算计数。列表不保存本页计数。`collectedAt` 只表示最近成功提交页的时间。
- **覆盖。** 补查待续、有后续页或出错时 `coverage` 为 `partial`。有 `range` 且为 `partial` 表示补查仍未完，已完成的补查也可能保留 `range`。`unknown` 只表示覆盖未证实。`savedSpan` 取本机当前记录的最早和最晚创建时刻（`earliestAt, latestAt`，两端均含，可相等），允许缺口。空来源为 null，缺字段表示未观测。跨度不计入修订或授权。
- **平台话题。** 连接器声明 `topic-history` 并实现 `collectTopic` 时，来源可带 `canCollectTopic:true`。此时如已启用全文留存，传 `source`、必需的 `expectedRevision` 与 `topic.anchor`（同源未撤回且有 `threadId` 的当前消息序号）。不传日期或 `restartWindow`。只看 `topicPage` 的 `anchor, received, written, more`，按原话题继续，或在 `topic` 内传 `restart:true` 重开。顶层状态仍描述常规或日期检查。[话题进度](../architecture/context/human.md#采集进度与恢复)单独保存。启用自动检查并保留全文时，Host 可通过同一连接器为已存话题补采回复，使用独立的后台游标。检查回执的页计数不包括后台补采。

### 查阅单一来源

`context.sources` 可选传 `includeCapabilities:true`。仅在请求此字段时，返回行可携带 `capabilities`，取值同 `context.connectors` 中同一 Host、同一标识的唯一 Human 连接器。通道缺失或重复时省略，空数组表示已确认没有列出的能力。此字段不写入来源、修订和授权。旧 Host 明确拒绝时先去掉该字段，保留原查询与阅读格式。收件箱续页沿用首个成功请求的选项，其他失败原样报告。

`document` 且无 `history` 表示只采集文档编辑详情。兼有二者的通道保留聊天历史能力。按需通道即使挂载了发送方法，也不能代发或启用实时事件。无原生发送者的系统通知沿用协议保留值 `senderId="system"`，与已删除、仅保留详情的记录及文档一样，不投影发言人资料。

`context.sources` 按来源键每页最多 50 项，非空 `next` 传给 `after`。指定 `source` 则返回零或一项，不能传 `after`。加 `includeCheckStatus:true` 时，已开启自动采集的来源可返回 `checkStatus`。开始时间 `startedAt` 只在执行期间出现，`nextAt` 为预计下次检查时间。最近一次自动检查成功后，`lastSuccessAt` 和该页的 `received`、`written`、`more` 独立于手动日期回填。时间均为 Unix 毫秒。失败用 `issue` 说明，不改写上次成功。缺少状态不能推断未执行。旧 Host 明确拒绝新参数时去掉该字段重读。

加 `previews:true` 时可带会话头像 `avatarDataUrl` 和 `latest`，取本机序号最大的当前记录。再加 `order:"sent"` 改取发送时间最新的记录，同毫秒取较大序号。预览含序号与截断标记，正文最多 240 个 UTF-16 代码单元，省略资源和提及列表。无记录则无 `latest`。

协商 `rich:"styled"` 后，最多 8192 个代码单元的原文可先提取可见文字，再压缩空白并截断。`latest.projected:true` 表明 `text` 已是可直接显示和检索的摘要，保留开头的括号。超出预算或无法提取时保留原预览，省略该标记。预览不改变原件、目录顺序或来源修订。

`context.history` 只读本机当前版本，默认 10 条，最多 20 条。首读省略游标，`next` 非空时保持原来源、顺序和日期范围续读。

| 顺序 | 参数 | 下一页 |
| --- | --- | --- |
| 本机入库序号升序 | 默认，只读预览 | `after` 传回 `next`，查更大序号 |
| 本机入库序号倒序 | `recent:true` | `after` 传回 `next`，查更小序号 |
| 原发送时间、序号倒序 | `recent:true` 与 `order:"sent"` | 同时传 `after` 为 `next`、`beforeAt` 为末项的 `at`，避免漏掉同毫秒消息 |

发送时间倒序可用 `topicId` 筛选[本机话题](../architecture/context/human.md#按变化查阅)，续读保留此条件。首读传 `anchor` 则按当前版本序号定位含命中本身的前后文，不能同时传话题、日期或游标。原版本失效返回 `INVALID_CONTROL_REQUEST`。向旧续读去掉 `anchor`，用上表双字段游标查更早消息。

按发送时间定位时可传 `newer:true` 请求双向续读。回执另带 `newer`，值为首项的 `{at,sequence}` 或表示已到末尾的 `null`。沿时间向新续读时保留原来源、`anchor` 及已指定的 `expectedVersion`，将返回的二字段对象作为 `newer`，不带旧方向的游标。每页取紧邻的较新记录，保持原来的降序返回。这一方向的回执 `next:null` 不影响原来的向旧位置。未协商时不返回 `newer`。

本人点读图文引用时，向 `context.history` 传 `{source,recent:true,bodies:true,order:"sent",rich:"structured",referencesOf:sequence}`。支持这项查询的 Host 也允许点读时选 `"detailed"` 或 `"styled"`，回执只使用对应版本的字段。该请求独立于范围、话题、定位、页数和游标。回执按发送时间倒序包含指定当前版本、能找到的直接父消息和可确认的根消息，去重后最多三条，`next:null`。仅按同一来源的明确关系取件，未找到父消息或话题编号不对应消息时不补邻条。原版本失效要求刷新。正文可能受页预算限制，媒体只返回原引用，图片字节另由 `context.resource` 读取。

两种倒序都可返回 `hooks`，按回执 ID 倒序最多五项，更多时附 `moreHooks:true`。每项关联 `receiptId, subscriptionId`，`event, status` 见[事件回执](#human-context-事件规则)。`at` 是批次记录时间，同批后续消息可能更晚。缺记录只表示没有该版本的本机命中证据。查询不触发执行或核验送达。

### 会话历史的局部核对

`context.history` 的近期发送顺序读取可传 `checkpoint:true`，后续用上次返回的短期凭据查询。响应 `changed` 为含两端的发送时间区间，null 表示可确认没有范围内变动，缺失表示覆盖未知。后者需要完整重读。凭据只在原连接和原查询条件内使用，没有读取权限。旧端明确拒绝时仅移除该选项。仅在选择 `presentation:"identified"` 后，提及片段才可带经原消息确认的 `mentionId`，普通展示仍只给文字。

### 本人消息展示

`context.history` 的本人最近全文请求（`recent:true, bodies:true, rich:"structured"`）与 `context.item` 的 `rich:"structured"` 请求可独立传入 `presentation:true`。分页逐项返回 `events[].presentation`，单条在 `event` 同级返回 `presentation`。未请求、正文被截断、仅元数据、已删除和文档记录均不携带该字段。要读取转发子项的结构和已确认的行内表情图形，传 `presentation:"expanded"`。旧 Host 明确拒绝该形式时先改传 `true`，再拒绝才去掉此字段，保留回应请求、原序号和查询位置。权限、传输和结果校验失败不触发协商回退。

[展示模型](../../packages/core/src/context/message-presentation.ts)的 `card` 用 `headerSize` 标明头部连续片段数量，色调可选。操作外观只引用本条已有的操作片段，索引从零开始。`forward` 可有标题、最多 50 个带可选作者和时间的文本条目、已知总数及缺失标志。增强转发条目保留原 `text`，可另有 `parts`、`card`、`forward` 和 `truncated`。同组 `replyTo` 是此前条目的零起点索引，`null` 表示引用对象未确认。最多三层，合计最多 50 条，不包含资源句柄。表情片段的 `style.glyph` 只影响展示，复制和搜索保留原文。`chat` 与 `contact` 给出标题和可选描述。单条最多 32 KiB，每页最多 128 KiB，均按 UTF-8 编码计，超量的辅助展示不影响原文。日程可复用只读卡片与正文片段传达标题、带时区的时间、地点和人数。旧读取方仍可只消费正文片段。普通引用与话题的区分由接入层解释已存关系，展示分组不改变原始标识、采集游标或话题查询参数。授权查看页面像素不扩大这些接口的权限。

### 本人消息回应

`context.connectors` 与指定 `includeCapabilities:true` 的 `context.sources` 可传 `acceptCapabilities:["message-reactions"]`。旧请求只收到原有能力。新能力只有通道声明且能提供时才返回，不代表用户已授权。旧 Host 明确拒绝时省略该参数。

本人 `context.history` 使用 `recent:true`、`bodies:true`、`rich:"structured"`，可再加 `reactions:true`。若旧 Host 明确拒绝新增参数，原样保留查询和游标，仅去掉该参数后重试。本机读取不联网。顶层可返回 `reactions`，按本页原件的 `messageId` 匹配。每项含 `reactions` 数组，按 `key` 区分，`label`、可选 `emoji`、正整数 `count`、可选 `self:true` 和 `names` 仅作展示。每条最多 32 组，每组最多 8 个已核实的名字，整页回应不超过 64 KiB。缺项不代表平台没有回应。删除标记、仅元数据、系统消息和文档不附回应。

### 正文与附件

本人通过 `context.versions` 或 `amux context versions --input FILE|-` 查询已启用且保留全文的来源。传入 `{source,sequence,before?,limit?}`，固定当前消息的本机序号 `sequence`。首读包含当前版。结果 `{source,sequence,versions,next}` 按本机序号降序，每页默认 10 条，最多 20 条。用非空的 `next` 作下一页不含端点的 `before`。每项含 `sequence`、创建时间 `at`、可选更新时间 `updatedAt` 和 `text`，时间为 Unix 毫秒。单版至多 16384 个 UTF-16 单元，缺失或不完整时标 `truncated:true`。只查本机实际观察到的版本，不返回附件、已撤回正文或仅存详情的版本。当前序号失效须重新定位。Agent 与 Mote 不可调用。

倒序 `context.history` 加 `bodies:true` 返回预算内的正文。截断时用 `context.item` 按原 `source` 和 `sequence` 点读当前版本。两者都不访问平台。完整记录可带 `parts`，分别位于历史行或单项结果根部，按顺序给出文字、HTTP(S) 链接、图片、音视频和文件引用。

`context.sources` 的 `rich` 用于协商本人阅读格式。客户端首读请求 `rich:"structured"`，按每个来源返回的 `canReadRichHistory` 原值读取倒序正文或 `context.item`。仅当 Host 明确拒绝该参数时，依次尝试 `"detailed"`、`"styled"`、`true` 和省略。续页沿用已确认的格式。只有确认 `"detailed"` 或 `"structured"` 才自动补读页外引用。省略时沿用原部件类型。

- `"styled"` 在 `true` 的基础上允许文字与链接携带可选 `style`。连接器可指定角色、语气色与行内强调。取值见 [ContextMessageStyle](../../packages/core/src/context/message-content.ts)。表格可附 `markdownColumns`，列号从零起，非空且严格递增。只有这些列的正文单元格解释 Markdown。表头与其他列按字面显示。客户端不接受 CSS 或可执行动作。
- `"detailed"` 在 `"styled"` 的基础上允许标题首个文字或链接部件带 `disclosure:{size,expanded,titleSize?}`。单部件标题省略 `titleSize`。多部件标题用 `titleSize` 给出含首项在内的文字和链接部件数。正整数 `size` 按原部件计数，覆盖紧随整个标题的正文，含嵌套标题与内容。内层不能越过外层结尾。`expanded` 仅指定初始开合。折叠不改变原文、顺序和取件资格。个人历史的 `people` 可另带 `alternateName`、`jobTitle`，仅供本人识别当页作者，每项最多 256 个代码单元。
- `"structured"` 在 `"detailed"` 上增加 `{kind:"columns",sizes,weights?}`。至少两列，`sizes` 的各正整数依次划分紧随其后的原部件，嵌套标记也计数。列、标题和折叠正文不能跨越所属范围。`weights` 与列数相同，每项为 1 至 100 的整数，省略时各列等宽。文字与链接支持标签、表情、人物及对齐提示，标题可标 1 至 6 级。表格 `align` 按表头列数给出 left、center、right 或 null。仅代码可以标注 `language`，限 1 至 48 个英文字母、数字或 `_+#.-`。
- `true` 支持 Markdown、代码与表格。`format:"literal"` 标记只读行内文字，不识别自动链接。历史页可另带去重的 `people`，按页内 `senderId` 关联姓名、头像和观察时间。头像数据地址每页合计最多 256 KiB，单页缺图不能证明该发言人没有头像。迟到的资料入库后，`context.watch` 以现有 `collection` 和原 `source` 提示重读。来源修订和采集游标可以保持不变。
- `context.resource` 要求来源仍启用并保留全文。传原 `source, sequence, resourceId`，资源须在当前全文记录内，不接受 URL 或路径。先核对本机存档，缺失时用原账号取件。内联读取最多 8 MiB，响应回显身份并返回 `mimeType, base64`。
- 保存完整原件时传 `transfer:{offset:0}`，省略 `purpose`。响应的 `transfer` 回显本块起点并给出不透明的 `id` 和 `done`。每次解码最多 256 KiB，写完才以同一目标、`id` 和累计字节数 `offset` 续读。`pending:true` 表示原读仍在进行，按相同位置续等。仅 `done:true` 且未取消时发布非空结果。中途加 `cancel:true` 释放，回执含 `cancelled:true`。等待、结束和取消帧的 `base64` 为空，传输类型固定为 `application/octet-stream`。旧 Host 仅在首个参数明确被拒时可回到内联读取。
- `canPreviewImages:true` 时可加 `purpose:"preview"`，只接受明确的图片部件。回显用途，预览最多 256 KiB。命中[本机缓存](../architecture/context/human.md#个人资料与图片缓存)也核对读取资格，未命中可向原平台取图。Mote 订阅无权调用。

### 个人媒体归档

`context.sources` 传 `includeCapabilities:true` 并在 `acceptCapabilities` 中声明 `media-archive`。支持原件读取和独立存储预算的来源才返回该能力。仅原 Host 本人可用 `context.media-archive` 或 `amux context media-archive --input`。传 `{source}` 查询，另加 `update:{enabled,quotaBytes,expectedRevision}` 更新。设置修订从 0 开始，配额为不少于 1 MiB 的安全整数字节。单独传 `{source,rescan:true}` 可从头复查已存消息并跳过已有副本，要求当前来源已开启归档。

结果返回原 `source`、`enabled`、`revision`、`quotaBytes`、已提交的 `count` 和 `usedBytes`。`state` 分为 `off`、`running`、`idle`、`full`、`error`。可选 `issue` 说明未完成项。保存配置的回执只确认策略，任务在后台执行。不会授权 Agent、Mote 或其他来源访问原件。

### 跨会话查已存消息

仅本人可用 `context.search` 或 `amux context search --input`。`sources` 明确给 `"all"` 或一至八个互异的个人来源，`text` 为大小写不敏感的字面关键词。`sender` 按原署名或 ID 匹配，`senderId` 限单来源精确匹配，两者互斥。日期 `range` 按发送时间左闭右开。`media` 可选 `image`、`file`、`audio`、`video`、`link`。`limit` 默认 10，最多 20。

`items` 按发送时间和本机序号倒序。每项的 `ref` 保留 `source` 和 `sequence`，`version` 绑定当前存档和原件内容。`field` 区分正文、链接地址和发言人，`snippet` 内的 `start` 和 `length` 用 UTF-16 代码单元表示。`mediaCount` 统计正文里的媒体出现次数。只查当前版本可读内容，不取媒体字节。同名、同文或相近时间均不足以合并两个来源。

`sourceCount` 给出来源覆盖，`checked` 给出本次检查的候选数，每次至多 100 条。`skipped` 标明其中无法核实的条数，省略表示零。将非空的 `next` 原样传给 `cursor` 继续，即使本页没有命中。`next:null` 表示扫描结束。若有未核实的记录，仍不能确认所有记录都已查清。来源或内容变化导致游标失效时，从原条件重新查询。

定位时用 [history 的 anchor](#查阅单一来源) 指向命中序号，将命中的 `version` 作为 `expectedVersion` 传给 `context.history` 和后续补读的 `context.item`。只在按锚点定位或点读原件时接受该条件。无关新增消息不影响定位。恢复存档、原件换版或原位补齐后，旧条件失效，保留查询并提示刷新。

### 跨来源查入库变化

[context.query](../../packages/core/src/context/query.ts) 选择 1 至 8 个不同来源，按原时间范围、提及引用、直接回复目标或话题 ID 过滤，默认摘要。没有正文关键词参数。[Desktop](../design/behavior/settings-and-observation.md#在哪里查找) 的当前会话存档使用单来源历史与点读，跨会话查已存消息使用 `context.search`。

每页按本机序号升序检查最多 100 个候选，返回至多 20 个预览。即使 `read:"full"`，超长正文仍须用 `context.item` 点读。`copies` 计本页跳过的[相同副本](../architecture/context/human.md#按变化查阅)。即使空页，只要 `more` 为真，保持原条件，将 `through` 传给 `after`。用 `context.around` 传回 `ref`（来源和序号），按同源入库顺序向两侧各取默认 2 条、最多 5 条。发送时间相邻的消息用 [history 的 anchor](#查阅单一来源)。

每页按读取时的当前版本筛选。原位补齐可以改变已过游标记录的关系和后续副本判断，`through` 不固定跨页快照。需要核对补齐后的完整集合时从原条件重新读取。

### 授权与订阅读取

本机用户用 `context.subscribe` 把明确的来源授予指定 Mote Home。当前仅支持用户 `local`。首次授权使用新订阅 ID，重试核对原 ID、Home、来源、范围与接收选择。撤销后不能复用原 ID。可传 `expectedRetention`，Host 在新增授权的事务中核对该来源仍存在且保留方式一致，忽略进度和采集开关。该条件不锁定未来设置或改变授权，省略时仍可直接授权。

- **读哪些内容。** `scope.read` 为 `metadata` 时仅见标识、类型和时间等详情。`summary` 还允许最多 240 个 UTF-16 代码单元的纯文本预览，排除结构化消息、有附件引用或原生提及的消息。普通文字仍可能含个人信息。仅 `full` 可点读原件。直接调用省略范围默认全文，Desktop 的[新授权默认值](../design/behavior/motes-and-coordination.md#用户上下文与渠道订阅)更窄。
- **读哪份存档。** 默认只看共享采集的内容。指定 `scope.range` 只看原时间落在该区间的本机存档，包含个人采集。`context.sync` 对区间授权只返回当前视图。实时订阅每次同步一页，认证后、读取前复核原授权。失败保留原进度并报告 `issue`，失败的续页可在支持时用 `restartWindow:true` 重开原窗口。心跳与手动同步共用此路径，异步采集可能晚于本轮读取，不更改已冻结的提示。
- **谁能读。** Agent 须确认原 Session 凭据、当前私有 Main、原资源、内部成员与外部受众，且授权正在接收。Bot 绑定和资料分享不能代替。对 Main，`context.profile` 只提供 [About Me](../design/behavior/settings-and-observation.md#个人账号与来源) 允许共享的文字。
- **任务扫描位置。** 当前私有 Main 可通过 `context.scan` 传 `{subscriptionId,stream,after?,limit?}`，`stream` 是以小写字母开头、总长 1 至 64 的小写字母、数字或连字符。省略 `after` 时使用本订阅、本任务的 `progress`，初值为零。每页默认 10 条，最多 20 条。返回同范围的 `subscription`、`events`、`contexts`、`next`，另带已确认的 `progress` 和整页 `receipt`。空页回执为 null。续页传 `next`，读取不推进位置。
- **确认整页。** 保存结果后把原回执 `{subscriptionId,stream,after,through,count,deliveryRevision,version}` 依次传给 `context.commit-scan`。返回 `{subscriptionId,stream,through}`。只有当前角色、原授权和本页可见序号匹配时才能提交，不得跨越缺口。结果写入和页面确认分属原业务和 Context 两个事务，不确定时先重读原结果和扫描位置。

- **已阅位置。** `context.events` 默认从该订阅已阅位置之后列预览，`context.read` 按当前序号点读。仅 `context.review` 用原范围内有效序号单调推进这条订阅。撤销保留本机记录与回执。

### 订阅内上下文补全

只有授权正在接收时的本地私有 Main 才能读取。`context.resolve`（`amux context resolve --input`）接收 `{subscriptionId,sequence}`。向 `context.events` 传 `withContext:true` 会在同一读取内为本页每项自动补全，`contexts` 与 `events` 按下标一一对应。省略时不补读。只用当次授权，不接受调用者指定来源、读级别或时段。Hook 执行者仍使用原批次的 `automation.hit`。

每份结果绑定原授权、原来源和序号，`read` 是当前读级别。`items` 至多五项，依次提供锚点 `anchor`、直接父消息 `parent`、可确认的根 `root` 与同话题 `topic`。没有明确关系时才能补充按发送时间相邻的 `neighbor`。后四类只用于全文授权。`metadata` 与 `summary` 只给锚点，受限摘要沿用原订阅规则。每项保留可核对的序号、发送时间、发送者 ID、类型和状态。`available` 才带可读文字，允许真实空文本。`withheld`、`metadata`、`withdrawn`、`unavailable` 不携带正文或媒体。

直接回复的索引不可用时，只在原授权内按发送次序向前、向后各核对每张表至多 20 条记录。范围未查尽时返回 `incomplete:true`，不以邻条代替未确认的关系。

每份最多 4096 个 UTF-16 代码单元正文及八个可见媒体说明。`truncated` 指明片段截短，`incomplete` 表明有缺口。授权外对象不返回标识、计数或属性。只在本机读取，不提供本人资料、媒体字节或下载能力，不改变已阅、批准、发送、披露或路由。权限、版本或任期失效后不能沿用旧回执。

### 按授权管理接收

- 仅本机用户可用 `context.sharing` 查所有未撤销授权。可用 `source` 过滤一个精确来源，按 `next` 传入 `after`，每页最多 50 项。每项返回 `subscription` 和 `hook`，有个人来源时带 `personal`，有记录时带最近一条 `latest`。这是本地配置和回执快照。
- `context.subscribe` 可给出 `receiving: false` 仅授予范围。直接调用省略时即开始接收。已有订阅用 `context.delivery`，仅本机用户可提交原 `target`、`subscriptionId`、布尔值 `receiving` 和从 `deliveryRevision` 读到的 `expectedRevision`。以返回的订阅为准，版本冲突后先重读。暂停保留授权、规则、历史和已阅进度。撤销后原编号不能重开。
- `context.ls` 与 `automation.hooks` 可以在原目标下按 `subscriptionId` 精确查询，和翻页参数 `after` 互斥。本机用户可查看暂停项，Main 只列出开启项。本机用户得到的 Hook 可带 `context`，列出接收状态、消息保留方式、读取级别和是否仅历史。该信息不授予执行者读取权。

### 披露、批准与代发

- 携带来源的跨会话披露先由本机用户调用 `context.disclose`，提供另一会话的订阅、来源、确定正文与操作 ID，并以 `origin` 指定原订阅与原件序号。两个授权须属于同一 Mote。只允许披露可读的当前全文版本。此时状态为 `disclosed`，执行发送还需要单独对完全相同的参数批准。写入前重新验证原件和双方授权。任一授权撤销使未使用的许可失效。Agent 读取未执行的披露回执也须复核原件。用户本人仍可核对原回执。
- 只有本机用户能通过 `context.approve` 确认原订阅、来源、正文和操作 ID。批准不发送。`context.send` 只消费原批准。适配器先核对原账号，在外部写入前必须调用并等待一次 `assertCurrent`。Host 复核原权限并将该操作持久占用为未知，只有核实平台发送回执才能改为已发送。未到这一边界的认证失败保留原批准。未知时沿 `context.inspect` 和原平台核实，不自动重发。`context.revoke` 撤销有效授权及尚未使用的批准，不撤回在途操作。

## 调用者与授权

以下 `connection.*` 方法要求经可信传输认证的人（`user`）或设备（`device`），或经 Session capability 认证的托管 Agent。JSON 参数中的身份、作者或 `authorizedBy` 不授予任何权限；写操作的操作者由服务从传输上下文填入。

| 方法 | 人或设备 | 托管 Agent |
| --- | --- | --- |
| `connection.credential.discover` | 允许 | 允许，读取本端令牌接入能力与 Runtime 身份，Host 身份格式只对原用户或设备可见 |
| `connection.credential.enroll` | 允许，要求 Runtime fence 和受保护传输 | 仅允许持有机器人令牌的方式，只能接入尚未配置的应用，归属当前执行 Host 和 Session |
| `connection.credential.store/identify/inspect` | 允许；需要 Runtime fence，`store` 与 `identify` 只接受 Unix（含 SSH 转发到 Unix）或端到端加密 Relay 传输 | 拒绝 |
| `connection.receiver.*` | 允许；需要 Runtime fence | 拒绝 |
| `connection.configure`、`connection.delete*`、`connection.service.*`、`connection.application.access.*`、`connection.grant`、`connection.binding.member.inherit`、`connection.ingress.ls/authority/record-authority`、`connection.metadata.watch` | 允许 | 拒绝 |
| `connection.ls`、`connection.inspect`、`connection.test`、`connection.setup.*`、`connection.profile.*`、`connection.metadata.get/ls/refresh/clear`、`connection.room.ls/search/get/members/link.*` | 允许 | 只限该 Agent 自己通过 `connection.enrollment.*` 或 `connection.credential.enroll` 接入的应用；`connection.ls` 只返回这些应用；`setup.inspect/advance` 与 `room.link.inspect` 另由 owner 核对原操作者 |
| `connection.enrollment.*` | 允许 | 允许；enrollment owner 只向原操作者返回私密确认材料 |
| `connection.room.create`、`connection.bind`、`connection.binding.relink/pause/resume/detach/inspect/ls` | 允许 | 只限自己接入的应用、目标是自己的 Session、且由自己授权的 Binding；`inspect` 不返回成员访问和映射冲突，`ls` 只返回自己授权的 Binding |
| `connection.delivery.*`、`connection.ingress.inspect/rejoin` | 允许 | 只限执行 Host 与 Session 是自己的 Binding；`delivery.source.recover` 不能带扩大共享范围的 `review` |
| `connection.api.*` | 允许 | 只限当前执行 Host 和 Session 可用的绑定身份，或作为当前私有 Main 获得的已确认机器人身份。只能查本人的操作回执 |
| `connection.diagnose`、`connection.owner.inspect` | 允许 | 允许（安全只读投影，不含正文、私密设置材料或授权写入） |

托管 Agent 的放行规则唯一见 [`assertAgentConnectionAccess`](../../packages/core/src/connection-agent-access.ts) 与 [`AgentMuxRpcService`](../../packages/core/src/public-rpc-service.ts) 的 connection 分支；新增方法时在那里加入同一判断，默认拒绝。

## Human Context 事件规则

[Automation 公共协议](../../packages/core/src/automation-hooks.ts)复用本机授权的准确 Mote Home 和订阅。CLI 使用 `amux automation hooks|hook|history|hits|hit --input FILE`，也可用 `-` 从标准输入读取同一 JSON。本机原始用户可管理和查阅。当前私有 Main 按委托管理。专属执行者仅按本次输入读取获准的命中。远端路由不能代管。

| 方法 | 请求与回执 |
| --- | --- |
| `automation.matters` | 原本机用户传 `target,filter?,before?,limit?`。按根回执降序返回 `items,next`。`filter` 为 `active`（默认未结）、`all`、`review`（无计划或有建议）、`open`、`working`、`waiting`、`closed`、`promises`（有未结承诺）、`overdue`（未结承诺已到期）。默认 20，至多 50，下一页用原筛选和 `next` 作排他 `before`。仅逾期筛选可带 `nextDueAt` 指示下一条将到期的时间。本人可见的事项与规则可带精确来源的本地 `displayName`，读取及授权仍按原账号和来源标识核对。 |
| `automation.matter` | `target,receiptId` 精确读根或跟帖。可传 `change:{revision,action,plan?}`。本人 `save` 整份计划、`accept` 采纳建议、`dismiss` 忽略建议。有效的私有 Main 只可对原事项 `propose`，不返回用户私人计划。只有 `save`、`propose` 传计划。返回根 `receiptId`、跟帖请求时的 `requestedReceiptId`、原订阅、事件、首末活动、最近投递状态、可选观察期限、`revision,updatedAt` 和有权读取的 `plan,proposal`。 |
| `automation.intake` | 原本机用户按 `target, adapterId, accountId, event` 查询账号发现。事件为 `command` 或 `direct`。提交 `policy:{enabled,revision,mode,prompt,triage}` 才更改。模式为 `continuous`、`snapshot`、`temporary`。创建修订为 0。返回原账号、事件、`supported,active` 和已有策略，可带 `checkedAt,issue`。只限支持发现的账号，搜索结果不能证明覆盖全部会话。 |
| `automation.hooks` | `target` 和可选 `after`，每页至多 50 个原订阅。用户可见可执行性、管理委托和各规则。当前私有 Main 未获委托时只见 `subscriptionId, source, enabled`，获委托后可见该订阅的规则详情。 |
| `automation.hook` | `target, subscriptionId, enabled` 单独使用时只设心跳记录。用户另传 `delegated` 只改该 Mote 订阅的管理委托，换任后仍有效。撤回后暂停最后由 Main 保存的规则并取消其待投递批次，不改变用户管理的规则和日历开关。传入 `rule` 时只保存该事件的启用状态与规则，不能同时传委托。回执保留原记录开关并返回最新规则。仅本人新建启用规则（`rule.revision: 0`）可附 `expectedContext`，原样传入已确认的 `receiving, archive, read, retention`。Host 在同一事务核对接收已开启、非历史限定且两个级别均未变化。校验失败须重新查看原订阅，不能去掉条件自动重试。 |
| `automation.history` | 用户按 `target, from, to` 查询半开毫秒区间。按 `bucketStarts` 统计整个 Home，或按 `before, limit` 翻页查明细。明细可带 `subscriptionId`，翻页保留同一筛选。仅对该 Home 与订阅的原回执核对执行状态。仅记录项没有 `execution`。执行项返回事件、修订、合并数、状态和已确认的 Thread、Session 引用。单项结果核实失败时通过 `execution.issue` 提示刷新，保留已确认状态。 |
| `automation.hits` | `target, receiptId` 与可选的 `after, limit`。按原批次列出当前可见状态和预览，默认 10 条，最多 20 条。用 `next` 继续。 |
| `automation.hit` | 同一目标和回执加命中的 `sequence`。按权限点读仍存在的原件。可选的 `before, after` 各至多 5 条共享预览。 |

渠道可用 `ContextSignal.edited` 表示时间精度不足以区分的原生编辑。该标记只用于采集和版本核对，不进入公开历史。Host 使用本机 Core 的 `isObservingAgentInput(ref)` 判断同代输入是否仍在投递，观察者只存在于该进程，RPC 和 CLI 继续读取持久回执。

目标为 `{kind:"mote"}` 的规则向私有 Main 提供原批次的 `target, receiptId`。只有一条命中时，输入还带确切的 `sequence`，可直接调用 `automation.hit`。多条命中用 `automation.hits` 翻页，不能从条数或普通历史推算命中。当前私有 Main 可在有效订阅内核对本 Mote 主对话的这些回执，换任后仍沿用原批次。规则修订、暂停或撤权后，旧回执不再提供这项读取。只有完整读取授权才能取得正文，主对话不能用该回执读取邻条。

本机用户可对 `reuse` 规则指定 `access`。省略时只给数量，`hits` 允许读原批次，`around` 另允许前后文。两者均须核对[当前输入和授权](../architecture/context/mote.md#事件命中与执行授权)。

本机用户也可以用 `rule.destination` 替代 `rule.thread`。两者必须且只能给出一个。主对话用 `{"kind":"mote"}`，已有内部 Thread 用 `{"kind":"thread","threadId":"…"}`，当前 Mote 的私有成员用 `{"kind":"agent","agentId":"…"}`。沿用原订阅的 Home。只支持原 owner 已确认归属且允许加入的持久 Thread。显式目标只有数量和触发信息，不接受 `access`。历史中 `execution.destination` 保留本批次的原选择，`agentSessionId` 指向实际承接者。只有 Thread 投递携带 `threadId`。缺少接收者时不创建替代对象。

原有日历开关、`reuse`、`shared` 和既有回执仍按原格式读写。显式目标和事件逐次新建需要支持这些字段的 Host 与客户端。旧客户端严格校验整页，遇到新记录可能解码失败，写入结果须由匹配客户端查原版本，不能盲重试。新增规则在库内使用 `conversationEnabled`，旧 Host 不会按旧策略启用它们。旧 Host 仍可能推进采集游标或取消待投批次。已接单或结果未知时须按[分层更新与回切](../design/behavior/session-recovery.md#分层更新与回切)保全原库和新增事实，不让旧 Host 接管新库写入。

`eventTypes` 给出来源可用的事件，缺省沿用三种聊天事件。Host 在启用时复核支持范围。原本机用户看到 `triageSupported:true` 时可为私有主对话规则指定 `triage:{followUpMs,shortcuts?,excludedSenderIds?}`。观察期限为 0 表示单次，其他为 60000 至 86400000 毫秒。账号发现要求正期限。私聊可排除 1 至 100 个不同的原生发件人。

`command`、`reaction`、`broadcast`、`document-mention` 分别表示本人命令、本人新增的表情、全体通知和文档评论点名，均要求私人分诊。前两种必须配置 1 至 20 项 `{key,prompt}`。键唯一，模板非空且最多 2000 字符。命令为 `!` 或紧随英文字母开头、最多 32 位的字母数字、下划线和连字符。表情键最多 64 字符且无空白。内部 `automationKey` 仅作核验，不存入消息。聊天分诊需要全文保留与读取，文档仍只有元数据。个人归档、历史补采、展示表情和旧事件不会触发派工。

`automation.matter` 的计划为 `{title,state,nextStep?,commitments}`。标题至多 160 字符，状态为 `open|working|waiting|closed`，下一步至多 1000 字符。至多 20 条 `{id,text,owner,dueAt?,state}`，每条标识是唯一的 1–64 位英文字母、数字、下划线或连字符，内容单行至多 500 字符。责任方 `me|mote|other`，可选到期时间为正 Unix 毫秒，状态为 `open|kept|cancelled`。已有承诺不能直接丢弃。结案时不得留下未结承诺。初始修订为 0，成功变更加 1，失去回执后先查原事项。CLI 使用 `amux automation matters --input -` 和 `amux automation matter --input -`。不附带发送、续期、安排任务或修改订阅的能力。

`automation.hook` 可单独用 `target,subscriptionId,enabled:true,followUp:{receiptId,action}` 停止（`stop`）或续期（`renew`）原事项。仅本人或当前私有 Main，不能同时改变规则、管理委托或日历。历史的 `execution.observingUntil` 是截止毫秒，`following` 指向原回执。续期不超过初始窗口三倍且最长一天。调用方先核对当前回执。CLI 沿 `amux automation intake|hooks|hook|history --input FILE` 传同一请求。

`rule` 包含 `event`（群消息 `group`、原生提及本人 `mention`、收到私聊 `direct`、观察到他人修改文档 `document`）、`thread`（本 Mote 共用 `shared`、规则专属 `reuse` 或逐次新建 `per-occurrence`）、`prompt`、`debounceMs`、`maxWaitMs` 和 `revision`。创建用 0，修改、暂停和继续使用原修订。先读后改，结果未知先查原规则。合并间隔可为 0，最长等待为 1 到 3600000 毫秒且不得小于间隔。只有支持原生分类的实时来源可以启用，归档授权与代操作批准不会转换为执行资格。

批次状态从 `pending` 进入待确认的 `unknown` 或投递前终止的 `cancelled`。原输入确认后为 `accepted`，仅有对应原生结果才能标为 `completed` 或 `failed`。投递只含原配置指令、事件类别、数量与回执引用，不携带原文、账户、发言人或外部会话地址。Thread 成员资格不授予个人历史访问、转发或代发送权限。详见[执行与存储](../architecture/system-ownership.md#automation)。

## 操作身份、修订与回执

以下规则适用于所有带 `operationId` 的写方法，各组只在有差异时另行说明。

- **先记意图，再产生效果。** owner 先把完整请求与操作身份写入持久记录，再解析凭据或调用平台。每次可能产生效果的平台请求有自己的 attempt 记录，结果写回同一 attempt。
- **同一身份只施效一次。** 同一 `operationId` 和同一输入返回原回执；同一 `operationId` 配不同输入或不同方法返回冲突错误。`connection.configure` 与 `connection.service.configure` 共用同一个操作索引，不能互相复用 ID。
- **修订号做并发控制。** 修改已有对象时传入读到的修订号（`expectedRevision`、`expectedConnectionRevision`、`expectedBindingRevision` 等）；`null` 表示新建。修订不符时拒绝，调用方重新读取后决定，服务不自动重试。
- **查询不施效。** 各组的 `inspect` 与列表只读本地记录，不解析凭据、不访问平台、不重试，也不派发输入。
- **结果未知先查原操作。** 回执丢失或状态为 `unknown` / `dispatching` 时，用同一 `operationId` 查询；不能换新 ID 重投，也不能按名称或当前状态猜结果。只有 owner 确认「平台未应用」（`not-applied`）时，方法才可能允许显式重试，规则见各组。
- **回执、当前状态和平台观察分开。** 当前值不能证明较早的操作已经生效；较晚的读取也不能确认较新的配置修订。
- **失败只影响本次操作。** 存储、凭据或平台失败只拒绝或挂起当前方法，不停止健康 Agent、不替换 Session，也不删除已有连接、Binding 或回执。

## 应用配置与删除

方法：`connection.ls`、`connection.inspect`、`connection.configure`、`connection.test`、`connection.delete`、`connection.delete.inspect`。合同：[connections-contract](../../packages/core/src/connections-contract.ts)、[connection-deletion-contract](../../packages/core/src/connection-deletion-contract.ts)。

- 一个连接的应用身份由 `application` 和 `adapterId` 确定，保存后不能改。`application.domain` 标识平台，`application.appId` 保留原生不透明 ID；协议将账号限定在服务实例时，另保留经原认证确认的 `application.issuer`，不得把实例拼入原生 ID 或用连接别名代替。相同原生 ID 在不同实例下是不同应用；未提供实例的原身份保持原范围，不能继承或补填另一实例。`credentialRef`、`label`、`enabled` 可以在准确修订上修改。配置只保存不透明的 `credentialRef`，从不包含凭据值或路径。
- `connection.inspect --operation-id` 返回原配置回执，同时返回连接的当前记录，因此旧回执不会掩盖之后的凭据轮换。
- 连接记录中的 `authentication`、`transport`、`intake`、`delivery` 四项观察相互独立。保存配置不触发检查；`connection.test` 是显式检查，结果不能代表更新的配置修订；Host 重启后内存中的观察回到 `unknown`。`connection.test` 只解析凭据并做一次认证检查，返回的记录只更新 `authentication`，接收器的 `transport` 与 `intake` 观察保持原样；它不重建或重连接收器，接收器恢复只经 `connection.receiver.recover`。已停用的连接直接返回当前记录，不做检查。
- 飞书接收器在 SDK 原地重连时保留 `receiver.ref`。新连接可以已有 `transport.state=ready`，而 `intake` 仍为 `unknown/not-started`。本次连接收件未能确认持久化时返回 `unknown/check-failed`，确认持久化后返回 `ready`。收件观察不改变原入站记录和 Core 输入回执。
- `observation.recovery` 是可选的连接级观察。群诊断与 `space.mote.chat.diagnose` 的 `connection.recovery` 读取同一结果。缺失表示没有独立观察。
  - `scan` 为 `observed` 或 `unavailable`。后一种不返回 `pending`。
  - `pending` 表示扫描看到待处理工作，包含退避中的核对与群记录修补。只有从头到尾未发现工作才能报告无积压。此项不表示投递结果。
  - `authorizationBlocked` 可选，表示本轮接收器观察到原绑定不可用、原授权已修订或原作者无权输入的未解决入站数。按原入站去重，有此类拒绝时才返回正整数。缺字段不证明授权有效。
  - `dispatchFailed` 表示本轮接收器仍有上述明确授权拒绝以外的原派发调用失败。两种观察可同时出现。其他消息成功不清除原问题，具体回执按原入站查询。
- `receiver.state=ended` 的依据是该接收器的结束回执。回执内的 `reason` 和已有的 `nextAttemptAt` 可独立于实时探测读取。已结束的接收器不能以旧的成功记录声称传输或收件仍就绪。
- `capabilities` 表示已注册 adapter 实现了群发现、建群、加入链接或接收器恢复，不代表平台权限已经生效；缺失时为未知。`initialSetup` 只投影受管初始化流程的原结果，不代表当前平台就绪。
- `connection.delete` 在准确修订上删除一个本地身份。远端应用和不可变回执保留，被删除的连接不会为了读取旧缓存而重建。

## 凭据

方法包括 `connection.credential.discover`、`connection.credential.enroll`、`connection.credential.identify`、`connection.credential.store` 和 `connection.credential.inspect`。合同：[connection-credential-contract](../../packages/core/src/connection-credential-contract.ts)。

接入已有机器人时，在准确托管端运行 `amux connection credential discover`，读取可用的 `adapters` 和 `runtimeFence`。此查询不访问凭据或平台。`amux connection credential enroll --adapter ID --operation-id OP --secret-stdin` 自动取得本次 Runtime 身份，沿 Unix、SSH 转 Unix 或端到端加密 Relay 提交。RPC 调用以 `{ adapterId, operationId, secret }` 和相同的 Runtime fence 发起。令牌从标准输入原样传入，不加换行。

原用户或设备还可在发现结果的 `hostIdentities` 读取 `{adapterId, format}`。该列表只包含原 Host 实际注册的连接器所声明的身份格式，身份有效性与应用授权须另行验证。按连接器说明将身份描述原样写入同一受保护标准输入，沿用 `identify` 和 `enroll`。托管 Agent 的令牌接入权限不包含 Host 身份。详见[飞书和 Lark 第三方连接器](../guides/feishu-connectors.md)。

Host 通过适配器核验原生应用，只能新建连接。原生身份已配置时拒绝接管。凭据、配置和操作者归属在同一事务中保存，返回 `connection.configure` 形状的首版回执。结果未知时用 `amux connection inspect --operation-id OP` 核对。原操作者以相同输入重入不重建连接，换人、换渠道或换令牌均冲突。之后用 `connection test` 确认认证，用原生来源切点和准确外部会话执行 `connection bind`。接入本身不授予成员输入、全局配置或管理其他连接的权限。

`identify` 接收 `{ adapterId, secret }`，从原托管 Host 调用适配器的原生身份读取，返回确认的应用和可选名称。CLI 使用 `connection credential identify --adapter ID --secret-stdin`。该动作不保存凭据或应用，也不确认人类账号、接收或投递。

`store` 接收 `{ operationId, secret }`，只返回 `{ credentialRef }`；`inspect` 返回原操作的引用或 `null`。没有任何方法能读回凭据值。CLI 只从 stdin 读取明文；凭据不应出现在参数、环境变量、输入文件、活动记录或诊断里。`null` 只是当前观察，不能证明在途写入一定没有提交。凭据查找失败时，通过连接记录中 `authentication` / `transport` 阶段的原因（`credential-missing`、`credential-format-unsupported`、`credential-unavailable`）和 `connection.diagnose` 的有限原因报告，不新增写入命令，也不授予管理权限。存储格式、权限和旧格式处理见 [Host 凭据存储](../../apps/host/credential-storage.md)。

## 个人链接标题

`connection.link-preview` 只接受原 Unix 用户和原 Runtime fence。用户使用 `amux connection link-preview --input FILE|-`，沿 [typed 入口](../../packages/core/src/connection-link-preview.ts)读取 `status`，选择准确应用的 Connection 与修订发起 `authorize`，随后用相同的 `authorizationId` 执行 `confirm`、`disable` 或读取精确 HTTPS 原地址的 `read`。

确认完成前仅返回公开验证地址和供用户核对的 code。Host 以内存保留当前进程的个人授权，读取结果只含原 URL、授权 ID 和标题或当前不可用原因。原 user token、设备授权码、文档正文和浏览器 Cookie 没有公开字段。这项局部权限和 [原生应用 API](#原生-api) 分别成立。

## 服务策略

方法：`connection.service.get`、`connection.service.configure`、`connection.service.inspect`。合同：[connection-service-contract](../../packages/core/src/connection-service-contract.ts)。

- 不带 `adapterId` 时读写本 endpoint 的全局自动收发策略；带 `adapterId` 时读写该平台的独立策略。新的自动接收和外发要求全局与平台策略都开启，两者都不改写各应用的 `enabled`。
- 存储确认没有记录时，策略视为修订 0 的开启状态；存储状态不确定时不能套用这个默认值。
- `configure` 需要 `operationId` 与 `expectedRevision`。保存后的回执在之后的修改或 owner 重启后仍可查询。
- 关闭期间已收下但未认领的消息保持 `received`。重新开启后沿同一入站身份核对。尚未确认交给 Core 时查[入站来源](#入站)。已有 Core 输入引用时按原输入的等待代次、授权与状态继续，不能用收件动作重新启用已停止的输入。开关对其他操作的影响见[外部对话应用接入](../design/behavior/settings-and-observation.md#外部对话应用接入)。

## 接收器恢复

方法：`connection.receiver.recover`、`connection.receiver.inspect`。合同：[connection-receiver-contract](../../packages/core/src/connection-receiver-contract.ts)。

`recover` 冻结 Connection、配置修订、调用者看到的接收器引用（`receiverRef`，可为 `null`）和操作者。结果 `disposition` 区分 `already-ready`、`joined`（加入正在进行的恢复）、`scheduled`、`not-current`（引用已被更新的接收器取代）、`disabled` 与 `unconfirmed`。`receiverRef: null` 只能加入一次尚未确认的启动观察，不能授权替换接收器。重复同一操作只查询或加入原恢复，旧引用不会关闭后来健康的接收器。

## 群发现、加入链接与创建

方法：`connection.room.ls/search/get/members`、`connection.room.link.create/inspect`、`connection.room.create/inspect`。合同：[room-discovery-contract](../../packages/core/src/room-discovery-contract.ts)、[room-provisioning-contract](../../packages/core/src/room-provisioning-contract.ts)。

- **读取。** 每次读取都要传 `connectionId` 与 `expectedConnectionRevision`；配置在读取期间改变时，迟到的结果被拒绝。读取不创建 Agent、Binding、成员关系或分享链接。分页使用返回的不透明 `next`，只能用于同一查询和修订。`observation` 为 `unknown` / `unavailable` 时表示读取失败，与确认的空页不同。群名只用于显示，不参与路由。成员列表是平台账号，不代表本地创建者、真人身份或聊天授权。
- **加入链接。** `link.create` 先记录意图，再发一次平台请求；`confirmed` 只说明平台签发了这个链接，不说明链接仍然可用、有人加入或有聊天权限；停用机器人或把它移出群都会使它签发的链接失效。结果未知时跨重启都只能查询；没有按平台去重键的查询，`inspect` 也不会再签发链接。
- **建群。** 输入冻结 `operationId`、`connectionId`、`expectedConnectionRevision`、执行目标（`executionHostId`、`agentSessionId`、可选 `regionAnchor`）、群名和成员 `{ idType, userId }`；应用身份取自已配置的连接。建群与成员加入是两个阶段，各有 attempt 和回执。已知的群 ID 在成员部分失败或之后绑定失败时仍保留；成员为空时也保留已建的群。
- **建群的结果处理。** 尚未派发 attempt 的 pending 阶段，只有完全相同的原请求可以显式继续；平台确认未建群（`not-applied`）后，可以用新操作重新建群；成员加入的 `not-applied` 不会被隐式重试。
- **一个 Session 一个建群声明。** 同一 Connection、执行 Host 与 Session 只保留一个建群声明，跨 Region 和操作 ID 都返回原群；只有确认未建群才释放它。配置修订或准确 Region 的占用者变化时，pending 的效果被拒绝，本地 Agent 保留；无关的空间变化不影响目标。
- 建群不授予 Binding、历史分享、成员能力或 Agent 输入；共享范围通过 `connection.bind` 另行确认。

## Binding、成员授权与应用规则

方法：`connection.bind`、`connection.binding.inspect/ls/pause/resume/detach/relink/member.inherit`、`connection.grant`、`connection.application.access.get/configure/inspect`。合同：[room-binding-contract](../../packages/core/src/room-binding-contract.ts)、[connection-application-access-contract](../../packages/core/src/connection-application-access-contract.ts)。行为要求见[群入口与成员访问](../design/behavior/conversation-channels.md#群入口与成员访问)和[群触发与同步配置](../design/behavior/conversation-channels.md#群触发与同步配置)。

- **绑定输入。** `bind` 指定执行目标（`executionHostId`、`agentSessionId`）、当前 Connection 修订、外部会话 ID、共享范围和期望的原生来源 `expectedSource`。`expectedSource` 取自 `amux agent conversation checkpoint` 返回的实际来源；来源不受支持或已变化时拒绝。新 Binding 的发布范围固定为 `future-shared-conversation`，输入触发可选 `mentions-and-replies` 或 `all-messages`。新 Binding 从当前来源切点开始，不分享已有历史。
- **路由与导航。** 执行路由只有 `executionHostId` 与 `agentSessionId`；`regionAnchor` 只用于导航，发布时不会去解析 Region 当前的占用者。同一 Connection 与 Session 的另一个 Region 复用已有 Binding。一个应用加一个外部会话同时只有一个当前映射。
- **回执。** `preparing` 只确认意图已记录；确认后，Binding、当前映射与操作回执在同一事务中写入。已应用的操作总是返回原切点。旧修订可以用 `binding inspect --binding ID --revision N` 读取。
- **暂停、恢复与解除。** `pause` 生成不可变的暂停修订，停止新的接收与发布；旧修订中从未尝试派发的普通待发操作标为 `cancelled`（原因 `binding-revised`），已派发或结果未知的操作保持原状。暂停不停止 Agent，也不关闭展示。`resume` 只接受暂停中的 Binding：它在新修订上取当前来源的新切点，暂停期间积累的内容不会补发；连接须仍然启用且应用未变，成员授权随之保留。`detach` 结束关系，成员授权不再延续。
- **重连。** 改变受众、执行目标或原生来源需要 `relink` 并传入当前修订。对一个仍处于 active、发布关系完全不变且来源相同的完整共享 Binding，`relink` 沿用原切点，`publicationBoundary` 指回原发布修订。仅调整原群输入触发时可传 `retainPublication: true`，以原发布边界保持为提交条件。其他重连取新切点，并按暂停的规则取消旧修订中从未派发的待发操作。
- **群内通知。** `bind`、`pause`、`resume`、`detach` 和 `relink` 的回执可以带 `notices`（`connected`、`disconnected`、`paused`、`resumed`、`updated`），每条对应一个投递操作 ID，可用 `connection.delivery.inspect` 核对。通知的操作 ID 由 Binding 操作、事件和修订派生，重复处理同一 Binding 操作不会产生第二条通知。
- **历史范围。** 早先只共享 Agent 回复的 Binding（`future-native-user-facing`）保留原范围；扩大到完整对话需要显式 `relink`、准确修订和新切点。读取或复用 Binding 不会扩大范围。
- **成员授权。** `grant` 指定准确的 Binding 修订、应用、外部会话、成员身份 `{ idType, userId }` 和能力；`input`、`answer`、`permission` 三项相互独立，授权有自己的修订，旧修订不可变；已冻结的输入或动作引用仍绑定它们的原修订。群成员身份或消息署名都不授予能力。后续 Binding 修订只在应用、群、执行 Host / Runtime、Session 与输入目标都不变时延续成员决定（包括撤销）；更换授权对象不会转移授权。
- **应用规则。** `connection.application.access.*` 按 adapter、原生应用和成员身份命名空间保存应用级规则，不需要先有群绑定，另一个机器人或 Host 不继承。有本群决定时完整使用本群决定，本群未写的能力和撤销都不用应用规则补齐；`member.inherit` 只释放本群当前决定、改为继承应用规则，保留历史决定和回执。有效授权带类型化来源（本群或应用），应用规则不会复制成本群授权。读不到应用访问时，已知的本地访问仍可用，观察缺口保持显式。规则变化只唤醒相关的发布队列，不重启接收器，也不重放被拒绝或未知的输入。

- **恢复继承。** `connection.binding.member.inherit` 用 `expectedGrant: { grantId, revision }` 指明要释放的本群决定。若已展示预览，随请求传 `expectedApplication: { connectionRevision, grant }`。其中 `grant` 是预览的 `{ grantId, revision }`，确认当时没有默认规则则传 `null`。Host 在保存事务中比较，变化时返回 `ROOM_APPLICATION_REVISION_CONFLICT`。保留草稿，重新核对后用新操作提交。省略 `expectedApplication` 表示明确跟随保存时的最新规则。
- **重新设定本群权限。** 恢复继承后重新建立本群允许项时，`connection.grant` 用 `expectedInheritanceId` 传回该成员 `local.inheritanceId`，避免较早的草稿覆盖最近一次继承决定。已有本群决定仍按当前授权及其修订修改。明确撤权可在应用默认规则不可读时执行。

## 投递

在 `space.mote.chat.diagnose` 和 `amux space mote chat diagnose` 中，`readiness` 只说明目标与配置的准入情况。先核对服务开关，再看同一修订的 `connection.transport` 与可选的 `connection.receiver`。接收器只返回 `state` 和已确认的 `reason`、`nextAttemptAt`，不返回用于恢复的引用。传输明确不可用或接收器已结束时，`issues` 含 `receiver-unavailable`。若接收模块加载失败，传输原因为 `adapter-unavailable`，认证仍为未测试。启动中、恢复中和缺少观察本身均不能证明收件失败。读取不重启接收器，也不补发消息。

私聊诊断沿现有 `space.mote.chat.diagnose` 返回准确原入站的可选 `reply`。仅原人或设备读取此有界、无正文的投影，来源为同一 Connector 上该入站最近保存的显式回复及其原 Outbox。未保存过显式回复为 `not-started`，读取失败为 `unavailable`。其他状态的分片数来自原操作，已确认数量来自平台回执。群的发布窗口维持原归属。

`connection.reply` 和 `connection.reply.inspect` 以原外部输入的 Core MID 和操作 ID 寻址。Core 验证原收件身份和原托管路由，原 Connector 沿[单请求回复授权](../design/behavior/conversation-channels.md#消息对应与独立交付)处理。Mote 创建者私聊提交 `body`，可附 `mention: {kind: "requester"}` 或 `{kind: "user", userId}`。共享群提交 `mention` 并由原时间线承担正文。CLI 分别用 `--text`、`--mention-back`、`--mention` 表达。跨 Host 的精确转发保留同一 MID、原 ingress 和调用者的执行 Runtime。持有 ingress ID 不授予权限。

`connection.reply` 与 `space.mote.chat.reply` 可传整数 `waitMs`（1 至 30000 毫秒）。CLI `connection reply --wait-ms 3000` 在私聊受理后等待原分片的状态变化，全部确认、出现明确未施效或达到时限即返回可核对的观察。省略时沿用受理即返回。等待不参与操作身份，不控制 Outbox 调度。群内提及不等待。旧端明确在提交前拒绝这个参数时才可去掉参数沿用原操作。结果未知先用 `connection.reply.inspect` 核对。

私聊返回完整有序的分片操作 ID。共享群返回 `publication` 为 `awaiting-final`、`attached` 或 `not-attached`，附加成功后返回承载提及的准确分片操作 ID。只有 ID 而无观察时，该分片仍待核对。投递 `address` 保存请求的原生引用和可选提及。确认回执的 `mapping.address` 仅包含平台已确认的字段。飞书、Discord 和 Telegram 由各自适配器解释这些事实。查询只读，查询失败不证明回复未施效。冻结的 `space.mote.chat` 操作仍指向原投递。

### 查询出站结果

方法：`connection.delivery.inspect/ls/retry`、`connection.delivery.source.recover`。合同：[connection-delivery-contract](../../packages/core/src/connection-delivery-contract.ts)。行为要求见[共同来源与双向交付](../design/behavior/conversation-channels.md#共同来源与双向交付)。

- **安全投影。** 查询返回操作、受众、来源引用、分片、队列状态和平台回执，不含正文、预备好的请求或凭据。
- **列表。** `ls` 限定一个 Connection 加一个 Binding 修订，续页用返回的 `next` 和 `--after`，不按 ID 字面顺序猜位置。列表可附带当前 Binding 范围的发布队列观察（`observation`、`sourceObservation`、`effectObservation`）和内容覆盖（`coverage`，含缺口）；还没有投递时也能看到来源缺口。这些观察只描述当前进程的服务状态，不是平台 ACK、送达、原生采用或 Agent 健康结论。
- **状态与回执分开。** `state` 是操作当前的队列状态（`superseded`、`cancelled` 等），`receipt` 是平台结果；未知不等于未执行。
- **资源上传。** 图片和文件的上传（`resourceUpload`，`kind` 为 `image` 或 `file`）与聊天消息是两个效果；公开投影只给出原内容片段、上传 attempt 和上传状态，不暴露平台资源 key 或字节。
  - 适配器声明了独立上传协议时，Host 先把确认的上传 key 私下保存，再冻结消息请求，所以重开不会再次上传。
  - 适配器随消息直接发送资源（multipart）时，Outbox 冻结 multipart 载荷和通用描述符（原操作的资源身份、hash、字节数、传输文件名和 MIME），只有认领了同一 Outbox 操作的效果上下文能读取并核验保留的字节；这些字节与展示资料缓存的清理无关。直接 multipart 只有一个消息效果，不会编造上传 key 或上传回执。
  - 分批补齐图文时，已投递的附件仍使用原操作和回执。后续编辑说明文字时，按补齐前的操作顺序取回同一来源的前置片段，连同当时的附件和说明文字复核完整版本。当前内容仍须具备公开资格。原件不符或缺失时不能据新版文字放行。
  - 上传结果未知既不说明消息已应用，也不说明未应用，不会自动重新上传。原文件没有名称时保持缺失，即使适配器需要一个中性的传输文件名。

### 何时可以续接原投递

- **重试与续接。** `retry` 只能使用投递上公开的 `retrySource`，即 Host owner 认定的原失败来源 `{ kind: 'message' | 'content-upload', attempt }`；它保留原操作身份和受众，操作者来自可信传输。
  - `message` 来源要求该 attempt 有平台确认的 not-applied 回执。`content-upload` 来源只在聊天消息从未准备或尝试、且最后一次上传结果未知时，允许一次后继上传；较早的上传 attempt 保留各自回执。
  - 每个来源在后继认领之前最多被接受一次续接，结果中的 `continuation` 与投递上的 `lastContinuation` 记录 `source` 和 `acceptedAt`。回复丢失、并发或重启后重复同一输入，返回同一续接和当前投递，不再接受新的续接。
  - 来源不符返回 `PUBLICATION_RETRY_UNCONFIRMED`，当前 Binding 不再授权发布返回 `PUBLICATION_NOT_AUTHORIZED`，操作不存在返回 `UNKNOWN_PUBLICATION_OPERATION`。
  - 迟到的旧 unknown 不能撤回已接受的待处理续接。在下一次上传认领之前到达的旧确认上传，可以复用它的 key 完结同一续接；认领或消息准备之后，它只是历史，不改变当前 key、冻结请求、映射或队列结果。
  - 来源引用只是观察，不是授权：新效果使用当前准确的操作者、Binding、受众和 Runtime 授权，已接受的旧续接在原读取范围内仍可读。已取消或被替代的工作不能靠重复旧来源复活；可能已应用的聊天消息只能查询，保留原预备请求和 key。结果未知的操作先 `inspect`，不能换 ID 重放。
  - 限流、目标缺失或平台失败都不会把消息从话题改投到群的主会话或其他目标，也不会换一个平台去重键重发。
- **限流冷却。** 平台明确返回「未生效」的消息限流时，Outbox 可以在这个失败来源上保留一条私有观察：原生资源范围、固定的 `notBefore` 和来源 `native` 或 `local`。平台给出的有效重置时间原样保留、不截断；没有或无效时使用本地 5 秒冷却。
  - Publication Host 的周期检查可以在当前发布授权下接受同一来源的自然续接。显式提前接受的续接和新准备的首条消息，在认领时共用同一个原子的范围门；平台配额跨 Binding 或应用共享时，在其他 Binding 观察到的冷却同样生效。
  - 取消业务操作不会抹掉仍有效的平台窗口；重开同一 Store 保留该窗口，没有合格原生证据的旧记录不会自动获得资格。
  - 这是对已知未生效结果的恢复，不是全局配额分配：另一次原生限流产生它自己的结果与冷却。结果未知的消息或上传、永久拒绝和可选的原生效果都不获得自动续接。
- **等待观察。** `inspect`、`ls` 和 `retry` 的结果可以在待处理的消息、或明确因限流失败的消息上给出 `wait: { reason: 'rate-limit', notBefore, basis: 'native' | 'local' }`。它只是有限的等待观察，不表示成功或未来授权，也不能代替 `retrySource` / `lastContinuation`；公开的效果回执不变，私有范围 key、请求头和租户或应用的配额细节都不外泄。SDK、Hosted 转发和对象 CLI 消费同一个 owner 投影与命令。读取不派发；重试被接受后原消息保持 `pending`，直到共同的范围门放行它的效果。

### 卡片、文件与接收反馈

- **交互全文附件。** 原生交互卡片显示不下完整原文时，同一操作可以带一个显式的 `public-interaction-text` 资源来源。
  - 字节由该操作冻结的公开问题正文和已记录的回答、或共享权限的标题、上下文与选项标签确定地生成；私有字段、动作引用以及生成的传输或可用性元数据都不进入附件。
  - 描述符保留同一原操作身份、准确 hash、字节数、传输文件名和 MIME，认领后的效果上下文拒绝其他操作或描述符。不另建 blob 存储或缓存副本。
  - 短卡片说明完整原文在附件中，并保留原动作和准确的本地 Agent 入口。附件只改变呈现，不改变问题语义、授权或回答归属；结果未知的 multipart 效果沿用同样的只查询恢复边界。
- **不可编辑的文件消息。** 平台不能编辑文件消息时，替换在同一 Outbox 中按顺序排队为撤回与新建两个操作；撤回失败时它仍是可重试的前序操作，前序结果未知时不能绕过它。
- **来源恢复。** `source.recover` 唤醒或加入当前 Binding 的原发布读取，保留原发布边界和切点，并重新核对授权。已有读取工作时返回 `joined`，新唤醒时返回 `requested`，Binding 已停用或当前范围不再授权时返回 `disabled`；三者都不表示来源就绪或平台已送达。同一范围重复调用不需要新的操作 ID，也不会重建接收器或重放未知消息。
- **接收反馈。** [`queryFeedback.stage` 的解码器](../../packages/core/src/connection-delivery-codec.ts)可读 `received`、`queued`、`dispatched`、`started`、`completed`、`failed`、`interrupted`。当前[自动托管](../design/behavior/conversation-channels.md#接收反馈与自主-reaction)只产生等待（`received`）和交付（`dispatched`）两种标记，不能按可解码值逐个补发。
  - `effect: upsert` 添加标记，`effect: withdraw` 撤掉 `predecessorOperationId` 指向的旧标记。两笔回执分别可查。`reactionId` 与原消息 `messageId` 分开记录。平台确认表情不能证明正文送达。

## 入站

方法：`connection.ingress.ls/inspect/authority/record-authority/rejoin`。合同：[ingress-contract](../../packages/core/src/ingress-contract.ts)。行为要求见[入站认证、收件与恢复](../design/behavior/conversation-channels.md#入站认证收件与恢复)。

- **列表与详情。** `ls` 限定一个 Connection，可选 Binding，续页用 `afterIngressId`；带 Binding 的续页必须来自同一 Binding 与 Connection。`inspect` 返回业务正文、成员身份、安全的拒绝代码和输入引用，并只读地读取 Core 的输入回执；原始平台载荷和传输证明只留在 Host。
- **状态含义。** `received` 表示已耐久收下。`claimed` 时可能已调用 Core，先查原操作。缺回执不授权重放、换目标或换 ID。`refused` 带原因代码。
- **原生动作。** 同一条源消息上的两个平台动作事件是两条入站记录；同一事件的精确重投返回原回执，同一动作事件 ID 下的冲突内容不能替换已保留的载荷。被授权的问题回答与权限决定，经原 Core responder 执行，派发前用意图摘要再核对当前授权；不支持的动作以 `INGRESS_ACTION_UNSUPPORTED` 拒绝，格式无效的回答以 `INGRESS_QUESTION_ANSWER_INVALID` 拒绝。动作引用本身不是授权。
- **授权读取。** `authority` 只返回原认领记录和当前 owner 的授权观察（`current` / `refused` / `unavailable`），不读取 Core 回执，也不构成可传递的许可。

### 继续接收还是核对原输入

先查 `connection.ingress.inspect`。有 `inputReceipt.ref` 时沿原引用查询或[由 Core 接续原输入](public-capabilities.md#文件上传与输入边界)。`ingress.input` 只记录收件方冻结的目标与意图，不能证明 Core 已确认保存。

**没有 Core 回执且检查返回 `rejoinSource` 时**，才按该来源决定是否调用 `connection.ingress.rejoin`。请求为 `{ ingressId, operationId, source }`，原样传回所见来源。

| [来源](../../packages/connectors/src/durable-ingress.ts) | 确保或结束的操作 |
| --- | --- |
| `received` | 按所见 `preparationRevision` 核对原收件，接回在途准备或发起下一次准备。授权不延伸到更晚的代次 |
| `firstsave` | 用原消息操作号、MID 和预期 Run 核对首次保存交接，不能另投一份 |
| `context-observation` | 只结束 `observationId` 指定的前文观察，冻结已确认前缀与缺口。原正文仍须核对当前授权 |

动作号独立于消息操作号，在原托管 Runtime 的同一 `ingressId` 内核对。丢回复时保留原操作者、动作号与来源。同一动作只读取或接回原结果，冲突返回 `INGRESS_REJOIN_CONFLICT`。区分 `pending`、`stale`、`context-ended` 与 `handed-off`。旧来源不能作用于后续代次，交接也不能证明已投递。

动作号和来源不授予正文访问、外部授权或跨 Runtime 控制权。自动确保或唤醒不因原引用后来变成未应用而升级为新尝试，也不复活已停止的输入。

## 原生 API

方法：`connection.api.identities`、`connection.api.request`、`connection.api.inspect`、`connection.api.image`、`connection.api.meeting`。合同：[connection-api-contract](../../packages/core/src/connection-api-contract.ts)。行为要求见[绑定身份与原生 OpenAPI](../design/behavior/conversation-channels.md#绑定身份与原生-openapi)。

- `identities` 列出该 Session 可用的身份及 adapter 声明的请求、响应格式和文档地址，不返回凭据。普通绑定身份带 `externalConversationId`，已确认的私有 Main 机器人身份带 `moteSpaceId`。若有来源未能核实，保留已确认项，并按来源返回 `bindingsUnconfirmed` 或 `mainUnconfirmed`。
- 发起请求时原样携带所选身份的 `bindingId`、`bindingRevision`、`connectionId`、`connectionRevision` 和该身份带有的 `moteSpaceId`。Main 机器人身份取自已确认的机器人配置和当前主角色，无需先收消息。单条 `inputOnly` 只提供对应消息的处理范围。换主后须重新发现身份，即使换回原主也不能复用旧选择器。原调用者仍可用 `inspect` 查原回执。
- `request` 以选定身份调用平台原生 API：`method`、相对路径、`query`、JSON `body` 或 multipart `files`（文件以 base64 随请求传入，不读取执行 Host 上的路径）。平台 origin 与认证由 adapter 负责。回执只记录方法、路径和覆盖完整请求（含文件字节）的摘要，不保存正文。
- 回执状态为 `responded`（带 HTTP 状态和响应体，可能已脱敏）或 `unknown`。HTTP 响应不代表平台业务操作成功。同一 `operationId` 只返回原结果，改动目标或正文时报冲突。
- `image` 用于发现结果声明 `api.messageImageRead` 的身份。输入选择准确 binding/connection 修订、原消息与资源 ID，可带原线程 ID 和字节预算（沿文件上传的 4 MiB 上限）。只读返回回显准确资源和 `read` 字节及 SHA-256 版本，或 `unavailable` 及失败阶段。二进制不进入通用 API 回执或消息引用 journal。CLI 的 `--output` 仅在本机发布新的私有文件。

### 私人主会话的机器人参会

`connection.api.meeting` 与 `amux connection api meeting --input FILE|-` 使用 `connection.api.identities` 返回的原机器人选择器，必须包含 `moteSpaceId`。入会是外部操作，须先获得对本次参会的指示。被提及、收到邀请或在聊天看见会议号均不代表同意。

| action | 除 identity 外的参数 | 行为 |
|---|---|---|
| join | operationId 和二选一的 link 或 number | 指定一次参会。接入方按原机器人部署就地解析单条 HTTPS 会议分享链接，不访问链接。仅以标准会议号构造请求、判重和核对原回执。链接及查询不写入操作账本。不支持的链接、跨部署或目标歧义在提交前拒绝。accepted 表示拿到会议 ID，等候室放行和内容访问仍须分别确认 |
| accept | operationId | 等待至多 20 秒，只接受已配对私聊账号在本次等待中发出的邀请。调用结束不继续监听。未收到匹配回执时 no-invite 不发起入会 |
| events | joinOperationId、可选 cursor | 只读取原身份、原操作者已确认入会回执所指向的会议。page 含 entries、more 和可选 cursor、ended、partial。字幕和聊天仅随本次响应返回，不再写入操作日志 |
| leave | joinOperationId、独立 operationId | 退出原会议并核对回执。结束 Agent 回合不会自动离会 |

同一身份和原操作者通过原生 API 拿到的正式入会成功回执也可用。退会动作绑定原入会操作号，即使再次加入同一场会议，也不能重复使用上一次离会的操作号。原生业务码由接入方解释。unknown 保留原操作号，用 `connection.api.inspect` 核对，禁止按超时重发。失去身份后不能借旧回执继续读会中内容。此入口不录音、不发言，也不会自动切换到个人身份。

## 管理认证、应用接入与资料

方法：`connection.setup.begin/advance/inspect/ls`、`connection.enrollment.begin/advance/inspect/ls`、`connection.profile.get/inspect/ls`。合同：[connection-setup-contract](../../packages/core/src/connection-setup-contract.ts)、[connection-enrollment-contract](../../packages/core/src/connection-enrollment-contract.ts)、[connection-profile-contract](../../packages/core/src/connection-profile-contract.ts)。

- **两类意图。** Enrollment 是「创建一个新应用并保存为连接」；Setup 是「对已保存的应用做有限的平台管理」，`goal` 为 `agent-conversation`（`interaction: messages | cards`）或 `profile-update`。两者都只在原操作者面前返回私密确认材料（如扫码载荷、账号与企业）；列表只返回安全摘要和本地实现能力（`support` / `capabilities`）。实现能力不代表平台授权。机器人停用（`enabled: false`）或自动收发服务关闭时，Setup 与 Enrollment 的管理、发现和查询仍可用。机器人的配置修订变化后，Setup 不再返回旧的扫码挑战与账号，原请求保留；私密视图在每次等待安全存储之后重新核对原传输与认证尝试，过期的读取不能暴露先前的二维码或账号。Enrollment 不创建 Agent、群、Binding 或共享授权。
- **逐步推进。** 每次 `advance` 必须使用服务提供的 `actionId` 及对应修订（Setup 为 `expectedRevision`，Enrollment 为 `ownRevision`），每个动作至多发出一个平台请求，请求先认领、结果另存。重复同一动作只读取原回执，或补完本地私密存储的确认；不会重复已认领的平台请求，包括 owner 进程重启之后。重新登录（Setup 的 `renew`、Enrollment 的 `renew-authentication`）放弃当前登录并在同一意图内申请新的挑战，旧回执保留，不会因此创建应用。
- **确认的范围。** 确认账号只确认显示的账号与企业，不证明应用管理权限、租户成员资格、配置、发布或已可聊天。Enrollment 的 `create` 动作授权一个有限序列：上传冻结的 PNG 头像、创建一个普通应用、读取该应用凭据、保存凭据与连接；已建应用的 ID 在凭据移交前保存，读取凭据失败时可用 `read-credential` 继续同一应用，不会重建或按名称选择应用。头像 PNG 由调用方提供：Desktop 素材和 Mote 源图经各自的 client / Host owner 传入，不是 Core 文件路径或托管图片 URL。已退役的 device-registration 流程留下的旧操作保留原 ID 与字节，只做只读投影并可补完原本地确认，不迁移，也不另设兼容执行；缺少网页账号状态时，也不会生成新的原生动作或自动换成另一条创建路线。
- **从 Enrollment 接续。** Setup 的 `source: { kind: 'enrollment', operationId, expectedRevision }` 复用同一操作者在创建应用时已确认的登录，不发 HTTP，要求原保存的创建者。这次本地交接的回执 `request.kind` 为 `enrollment-handoff`，`confirmed` 只表示已在本地保存，不代表扫码初始化或管理权限；接续来的账号仍须单独确认，应用数据也须单独读取。
- **初始化发布。** 新建应用可在同一 Setup 或 Enrollment 输入中显式带 `initialPublication`，授权完成会话所需的消息、事件、权限、接收与（`cards` 时）卡片回调配置，并创建、提交仅创建者可见的首个版本。Setup 中的 `initialPublication` 必须同时带准确的 Enrollment 来源（`source`），`profile-update` 不能带这两者。Host 只创建并提交属于本意图的首个版本，不选用或替换已有的独立版本；重复同一 begin 只回读原版本，不会再次提交。`initialSetup` 是本地进度投影，完成需要读到获批的准确版本，不代表接收器已在线或消息已送达。
- **配置效果。** 每个配置效果有明确的读取来源和独立回执：
  - `enable-messaging`、`use-persistent-connection`、`use-persistent-callback`、`add-card-actions` 是标量开关。`use-persistent-connection` 与 `use-persistent-callback` 分别把整个应用的事件投递和卡片回调改为长连接，会影响该应用已有的其他事件消费者；已是长连接时不写入，未知的原生模式保持未知。
  - `add-application-permissions` 须指定用途。`agent-conversation` 用途覆盖收发消息、建群与绑定群、读取成员名称和头像，以及查询本应用的创建者；新建机器人、绑定已有机器人和补齐已保存机器人缺的权限共用这一用途。能访问平台某个接口不等于有其中资料字段的权限，具体权限项由 adapter 决定。缺口为零时不发请求。
  - `add-message-reception` 只添加所需的消息事件，沿用上次读到的整应用投递模式，不会暗中调用模式开关。
  - 发布用两种草稿：创建版本 `{ kind: 'create-version', version, notes, visibility: 'current' | 'creator-only', desktopEntry?, mobileEntry?, reason? }` 只返回准确的 `versionId`，不发布；提交版本 `{ kind: 'submit-version', versionId, fullRelease }` 必须读取并显式选定准确的版本，不能按列表位置或版本标签选择。发布影响整个应用，审核时须核对全部应用变更、完整的可见与排除受众、入口和外部分享；它不会锁住平台上并发的变更。
  - 请求被接受、当前配置、实际生效的权限、发布和真实收消息是分别成立的事实。结果未知的效果不能经重新登录、新 Setup 或应用别名重放；`recover-configuration-effect` 只补完原效果的本地加密确认。
- **资料。** `profile-update` 须由原账号登录并对该准确应用确认；它不建应用，也不用机器人凭据代替管理授权。它读取当前应用与发布受众、按需上传头像、写入基本信息、回读后创建并提交版本；其他待发布变更需要另行审核。结果未知的写入不会经新账号或别名再次发送。`connection.profile.get` 显式联网观察当前线上资料：线上简介（`profile.description`）只取应用当前线上版本（`onlineVersionId`）的描述，应用顶层描述只作为 `metadata`；机器人名称与头像、版本状态也分别成立，图片 URL 不证明与 PNG 一致。列表可传 `view: "identity"`（CLI `connection profile get --connection ID --revision N --identity-only`），沿相同授权和连接修订只查机器人 ID、名称与头像，省去创建者和应用版本查询。名称与头像可独立缺失。省略 `view` 仍读取完整资料。`inspect` / `ls` 只读历史资料操作的回执，其中头像上传与基本信息 PATCH 分开认领、各有状态（`upload` / `patch`），`publication` 只取 `not-requested` 或 `platform-review-required`，资料写入不会隐式发布。
- **请求轨迹。** `setup inspect` 与 `enrollment inspect` 可带 `requestTrace` 返回本地日志投影：原步骤 ID、顺序和回执，不含账号、Cookie、二维码、令牌或原始响应；`network: null` 表示该项未记录 HTTP 细节。读取轨迹不发平台请求、不修复、不重放。

## Channel 展示资料

方法：`connection.metadata.get/ls/refresh/clear/watch`。合同：[channel-metadata-contract](../../packages/core/src/channel-metadata-contract.ts)。

成员和群的显示名、头像按 adapter、平台域名和应用 ID 隔离缓存，与机器人自身资料和消息的不可变署名分开。`get` / `ls` 只读本地缓存，不访问平台，连接停用或配置变化时仍可读；`refresh` 需要当前 Connection 修订并发起一次准确的平台查询；`clear` 需要当前 Connection 修订和 `expectedCacheRevision`（缓存不存在时为 `null`），只清除该 adapter 的派生资料，不影响消息、授权、Session 或待投内容。缓存条目不是输入或授权证据。`watch` 是给本 Host 人或设备的变化提示流，快照仍以 `get` / `ls` 为准。

## 诊断

方法：`connection.diagnose`。合同：[connection-diagnosis-contract](../../packages/core/src/connection-diagnosis-contract.ts)。

群请求诊断沿 `space.mote.chat.diagnose` 读取已选 Connection 的原入站。用户或设备可见的 `unroutedGroupMessages` 汇总最多一个诊断窗口的已拒绝消息，这些消息没有冻结的群 Binding 或 Mote 群归属。超过窗口用 `more` 表达，诊断不返回消息正文或群标识。读取失败通过 `group-intake-unavailable` 报告。配置开关、Agent 准备和连接观察各用独立字段。

按执行 Host 与 Session 读取有界的本地投影：服务策略、每个 Binding 的连接与接收器观察、成员授权计数、最近的出站投递与内容覆盖、入站记录及其 Core 状态；可选 `activity` 汇总最近的收发窗口。出站投递（最新在前）、入站记录和来源缺口每页最多五笔（`connectionDiagnosisWindowLimit`），超出的缺口数量计入 `omittedGapCount`。出站投递按类型化来源区分对话内容、权限、Binding 通知和 `query-feedback` 阶段反馈；较早的 unknown 投递与来源缺口各自保留，不会因为较新的确认投递而消失。每一项读取独立报告 `read-unavailable` / `target-unconfirmed`，一项失败不遮蔽其他项。它不是原子历史，也不是平台就绪检查，不含正文或私密设置材料。

## Mote 机器人操作

方法：`space.mote.connection.create/sync/advance/inspect/ls`。合同：[mote-connection-contract](../../packages/core/src/mote/connection-contract.ts)。

父操作组合 Mote 已保存的公开资料、Enrollment 与 Setup 子操作和默认偏好保存：创建时冻结准确的公开主题修订、可选的头像修订、默认文件基线和子操作 ID，只共享已保存的公开标题、摘要和选中的 PNG，人格、私有记忆和未保存的编辑内容不在其中。`advance` 只观察或显式推进固定的子操作，账号确认与创建需要传入准确的子操作 ID、动作和修订，父操作不替用户选择。旧版本只记录了来源前提（`expectedTopicRevision` / `expectedAvatarRevision`）的父操作仍可读取，并沿已冻结的子步骤续接；这些历史前提不会作为新写入的输入，结果未知的旧请求也不会改形重发。默认偏好保存是一次 Files CAS 写入，丢失确认时保持未知，不因当前值相同而视为成功。同步已有应用的公开资料会影响使用同一应用的其他 Mote 与群。托管 Agent 只能操作自己工作区或其准确 Mote 执行目录内的目标；`sync` 只能用于该 Agent 自己接入的机器人。父操作的所有结果（包括 `inspect` / `ls`）只带子操作的安全摘要，不含扫码载荷、账号等私密确认材料；早期记录里残留的扫码挑战在返回时去掉，原记录不改写。这些材料只经 `connection.enrollment.*` 与 `connection.setup.*` 向原操作者返回。
