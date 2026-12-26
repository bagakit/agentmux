# AgentMux Mobile

手机是 Mac Host 的 client。连上之后，可以继续已有 Agent 的对话、回应问题和权限请求、观看或明确接管终端、处理 Goals、Topics 与 Mote，也可以在指定空间里新建 Agent。Agent、Run 和权威历史仍在 Mac 的 Core / ctxmux 上，手机不保存另一份。首次使用可以打开 Mac 提供的局域网页面，也可以用独立托管的 HTTPS 页面接入已获准使用的公网网关。已配对设备断线后可经原 Host 公布的备用局域网地址或已获准使用的 WSS 网关重连。

## 能做什么

- **导航。** 一级入口从左到右是 Goals、Topics、Mote、Focus、Space；Survey、连接与设备设置收在菜单里。打开时优先回到本设备最近访问的对话。
- **对话与输入。** 对话、Composer、问题与权限卡片和 Desktop 共用 [`@agentmux/client-ui`](../../packages/client-ui/README.md)。支持附件、命令和 Skills。普通会话可按需读取和切换模型，支持推荐追问的原回复可把选择追加到草稿。还没确认的发送和草稿保存在本机，重新打开时先保留，再向 Host 核对。
- **终端。** 默认只观看；接管输入和改变终端尺寸都需要明确操作。
- **新建 Agent。** 在选中的空间里沿 `agent.open` 选择 Executor、执行资源与展示位置，保留创建操作的回执和查询入口。
- **Note、Goals 与 Topics。** 读取和编辑沿 Mac 上的原 owner 与文件修订；冲突和未确认的写入会明确保留。

完整行为见[手机客户端](../../docs/design/behavior/mobile-client.md)，界面的尺度、控件与文案见[手机客户端的呈现](../../docs/design/presentation/mobile-client.md)。

## 局域网连接

1. 在 Mac 的 Settings → Remote → Mobile，或状态栏的 Phone connection 工具里，打开连接二维码（也可以展开完整链接）。
2. 用手机扫码，或在手机浏览器里打开链接。链接中带有 Mac Host 的公钥，手机经 Mac 上的局域网 Relay 建立端到端加密连接（Relay 改编自 Paseo）。不需要填写地址、证书或配对码，也不需要回到 Mac 上批准。
3. 连通后进入最近的对话，或从一级入口选择工作面。菜单里可以设置本设备的默认主页、管理连接。
4. 操作结果不确定时，先核对原操作，不自动重发。

