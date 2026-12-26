# Mobile 交付与复查

从仓库根目录运行 `node scripts/mobile-delivery/index.mjs <动作> <本机计划.json>`。用原 Mac 上的 `AGENTMUX_CLI` 和预先验证过主机身份的 SSH 别名。计划与回执留在私有目录，禁止填入连接链接、私钥、设备名单或凭据。

| 动作 | 操作与结果 |
| --- | --- |
| `check` | 只读核对运行中的 App、内置页、原 Mesh 对端、服务监听进程、重启指针、网关页面、nginx 和 HTTPS。无候选时报告观察，指定候选时判断一致性。缺观察或版本偏离返回 2，命令失败返回 1。 |
| `request` | 显式委派给本次唯一打包人。核对提交已合入 main，按原操作查询已发请求，返回消息 ID。消息入队只确认委派。 |
| `stage` | 预置 Linux Core 和两处网页，核对摘要、原身份、授权与 Native 兼容性。保持当前服务、发行指针和公网入口。 |
| `apply` | 确认运行中的 Mac 与内置页面，沿原服务切换 Core，验证原生实例、会话绑定和有序字节，再选择重启版本、发布网关页面、更新公网并复查。可直接执行，提前 stage 可缩短现场传输后的准备阶段。 |
| `edge-stage`、`edge-apply` | 只预置或更新原有独立站。适合网关离线或只变更网页时，完成后仍可运行全链路 check。 |

仅在用户已经授权目标和短暂中断时使用 request 和 apply。遵守 [Mac 交付指南](../../docs/guides/macos-packaging.md)。同一个操作 ID 只能用于原请求。未确认结果先查原回执。同源指同一份打包源码，内置和独立网页有不同 buildId。

## 计划和交付物

以下示例使用专用 Linux 网关，尖括号内的路径请替换为实际部署的绝对路径。将计划文件路径赋给 `PLAN_FILE`。首次 check 可省略 `batch`、`sourceCommit` 和两个 expected 字段。以明确复核过的结果填入目标原版本。

```json
{
  "app": "<应用包绝对路径>",
  "sourceCommit": "在 main 中已验收的完整提交",
  "batch": "<已核验交付目录>",
  "gateway": {
    "ssh": "gateway-admin", "user": "operator", "runtimeId": "原 Runtime", "domain": "原 Mesh 域",
    "service": "agentmux.service", "nativeService": "agentmux-native.service",
    "node": "<网关部署目录>/node/bin/node",
    "stateDirectory": "<网关部署目录>/state", "runtimeDirectory": "<网关部署目录>/runtime",
    "storePath": "<网关部署目录>/state/agent-sessions.json",
    "expectedDigest": "当前监听进程的部署摘要"
  },
  "edge": {
    "ssh": "site-admin", "site": "<网关站点配置文件>", "root": "<网站根目录>",
    "hostname": "mobile.example.org", "expectedBuild": "当前公网 buildId"
  }
}
```

- request 只需要 sourceCommit 与 `request` 对象，含 `session`、`approval`（原授权 MID）、`operationId` 和 `allowInterruption: true`。收到同一批次的交付回执后填入 batch。打包人统一执行构建与 Mac 安装。
- `standalone.json` 记录 sourceCommit、directory 和 audit。audit 由打包人回读 build:static 的 buildId、digest 和 items（相对路径到 SHA-256 十六进制摘要）。只上传共用加载器核验过的文件和解压比对过的压缩副本。
- `portable-proof.json` 记录 sourceCommit、sha256、archive 和 fullArtifact。后两者分别指向打包人交付的 Linux x64 归档及 createPortableCoreArtifact 完整 JSON。安装前的 stage 使用 `lock.json` 里的 worktree 和 sourceCommit，并同归档文件表核验候选程序。安装后从 App 读取。
- 配置额外的标准 SSH Host 时，`hosts` 数组逐个列明 hostId、runtimeId 和本批独有的绝对路径 operationFile。apply 调用原 settings hosts upgrade-check、upgrade 和 upgrade-inspect，保留原操作。不会自动批准冷替换 Native。

## 部署边界

系统服务适配器针对原域、专用的系统级 systemd 服务、独立且持续运行的 Native 服务和上游 TLS 终止。它通过运维连接调用原用户的 Core 维护程序。服务按 `core-releases/current/dist/headless-runtime-cli.js serve` 启动。新版本只用本次临时启动覆盖，核对通过后才提交重启指针。若响应丢失，先 check。出现 pending 时保留 `/var/lib/agentmux-delivery` 的原操作，只对已启动的同一候选复查，不能再次停止原服务。启动失败或启动身份不明，检查原 systemd 单元和状态，保留两份发行及数据。

Gateway 的自有监听器读取该域状态目录下的 `mobile-web/current.json`。指针包含 schema `agentmux.gateway-mobile.v1`、runtimeId、domain、buildId、digest 和可选的 previous（上次 buildId 与 digest）。静态文件来自 `mobile-web/releases/<buildId>`。仅在原设备信任的专用 HTTPS 域名提供页面，保留原 WSS 和设备认证。反代可直接转发原网关的普通网页请求。已经有就近静态站的部署可继续使用 edge 发布。移除指针即停止该监听器的网页托管，不能撤销浏览器已保存的内容或原设备权限。

edge 适配器仅替换已有专用 nginx 站点的独立静态根目录和当前离线脚本的作用域头。站点已有 `root "<root>/releases/<buildId>";` 和标准安全响应头。切换前保留旧资源，测试配置失败则恢复原文件。入口不记录配对链接，WSS 转发规则保持不变。未获明确授权不扩大公开路由。

## 验证

```sh
node --test scripts/mobile-delivery/*.test.mjs
(cd scripts/mobile-delivery && python3 -B -m unittest test_publish test_system_gateway)
node scripts/mobile-delivery/verify-batch.mjs "$PLAN_FILE"
```

最后一项用隔离目录发布同批真实静态页，启动该版网关的 HTTP 处理器，并发回读全部原始文件和清单。确认 WebSocket 的消费者见 Core 的 mesh-network 集成测试。浏览器与真机仍需按 [Mobile 验收](../../apps/mobile/README.md) 分开记录。
