# 提示符徽章

使用嘉立创 EDA 专业版 4.1.128 打开 提示符徽章/提示符徽章.eprj3。请保留整个工程目录。Board1 对应 Schematic1_1 的 P1 和 PCB1。

板框 96.5 × 49.5 mm，L1 和 L4 走信号，In1 铺 GND，In2 铺 5V。D1 在左上角，每行从左到右排列 32 颗。U2 驱动左半屏，U3 驱动右半屏。每个半屏的 ROW0 至 ROW15 接阳极，COM0 至 COM7 接阴极。

| 功能 | 引脚或说明 |
| --- | --- |
| 左、右 I²C | PB6/PB7、PB10/PB11，SCL 在前。Q1 至 Q4 双向转换，驱动端上拉至 5V，MCU 端上拉至 3V3 |
| SPI | PA4 CS、PA5 SCK、PA6 MISO、PA7 MOSI、PA1 INT1 |
| USB | PA11 DM、PA12 DP。固件需配置 USB 和片内上拉 |
| 按键 | RESET 接 NRST，BOOT 接 BOOT0，MODE 接 PA0，固件需为 PA0 启用上拉 |
| J2 | 1 至 4 依次为 3V3、SWDIO、SWCLK、GND，直插排针 |
| 贴装 | R14、R15 在背面，其余器件在正面。安排双面贴装并核对直插件工艺 |

## 交付与检查

exports 下为客户端直接导出的 Gerber.zip、BOM.xlsx 和毫米坐标 PickAndPlace.xlsx。evidence 中保留复开后的网表、严格 DRC、导出及会话关闭回执。使用安装 openpyxl 的 Python 3.10+ 运行 python test_badge.py 可复核回执、制造文件和点阵映射。修改工程后需重新运行客户端 DRC，重新导出并更新回执。

stock.csv 记录 2026-12-15 嘉立创海外详情页的 overseasStockCount 和查询链接。可在此目录以 PowerShell 7 运行 stock.ps1 刷新。该数据不代表国内贴片可用数，也未锁料。HT16K33A-28SSOP 已获准保留缺货料。下单前核实国内可贴数量和损耗。

本次未制作样板或固件。DRC 无法验证 USB 枚举、晶振起振、满屏电流、温升及光学效果。样机应从低亮度启动，按 USB 供电能力限制显示电流。
