import { buildCircuit, type Part, type Pin, type RawCircuit } from '../circuit.ts'
import { anode, cap, cathode, checkGoal, checks, goals, model, ohms, pinName, rail, ref, resistor, small, supply, unknownChip } from './goals.ts'

type LayoutPin = {number:string;name:string;dx:number;dy:number}
export type PinLayouts = Record<string,LayoutPin[]>
export type PlanPart = {lcsc:string;designator:string;x:number;y:number;pins:Omit<Pin,'id'>[]}
export type Plan = {pageId?:string;parts:PlanPart[];wires:{points:number[][];net:string}[];removeParts:string[];removeWires:string[]}
type Page = RawCircuit['pages'][number]
type Point = {x:number;y:number}

export const devices = {
  U1:['C8734',550,420,'STM32F103C8T6',null],
  C1:['C14663',150,150,'CC0603KRX7R9BB104','100nF'],
  C6:['C14663',200,620,'CC0603KRX7R9BB104','100nF'],
  D1:['C72044',1000,600,'19-217/R6C-AL1M2VY/3T',null],
  R1:['C23228',900,600,'0603WAF6800T5E','680Ω'],
  R2:['C25804',900,450,'0603WAF1002T5E','10kΩ'],
  SW1:['C318884',200,700,'TS-1187A-B-A-B',null],
  J2:['C124378',900,250,'B-2100S04P-A110',null]
} as const
type Device = keyof typeof devices
// 旋转 0°，按默认脚号排列。C72044 新符号的 1 脚为 A、2 脚为 C，均比放置点低 5。
const mcuPins = ('VBAT PC13-TAMPER-RTC PC14-OSC32_IN PC15-OSC32_OUT PD0-OSC_IN PD1-OSC_OUT NRST VSSA VDDA '+
  'PA0-WKUP PA1 PA2 PA3 PA4 PA5 PA6 PA7 PB0 PB1 PB2 PB10 PB11 VSS_1 VDD_1 PB12 PB13 PB14 PB15 '+
  'PA8 PA9 PA10 PA11 PA12 PA13 VSS_2 VDD_2 PA14 PA15 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 VSS_3 VDD_3').split(' ')
function offsets(key:Device):[number,number,string][] {
  switch (key) {
    case 'U1': return mcuPins.map((name,i)=>[i<24?-85:85,i<24?115-i*10:(i-24)*10-115,name])
    case 'J2': return [1,2,3,4].map(n=>[-20,25-10*n,String(n)])
    case 'SW1': return [[-20,10,'A'],[20,10,'B'],[-20,-20,'C'],[20,-20,'D']]
    case 'D1': return [[-20,-5,'A'],[20,-5,'C']]
    default: return [[-20,0,'1'],[20,0,'2']]
  }
}
const pinField = (key:Device)=>/^[RC]/.test(key) ? 'number' : 'name'
function layoutFor(key:Device,layouts:PinLayouts) {
  const defaults = offsets(key).map(([dx,dy,name],i)=>({number:String(i+1),name,dx,dy}))
  const actual = layouts[devices[key][0]]
  if (actual===undefined) return defaults
  if (!Array.isArray(actual) || actual.length!==defaults.length ||
      !actual.every(q=>q?.number && Number.isFinite(q.dx) && Number.isFinite(q.dy)) ||
      new Set(actual.map(q=>q.number)).size!==defaults.length) return
  // 电阻、电容的脚名可能为空。其余符号按脚名匹配，保留库里实际的脚号。
  const field = pinField(key)
  const byPin = new Map(actual.map(q=>[q[field],q]))
  if (defaults.every(q=>byPin.has(q[field]))) return defaults.map(q=>byPin.get(q[field])!)
}
function bounds(points:Point[]) {
  const xs = points.map(p=>p.x), ys = points.map(p=>p.y)
  return {left:Math.min(...xs),right:Math.max(...xs),bottom:Math.min(...ys),top:Math.max(...ys)}
}
const same = (q:Point,[x,y]:number[])=>q.x===x && q.y===y
const point = ([x,y]:number[])=>({x:x!,y:y!})
function vacant(page:Page,pins:Pin[],x:number,y:number) {
  // 给两侧引线和位号留空。单排排针还要算上引脚右边的本体。
  const box = bounds([...pins,{x,y}])
  const obstacles = [
    ...page.parts.filter(p=>p.pins.length).map(p=>bounds(p.pins)),
    ...page.wires.map(w=>bounds(w.points.map(point))),...page.ports.map(p=>bounds([p]))
  ]
  for (let r=0;r<=1170;r+=5) for (let dx=-r;dx<=r;dx+=5) {
    for (const dy of [r-Math.abs(dx),Math.abs(dx)-r]) {
      const l=box.left+dx-25, h=box.right+dx+25, b=box.bottom+dy-25, t=box.top+dy+25
      if (l<5 || h>1165 || b<5 || t>820) continue
      if (!obstacles.some(o=>l<o.right+25 && h>o.left-25 && b<o.top+10 && t>o.bottom-10)) return {dx,dy}
    }
  }
}
function lead(page:Page,p:Part,q:Pin) {
  const {left,right,top,bottom} = bounds(p.pins)
  // 双列主控旋转后变成上下两排，按排判断，角上的脚也朝外画。
  const vertical = top!==bottom && p.pins.every(a=>a.y===top || a.y===bottom) &&
    (p.pins.length>4 || top-bottom>right-left)
  const dx = vertical ? 0 : q.x===left ? -1 : 1
  const dy = vertical ? q.y===top ? 1 : -1 : 0
  const pins = page.parts.flatMap(part=>part.pins)
  if (pins.some(a=>a!==q && a.x===q.x && a.y===q.y)) return
  const vertices = [...pins,...page.ports,...page.wires.flatMap(w=>w.points.map(point))]
  // 未命名的直引线已有一段时，从它的外端续画，避免在原线上叠线。
  let start:Point = q
  for (const w of page.wires) {
    if (w.points.length!==2 || !w.points.some(v=>same(q,v))) continue
    const end = point(w.points.find(v=>!same(q,v)) ?? [q.x,q.y])
    const a=end.x-q.x, b=end.y-q.y
    if (a*dy===b*dx && a*dx+b*dy>0) start=end
  }
  for (const length of [20,10,15,30,40]) {
    const x=start.x+dx*length, y=start.y+dy*length
    if (x<0 || x>1170 || y<0 || y>825) continue
    if (vertices.some(v=>{
      const a=v.x-start.x, b=v.y-start.y
      return a*dy===b*dx && a*dx+b*dy>0 && a*dx+b*dy<=length
    })) continue
    return [[start.x,start.y],[x,y]]
  }
}

