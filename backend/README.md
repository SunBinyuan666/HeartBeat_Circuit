# 芯动回路后端 · M0

验证嘉立创专业版的读图、定位、保存检测和示范写入能力，以及小芯的结构化回复。使用 Node.js 24，在 `backend/` 下运行 `npm run check` 做类型检查和离线测试。

`src/eda/` 封装 CLI、会话、编辑器脚本和保存监听，`src/circuit/` 解析和比较连接关系，`src/ai/` 调用小芯。`tests/fixtures/` 是点灯板样本，`probes/` 是真机探针。

## 画布改动与保存监听

真机实测，学生修改原理图后未按 Ctrl+S，等待 25 秒仍未写文件。有改动时按 Ctrl+S，约 55 ms 后文件被替换。没有改动时按 Ctrl+S 不写文件，因此文件监听无法识别每次按键。

`eda.sch_Netlist.getNetlist()` 和 `eda.sch_ManufactureData.getNetlistFile()` 能读到最新画面，也会把未保存的改动写到磁盘，可能被误判为学生保存。实测元件 `getAll(undefined,false)`、导线 `getAll()`、DRC 检查和源数据 get 都能看到未保存的改动，且不会触发落盘。

`adapter.readFingerprint()` 只读取当前页元件和导线，在 Node 侧计算 SHA-256。轮询时把上次返回的指纹传给 `adapter.readNetlistsIfChanged(last)`，首次或指纹变化时才读取双格式网表。

元件指纹包含图元 ID、位号、位置、旋转、镜像、元件类型、器件 UUID 和名称、元件名称、电源或地标识的网络名、封装 UUID 和 `OtherProperty.Value`。只改阻值也会触发重读。跳过 `sheet` 图框，避免更新时间干扰。导线指纹包含图元 ID、路径和网络名。

同时监听保存时，用 `watcher.ignoreOwnWrites(() => adapter.readNetlistsIfChanged(last))` 包裹读取。忽略窗口覆盖执行期间及最后一次调用结束后约 800 ms。同一文件在一次防抖期内的通知全部落在窗口内时只更新基线，只要有一次在窗口外就保留保存通知。

## 小芯通道

默认 `codex` 使用本机已登录的 Codex CLI。首次提问启动 `codex app-server`，每次提问都新开临时会话。提示词只走 stdin，关闭工具与联网搜索，在空临时目录中只读运行。每次提问超时 60 秒，用完调用 `dispose()` 结束进程并清理目录。

`npm run m4 -- codex` 并发验证第一课的对话、三级提示和中途停止。也可选 `claude` 或 `deepseek`，探针分别读取环境变量 `ANTHROPIC_API_KEY` 或 `DEEPSEEK_API_KEY`。只在终端显示耗时、首次合规情况和最终回复，不写文件。首次合规只统计字段和本地边界检查，语气、教学内容和提示层级需人工核对。

`npm run m0:8` 默认使用 Codex，可追加 `-- --provider claude` 或 `-- --provider deepseek`。两次回复字段都合法才通过，结果写入 `evidence/m0/` 下对应的 `m0-8*.json`。

## 定制整块板

`src/design/` 把一句话变成板子：`agent.ts` 依次问 AI 要方案、选料、连线，`tidy.ts` 补上漏写的分组和位置关系，`verify.ts` 逐脚检查，把结果分成必须改的 `problems` 和要用户看一眼的 `confirm`，`draw.ts` 画原理图并回读网表，`layout.ts` 和 `board.ts` 摆放、布线、铺铜、查规则，`talk.ts` 负责讲解和随时提问，`print.ts` 给自己的丝印挑空位、把图片拼成长方形。`content/shelf.json` 是核对过引脚和封装的常用元件，AI 点名编号就直接用，加新元件前要在真实器件库里核对脚号和焊盘。`content/prices.json` 是这些元件的参考价，`cost.ts` 按它估价；更新价格运行 `node probes/prices.ts`，它一次读一个公开商品页、隔 5 秒，遇到限制就停。`from` 是 `cn` 的来自国内商城，`global` 的来自立创国际站，按写在 `cost.ts` 里的汇率折算。`src/pcb/plate.ts` 是下单选项、打板差价和两个网页的对照清单，网页改版后要重新打开下单页核对。

下面的探针都在隐藏的临时工程里运行，不弹窗，不碰用户的工程：

- `node probes/n1-design.ts codex "<需求>"`：只做到原理图。
- 在 `app` 目录运行 `node ../backend/probes/n2-board.ts codex "<需求>"`：一直做到电路板检查通过，结果写入 `app/.artifacts/n2/`。把 `codex` 换成存下来的 `.design.json`，不带需求就照原样重画，带需求就按它修改。
  用户自己开着嘉立创时，隐藏窗口加载不了工程，要等窗口关掉再跑。
- `node probes/n3-talk.ts codex <design.json>`：只试讲解和提问，不连嘉立创。

## 真机验证

1 至 7 先启动嘉立创并确保命令行能找到 `lceda-pro`。运行 `npm run m0:1` 至 `npm run m0:7` 中的对应命令。每次覆盖 `evidence/m0/m0-编号.json`，失败退出码为 1。

| 编号 | 检查内容 |
| --- | --- |
| 1 | 只读学生窗口当前工程和原理图页 |
| 2 | 对照双格式网表和八个预期网络 |
| 3 | 修改并保存原理图和 PCB，检查 3 秒内能否收到事件 |
| 4 | 交替读取指纹和双格式网表，默认各 15 次，分别统计耗时、30/60/120 秒轮询占用比例及 16 ms 定时器延迟 |
| 5 | 在学生当前页选中并放大 D1，验证不存在的位号会提示复制 |
| 6 | 添加 680 Ω 的 R9，保存重开后核对网络和其余元件位置 |
| 7 | 串行用两个独立副本验证 R8、R9 引脚重叠和 3V3 与 GND 短接，分别检查基线警告和新增阻断项 |
| 8 | 分别用正常问题和越界问题调用小芯，无需嘉立创 |

1 和 5 请先停留在原理图页，多窗口可追加 `-- --project "工程名"`。2、3、4、6、7 默认在 `.work/copy-<随机后缀>/` 的点灯板副本上运行，结束时关闭自建会话并保留副本。

M0.7 在客户端 4.1.128 默认规则下实测，未连接的引脚端点重叠（`OVERLAPPIN`）返回带图元位置的 `fatalError`。电源与地短接（`GLOBALNETSHORTED`）仅为 `warn`，后端将它与所有 `fatalError`、`error` 一起阻断。悬空引脚（`CHECKFLOATPIN`、`SHOWFLOATING`）保留为警告。重复位号（`REPEATREFDES`）在工程规则中为 `note`，不出现在结果中。

真人保存测试用 `npm run m0:3 -- --watch "工程目录" --seconds 60`。在监听期间分别在原理图和 PCB 做改动后按 Ctrl+S。此模式只监听文件，用修改时间估算通知延迟，无法测量从按键到落盘的耗时。
