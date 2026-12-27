import assert from 'node:assert/strict'
import {test} from 'node:test'
import {understand} from '../src/lesson/need.ts'

for(const [text,supported,needs,other] of [
  ['',true,[0,0,0],[]],['两个灯',true,[1,0,0],[]],['USB 供电',false,[0,1,0],[]],
  ['串口下载',false,[0,0,1],[]],['STM32 两盏灯 USB 供电 串口下载',true,[1,1,1],[]],
  ['做个蓝牙小车',false,[0,0,0],['蓝牙','小车']],['不用蓝牙',false,[0,0,0],[]],
  ['STM32 2颗LED',true,[1,0,0],[]],['STM32 LED 不用蓝牙',true,[0,0,0],[]],['做个不用蓝牙的点灯板',true,[0,0,0],[]],
  ['单片机最小系统不用 USB 也不要串口',true,[0,0,0],[]],['两个LED 不要屏幕',true,[1,0,0],[]],
  ['不用蓝牙，点亮 LED',true,[0,0,0],[]],['单片机最小系统，外接3.3V，SWD',true,[0,0,0],[]],
  ['ESP32 点灯和 Wi-Fi',false,[0,0,0],['ESP32','WiFi']],['51 单片机',false,[0,0,0],['51 单片机']],
  ['Arduino 接舵机、蜂鸣器、OLED',false,[0,0,0],['Arduino','舵机','蜂鸣器','屏幕']],
  ['电池充电，电机，温湿度传感器',false,[0,0,0],['电池充电','电机','传感器']]
] as const) test('需求 '+text,()=>assert.deepEqual(understand(text),{supported,needs,other}))
