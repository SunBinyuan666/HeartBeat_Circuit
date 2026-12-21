import type { Circuit, Net, Part, Pin } from '../circuit.ts'

export const goals = ['mcu','power','decoupling','led','resistor','boot0','reset','swd'] as const
export type Result = {status:'pass'} | {status:'incomplete'; message:string} |
  {status:'problem'; id:string; message:string; primitiveIds:string[]}

const pass = {status:'pass'} as const
const missing = (message:string):Result => ({status:'incomplete',message})
const problem = (id:string,message:string,...items:(Part|string)[]):Result =>
  ({status:'problem',id,message,primitiveIds:items.map(p=>typeof p==='string'?p:p.primitiveId)})
const model = (p:Part)=>[p.name,p.value].join(' ')
const ref = (p:Part)=>p.designator || p.name || p.primitiveId
// 不同元件库会写成 PA13-JTMS、PA13/JTMS 或 PA13(JTMS)，只认最前面的名字。
const pinName = (p:Pin)=>/^\w*/.exec(p.name.toUpperCase())![0]
const rail = (p:Pin)=>/^(VDD|VSS)(_?\d|A)?$|^VBAT$/.test(pinName(p))
const supply = ['3V3','3.3V','+3V3','+3.3V','VCC3V3','VCC_3V3','VDD']
const cap = (p:Part)=>/^C/i.test(ref(p)) && p.pins.length===2
const small = (p:Part)=>cap(p) && /^(100nf?|0\.1[uµμ]f?)$/iu.test(p.value?.replace(/\s/g,'') ?? '')
const resistor = (p:Part)=>/^R/i.test(ref(p)) && p.pins.length===2
const lamp = (p:Part)=>p.led || /^LED/i.test(ref(p)) || /^D/i.test(ref(p)) && /LED/i.test(model(p))
const anode = (p:Part)=>p.pins.find(q=>/^(A|\+|Anode)$/i.test(q.name))
const cathode = (p:Part)=>p.pins.find(q=>/^(C|K|-|Cathode)$/i.test(q.name))
function ohms(p:Part) {
  const v = (p.value ?? '').replace(/\s/g,'').toUpperCase().replace(/[ΩR]$/,'')
  const embedded = /^(\d+)K(\d*)$/.exec(v)
  return embedded ? Number(embedded[1]+'.'+embedded[2])*1000 :
    /^\d+(\.\d+)?K$/.test(v) ? Number(v.slice(0,-1))*1000 : Number(v)
}

