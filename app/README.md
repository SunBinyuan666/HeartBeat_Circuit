# 芯动回路面板

贴在嘉立创EDA 右侧的老师面板（Electron）。M1 只有窗口、连接状态、设置和布局，课程内容是示例。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 本地启动 |
| `npm run check` | 格式、类型和单元测试 |
| `npm run build` 后 `npm run e2e` | 用假的嘉立创状态检查界面，截图存到 `.artifacts/` |
| `npm run build` 后 `npm run live` | 真机验收。会打开点灯板副本，约半分钟内移动窗口，结束后自动关闭 |
| `npm run dist` | 生成安装包到 `dist/`，目前没有签名和图标 |

- 首次使用先在 `app/` 和 `backend/` 分别运行 `npm install`。如果缺少 Electron 程序，再运行 `node node_modules/electron/install.js`。
- 面板不会擅自移动嘉立创窗口，只有学生点「给面板腾位置」才会。
- 嘉立创读写复用 `../backend/src/eda`。连接状态使用长轮询，一次等待最多 10 秒，不触发存盘。
