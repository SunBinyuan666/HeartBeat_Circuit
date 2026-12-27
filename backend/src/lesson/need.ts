import data from '../../content/lesson1.json' with { type:'json' }

type Needs = [0|1,0|1,0|1]
const extras:[string,RegExp][]=[
  ['电机',/电机|马达/],['舵机',/舵机/],['蓝牙',/蓝牙|bluetooth|ble\b/],['小车',/小车/],
  ['WiFi',/wi[-‐‑]?fi|无线网络/],['屏幕',/显示屏|液晶屏|屏幕|oled|lcd|屏/],
  ['传感器',/传感器|温湿度|光敏/],['蜂鸣器',/蜂鸣器/],['电池充电',/充电/],
  ['ESP32',/esp-?32/],['51 单片机',/(?:stc|at89c|mcs-?)51|(?<!\d)51(?!\d)/],['Arduino',/arduino/],
  ['继电器',/继电器/],['摄像头',/摄像头/],['喇叭',/喇叭|扬声器/]
]
export function understand(text:string):{supported:boolean;needs:Needs;other:string[]} {
  const input=text.normalize('NFKC').toLowerCase().replace(/\s/g,'')
  const needs=data.steps.needs.map(q=>q.lesson) as Needs
  // 否定只作用到这项需求，不能把同一句里想画的灯也抹掉。
  const request=input.replace(/oled/g,'屏幕').replace(/stm32/g,'stm32 ')
  const clauses=request.split(/[，,。；;！!、]|但是?|只(?:想|要|做)|改用|换成|而是|的/)
  function wants(pattern:RegExp) {
    return clauses.some(clause=>{
      const match=pattern.exec(clause)
      if (!match) return false
      const before=clause.slice(0,match.index)
      return !/(?:不(?:用|要|需要|想|加|带|接|做|使用)|无需|别(?:用|加|接)|去掉|取消|没有)(?:再|加|带|用|接|做|画|一个|两个|任何|外接|使用|支持|搭配)*$/.test(before)
    })
  }
  const blink=wants(/灯|led|stm32|点亮|单片机最小系统|最小系统板/)
  if (wants(/(?:二|两|(?<!\d)2|双)(?:个|盏|颗|只|路)?(?:小|红|绿|指示|发光)?(?:灯|led)/)) needs[0]=1
  if (wants(/usb|type-?c/)) needs[1]=1
  if (wants(/串口|uart/)) needs[2]=1
  const other=extras.filter(([,pattern])=>wants(pattern))
    .sort(([,a],[,b])=>request.search(a)-request.search(b)).map(([name])=>name)
  return {supported:!other.length && (!input || blink),needs,other}
}
