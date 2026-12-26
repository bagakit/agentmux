# 用户身份连接器

[总览](../README.md) · [Human Context](../human.md) · [Agent 身份连接器](agent.md)

[用户身份适配器](../../../../packages/connectors/src/human/index.ts)在给定用户账号下执行受限的平台操作。实现 [UserContextChannel](../../../../packages/core/src/context/human.ts) 是它为 Human Context 提供的一项接口。资料、订阅、已阅位置和代办批准由接口之外的原系统管理。

按要验证的事实选入口。同一平台可同时注册 Bot 和用户身份。

[内置用户通道声明](../../../../packages/connectors/src/human-catalog.ts)提供通道标识、能力和共享凭据时的账号归属。用户适配器解释原生消息、凭据、错误和账号主体。[设置目录](../../../../apps/desktop/src/renderer/src/components/settings/context/HumanConnectorCatalog.tsx)为同一声明提供图标、帮助和输入格式。复核凭据只沿声明的原账号入口，来源、订阅、游标和授权仍按完整来源键隔离。

Host 只解析唯一挂载的用户通道，同时核对操作所需的声明和实现。平台名称、消息外观和接入方式都不决定权限。[来源目录](../../../specs/connection-protocol.md)按请求返回当前可用能力，读取本地存档不依赖账号联网核验。旧 Host 缺少说明时，内置声明可供解释已保存来源，不能据此授予访问权。

| 要确认什么 | 读哪项事实 | 还不能推出什么 |
| --- | --- | --- |
| 适配器支持哪些操作 | `amux context connectors --input -` 传入 `{}`，按身份查看 | 账号已通过核验 |
| 用户是谁 | `account` 返回的原生账号 | 对指定会话有读取权 |
| 浏览本人会话 | `discover` 返回的一页目录 | 所有平台都列出单聊 |
| 按关键词找已加入的群 | 支持 `search-groups` 的连接器返回的原生结果 | 查到同名人员的私聊，或已经取得历史读取权 |
| 按人名找私聊 | 支持 `search-direct` 的连接器返回的已有私聊 ID | 允许读取消息，或可以新建会话 |
| 能否以本人名义发送 | 支持代发的用户适配器与 AMUX 的单次批准 | 平台已收到消息 |

[Slack OpenAPI](../../../../packages/connectors/src/human/slack.ts)以工作区和用户两个 ID 确认账号，只读本人会话列表、指定会话信息、历史页及消息引用的附件。它按原始微秒区分同一毫秒内的编辑。遇到平台限流，同一适配器实例对该工作区的相同方法等到允许重试的时刻，其他方法与工作区仍可使用。接口无法凭一条消息消失判定撤回，也不提供用户代发。

[Lark OpenAPI](../../../../packages/connectors/src/human/feishu.ts)在一次操作内固定同一用户令牌，核对平台返回的用户 ID，再读指定会话或发送经批准的原文。只按平台给出的变更时间和撤回标记确认变化。身份改变、权限不足或凭据过期都不能借用应用身份继续。配置与权限边界见 [amux context](../../../../packages/core/guides/modules/context.md)。

## Lark CLI