export function checks(c:Circuit) {
  const {net,names,select} = c
  const chip = select(p=>['PA5','PA13','PA14','BOOT0','NRST'].every(n=>p.pins.some(q=>pinName(q)===n)) &&
    p.pins.filter(rail).length>=8)[0]
  const u = chip ? ref(chip) : '主控'
  const io = chip?.pins ?? []
  const signal = (name:string)=>net(io.find(p=>pinName(p)===name))
  const high = (n:Net)=>names(n).some(x=>supply.includes(x))
  const low = (n:Net)=>names(n).includes('GND')
  const on = (n:Net)=>(x:Net)=>!!n && n===x
  const touches = (p:Part,n:Net)=>p.pins.some(q=>on(n)(net(q)))
  const reaches = (p:Part,test:(n:Net)=>boolean)=>p.pins.some(q=>test(net(q)))
  const short = (p:Part)=>!!net(p.pins[0]) && p.pins.every(q=>net(q)===net(p.pins[0]))
  function across(n:Net,test:(x:Net)=>boolean) {
    if (!n) return []
    const ids = new Set(c.pins(n).map(q=>q.id))
    return select(p=>resistor(p) && p.pins.some(q=>ids.has(q.id))).filter(p=>reaches(p,test))
  }
  const lamps = ()=>select(lamp)

  const controllers = ()=>select(p=>/STM32/i.test(model(p)))
  const keys = ()=>select(p=>/^(SW|KEY|S\d)/i.test(ref(p)) || /TS-|按键|KEY|SWITCH/i.test(model(p)))
  const ground = (q:Pin)=>pinName(q).startsWith('VSS')
  function mcu() {
    const models = controllers()
    const ok = models.filter(p=>/STM32F103C8T6(?![A-Z0-9])/i.test(model(p)))
    if (ok.length>1) return problem('dup_mcu',ok.map(ref).join('、')+' 都是主控，只留一颗 STM32F103C8T6。',...ok)
    if (ok.length) return pass
    return models.length ? problem('wrong_mcu',models.map(ref).join('、')+' 型号不同，请换成 STM32F103C8T6。',...models)
      : missing('还没找到主控，试试搜索 STM32F103C8T6。')
  }
  function power() {
    const v = names(c.named('GND')).find(x=>supply.includes(x))
    if (v) return problem('power_short',v+' 和 GND 连在了一起，请断开两者之间的导线。',...c.path(v,'GND'))
    const open = []
    const used = new Set<Net>()
    for (const q of io.filter(rail)) {
      const name = q.name
      const n = net(q)
      if (high(n)) used.add(n)
      const gnd = ground(q)
      if (gnd ? low(n) : high(n)) continue
      const target = gnd ? 'GND' : '3V3'
      if (gnd ? high(n) : low(n)) return problem('power_swapped',u+' 的 '+name+' 接反了，请接到 '+target+'。',chip!)
      if (names(n).length) return problem('power_name',u+' 的 '+name+' 接到了 '+names(n).join('、')+'，请把电源名改成 '+target+'。',chip!)
      open.push(name)
    }
    // 3V3 和 VDD 看着都是电源，名字不同就没有连在一起。
    if (used.size>1) return problem('power_split',u+' 的电源脚分别接到了 '+[...used].flatMap(names).join('、')+'，它们没有连在一起，请统一叫 3V3。',chip!)
    return open.length ? missing(u+' 的 '+open.join('、')+' 还没接好，VSS 系列接 GND，其余接 3V3。') : pass
  }
  function decoupling() {
    const caps = select(small)
    const bad = caps.find(short)
    if (bad) return problem('cap_short',ref(bad)+' 两脚连在一起了，请一脚接 3V3，另一脚接 GND。',bad)
    const count = caps.filter(p=>reaches(p,high) && reaches(p,low)).length
    return count>=3 ? pass : missing('3V3 和 GND 之间还差 '+(3-count)+' 个 100 nF 电容。')
  }
  function direct(d:Part,...nets:Net[]) {
    for (const n of nets) {
      const r = across(n,on(n)).find(short)
      if (r) return problem('bypass',ref(d)+' 这边还有一条线绕过了 '+ref(r)+'，把它删掉，电流才会经过电阻。',...c.path(r.pins[0]!,r.pins[1]!),r)
    }
    const source = io.find(q=>/^P[A-Z]\d+$/.test(pinName(q)) && on(nets[0]!)(net(q)))
    const from = source ? u+' 的 '+pinName(source) : '电源'
    return problem('led_direct',ref(d)+' 正极直接接到了 '+from+'，请给灯串入 680 Ω 电阻。',d)
  }
  function limit(d:Part,rs:Part[]) {
    const value = 1/rs.reduce((sum,r)=>sum+1/ohms(r),0)
    return value>=330 && value<=1000 ? pass : problem('r_value',ref(d)+' 的 '+rs.map(ref).join('、')+' 等效阻值应在 330 到 1000 Ω 之间，试试单颗 680 Ω。',...rs)
  }
  function led(d:Part,mode:'led'|'resistor'|'global'):Result {
    const a = anode(d), k = cathode(d)
    const id = ref(d)
    if (!a || !k) return missing(id+' 看不出这颗灯的正负极，换一颗标了 A 和 K 的试试')
    const x = net(a), y = net(k)
    if (on(x)(y)) return problem('led_short',id+' 正负极连在一起了，请断开两脚间的连线。',d)
    if (low(x) || high(y)) return problem('led_reversed',id+' 接反了，正极朝向供电端，负极朝向地。',d)
    if (mode==='global') {
      const drive = (n:Net)=>high(n) || low(n) || io.some(q=>/^P[A-Z]\d+$/.test(pinName(q)) && on(n)(net(q)))
      if (drive(x) && drive(y)) return direct(d,x,y)
      if (across(x,low).length || across(y,high).length)
        return problem('led_reversed',id+' 的限流支路方向反了，请检查正负极。',d)
      const rs = drive(y) ? across(x,n=>n!==y && drive(n)) : drive(x) ? across(y,n=>n!==x && drive(n)) : []
      return rs.length ? limit(d,rs) : missing(id+' 支路断开，请检查正极、负极和串联电阻的两脚。')
    }
    if (high(x)) return problem('led_power',id+' 正极直接接了 3V3，请改接 '+u+' 的 PA5 限流支路。',d)
    if (mode==='resistor') {
      const pa5 = signal('PA5')
      if (on(pa5)(x)) return direct(d,x)
      const rs = across(x,on(pa5))
      if (!rs.length) {
        for (const r of across(x,n=>n!==x)) {
          const q = io.find(q=>net(q)!==x && touches(r,net(q)))
          if (q) return problem('wrong_pin',id+' 正极经 '+ref(r)+' 接到了 '+u+' 的 '+pinName(q)+'，请改接 PA5。',r,d)
        }
        return missing('请在 '+u+' 的 PA5 和 '+id+' 正极之间串入限流电阻。')
      }
      const result = limit(d,rs)
      if (result.status!=='pass') return result
    }
    return low(y) ? pass : missing(id+' 负极还要接到 GND。')
  }
  const pullDown = (p:Part)=>ohms(p)>=1000 && ohms(p)<=100000
  function boot0() {
    const n = signal('BOOT0')
    const bad = across(n,on(n)).find(short)
    if (bad) return problem('r_short',ref(bad)+' 两脚都接在 '+u+' 的 BOOT0 上，请把一端改接 GND。',bad)
    const down = across(n,low)
    if (high(n) || !low(n) && !down.length && across(n,high).length)
      return problem('boot0_high',u+' 的 BOOT0 被拉高了，请改为接地或用 10 kΩ 下拉。',chip!)
    return low(n) || down.some(pullDown) ? pass :
      missing(u+' 的 BOOT0 需要直接接地或经 1 到 100 kΩ 电阻接地。')
  }
  function reset() {
    const n = signal('NRST')
    if (low(n)) return problem('nrst_low',u+' 的 NRST 直接接地，芯片会一直处在复位状态。',chip!)
    const switches = keys().filter(p=>touches(p,n))
    const bad = switches.find(p=>reaches(p,high))
    if (bad) return problem('key_high',ref(bad)+' 把 '+u+' 的 NRST 接到了 3V3，请把电源端改接 GND。',bad)
    const need = []
    if (!switches.some(p=>reaches(p,low))) need.push('按键')
    if (!select(small).some(p=>touches(p,n) && reaches(p,low))) need.push('100 nF 电容')
    return need.length ? missing(u+' 的 NRST 和 GND 之间还缺'+need.join('和')+'。') : pass
  }
  function connector() {
    const required = [high,low,on(signal('PA13')),on(signal('PA14'))]
    const candidates = select(p=>/^(J|H|P\d|CN)/i.test(ref(p)))
    return candidates.map(part=>{
      const pins = required.map(test=>part.pins.find(q=>test(net(q))))
      const connected = pins.map((q,i)=>!!q && pins.indexOf(q)===i)
      return {part,connected,count:connected.filter(Boolean).length}
    }).sort((a,b)=>b.count-a.count)[0]
  }
  function swd() {
    const a = signal('PA13'), b = signal('PA14')
    if (on(a)(b) || [a,b].some(n=>low(n)||high(n))) return problem('swd_short',u+' 的 PA13、PA14 不能互连或直接接电源、地。',chip!)
    if (names(a).includes('SWCLK') || names(b).includes('SWDIO'))
      return problem('swd_swapped',u+' 的下载信号接反了，PA13 接 SWDIO，PA14 接 SWCLK。',chip!)
    const best = connector()
    if (best?.count===4) return pass
    const labels = ['3V3','GND','PA13（SWDIO）','PA14（SWCLK）']
    const need = labels.filter((_,i)=>!best?.connected[i])
    return missing((best ? ref(best.part) : '下载口')+' 还缺 '+need.join('、')+'，请把四条线接到同一接插件的不同引脚。')
  }
  return {chip,u,io,controllers,keys,ground,connector,pullDown,signal,high,low,on,touches,reaches,across,lamps,mcu,power,decoupling,led,boot0,reset,swd}
}

export {anode,cap,cathode,model,ohms,pinName,rail,ref,resistor,small,supply}
export const unknownChip = '认不出主控的引脚，请从元件库换一颗 STM32F103C8T6（立创编号 C8734）。'
export function checkGoal(goal:typeof goals[number],c:Circuit,check=checks(c)):Result {
  if (!check.chip && !['mcu','decoupling','led'].includes(goal)) return missing(unknownChip)
  if (goal!=='led' && goal!=='resistor') return check[goal]()
  const results = check.lamps().map(d=>check.led(d,goal))
  return results.find(r=>r.status==='problem') ?? results.find(r=>r.status==='pass') ??
    results[0] ?? missing('还没找到 LED，请看看灯的型号和位号。')
}