设备身份、授权、撤销与重连见[手机版 Relay 连接](../../docs/design/behavior/public-control.md#手机版-relay-连接)；Mac 上由 [Node Host](../host/README.md#phone-access) 提供手机网页与 Relay。

## 异地连接

1. 在常用浏览器中打开受信任的独立 HTTPS 网页。网页可以与 WSS 网关分开托管。网关只转发连接时，直接用浏览器打开它的根路径可能返回 404。
2. 点「复制访问公钥」。在原 Mac 的 Mesh 设置中核对该设备公钥，授权它访问该域的原端点。域内的节点身份和访问设备身份分别管理。换网页来源、浏览器或清除站点数据会影响设备身份和草稿。
3. 在原 Mac 用 `mesh.inspect` 核对目标域与原端点，保留原端点的完整 `offer`。在**实际发布公网入口的网关 Core** 调用 `mesh.link`，传入原 `offer`，需要指定入口时使用该网关已公告的 TLS `ingress`。若 Mac 只是参与节点，可通过已登记的网关 Host 与原 Runtime 调用。只有转发能力的 nginx 不提供此操作。见 [Mesh 网关取链](../../packages/core/guides/modules/mesh.md)。
4. 把返回的 HTTPS 链接原样粘入手机网页，保留 `#` 后的内容，核对网关后点「连接 Mac」。无需在网页填写发布令牌、私钥或配对码。独立发布到 Relay 的 Host 也可使用 `amux device link --via gateway` 返回的链接，其发布与授权配置与 Mesh 分开。
5. 连接后从「已有对话」或 Focus 进入原会话。再打开相同网页会复用已保存的身份与工作面。遇到身份不符先回原设备核对，回执不明时只查询原操作。

## 第三方客户端边界

`@agentmux/mobile` 是独立的私有应用包。Web 产品只使用依赖包的公共导出。Host 联合测试在仓库内运行，第三方客户端不需要运行这些测试或加载 Desktop。当前工作区包需要从本项目构建或取得对应版本的包产物，未承诺可从公共 npm 注册表直接安装。

最小接入沿 [Relay](../../packages/relay/README.md) 和 [Core](../../packages/core/README.md) 的浏览器入口。设备首次创建密钥对后由自身持久保存，只把公钥提供给原 Host。使用以下代码前须验证原设备记录和链接中的 Host 身份，保存或恢复时保留原始域路由。

```ts
import { parseConnectionLinkUrl } from '@agentmux/relay/offer'
import type { KeyPair } from '@agentmux/relay/e2ee'
import { connectRelayHostedClient } from '@agentmux/core/relay-hosted'

export async function open(link: string, keyPair: KeyPair, signal: AbortSignal, expectedRuntimeId?: string) {
  const url = new URL(link)
  if (url.protocol !== 'https:' || url.username || url.password || url.search) throw Error('请核对网关链接')
  const target = parseConnectionLinkUrl(url.href)
  if (target?.kind !== 'offer' || !target.offer.relay.useTls) throw Error('需要完整的 WSS 网关链接')
  return connectRelayHostedClient({
    offer: target.offer, keyPair, signal, sessions: 'summary', waitForReady: false,
    ...(expectedRuntimeId ? { expectedRuntimeId } : { name: 'Mobile' })
  })
}
```

首次接纳后记录 `client.runtimeOwnerIdentity()`，重新进入时核验原 Runtime。目录未就绪时可以按原身份读取当前会话，离开时释放订阅并调用 `client.dispose()`。参考[连接入口](src/connection/MobileConnectionRoot.tsx)和[设备身份](src/connection/relay-identity.ts)。客户端自行决定呈现，也可复用 `@agentmux/client-ui` 的 Composer、原回复推荐和主题组件。

## 构建

在仓库根目录安装锁定的依赖，然后构建手机网页及其全部依赖包：

```sh
pnpm install --frozen-lockfile
pnpm --filter @agentmux/mobile... build
```

包名后的 `...` 让 pnpm 按依赖顺序先构建 Core 及其依赖包、`@agentmux/client-ui`、`@agentmux/demand` 和 `@agentmux/relay`，最后构建手机网页。产物在 `apps/mobile/dist`，Mac Host 默认从这里提供网页（可用 `AGENTMUX_MOBILE_BUILD_DIRECTORY` 指定其他目录）；Vite 开发服务不是产品接入方式。

独立托管可在上述依赖构建完成后执行以下命令。

```sh
pnpm --filter @agentmux/mobile build:standalone
pnpm --filter @agentmux/mobile verify:standalone
```

仅发布 `apps/mobile/dist-web/` 的静态产物。保留服务端原有的 WebSocket 升级路由，给带哈希的 assets 使用长期不可变缓存，入口与清单重新校验，更新时保留旧页面仍可能加载的资源。独立网页由站点更新，不参加 Mac 托管页的版本切换。验证脚本在仓库外临时目录执行类型检查和构建，使用已安装的第三方依赖与第一方包声明的产物。

### 受管 Gateway 托管与更新

自有监听器可从原域的本地发布指针提供已验证的独立网页。网页切换无需重启 Core，不改变设备授权。可由专用 HTTPS 反向代理直接提供入口，或继续在边缘服务器就近分发同一版静态资源。Mac 升级、Gateway 和公网的运行版本分别核验，见[交付与复查](../../scripts/mobile-delivery/README.md)。

### 独立网关的离线入口

在专用 HTTPS 域名的根路径部署。仅给该版本的 `/assets/agentmux-offline-<hash>.js` 响应增加 `Service-Worker-Allowed: /`，保留 JavaScript 类型、压缩协商和既有响应头。不要向用户上传的文件、普通脚本或共享站点开放根作用域。页面在设备确认并联网后注册，不影响首次配对。未配置时仍可在线打开和在原标签中重连。

浏览器按同一份发布清单校验入口和脚本样式。安装完成前保留旧版本，旧窗口退出后再激活新版。网关撤回时给入口返回明确的 HTTP 状态，例如 410。单纯停机不能撤销已经下载的只读副本。设备实时访问权仍由原 Mac 校验。可用 `node apps/mobile/scripts/fixtures/mobile-gateway/offline-shell.mjs apps/mobile/dist-web` 在隔离浏览器核对静态资源、断网打开与恢复后的服务端撤回。另在实际域名核验注册成功和断网重开。

静态站支持预压缩时，可改用 `pnpm --filter @agentmux/mobile build:static`。同一份 `dist-web/` 在带哈希的 JS、CSS 旁生成已回读校验的 `.br` 和 `.gz`。站点按 `Accept-Encoding` 协商，保留原 URL、类型和原文件，设置对应的 `Content-Encoding` 与 `Vary: Accept-Encoding`。入口和清单仍每次重新校验。没有启用协商的站点继续用普通构建。

原生 iOS 与 Android 包装需要先同步网页产物。

```sh
pnpm --filter @agentmux/mobile native:sync
open apps/mobile/ios/App/App.xcodeproj
```

在完整 Xcode 中选择签名团队和实际 iPhone 后构建、安装；Android 工程在 `apps/mobile/android`，用 Android Studio 构建。原生包装需要单独的真机验证，网页构建成功不说明原生安装和设备交互已经完成。

## 设计与验收

改手机界面前先读[手机客户端的呈现](../../docs/design/presentation/mobile-client.md)：手机的尺度、控件、文案、状态与动效由该页定义。共享组件要分清 Desktop 默认与手机适配的范围，不能只把桌面布局缩小。

真实 MobileApp 的操作与采图入口是 [capture-ui.mjs](scripts/fixtures/mobile-product-redesign/capture-ui.mjs)，参数和受控边界见[场景说明](scripts/fixtures/mobile-product-redesign/scenario.md)。完整截图须经[独立看图评审](../../docs/guides/agent-visual-e2e-review.md)；构建与采图成功不等于视觉或真机验收通过。

### 重开和单手操作回归

完成依赖构建后执行 `pnpm --filter @agentmux/mobile test:gateway`。需要 OpenSSL、Playwright Core 和 Chromium。可通过 `PLAYWRIGHT_CORE_PATH` 指定 Playwright Core 模块目录，通过 `CHROME_PATH` 指定 Chromium 可执行文件，通过 `MOBILE_PROOF` 指定截图目录。测试使用临时浏览器资料、回环 HTTPS 站点、独立 WSS 网关和隔离 Host，Agent 输出由夹具提供，无需访问公网。

入口、同设备重启、禁用缓存的 gzip 与 Brotli 分别计量。查看输出中的 `answerMs` 和各脚本请求起止时间及传输量。计时从导航开始到原回复进入可见对话后的动画帧，另行核对编辑器和草稿。已配对设备应在渲染器下载完成前开始请求连接脚本，原对话资源须在连接脚本下载结束前开始请求。网络模拟为 100ms 延迟、4Mbps 下行。耗时受本机负载影响。触控测试用 320×568、390×844 和 390×420 的可视区，检查点按、焦点、编辑器连续性与未发送输入。原生软键盘和真实蜂窝网络另行验证。

在手机上输入时，设备工作面按改动的草稿写入正文。正文及其 Mote 来源一起提交。再次打开或导出备份时，以设备已确认的提交为准。写入中断时保留下来的原始文字可从该设备记录的冲突副本找回，不会自动发送。

工作面导出保存设备导航、所选会话与工作面引用、本机草稿及保留的操作记录。重新打开时先还原这些引用，再核实 Host 与原 Session / Run。文件导入、前后台切换、键盘输入和系统信任需要在实际设备上验收。

公开接口的准确合同见 [Core hosted 入口](../../packages/core/src/hosted.ts)、[公共 HTTP 入口](../../packages/core/src/public-rpc-http.ts) 和 [共享 Client UI](../../packages/client-ui/README.md)；手机端不维护另一份 dispatcher 或 Runtime。
