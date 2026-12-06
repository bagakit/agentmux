# Chromium 聊天输入组件对照

在仓库根运行，需已有工作区依赖和 Chrome。默认使用 macOS Chrome，可用 `CHROME_BIN` 指定可执行文件。工具创建独立临时 profile，仅访问本次 Vite 预览页面，结束后清理 profile 和构建目录。发送回调只在页内计数。

## 运行

同目录的 `profile.json` 固定样本、视口、操作顺序和预热轮次。`--config` 可指定另一份配置，`--rounds` 和 `--presentation` 可覆盖轮次与呈现计时。对照前核对回执中的 `profileSHA256`、实际轮次、呈现开关和依赖版本。`frame95` 记录首次动画帧回调，包含呈现等待的 P95 见 `presentation95`。

共享组件另用 `pnpm --silent benchmark:run packages/client-ui:composer-editing` 检查长粘贴。在 500 行折叠片段后移动选区并续打 12 次，`foldedPaste.rebuilt` 应为零，表示未为未变的中段重新创建隐藏装饰。

`t005-performance.mjs` 在计时结束后另粘贴七行短文本，分别测量折叠时的两行和展开后的七行。行内按钮所在段落应与普通段落等高，允许小于半个 CSS 像素的取整误差。测量结果在开启折叠模式的 `foldPaste.paste.lineHeights` 中。

离线模式以 React 受控原生 textarea 为参照。命令打印留存目录，省略 `--output` 时创建临时结果目录。

```sh
runner=apps/desktop/scripts/fixtures/composer-editing/benchmark.mjs
results="$(mktemp -d)"
node "$runner" --output "$results/native"
```

要测开源组件，在独立临时目录准备 Chatscope，避免修改工作区依赖。以下命令使用首次测量时的版本。保留外部目录的 package-lock.json，可在同目录用 npm ci 和相同 registry、ignore-scripts 选项还原。测量期间无需联网。

```sh
peer="$(mktemp -d)"
npm install --prefix "$peer" --save-exact --ignore-scripts --no-audit --no-fund \
  --registry=https://registry.npmjs.org \
  @chatscope/chat-ui-kit-react@2.1.1 @chatscope/chat-ui-kit-styles@1.4.0 \
  react@19.2.8 react-dom@19.2.8
node "$runner" --chatscope "$peer" --output "$results/chatscope" --rounds 24 --presentation
```

`--chatscope` 显式选择原包 MessageInput 和默认样式，版本不符、缺包或未加载原组件时失败。每次换独立结果目录，比较前后版本时复用同一个外部安装，按顺序运行，避免并发构建或压测。保留 receipt.json、short.png、long.png 及当时的候选提交号。还原时核对 Node、Chrome、Puppeteer、Vite、React、Tiptap、外部包及加载的源码哈希。两轮仅用于冒烟，不据此判定性能。

## 负载和正确性

同一 Chrome 页面、同一份生产 React、等宽容器。AgentComposer 使用工作树中的共享组件和桌面样式，宿主仅提供 overlay 与焦点适配。Chatscope 禁用附件入口，保留自带滚动、编辑和发送控件。各自按组件原生值协议由 React useState 回填。两个输入框的字号、内距、折行和滚动实现保留原样。

每种负载都重新挂载两组件，预置单段英文，光标初始位置在末尾 19 个字符之前。先做两轮预热，再做偶数轮计分，同一长度下先后顺序逐轮反转。每次按键都等上一次提交并验证完成。每轮每个组件各测 36 和 8425 个字符的草稿。依次键入 s、退格、Shift+Enter、键入 a、退格、退格合行。默认共 576 次计分按键，每组 24 次。

每一步要求可信按键、宿主受控值与编辑区一致、全文与预期相同、焦点仍在编辑器、选区折叠且插入点前的正文一致，并要求没有提交消息。Range 的纯文本不含段落边界，换行位置另用下一次键入 a 和退格合行后的全文验证。缺失提交或断言失败会中止。计分结束后另拍短文与长文整页，保留两边换行并键入 a 的状态。

## 读数

receipt.json 保留逐键样本、每组样本数和最近秩 p50/p95，单位毫秒。起点是页面捕获可信 keydown 的时刻。Shift+Enter 从 Enter 计时。

- `input` 记录原生 input 捕获时刻。编辑器直接处理换行或合行时可能没有原生 input，保留 null 与实际样本数。
- `commit` 记录受控宿主值变化后 React useLayoutEffect 的时刻。跨编辑器比较优先使用此项。
- `frame` 记录提交后首次 requestAnimationFrame 回调时刻，受显示刷新节奏和调度影响，不能证明像素已绘制或呈现。
- 可选的 `--presentation` 为每轮录制 Chromium 时间线。按页面事件时间戳匹配可信 keydown，读取 EventTiming 的 duration，包含排队、处理和浏览器安排呈现的时间。缺失样本即失败。这个时长无法测量屏幕像素实际变化的时点。开启录制会增加开销，比较双方须使用相同选项。

本测量排除挂载、初次布局、定位和自动化往返时间。单次按键、固定英文内容和本机无头环境无法代表持续连打、输入法组字、图片粘贴、宿主持久化、真实会话与远端投递。分位数受系统负载与时钟精度影响，小差异需另批复测。截图用于核对内容和控件可见性，生产工作面另行验收。

`benchmark.mjs` 的回执还包含 `negativeControls`。它在 textarea、普通 contenteditable 和 Agent 的段落边界上故意提交错误 caret，必须逐项被当前 DOM 或编辑器模型断言拒绝。`t005-performance.mjs` 的 fold-on/off `continuationSamples` 保留实际 `timeStamp`、`input`、`presentation`（未开启时为 `null`）、正文、折叠状态和 selection，顶层 `versions.chrome` 记录本次浏览器版本。续打若只改了 DOM 而没有受控提交会失败并写入带模式和现场摘要的 `failure.json`。

## 输入法与外部更新

计时结束后，工具在 AgentComposer 中用 Chromium 输入法协议输入 zh、zhong，期间由受控宿主追加文字或替换整稿。分别确认「中文」、按原拼音上屏以及在替换后取消。五个场景都核对当前正文、焦点、受控值、误发送次数和随后按 Enter 的模拟提交内容。结果在 receipt.json 的 composition 字段中。这些额外检查不计入对照样本，不模拟操作系统候选窗。

## 桌面并发输出

从仓库根运行 `node apps/desktop/scripts/verify-agent-region-identity-menu.mjs --visual-only --composer-stream`。隔离 Electron 工作台在原 Region 每 16 毫秒注入一段有序终端输出，核验 xterm 的可见行持续变化和实例身份。短稿和 500 行混合中英文各预热四键，随后键入与退格各采样 24 次。每键检查宿主草稿、焦点和光标可见性。输出目录的 fixed/render.json 保存逐键 EventTiming 和分位数。

在 500 行长稿回填和换行后拼音上屏两个时点，用实际文字边界检查末四行可见、前一行不露残笔。计时后检查换行、拼音上屏、连续折行的三个文件引用及其移除按钮完整可见、文件引用粘贴、单步撤销、组字期间迟到的缩略图、向上阅读和继续打字。剪贴板事件在页面内构造，输入法经 Chromium 协议驱动，终端数据由预览适配器提供。此测试不接用户的 Run，不测外部 Agent 生成、真实系统输入法候选窗或网络耗时。