[Lark CLI 连接器](../../../../packages/connectors/src/human/feishu-cli.ts)使用原 Host 上已登录的 [lark-cli](https://github.com/larksuite/cli/tree/v1.0.96)，以 1.0.96 的 JSON 协议为准。凭据由 CLI 管理。它与 Lark OpenAPI 共用[会话和消息解析](../../../../packages/connectors/src/human/feishu-history.ts)，不共享凭据、授权或游标。OpenAPI 保留 `feishu` 和原 `ou_…`，CLI 使用 `feishu-cli` 和 `品牌:配置名:应用 ID:open_id`。切换默认配置不改变已保存来源。改名、换应用或换用户后，须恢复原配置或另选新来源。失败时不切换连接器。

1. 确保运行 Host 的用户能从 PATH 调用 `lark-cli`。配置目录默认是 `~/.lark-cli`，也可由 Host 的 `LARKSUITE_CLI_CONFIG_DIR` 指定绝对路径。使用 CLI 的应用配置和用户登录，不接收环境变量中的临时令牌。
2. 在 Human Context → Sources → Add source 选择 Lark CLI。也可在 Human Connectors 中选择本机配置。`context.accounts` 对应本机 `profile list` 和 `whoami --as user`，核验时才访问平台。未登录时使用原配置登录后刷新。
3. 先按需检查[会话](https://github.com/larksuite/cli/blob/v1.0.96/shortcuts/im/im_chat_list.go)和[消息](https://github.com/larksuite/cli/blob/v1.0.96/shortcuts/im/im_chat_messages_list.go)的用户权限。示例 `lark-cli auth check --profile NAME --scope "im:chat:read im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user"` 依次检查列会话、读群聊、读单聊。只保留需要的范围。需要补授权时由本人用同样的配置和选定范围执行 `auth login`，应用和租户也须允许。AgentMux 不替人申请权限。
4. 点击 Check account 核对账号。选 Search chats，输入人名或群名后点 Search 或按 Enter。按人名找私聊才需要 `contact:user:search`，可单独执行 `lark-cli auth check --profile NAME --scope "contact:user:search"`。可随时用 Browse conversations 浏览，按已加载的名称与 ID 筛选。知道准确的 `oc_…` 时直接用 Enter ID。
5. 选择保留内容后点 Save source。新聊天默认 Full message。选择 Details only 只保存发件人标识、消息标识、时间和类型等基础信息。正文、回复关系和附件引用须明确选择全文后重新读取。确认能力后，新增聊天默认自动采集本账号可访问的全部历史。可将首次范围缩短为最近 7 天，或选择按需后逐页点击 Collect now。旧来源保留原选择。本机 CLI、JSON-RPC 用同一份[公开协议](../../../specs/connection-protocol.md#保存个人来源)。

[执行器](../../../../packages/connectors/src/human/lark-cli.ts)逐次固定配置和用户身份，核对 `whoami` 和平台 `user_info.open_id`。读取前复查授权，核对配置文件版本，读取后复核配置与账号。如果有人同时改动配置，整页拒收，已经发出的平台请求无法收回。CLI 缺少将单次请求原子限定到指定用户 ID 的参数，仅开放本人按需读取与明确开启的个人定时检查。两者使用同一身份校验。实时订阅、Hook 和代发均不可用。本人仍可授权 Mote 查阅指定日期的本地归档。

### 从本人会话建立独立后台来源

飞书国内版的 CLI 来源可以提供同一会话的 OpenAPI 候选。本人明确选择后，Host 复查原来源修订、CLI 的原配置与账号，再用独立的 OpenAPI 用户授权确认同一原生账号命名空间、同一 `open_id`。不同应用下的 ID 可能不同，不能凭昵称、邮箱或相同会话推定等价。国际版 CLI 没有对应候选。缺少匹配的本人授权时保留原会话，仍可按需采集。

通过后只创建独立的元数据后台来源。若目标已存在，返回原设置与进度。原凭据、历史、读取权限和事件规则都不会迁移。接口见[用户侧连接协议](../../../specs/connection-protocol.md#保存个人来源)。

## 读取消息和附件

飞书两种接入共用[消息内容解析](../../../../packages/connectors/src/human/feishu-content.ts)。读取原始富文本、卡片正文、链接、提及、图片与文件，保留原消息和回复关系。多语言内容依次取有内容的简体中文、英文或其他可用版本。作者优先显示原消息的 `sender_name`，缺失时取同一消息的 `sender_i18n_names`。显示名称不参与身份和提及判断。附件只能使用原消息列出的资源键。OpenAPI 在原消息路径读取，CLI 以原配置和用户身份运行资源下载命令，写到隔离的临时目录，核对后清理。POSIX 上还由子进程限制单个输出文件的大小。两种接入均校验[单件上限](../../../specs/connection-protocol.md#正文与附件)。大文件请在原会话查看。

全文存档保留飞书原文。采集资源和阅读正文走同一个可见结构。卡片与富文本中完整、无属性的段落包装按原生字段转换成换行。普通聊天文字、代码和未闭合的标签仍按原文处理。重读时从已存的原文生成展示，不重写历史版本。按解码后的文字和有效资源选择一版内容，空白节点不能遮住其他版本，纯图片也可独立成文。[卡片](../../../../packages/connectors/src/human/feishu-card.ts)按阅读顺序保留标题、正文、选项和输入提示。`lark_md` 只影响显式声明该类型的正文列。重复图片保留显示位置，资源键去重。其他语言、备用正文和回调中的键不参与取件。读取旧记录的附件也要与原文的可见资源相符。

[阅读格式](../../../specs/connection-protocol.md#正文与附件)由连接器选择语义部件和样式，Host 只在本人读取时从存档生成。原生标记由连接器解释，通用阅读器不识别平台字段。系统通知按模板和字段组合。飞书两种接入共用[原生提及映射](../../../../packages/connectors/src/human/feishu-mentions.ts)。正文按原消息提供的占位符查找名称，富文本和卡片中的原生提及还可按原件中出现的 `open_id` 对应。键有歧义时保留可读的原始信息，不按出现顺序或通讯录姓名匹配。提及名称仅供本人阅读，不进入共享记录或事件分类。

连接器可按原账号批量查询[消息发言人](../human.md#个人资料与图片缓存)。手动采集全文时补充本页资料，自动全文采集只为已确认的作者缓存头像。手动补查名片如命中尚未到期的头像，Host 通过 `skipAvatarFor` 指定本批无需再取图片的作者。两种接入均只为未命中者请求图片。[头像读取](../../../../packages/connectors/src/human/feishu-avatar.ts)只使用原生资料中的受限缩略图地址。候选去重，每人最多尝试两个地址，整批最多八次，同时最多两个请求。先依次安排各人的首选图片，再用剩余次数尝试其他地址。账号与资料核验后，缩略图单独限时六秒，个别图片超时不丢弃已经下载的同批头像。每次读取前复查授权，不附凭据、不跟随重定向。缺图不影响已确认的姓名和原消息。

连接器声明 `structuredParts` 后可在本人阅读时提供分栏、标题层级、代码语言和表格对齐。未声明的连接器仍接收原样式请求。飞书只从原件展示图表的已声明数据列、控件的可见标签和状态。共享联系人、群、贴纸、文件夹等消息可能只有不透明的键。连接器将已确认的原生类型保存在个人全文的 `nativeType`，供同一适配器选择可读摘要。同版同原文再次采集可以补全缺失类型。缺少证据时保留未知，键与类型均不授予访问能力。元数据、对外事件与共享存档省略此提示。

两种接入都声明 `topic-history`。[消息解析与话题导入](../../../../packages/connectors/src/human/feishu-history.ts)区分两个标识。存档的 `threadId` 可来自 `thread_id`，缺失时也可用 `root_id` 归组。导入首页须回查原会话和原消息，确认平台的 `thread_id` 匹配。单凭本机归组或直接回复关系不能向平台补采。续页令牌绑定来源和话题，返回的消息仍须核对归属。Host 负责[保存独立进度](../human.md#采集进度与恢复)。

[Slack 内容解析](../../../../packages/connectors/src/human/slack-content.ts)识别原生链接、已存文件引用和提及标记。优先展示原生提及自带的称呼，缺少称呼时保留用户标识。代码、转义示例、链接标题和文件名中的字样不转换为提及。取件时核验原工作区与文件。外部链接不会自动请求。原生图片沿用[个人阅读的加载规则](../../../design/behavior/settings-and-observation.md#图片与附件)。

## 卡片与分享

用户通道用 `messagePresentation` 将已存原件和本次结构化片段投影到[通用模型](../../../../packages/core/src/context/message-presentation.ts)。本地解码不访问网络。接入方用 `needsMessageDetails` 选出需要补查的转发和分享，通过 `messageDetails` 读取同源详情。Host 在手动个人全文采集提交后才处理这批原件，按原件序号与来源代次保存，每次复核原始版本。已成功保存的详情随该版本复用。消息详情和回应共用[批次和生命周期管理](../../../../apps/host/src/context/human/message-extras.ts)，两者的返回预算和失效判断独立。

飞书用户 API 和 Lark CLI 使用相同的卡片解码与转发投影。列表和详情请求保留 `user_card_content`，同时处理两种卡片结构。合并转发只采纳根消息匹配且由 `upper_message_id` 明确关联的直接子项。分享群缺少名称时只读取被分享群的名称，不收集成员或新会话历史。正文、回调和原始资源引用不会成为新操作权限。

## 消息回应

用户通道声明 `message-reactions`，并实现随页读取或独立批量读取。前者由 `inlineReactions` 标明，只有本人显式全文采集请求才投影当前页的回应。后者实现 `messageReactions`，按 Host 确认的来源和当前原件批量读取，逐次复核账号、权限和取消。回应与消息信号分开，缺少观察不能删除旧值。原生表情名称、样式、人员样本与本人判断都归接入方。

Host 在本人原来源的原件序号下保存回应。停用、撤权、换版或旧查询迟到都不能覆盖新事实。显式设置存储硬配额时保留已存资料，不新增回应缓存。补查每页最多 50 条，每个 Host 最多同时处理两页，排队和读取共用 20 秒上限，超时可在原来源再次手动采集。

飞书用户 API 与 Lark CLI 用同一批量查询协议，一批最多 20 条。读取需要原账号的 `im:message.reactions:read` 权限。返回明细可能不全，人数取确认的分组计数。回应者姓名只复用同页同账号下明确且无冲突的署名，不为回应额外查通讯录。Slack 按[消息协议](https://docs.slack.dev/reference/events/message/)读取原页的回应分组，不额外逐条查询。两种方式都不根据参与者样本长度推断总数或把账号 ID 作为姓名。

## 飞书文档

[文档连接器](../../../../packages/connectors/src/human/feishu-docx.ts)使用 `feishu-docx` 标识，复用原 Host 上同一飞书 OpenAPI 用户身份。来源 ID 为 `/docx/` 后的文档标识，不能使用整条链接、知识库节点或会话 ID。每次读取先核验本人，再用 [Drive 元数据接口](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/meta/batch_query)查询一个 `docx`，需要本人可访问文档和读取元数据的权限。只接受准确返回的目标、最后编辑者与秒级修改时间。缺失、错号、失败项或时间异常均不推进进度。

游标绑定账号、文档和下一次可接受的时间。按需读取或后台采集记录最近一次观察，实时规则从启用时刻起算。相同秒只接纳一次，两次检查之间的编辑可能合并，最后一次为本人编辑时不触发。此通道没有逐版历史、日期回填、标题、正文或代写能力。

## OpenAPI 账号的首次核验

在 Human Context → Sources 选择 Add source，点已有账号或选择 OpenAPI 接入，输入平台签发的个人令牌。用户点击 Verify and connect 后，受信的 Desktop 主文档将当次输入交给 Main，Main 从原 Host 核对是否指定自定义文件，调用[用户身份适配器](../../../../packages/connectors/src/human/index.ts)核验并保存，再向原 Host 确认账号可见。页面只收到核验过的账号标识。核验通过后可直接浏览会话或手填 ID。没有平台授权时，展开令牌帮助查看官方指南。此流程不申请平台权限。

[账号存储](../../../../packages/connectors/src/human/account-store.ts)位于原 Host 数据目录。平台各用独立的私有目录，以账号 ID 的摘要定位实例。账号记录与令牌分开保存，列账号只读账号记录。仅新增时写入新目录，续期只原子替换本人令牌。已有来源的凭据修复在写入前核对原账号。账号不符、平台拒绝或验证失败不替换旧凭据。保存结果未确认时先刷新列表并核验原账号。自定义文件优先，其次按精确账号读取托管凭据，仅没有该实例时才检查原默认文件。验证失败不会切换到其他凭据。

### 使用个人令牌文件

也可以在本机 Host 的默认数据目录放置纯文本文件。首次检查可直接使用该目录，无需先创建数据库。令牌文件由运行 Host 的用户持有，权限建议设为 `600`。文件内容只有令牌本身。过期时用新令牌更新同一文件，再核验账号。

| 个人账号 | 默认文件 | 可选的 Host 路径变量 |
| --- | --- | --- |
| [飞书用户凭据](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token) | `feishu-user-token` | `AGENTMUX_FEISHU_USER_TOKEN_FILE` |
| [Slack 用户凭据](https://docs.slack.dev/authentication/tokens/) | `slack-user-token` | `AGENTMUX_SLACK_USER_TOKEN_FILE` |

Lark OpenAPI 只使用 `open.feishu.cn`。配置路径变量后，Host 仅读取指定的绝对文件路径。错误的自定义设置不会改读默认文件。文件核验失败时，`context.account` 沿用原错误码，消息说明失败原因，`detail` 只标明所用默认文件名或变量名，不带目录、变量值或令牌。此时未向平台核验。平台拒绝或网络故障发生在下一步，不能据此判定本机文件缺失。

核验通过后，选择原账号下的[飞书会话 ID](https://open.feishu.cn/document/server-docs/group/chat/intro)或 [Slack 会话 ID](https://docs.slack.dev/reference/methods/conversations.list/)。

按 [AMUX 的代办流程](../README.md#amux-如何连接两侧)核对回执。账号、会话、发送者或回执正文与批准矛盾时，保留未知结果，只能核实原操作。对平台消息的解析可以复用[中立协议](../../../../packages/connectors/src/adapters/feishu/protocol.ts)，用户令牌只能在用户身份实现内使用。

## 账号与会话发现

先按用户意图选操作。知道会话 ID 时直接使用原账号和准确 ID，不要求先查到该会话。选择仅填入来源身份。是否保留、采集或共享，分别以保存、采集和授权回执为准。已采集消息走[本机查阅](../human.md#按变化查阅)。

| 用户意图 | Lark CLI | Lark OpenAPI | Slack OpenAPI |
| --- | --- | --- | --- |
| 搜索已加入的群 | [原生群搜索](https://github.com/larksuite/cli/blob/v1.0.96/skills/lark-im/references/lark-im-chat-search.md) | [同一搜索接口](https://github.com/larksuite/cli/blob/v1.0.96/shortcuts/im/im_chat_search.go) | 未声明此能力 |
| 按人名找已有私聊 | [已聊过的联系人](https://github.com/larksuite/cli/blob/v1.0.96/skills/lark-contact/references/lark-contact-search-user.md) | [用户搜索接口](https://github.com/larksuite/cli/blob/v1.0.96/shortcuts/contact/contact_search_user.go) | 未声明此能力 |
| 浏览本人会话 | 群和单聊 | 已加入的群 | 成员频道、单聊和多人私聊 |
| 筛选已加载项 | 名称或 ID | 名称或 ID | 名称或 ID |

[目录能力判定](../../../../apps/host/src/context/connectors/human.ts)要求分别声明并实现浏览、搜群和查私聊。每次由原连接器核对账号，等 Host 复核授权后读取一页，失败不切换操作。分页和部分结果见 [context.discover](../../../specs/connection-protocol.md#核验账号与发现会话)。

Lark CLI 用 `im +chat-search --as user`，关键词作为该进程的 `--query` 参数。OpenAPI 用本人令牌调用 `POST /im/v2/chats/search`。两者只请求 `private,public_joined,external`，保留平台返回的顺序以及成员名、拼音等命中。这个接口不提供私聊。Slack 的[上下文搜索](https://docs.slack.dev/reference/methods/assistant.search.context/)有独立权限和可见范围，当前适配器只列本人会话。

查私聊时，Lark CLI 用 `contact +search-user --as user --has-chatted --query`，OpenAPI 用本人令牌调用 `POST /contact/v3/users/search` 并指定 `filter.has_contact=true`。两者需要 `contact:user:search`。只取原账号下的 `p2p_chat_id` 或 `meta_data.chat_id` 及显示名，绝不以联系人 ID 替代私聊 ID。关键词会作为本机 CLI 的进程参数，勿输入凭据。查询不读消息，不创建私聊，不持久化联系人。

浏览时 [Desktop](../../../../apps/desktop/src/renderer/src/components/settings/context/ConversationPicker.tsx) 用[本机匹配规则](../../../../packages/core/src/context/discovery.ts)筛选已加载项。精确 ID、精确名称和前缀优先。键入不会触发网络读取。

- Lark CLI 通过原始列表接口传入 `types=p2p,group`。
- Lark OpenAPI 沿用飞书的[群列表](https://open.feishu.cn/document/server-docs/group/chat/list)只含用户加入的群，不含单聊。应用需启用机器人能力并具备群信息读取权限，如 `im:chat:read`。调用仍使用用户令牌。按 `has_more` 和 `page_token` 续查。
- Slack 的 [users.conversations](https://docs.slack.dev/reference/methods/users.conversations/) 按当前用户的成员关系列举公开频道、私有频道、单聊与多人私聊。可见范围受 `channels:read`、`groups:read`、`im:read`、`mpim:read` 限制。按 [next_cursor](https://docs.slack.dev/apis/web-api/pagination/) 续查。

OpenAPI 每次操作重新读取 Host 的私有凭证文件。依据[飞书错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code)和 [Slack 认证回执](https://docs.slack.dev/reference/methods/auth.test/) 区分过期、认证被拒、权限不足和 Slack 令牌撤销。网络异常或未知错误不证明令牌失效。过期时由原账号在平台续期，通过 Update token 更新已保存的账号或替换原先配置的文件，再用 `account` 核实身份。适配器不保存刷新令牌，也不自动续期或重发。

## 实时事件分类

[聊天历史窗口](../../../../packages/connectors/src/human/history.ts)对飞书两种传输和 Slack 使用相同的默认值。声明 `all-history` 且实现 `openLiveWindow` 的聊天连接器允许用户选择完整首窗。Host 在创建时以 0 为起点生成并保存常规游标，窗口终点由连接器固定。仅生成游标，不请求平台，不启用实时授权。即使中途退出，重启后仍从原页继续。常规采集没有游标时，从当前平台整秒往前取 7 天。原有游标、未完成的翻页和用户指定的日期范围各自沿用原边界。

Lark OpenAPI 与 Slack OpenAPI 的 `openLiveWindow(source, from)` 从启用时刻（UTC 毫秒，含下界）冻结实时首窗，不沿用普通采集的默认历史长度。首窗各页和重开同一未完成窗口都保留毫秒切点，飞书按整秒读取后再裁掉早于切点的记录。末页游标继续向前检查并回看边界秒，指定区间补采的末页则不续接。Host 仍须逐条按规则的实际启用时间判定新消息。

`automation` 表示适配器可以核实实时页的入站消息。Host 为已授权的事件检查调用 `collect` 时显式传入第五参 `{ automation: true }`。

一般历史读取、指定区间补采和没有候选消息的页均不查询会话信息。对其余每页，适配器用原令牌在再次核对授权后至多查询一次指定会话。缺权限、受限流或无法确认会话时，保留原页和安全的 `automationIssue` 供 Host 单独报告、重试，整页不产生事件。

| 平台 | 会话和发件人 | 群中原生提及本人 |
| --- | --- | --- |
| 飞书 | `user_info` 核对账号，`im/v1/chats/{chat_id}` 的 `chat_mode` 确认群、话题群或单聊。只接受其他用户的 `open_id`。单聊需要平台明确返回 `p2p`，不能由群信息查询失败反推。 | `mentions` 中的 `id_type=open_id` 且 `id` 为原账号。 |
| Slack | `auth.test` 核对工作区和用户，`conversations.info` 核对会话 ID 和类型。多人私聊按群处理，单聊还要核对对方 ID。即使有 `user` 也排除应用和 Bot。 | 原生 `rich_text` 正文或列表内的 `user` 元素指向原账号。引用、代码和仅含文本标记的历史消息不能证明提及。 |

`ContextSignal.automationEvent` 只标记候选。群消息为 `group`，群中提及本人为 `mention`（也属于群消息），收到单聊为 `direct`。本人、服务消息、身份不明、已编辑或撤回的记录均不标记。Host 仍须核对订阅、时序和原生消息 ID，独立维护事件进度。分类本身不授予历史读取、投递或代操作权限，也不推进已阅位置。
