# 更新后截图和复制一起失效

## 定性

P1。本案范围是一次 macOS Desktop 安装后的本机 GUI，运行包对应 `4088f4c10e`。同一进程中的系统截图和应用剪贴板动作失去共享原生能力，正常重开 GUI 才能解除这次进程环境污染。现场仍能读到原工作面与 Runtime 身份。

## 用户可见症状

> 截图 command + shift + 2 怎么不生效了
>
> 好像复制功能都坏了? 也是磁盘影响?

对同一运行 GUI 读取 `native.capabilities` 返回 `ENOENT: no such file or directory, mkdtemp '<retired-stage>/tmp/amux-native-<random>'`。仅本机日志保留准确路径。运行进程的 `TMPDIR` 指向该已卸载卷。容量不足有自己的故障证据，见[磁盘容量事故](all-sessions-unrecoverable-with-disk-space.md)。

## 影响面

- **已确认阻断。** `⌘⇧2` 的系统采图和应用自己的复制链接、复制路径及图片复制经同一个原生助手。握手在创建通信目录前失败，后续动作够不到原生实现。`4088f4c10e` 的[桌面原生 Owner](../../apps/desktop/src/main/native-desktop-owner.ts)、[剪贴板 IPC](../../apps/desktop/src/main/native-desktop-ipc.ts)和[原生客户端 `NativeDesktop.launch`](../../packages/native-desktop/src/client.ts)构成这条链。
- **由共享入口推导的影响。** 同一进程里随后才启动的 OS OCR、系统窗口发现和原生动作也会在连接前遇到该条件。其他 `tmpdir()` 消费者中，Browser 配置导入、文件构建、恢复演练及 PR 正文暂存也依赖这个目录。此次现场未逐项执行。
- **独立路径。** 普通文本的原生编辑菜单可直接使用 Electron 的 `contents.copy()`，网页截图依原 Browser 页面 owner。作用域可从 `4088f4c10e` 的[文本编辑菜单](../../apps/desktop/src/main/text-edit-context-menu.ts)与[Browser 截图行为](../design/behavior/browser-workface.md)核对。现场的原 GUI、工作面和 Runtime 身份可读取。该读取只证明本次观察，没有验证这些独立入口和所有运行会话的健康。

## 止血措施

正常退出受影响的 AgentMux GUI，从 Dock 或 Finder 重新打开已安装的同一 App。新进程会从 macOS 会话获得临时目录。重开前保全原工作面，重开后分别核对原 Runtime、截图和应用复制。进程内再次触发只会消费同一个失效的目录。

## 引入时间线

追溯命令：

```sh
git log -S 'const guiEnvironment = { ...process.env }' --oneline -- apps/desktop/scripts/package-macos.mjs
git log -L :relaunchInstalledApplication:apps/desktop/scripts/package-macos.mjs e576d78117
git log --follow --pretty='%h %s' -- apps/desktop/scripts/package-macos.mjs
```

- **引入** `0d7323624f`，`fix(core): verify Pi against canonical source, not a Prime Agent fork`。增加安装后的重开动作，`open` 的调用没有显式环境，子进程沿 Node 默认继承安装器环境。
- `dca2bb2e51`，`fix: prevent packaging open handles from hanging`。修复标准流占用导致的等待，保持同一环境来源。
- `a3e7106342`，`fix(delivery): launch the desktop without inherited Node mode`。从调用者环境中删去 `ELECTRON_RUN_AS_NODE`，其他调用者变量仍被传给 GUI。
- `0ff915cd18`，`fix(desktop): compare restored workbench registries by identity`。逐行历史纳入紧邻的工作面注册表改动，重开函数的环境行为保持原样。
- `fb37d7f63c`，`fix(packaging): isolate private smoke context and retain diagnostics`。私有验收切换到受控环境，正式安装的重开动作仍使用其旧环境来源。
- `e576d78117`，`fix(packaging): Launch the installed GUI with the macOS session environment`。正式安装改用 macOS 会话环境。`a93bcc4e34`，`test(packaging): Observe the installed GUI environment through LaunchServices`，补入真实系统启动的初始回归。

## 根因分析

直接原因是 `NativeDesktop.launch` 用 `tmpdir()` 选通信目录，已运行 App 的 `TMPDIR` 属于生命周期更短的打包卷，卷卸载后创建目录报 `ENOENT`。安装成功回执里的新 GUI 身份与报错时的进程一致。真实 LaunchServices 反例确认原重开方式可以把安装器的临时目录传到 App。

根因是交付流程把安装者的执行环境当作正式 GUI 的环境来源。构建、验收和 Agent 调用的临时上下文随安装者退场，GUI 及其按需启动的原生能力却继续存活。已有 Node 模式修复只约束了一个变量，缺少作用域所有权约束。

验收漏检来自时序。私有烟测主动创建了自己的临时目录。正式安装回执确认了 App 身份、恢复和 Runtime，对安装结束以后才发起的原生连接没有观察。卷回收发生在这两项检查之后。本案还观察到 GUI 继承了若干 Agent 调用相关的变量名，影响范围只确认到环境传递。

## 改进措施

1. **由 macOS 会话持有已安装 GUI 的环境。**
   - 是否足够 root。本案范围的正式全量安装、UI 安装和回滚重开都消费同一个 `relaunchInstalledApplication`，覆盖这三种交付分支。私有烟测和注册的语义 Host 各有已存在的环境 owner。
   - 能否彻底避免。切断从安装者环境到 GUI 的传递可以阻止此次故障。macOS 会话自身的临时目录或磁盘写入故障仍会由本次操作如实报告。
   - 是否降低系统熵。移除环境整份复制及单键清理，复用系统默认 GUI 环境，保持单一正式启动入口。
2. **在现有 macOS 测试中验证回收后的第一笔临时目录创建。**
   - 是否足够 root。测试覆盖同一启动环境边界，以及一条在打包回收后才开始工作的真实进程路径，截住共享故障。
   - 能否彻底避免。这项验收负责检测复发。真实现场的按键、权限和应用复制还需对应操作的回执。
   - 是否降低系统熵。复用现有打包测试和真实 LaunchServices，把原来在测试父进程做的创建检查移到 App 进程。测试改动只在已有验证面执行。

## 验证

```sh
node_modules/.bin/vitest run apps/desktop/test/package-smoke-environment.test.ts apps/desktop/test/package-install-restart.test.ts
```

`7d54fe849c` 的[回归测试](../../apps/desktop/test/package-smoke-environment.test.ts)用实际 macOS `open` 启动私有 App。测试从[原生产安装器](../../apps/desktop/scripts/package-macos.mjs)取正式重开函数及其 `run` 调用，给安装者临时目录、测试用户数据目录和 Node 标记。探针先留下启动环境回执，测试移除暂存，探针再在自己进程的临时目录创建通信目录。回退到 `4088f4c10e` 的环境转发行为时，承重断言得到 `unavailable`，其他两项私有烟测通过。正向检查包括安装交接顺序，加上临时目录创建回执。现有 macOS CI 的 `test:fast` 收集这组用例。

## 遗留

以下按本复盘时（`7d54fe849c`）的状态记录。源码的安装入口已修复，现场仍是受影响的 GUI 进程。当前实装恢复为待验证，需要在原工作面保存后正常重开，取得该 GUI 的原生握手及截图、复制回执。隔离测试证明启动边界，现场观察证明同一个故障点，两者各自保留。
