# 芯动回路

芯动回路是一款 AI 互动式嵌入式教学助手，面向大学生和嵌入式初学者。它贴在嘉立创EDA 专业版旁边，陪你在真实的原理图里一步步画出电路，并讲清楚每一步为什么这样做。

电路由你来画，老师「小芯」负责提问、提示和检查。接线对不对由程序按规则判断，不由 AI 说了算。

![嘉立创EDA 和右侧的芯动回路面板](docs/images/lesson.png)

> 目前是 0.7.0，处于 MVP 阶段，只有第一课。它已在 Windows 11 和嘉立创EDA 专业版 4.1.128 上测试，还没有请零基础学员试用。

## 能做什么

- **边问边画**：第一课分八个回合，画一块 STM32F103C8T6 点灯板。每个回合先回答一个小问题，再动手画。
- **自由画图**：不想一步步跟着走时，八项内容可以按任意顺序画，画对的会打勾。
- **自动检查**：可以定时检查、保存时检查，也可以随时点「帮我看看」。除了课程自己的接线规则，还会运行嘉立创 DRC。
- **三级提示和示范**：卡住时逐级给提示，也可以让程序示范这一步，示范后能撤销。
- **自动演示**：新建一个练习工程，自动画完整节课，可以中途停下。
- **和小芯聊天**：可以连续追问。不接 AI 也能用预设讲解上完整节课。
- **学习档案**：记录四个知识点的掌握情况、每个回合的完成方式，以及第一次答错的题。

![自由画图、完成第一课和学习档案](docs/images/panel.png)

## 第一课学什么

| 知识点 | 回合 |
| --- | --- |
| 给芯片供电 | 放主控、接电源、去耦电容 |
| 点亮一盏灯 | 放灯、限流电阻 |
| 让芯片正常启动 | 启动脚、复位 |
| 把程序送进芯片 | 下载口 |

## 开始使用

需要 Windows、[Node.js 24](https://nodejs.org/) 或更高版本，以及[嘉立创EDA 专业版](https://pro.lceda.cn/)，并确保在终端里能运行 `lceda-pro`。

目前没有提供安装包下载，需要从源码运行。在 PowerShell 里依次执行：

```powershell
git clone https://github.com/SunBinyuan666/HeartBeat_Circuit.git
cd HeartBeat_Circuit/backend
npm install
cd ../app
npm install
npm run dev
```

如果提示缺少 Electron，在 `app` 目录运行 `node node_modules/electron/install.js` 后再试。

想要安装包，在 `app` 目录运行 `npm run dist`，结果在 `app/dist`。安装包还没有签名，Windows 可能会弹出安全提醒。

打开面板后，选「新建练习工程」就可以开始第一课。练习工程放在「文档」里的「芯动回路」文件夹。画好的内容不会自动保存，需要在嘉立创里按 Ctrl+S。

## 选择小芯的 AI

在面板的设置里选择来源，然后点「测试连接」。

| 来源 | 需要什么 | 状态 |
| --- | --- | --- |
| Codex 命令行（默认） | 本机已安装并登录 Codex | 已测试，供开发试用 |
| DeepSeek | DeepSeek API 密钥 | 已用真实密钥测试 |
| Claude | Anthropic API 密钥 | 已用真实密钥测试 |
| 不用 AI | 无 | 使用预设讲解 |

密钥加密后只存在本机。使用 AI 时，你说的话、最近的对话、当前回合目标、检查结论和相关电路片段会发给所选的服务。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [`app/`](app/README.md) | Electron 和 React 写的桌面面板 |
| [`backend/`](backend/README.md) | 嘉立创读写、电路检查、课程流程和 AI 接口 |
| [`backend/content/`](backend/content/) | 第一课的内容 |
| [`设计方案/`](设计方案/) | 详细设计、MVP 流程和验收记录 |
| `test_projects/` | 测试用的点灯板工程 |
| `JLC_CLI_test/` | 早期的嘉立创命令行试验 |

## 开发和测试

在 `backend` 和 `app` 目录分别运行：

```powershell
npm run check
```

界面流程测试使用模拟的嘉立创和 AI，在 `app` 目录运行：

```powershell
npm run build
npm run e2e
```

需要真实嘉立创的测试见[面板说明](app/README.md)和[后端说明](backend/README.md)。

## 接下来

- 请零基础学员试用第一课，再按结果修改内容。
- 继续打磨界面和动画。
- MVP 之后再做 PCB 摆放与走线、固件生成与烧录的教学。

各阶段的完成情况见[MVP 设计流程](设计方案/芯动回路MVP设计流程.md)。
