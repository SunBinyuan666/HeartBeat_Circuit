# NOTES：片中事实的出处与假设

## 有出处的事实
| 片中内容 | 出处 |
|---|---|
| STM32F103 最高 72 MHz，外接 4–16 MHz 晶振 | ST《STM32F103x8/xB 数据手册》Doc ID 13587 Rev 14，第 1 页 |
| 「PC13 只能吸收约 3 mA，不能当电流源去驱动 LED」 | 同上，第 32 页，Table 5 脚注 5：PC13–PC15 "the switch only sinks a limited amount of current (3 mA)… must not be used as a current source (e.g. to drive an LED)" |
| 8 MHz × 9 = 72 MHz | 同上，时钟树：PLLMUL ×2…×16，PLLCLK 最高 72 MHz |
| 每个 VDD 一个 100 nF，再加一个 4.7 µF | 同上，第 36 页 Fig. 14 供电方案（"5 × 100 nF + 1 × 4.7 µF"，按封装 VDD 数量分配；LQFP48 有 3 个 VDD，所以片中画的是 3 × 100 nF + 1 × 4.7 µF）。ST AN2586 Rev 8 第 2.2 节第 8 页也有同样建议："one 100 nF ceramic capacitor for each VDD pin, plus one … (min. 4.7 µF, typ. 10 µF)" |
| 「去耦电容尽量贴近供电引脚」 | ST 应用笔记 AN2586 Rev 8（2022 年 12 月），第 6.4 节第 21 页："These capacitors need to be placed as close as possible to, or below, the appropriate pins…" |
| GPIO 灌电流和拉电流 ±8 mA（宽松条件下 ±20 mA） | 数据手册第 65 页 |

## 假设与示意（不是实测）
- 红色 LED 正向压降按 2.0 V 估算：1 kΩ 时 I ≈ (3.3 − 2.0) / 1000 ≈ 1.3 mA，2 kΩ 时 ≈ 0.65 mA。实际电流取决于所用 LED 的规格书。
- PCB 一段中的「3V3 纹波」曲线只是示意，用来表现电容远近的定性差别，不是测量或仿真数据。画面上标了「示意」。
- 「8 条规则」「自动画 / 教我画」「同步到嘉立创EDA」「一键打样」「逻辑分析仪」都是芯动回路规划中的功能，片中是概念演示。
- 原理图和 PCB 为了教学做了简化：省去了 NRST、USB、VDDA/VBAT，以及 AMS1117 的输入输出电容。真实设计需要补上。
- 代码使用 STM32 HAL 库的写法（`HAL_GPIO_TogglePin`、`HAL_Delay`），没有放完整工程。
- LED 采用灌电流接法（3V3 → R1 → D1 → PC13），所以输出低电平时灯亮；逻辑分析仪画面也按「低电平 = 亮」绘制。
- 嘉立创 / 立创EDA 的 Logo 由用户提供，只用在片尾署名和打样卡片上。
