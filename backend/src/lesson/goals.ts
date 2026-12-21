import type { Parts } from '../eda/adapter.ts'

export const goals = ['mcu','power','decoupling','led','resistor','boot0','reset','swd'] as const
export type Result = {status:'pass'} | {status:'incomplete'; message:string} |
  {status:'problem'; id:string; message:string; primitiveIds:string[]}

function ohms(value:string|null) {
  const v = (value ?? '').replace(/\s/g,'').toUpperCase().replace(/[ΩR]$/,'')
  const embedded = /^(\d+)K(\d+)$/.exec(v)
  if (embedded) return Number(embedded[1]+'.'+embedded[2])*1000
  return /^\d+(\.\d+)?K$/.test(v) ? Number(v.slice(0,-1))*1000 : Number(v)
}

export function checkGoal(goal:typeof goals[number], {parts,nets}:Parts):Result {
  const pass = {status:'pass'} as const
  const missing = (message:string):Result => ({status:'incomplete',message})
  const problem = (id:string,message:string,items:Parts['parts']):Result =>
    ({status:'problem',id,message,primitiveIds:items.map(p=>p.primitiveId).filter(Boolean)})
  const has = (pattern:RegExp) => parts.some(p=>pattern.test(p.designator ?? ''))
  const net = (pattern:RegExp) => nets.some(n=>pattern.test(n.trim()))
  const caps = parts.filter(p=>/^C/i.test(p.designator ?? '') &&
    /^(100nf?|0\.1[uµμ]f)$/iu.test(p.value?.replace(/\s/g,'') ?? '')).length
  const resistors = parts.filter(p=>/^R/i.test(p.designator ?? ''))
  switch (goal) {
    case 'mcu': {
      const models = parts.filter(p=>/STM32/i.test([p.name,p.value].join(' ')))
      if (models.some(p=>/STM32F103C8T6(?![A-Z0-9])/i.test([p.name,p.value].join(' ')))) return pass
      return models.length ? problem('wrong_mcu','型号有点不同，请换成 STM32F103C8T6。',models)
        : missing('还没找到主控，试试搜索 STM32F103C8T6。')
    }
    case 'power':
      return net(/^(3V3|3\.3V|\+3V3|VCC3V3|VDD)$/i) && net(/^GND$/i) ? pass : missing('找找 3V3 和 GND，两个网络名都要有。')
    case 'decoupling':
      return caps >= 3 ? pass : missing('还差 '+(3-caps)+' 个 100 nF 电容。')
    case 'led':
      return parts.some(p=>/^LED/i.test(p.designator ?? '') || /^D/i.test(p.designator ?? '') &&
        (p.led || /LED/i.test([p.name,p.value].join(' '))))
        ? pass : missing('还没找到 LED，请看看灯的型号和位号。')
    case 'resistor':
      if (resistors.some(p=>ohms(p.value)>=330 && ohms(p.value)<=1000)) return pass
      return resistors.length ? problem('r_value','还没找到 330 Ω 到 1 kΩ 的限流电阻，试试 680 Ω。',resistors)
        : missing('还需要一颗限流电阻。')
    case 'boot0':
      return resistors.some(p=>ohms(p.value)===10000) ? pass : missing('还没找到 10 kΩ 电阻。')
    case 'reset':
      return has(/^(SW|KEY|S\d)/i) && caps>=4 ? pass : missing('需要一个按键，图上还要有至少四个 100 nF 电容。')
    case 'swd':
      return has(/^(J|H|P\d|CN)/i) && net(/^SWDIO$/i) && net(/^SWCLK$/i) ? pass : missing('看看接插件和 SWDIO、SWCLK 两个网络名是否齐了。')
  }
}