export function planGoal(goal:typeof goals[number],raw:RawCircuit,layouts:PinLayouts={}):{ok:true;plan:Plan}|{ok:false;message:string} {
  const original = buildCircuit(raw)
  const result = checkGoal(goal,original)
  const chip = checks(original).chip ?? original.parts.find(p=>/STM32/i.test(model(p)))
  if (!raw.pages.length) return {ok:false,message:'没有找到原理图页，请先打开练习工程。'}
  const source = raw.pages.find(p=>chip && p.parts.includes(chip)) ?? raw.pages[0]!
  const empty:Plan = {pageId:source.id,parts:[],wires:[],removeWires:[],removeParts:[]}
  if (result.status==='pass') return {ok:true,plan:empty}
  if (result.message===unknownChip) return {ok:false,message:unknownChip}
  const passed = goals.filter(g=>checkGoal(g,original).status==='pass')
  const labels = raw.pages.flatMap(p=>[...p.wires,...p.ports].map(w=>w.net))
  const spelling = (n:string)=>labels.find(x=>x?.toUpperCase()===n) ?? n
  const pending:string[][] = [[]]
  const involved = new Set<Pin>()
  const tried = new Set<string>(['[]'])
  let message = '暂时没画。'+result.message+'请检查相关引脚附近的连线后再试。'

  // 每次从原图出发，只复制将要修改的页。先试不删线，再按冲突位置逐根尝试。
  function attempt(removeWires:string[]):Plan|undefined {
    const plan:Plan = {...empty,parts:[],wires:[],removeParts:[],removeWires}
    const page:Page = {...source,parts:[...source.parts],wires:source.wires.filter(w=>!removeWires.includes(w.primitiveId))}
    const copy = {...raw,pages:raw.pages.map(p=>p===source?page:p)}
    const c = buildCircuit(copy)
    const t = checks(c)
    const current = checkGoal(goal,c)
    const targets = new Map<Pin,string>()
    const valid = ()=>{
      const after = buildCircuit(copy)
      if (![goal,...passed].every(g=>checkGoal(g,after).status==='pass')) return false
      // 端口只在有导线顶点时才生效，补线后还要查一次是否连上了异名端口。
      for (const [q,target] of targets) {
        const net = after.net(q)
        if (after.names(net).length>1) {
          message='引脚附近有不同名的网络标号，请先核对名称或挪开多余的标号。'
          return false
        }
        if (target && target!=='GND' && !supply.includes(target) &&
            after.pins(net).some(a=>t.io.includes(a) && !targets.has(a))) {
          message=target+' 已经接到了别的主控脚，请先检查网络名和连线。'
          return false
        }
      }
      // 其余引脚之间不能因补网络名而短接，也不能因删线而断开。
      const forward = new Map<string,string>(), reverse = new Map<string,string>()
      for (const q of original.parts.flatMap(p=>p.pins)) {
        if (involved.has(q) || targets.has(q)) continue
        const a=original.net(q) ?? q.id, b=after.net(q) ?? q.id
        // 拆开被错误导线短接的两个网络时，原有的两个名字应各自保留。
        const split = original.names(a).length>1 && after.names(b).length===1 &&
          original.names(a).includes(after.names(b)[0]!) && (goal==='power' || goal==='led')
        if ((!split && forward.has(a) && forward.get(a)!==b) || (reverse.has(b) && reverse.get(b)!==a)) return false
        forward.set(a,b)
        reverse.set(b,a)
      }
      return true
    }
    if (current.status==='pass') return valid() ? plan : undefined
    const suspect = current.status==='problem' ? current.primitiveIds : []
    function retry(ids:string[]) {
      const next = [...removeWires,...ids]
      const key = JSON.stringify(next.toSorted())
      if (ids.length && !tried.has(key)) {
        pending.push(next)
        tried.add(key)
      }
    }
    const wires = page.wires.filter(w=>suspect.includes(w.primitiveId)).sort((a,b)=>Number(!!a.net)-Number(!!b.net))
    for (const w of wires) retry([w.primitiveId])
    const used = new Set(c.parts.map(p=>p.designator?.toUpperCase()))
    function place(key:Device,old?:Part,slot=0) {
      const [lcsc,cx,cy,name,value] = devices[key]
      const prefix = key.replace(/\d+$/,'')
      let n = Number(key.slice(prefix.length))
      while (used.has(prefix+n)) n++
      const designator = prefix+n
      used.add(designator)
      const primitiveId = 'demo:'+designator
      let x:number=cx+slot*100, y:number=cy
      const layout = layoutFor(key,layouts)
      if (!layout) {
        message='器件库里的 '+designator+' 符号变了，暂时画不了这一步。'
        return
      }
      const pins = layout.map(({dx,dy,name,number})=>({number,name,id:primitiveId+':'+number,x:x+dx,y:y+dy}))
      let shift
      if (old) {
        if (!page.parts.includes(old)) return
        if (!removeWires.length) for (const q of old.pins) involved.add(q)
        plan.removeParts.push(old.primitiveId)
        page.parts.splice(page.parts.indexOf(old),1)
        // 同符号替换时对准原来的引脚，保留学生的接线。
        const field = pinField(key)
        const first = old.pins.find(q=>q[field]===pins[0]![field])
        if (first && pins.length===old.pins.length) {
          const dx=first.x-pins[0]!.x, dy=first.y-pins[0]!.y
          if (pins.every(q=>old.pins.some(a=>a[field]===q[field] && a.x===q.x+dx && a.y===q.y+dy))) shift={dx,dy}
        }
      }
      shift ??= vacant(page,pins,x,y)
      if (!shift) {
        message='这一页没有足够的空位，请移动一些元件或导线再试。'
        return
      }
      x+=shift.dx
      y+=shift.dy
      for (const q of pins) {q.x+=shift.dx;q.y+=shift.dy}
      plan.parts.push({lcsc,designator,x,y,pins:pins.map(({number,name,x,y})=>({number,name,x,y}))})
      const part = {primitiveId,designator,name,value,led:key==='D1',pins}
      page.parts.push(part)
      return part
    }
    const nameOf = (q:Pin)=>c.names(c.net(q))[0] ??
      page.ports.find(p=>p.x===q.x && p.y===q.y && p.net && !p.net.startsWith('$'))?.net?.toUpperCase()
    const power = t.io.filter(rail).map(nameOf).filter(n=>n && supply.includes(n))
    const high = power.sort((a,b)=>power.filter(n=>n===b).length-power.filter(n=>n===a).length)[0] ??
      supply.find(n=>c.named(n)) ?? supply.find(n=>labels.some(x=>x?.toUpperCase()===n)) ?? '3V3'
    const ground = 'GND'
    const io = (name:string)=>t.io.find(q=>pinName(q)===name)!
    function pins(p:Part,key?:'SW1'|'J2') {
      if (key) {
        const ordered = offsets(key).map(([,,name])=>p.pins.find(q=>q.name===name))
        if (ordered.every(q=>q!==undefined)) return ordered
      }
      return p.pins.toSorted((a,b)=>Number(a.number)-Number(b.number))
    }
    const local = (p:Part)=>page.parts.includes(p)
    const named = (q:Pin,n:string)=>!!c.net(q) && c.net(q)===c.named(n)
    const free = (p:Part)=>p.pins.every(q=>!c.net(q))
    function pair(p:Part,a:string,b:string) {
      const [q,r] = pins(p)
      if (named(q!,b) || named(r!,a)) [a,b]=[b,a]
      targets.set(q!,a)
      targets.set(r!,b)
    }
    function flagged(p:Part) {return suspect.includes(p.primitiveId)}
    function signal(q:Pin,fallback:string,other?:Pin) {
      const name = nameOf(q) ?? (other && !c.pins(c.net(other)).some(a=>t.io.includes(a)) && nameOf(other))
      return name && ![...supply,ground,'PA5','LED_A','NRST','BOOT0','SWDIO','SWCLK'].includes(name) ? name : fallback
    }
    const caps = page.parts.filter(cap)
    const rs = page.parts.filter(resistor)
    switch (goal) {
      case 'mcu': {
        if (current.status==='problem' && current.id==='dup_mcu') {
          const extras = page.parts.filter(p=>flagged(p) && p!==chip)
          if (extras.some(p=>!free(p) || p.primitiveId===chip?.primitiveId)) return
          for (const p of extras) {
            page.parts.splice(page.parts.indexOf(p),1)
            plan.removeParts.push(p.primitiveId)
          }
        } else if (!place('U1',page.parts.find(flagged))) return
        break
      }
      case 'power':
        for (const q of t.io.filter(rail)) targets.set(q,pinName(q).startsWith('VSS')?ground:high)
        break
      case 'decoupling': {
        const count = c.select(small).filter(p=>t.reaches(p,n=>c.names(n).some(x=>supply.includes(x))) &&
          t.reaches(p,t.low) && c.net(p.pins[0])!==c.net(p.pins[1])).length
        const available = caps.filter(p=>flagged(p) || (p.pins.some(q=>!c.net(q)) || !small(p) && /^C[123]$/i.test(ref(p))) &&
          p.pins.every(q=>!c.net(q) || named(q,high) || named(q,ground)))
          .sort((a,b)=>Number(flagged(b))-Number(flagged(a)) || Number(small(b))-Number(small(a)) || Number(free(a))-Number(free(b)))
        const need = Math.max(3-count,available.some(flagged)?1:0)
        for (let i=0;i<need;i++) {
          const old = available.shift()
          const p = old && small(old) ? old : place('C1',old,count+i)
          if (!p) return
          pair(p,high,ground)
        }
        break
      }
      case 'led':
      case 'resistor': {
        const lamps = t.lamps().filter(local)
        let d:Part|undefined = lamps.find(flagged) ?? lamps[0]
        if (!d || !anode(d) || !cathode(d)) d=place('D1',d)
        if (!d) return
        const a=anode(d)!, k=cathode(d)!
        targets.set(k,ground)
        if (goal==='led') {
          if (c.net(a) && (t.low(c.net(a)) || named(a,high) || c.net(a)===c.net(k))) targets.set(a,'')
          break
        }
        const pa=io('PA5')
        const good = (p:Part)=>ohms(p)>=330 && ohms(p)<=1000
        const old = rs.find(flagged) ?? rs.find(p=>t.touches(p,c.net(a)) || t.touches(p,c.net(pa))) ??
          rs.find(p=>good(p) && p.pins.some(q=>named(q,'PA5') || named(q,'LED_A'))) ??
          rs.find(p=>free(p) && good(p)) ?? rs.find(p=>free(p) && ref(p)==='R1')
        const r = old && good(old) ? old : place('R1',old)
        if (!r) return
        const [one,two] = pins(r)
        const reverse = named(one!,'LED_A') || named(two!,'PA5') ||
          !!c.net(a) && c.net(a)===c.net(one) || !!c.net(pa) && c.net(pa)===c.net(two)
        const drive=signal(pa,'PA5',reverse?two:one)
        const lamp=c.net(a) && c.net(a)===c.net(pa) ? 'LED_A' : signal(a,'LED_A',reverse?one:two)
        targets.set(pa,drive)
        targets.set(a,lamp)
        pair(r,drive,lamp)
        break
      }
      case 'boot0': {
        const q=io('BOOT0')
        const good = (p:Part)=>ohms(p)>=1000 && ohms(p)<=100000
        const old = rs.find(flagged) ?? rs.find(p=>t.touches(p,c.net(q)) || p.pins.some(a=>named(a,'BOOT0'))) ??
          rs.find(p=>good(p) && ref(p)==='R2' && t.reaches(p,t.low)) ??
          rs.find(p=>good(p) && p.pins.every(a=>!c.net(a) || named(a,ground))) ??
          rs.find(p=>ref(p)==='R2' && free(p))
        const boot=signal(q,'BOOT0',old?.pins.find(a=>!named(a,ground)))
        const r = old && good(old) ? old : place('R2',old)
        if (!r) return
        targets.set(q,boot)
        pair(r,boot,ground)
        break
      }
      case 'reset': {
        const q=io('NRST')
        const keys = page.parts.filter(p=>/^(SW|KEY|S\d)/i.test(ref(p)) || /TS-|按键|KEY|SWITCH/i.test(model(p)))
        const key = keys.find(p=>t.touches(p,c.net(q))) ?? keys[0] ?? place('SW1')
        if (!key || ![2,4].includes(key.pins.length)) return
        const ordered = pins(key,'SW1')
        const reset=signal(q,'NRST',ordered.find(a=>nameOf(a) && !named(a,ground)))
        const old = caps.find(p=>p.pins.some(a=>named(a,reset))) ??
          caps.find(p=>!nameOf(q) && t.touches(p,c.net(q))) ??
          caps.find(p=>small(p) && !p.pins.every(a=>c.net(a)) && p.pins.every(a=>!c.net(a) || named(a,ground)))
        const capacitor = old && small(old) ? old : place('C6',old)
        if (!capacitor) return
        targets.set(q,reset)
        if (key.pins.length===2) pair(key,reset,ground)
        else ordered.forEach((a,i)=>targets.set(a,i<2?reset:ground))
        pair(capacitor,reset,ground)
        break
      }
      case 'swd': {
        const a=io('PA13'), b=io('PA14')
        const jack = page.parts.find(p=>/^(J|H|P\d|CN)/i.test(ref(p)) && p.pins.length===4) ?? place('J2')
        if (!jack) return
        const ordered = pins(jack,'J2')
        const data=signal(a,'SWDIO',ordered[1]), clock=signal(b,'SWCLK',ordered[2])
        targets.set(a,data)
        targets.set(b,clock)
        ordered.forEach((q,i)=>targets.set(q,[high,data,clock,ground][i]!))
      }
    }
    // 替换元件后按坐标重新取网络，不能靠旧引脚编号判断。
    if (!removeWires.length) for (const q of targets.keys()) involved.add(q)
    const board = plan.parts.length ? buildCircuit(copy) : c
    const bad = new Set<Pin>()
    const missing = new Map<string,Pin>()
    for (const [q,target] of targets) {
      const net = board.net(q), names = board.names(net)
      if (net && (!target || names.length && (names.length!==1 || names[0]!==target) ||
          board.pins(net).some(a=>targets.has(a) ? targets.get(a)!==target :
            t.io.includes(a) && (!names.length || target!==high && target!==ground)))) {
        bad.add(q)
      } else if (!names.length && target) missing.set(net ?? q.id,q)
    }
    if (bad.size) {
      const conflicts = page.wires.filter(w=>w.points.some(v=>[...bad].some(q=>same(q,v))))
        .sort((a,b)=>Number(!!a.net)-Number(!!b.net))
      for (const w of conflicts) retry([w.primitiveId])
      retry(conflicts.map(w=>w.primitiveId))
      return
    }
    for (const q of missing.values()) {
      const p = page.parts.find(p=>p.pins.includes(q))
      const points = p && lead(page,p,q)
      if (!points) {
        message='引脚旁边没有安全的走线空间，请挪开附近的元件或导线再试。'
        return
      }
      const net = spelling(targets.get(q)!)
      plan.wires.push({points,net})
      page.wires.push({primitiveId:'demo-wire:'+plan.wires.length,points,net})
    }
    return valid() ? plan : undefined
  }
  for (let i=0;i<pending.length && i<64;i++) {
    const plan = attempt(pending[i]!)
    if (plan) return {ok:true,plan}
  }
  return {ok:false,message}
}
