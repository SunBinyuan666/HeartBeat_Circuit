# 芯动回路面板

贴在嘉立创EDA 右侧的老师面板（Electron）。M4 接入小芯对话，接线检查、整图规则与嘉立创 DRC 仍负责判定。第 1、2 步是示例内容。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 本地启动 |
| `npm run check` | 格式、类型和单元测试 |
| `npm run build` 后 `npm run e2e` | 用假嘉立创和假 AI 走课、测试设置及对话，深浅主题与 360 宽截图存到 `.artifacts/m4-*.png` |
| `npm run build` 后 `npm run live` | 真机验收。会打开点灯板副本，约半分钟内移动窗口，结束后自动关闭 |
| `npm run build` 后 `npm run live:lesson` | 真机走课。在点灯板副本上从头走到完成，测试设置中关闭 AI |
| `npm run dist` 后 `npm run live:ai` | 用打包好的程序和本机 Codex 在点灯板副本上对话，会花少量额度，不到 1 分钟 |
| `npm run dist` | 生成安装包到 `dist/`，目前没有签名和图标 |

- 首次使用先在 `app/` 和 `backend/` 分别运行 `npm install`。如果缺少 Electron 程序，再运行 `node node_modules/electron/install.js`。
- 面板不会擅自移动嘉立创窗口，只有学生点「给面板腾位置」才会。
- 嘉立创读写复用 `../backend/src/eda`。连接状态使用长轮询，一次等待最多 10 秒，不触发存盘。
- 课程内容在 `../backend/content/lesson1.json`，流程规则在 `../backend/src/lesson/engine.ts`。
- 学习进度存在用户数据目录的 `lesson.json`，坏文件会改名为 `lesson.bad.json` 保留。

## 小芯对话

- 设置里的「小芯的 AI 来源」默认是 Codex 命令行，旧设置也沿用这个默认值。用量计入本机登录的 ChatGPT 账号，仅供开发试用。选「不用 AI」可全程使用预设讲解。
- 选 Claude 或 DeepSeek 时，先保存对应密钥，再点「测试连接」验证三道边界问题。测试可随时停止，最长 30 秒。离开设置或切换来源会取消测试。
- 密钥由主进程用 Electron safeStorage 加密，分厂商存入用户数据目录的 `keys.json`。系统加密不可用时拒绝保存，无法解密时需要重新输入。页面只显示有无已保存的密钥。
- 第 3 步提交打算后可以自由提问，第 4 到 7 步也可以。固定提示随点随看。AI 回复可停止，掉线可重试。示范暂未开放。
- 你说的话、本回合目标、检查结论和相关的电路片段会发给所选的 AI 服务。电路片段取自最近一次检查，最多 1500 字。对话只在内存中保留最近 20 条，切换回合、步骤、工程或来源时清空。课程进度用等价选项记录打算是否匹配，不保存输入的原话。

## 本地模拟

仅未打包时可用。PowerShell 下先设置环境变量，再运行 `npm run dev`。只设 `XINDONG_FAKE_EDA=1` 也会使用固定假回复，不调用真实 Codex。假回复仍经过后端的格式和边界校验。

```powershell
$env:XINDONG_FAKE_EDA = '1'
$env:XINDONG_FAKE_AI = '{"reply":"先看芯片上的字母，再核对型号末尾的数字和字母吧！","emotion":"happy","action":"none","delay":60}'
npm run dev
```

`delay` 是每字间隔的毫秒数。把 `XINDONG_FAKE_AI` 改成 `{"reason":"network"}` 可模拟掉线。测试结束后关闭这个终端即可。
