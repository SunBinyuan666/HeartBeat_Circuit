import {bounds,mm,type Point,type RawBoard,type RawPart} from '../pcb/board.ts'
import type {Design} from './model.ts'

// 按 knowledge/pcb_layout 的规则给画好的板子做体检。规则检查管「能不能做」，这里管「做得好不好」，不拦着导出。
// ok 为 null 表示程序只能给出数字，合不合适要用户自己对。
export type Review={rule:string;title:string;ok:boolean|null;message:string;refs:string[]}
type Box=[number,number,number,number]
type Line={x1:number;y1:number;x2:number;y2:number}

// 单位 mil。near 是第 1 课就在用的 3 mm，clock 是自己定的 10 mm，资料都只写「靠近」；其余数值来自资料。
export const want={near:3/0.0254,clock:10/0.0254,clockEdge:10/0.0254,plug:1.5/0.0254,edge:40,hole:1/0.0254,fence:200,perAmp:20}
const gap=(a:Box,b:Box)=>Math.max(a[0]-b[2],b[0]-a[2],a[1]-b[3],b[1]-a[3])
const far=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y)
const size=(mil:number)=>mm(mil).toFixed(1)+' mm'
export function toLine(p:Point,t:Line) {
  const dx=t.x2-t.x1,dy=t.y2-t.y1,long=dx*dx+dy*dy
  const k=long?Math.max(0,Math.min(1,((p.x-t.x1)*dx+(p.y-t.y1)*dy)/long)):0
  return Math.hypot(p.x-t.x1-k*dx,p.y-t.y1-k*dy)
}
const toPad=(p:Point,q:Point & {w:number;h:number})=>
  Math.hypot(Math.max(0,Math.abs(p.x-q.x)-q.w/2),Math.max(0,Math.abs(p.y-q.y)-q.h/2))
// 线段有没有穿过方框：逐边裁剪，剩下一截就是穿过。
export function crosses({x1,y1,x2,y2}:Line,[l,b,r,t]:Box) {
  let from=0,to=1
  for (const [d,low,high] of [[x2-x1,l-x1,r-x1],[y2-y1,b-y1,t-y1]] as const) {
    if (!d) {if (low>=0 || high<=0) return false;continue}
    from=Math.max(from,Math.min(low/d,high/d)); to=Math.min(to,Math.max(low/d,high/d))
  }
  return to>from
}

// 芯片真正取电的引脚。接到电源的复位脚、使能脚不算，它们不用电容。
const supplyPin=/^(A|D)?V(CC|DD|BAT|IN|OUT|M|S|P)?(A|IO)?\d*(_.*)?$|^V\+$/i
const chips=['ic','mcu','regulator','sensor','module']
const scale:Record<string,number>={p:1e-12,n:1e-9}
const farad=(text:string)=>{
  const m=text.match(/(\d+(?:\.\d+)?)\s*([pnuµμ])F/i)
  return m?Number(m[1])*(scale[m[2]!.toLowerCase()] ?? 1e-6):0
}
export type Supply={ref:string;pins:string[];name:string;net:string;caps:{ref:string;pin:string;value:number}[]}
// 每个电源脚和能给它去耦的电容。稳压芯片的同名脚连着散热片，算一个。
export function supplies(d:Design):Supply[] {
  const net=new Map(d.nets.flatMap(n=>n.pins.map(p=>[p,n] as const)))
  const caps=d.parts.filter(p=>p.kind==='capacitor').flatMap(p=>{
    const pins=p.device.pins.map(q=>({pin:q.number,net:net.get(p.ref+'.'+q.number)}))
    const hot=pins.find(q=>q.net?.kind==='power')
    return hot && pins.some(q=>q.net?.kind==='ground')?[{ref:p.ref,pin:hot.pin,net:hot.net!.name,value:farad(p.spec) || farad(p.device.name)}]:[]
  })
  return d.parts.filter(p=>chips.includes(p.kind)).flatMap(p=>{
    const found:Supply[]=[]
    for (const {number,name} of p.device.pins) {
      const on=net.get(p.ref+'.'+number)
      if (on?.kind!=='power' || !supplyPin.test(name)) continue
      const same=p.kind==='regulator' && found.find(s=>s.net===on.name)
      if (same) same.pins.push(number)
      else found.push({ref:p.ref,pins:[number],name,net:on.name,caps:caps.filter(c=>c.net===on.name)})
    }
    return found
  })
}
// 晶振身下、焊盘之间的那一块，别的线不能穿过去。
export function clockZone(part:RawPart):Box|undefined {
  const [l,b,r,t]=part.box,wide=r-l>t-b
  const along=part.pads.map(p=>wide?[p.x-p.w/2,p.x+p.w/2]:[p.y-p.h/2,p.y+p.h/2])
  const mid=wide?(l+r)/2:(b+t)/2
  const from=Math.max(...along.filter(([,end])=>end!<=mid).map(([,end])=>end!))+10
  const to=Math.min(...along.filter(([start])=>start!>=mid).map(([start])=>start!))-10
  if (!(to-from>20)) return
  return wide?[from,b,to,t]:[l,from,r,to]
}

export function review(d:Design,raw:RawBoard):Review[] {
  const rows:Review[]=[],{left,top,width,height}=bounds(raw)
  const add=(rule:string,title:string,ok:boolean|null,message:string,refs:string[]=[])=>rows.push({rule,title,ok,message,refs:[...new Set(refs)]})
  const part=(ref:string)=>raw.parts.find(p=>p.ref===ref)
  const kind=new Map(d.parts.map(p=>[p.ref,p.kind]))
  const netKind=new Map(d.nets.map(n=>[n.name,n.kind])),ground=d.nets.find(n=>n.kind==='ground')?.name ?? 'GND'
  const edge=(b:Box)=>Math.min(b[0]-left,left+width-b[2],top-b[3],b[1]-top+height)
  const around=(t:Line)=>Math.min(...[[t.x1,t.y1],[t.x2,t.y2]].map(([x,y])=>edge([x!,y!,x!,y!])))

  const pins=supplies(d).map(s=>{
    const at=part(s.ref)?.pads.filter(q=>s.pins.includes(q.number)) ?? []
    const caps=s.caps.flatMap(c=>{
      const pads=part(c.ref)?.pads.filter(q=>q.number===c.pin) ?? []
      return at.length && pads.length?[{...c,far:Math.min(...at.flatMap(a=>pads.map(b=>far(a,b))))}]:[]
    }).sort((a,b)=>a.far-b.far)
    return {...s,caps}
  })
  if (pins.length) {
    const bad=pins.filter(p=>!(p.caps[0] && p.caps[0].far<want.near+2)),worst=bad.sort((a,b)=>(b.caps[0]?.far ?? 1e9)-(a.caps[0]?.far ?? 1e9))[0]
    add('PLC-014','去耦电容贴着电源脚',!bad.length,worst
      ?worst.ref+' 的 '+worst.name+' 脚'+(worst.caps[0]?'离最近的电容 '+worst.caps[0].ref+' 有 '+size(worst.caps[0].far)+'，最好在 3 mm 以内。':'旁边没有去耦电容。')
      :pins.length+' 个电源脚旁都有电容，最远 '+size(Math.max(...pins.map(p=>p.caps[0]!.far)))+'。',
      (bad.length?bad:pins).flatMap(p=>[p.ref,...p.caps.slice(0,1).map(c=>c.ref)]))
    // 一大一小两颗都在跟前时才比先后。
    const pairs=pins.filter(p=>kind.get(p.ref)==='regulator').flatMap(p=>{
      const close=p.caps.filter(c=>c.value && c.far<=want.near*2)
      const small=Math.min(...close.map(c=>c.value))
      return close.some(c=>c.value>small)?[{p,close,ok:close[0]!.value===small}]:[]
    })
    const swapped=pairs.find(p=>!p.ok)
    if (pairs.length) add('PLC-013','小电容比大电容更靠近引脚',!swapped,swapped
      ?swapped.p.ref+' 的 '+swapped.p.name+' 脚旁，容量大的 '+swapped.close[0]!.ref+' 反而更近，小的应该紧挨引脚。'
      :'稳压芯片旁的电容，小的都紧挨引脚。',pairs.filter(p=>!swapped || !p.ok).flatMap(({p,close})=>[p.ref,...close.map(c=>c.ref)]))
  }

  for (const c of d.parts.filter(p=>p.kind==='crystal')) {
    const own=part(c.ref)
    if (!own) continue
    const nets=own.pads.flatMap(p=>p.net && netKind.get(p.net)!=='ground'?[p.net]:[])
    const chip=raw.parts.find(p=>['mcu','ic','module'].includes(kind.get(p.ref) ?? '') && p.pads.some(q=>q.net && nets.includes(q.net)))
    if (chip) {
      const long=Math.max(...own.pads.filter(p=>p.net && nets.includes(p.net)).map(p=>Math.min(...chip.pads.filter(q=>q.net===p.net).map(q=>far(p,q)),Infinity)).filter(Number.isFinite))
      const holes=raw.vias.filter(v=>nets.includes(v.net)).length
      const ok=long<=want.clock && !holes
      add('PLC-023','晶振紧靠芯片，走线不打孔',ok,c.ref+' 离 '+chip.ref+' 的时钟脚 '+size(long)+(holes?'，走线打了 '+holes+' 个过孔，最好不换面。':'，走线没有打孔。'),[c.ref,chip.ref])
    }
    const rim=edge(own.box)
    add('PLC-024','晶振离板边 10 mm 以上',rim>=want.clockEdge?true:null,c.ref+' 离最近的板边 '+size(rim)+(rim>=want.clockEdge?'。':'，板子小时做不到很常见，别让它挨着接口就行。'),[c.ref])
    const zone=clockZone(own) ?? own.box
    const under=[...new Set(raw.tracks.filter(t=>!nets.includes(t.net) && t.net!==ground && crosses(t,zone)).map(t=>t.net))]
    add('RTE-041','晶振身下没有别的线',!under.length,under.length?c.ref+' 下面穿过了 '+under.join('、')+'。':c.ref+' 下面各层都没有别的走线。',[c.ref])
  }

  const plugs=raw.parts.filter(p=>kind.get(p.ref)==='connector')
  if (plugs.length) {
    const tight=plugs.flatMap(p=>raw.parts.filter(q=>q!==p && !plugs.includes(q)).map(q=>({p,q,d:gap(p.box,q.box)}))).sort((a,b)=>a.d-b.d)
    const bad=tight.filter(t=>t.d<want.plug-5),t=tight[0]
    if (t) add('PLC-009','接口旁边留出焊接和插拔的空间',!bad.length,
      t.p.ref+' 和 '+t.q.ref+' 最近，隔 '+size(Math.max(0,t.d))+(bad.length?'，最好留 1.5 mm。':'。'),(bad.length?bad:[t]).flatMap(t=>[t.p.ref,t.q.ref]))
  }

  const power=raw.tracks.filter(t=>['power','load'].includes(netKind.get(t.net) ?? ''))
  if (power.length) {
    const t=power.reduce((a,b)=>b.width<a.width?b:a)
    add('RTE-001','电源线够不够粗',null,'最窄的一段在 '+t.net+'，宽 '+mm(t.width).toFixed(2)+' mm，按常用的经验大约能走 '
      +(t.width/want.perAmp).toFixed(2)+' A。用电超过这个数就要加粗。',[])
  }
  const lines=raw.tracks.filter(t=>t.net!==ground)
  if (lines.length) {
    // 从板边接口的焊盘出来的那一截躲不开，不算。
    const pads=plugs.flatMap(p=>p.pads)
    const out=lines.filter(t=>around(t)-t.width/2<want.edge-3 && !pads.some(q=>[[t.x1,t.y1],[t.x2,t.y2]].some(([x,y])=>far(q,{x:x!,y:y!})<150)))
    add('RTE-013','信号线离板边 1 mm 以上',!out.length,out.length
      ?out.length+' 段线离板边太近，最近的是 '+out.reduce((a,b)=>around(b)<around(a)?b:a).net+'，只有 '+size(Math.min(...out.map(t=>around(t)-t.width/2)))+'。'
      :'除了接口自己的引线，都离板边 1 mm 以上。')
    if (raw.holes.length) {
      const near=Math.min(...raw.holes.flatMap(h=>lines.map(t=>toLine(h,t)-h.d/2-t.width/2)))
      add('RTE-014','走线离安装孔 1 mm 以上',near>=want.hole-1,'最近的一根离孔边 '+size(near)+(near>=want.hole-1?'。':'，拧螺丝时可能压到。'))
    }
    // 拐点落在焊盘里的看不见，不算。
    const all=raw.parts.flatMap(p=>p.pads)
    const sharp=corners(lines,all)
    add('RTE-017','拐弯用 45° 斜线',!sharp.length,sharp.length
      ?sharp.length+' 处拐弯是直角或更尖，在 '+[...new Set(sharp)].slice(0,3).join('、')+' 上。':'没有直角和锐角的拐弯。')
  }
  if (raw.vias.length) {
    // 芯片肚子下的大焊盘就该打散热过孔（RTE-035），不算。
    const inside=raw.parts.filter(p=>p.pads.some(q=>q.hole==null && Math.min(q.w,q.h)<80 && raw.vias.some(v=>toPad(v,q)<(v.d ?? 24)/2)))
    add('RTE-026','过孔不打在焊盘上',!inside.length,inside.length?inside.map(p=>p.ref).join('、')+' 的焊盘上有过孔，焊锡会流走。':raw.vias.length+' 个过孔都避开了焊盘。',inside.map(p=>p.ref))
  }
  const earth=raw.vias.filter(v=>v.net===ground)
  if (earth.length) {
    const alone=raw.parts.filter(p=>p.pads.some(q=>q.net===ground && q.hole==null && Math.min(...earth.map(v=>toPad(v,q)))>100))
    add('RTE-031','每个地脚旁有地过孔',!alone.length,alone.length?alone.map(p=>p.ref).join('、')+' 的地脚离地过孔超过 2.5 mm。':'贴片元件的地脚旁都有地过孔。',alone.map(p=>p.ref))
    const open=fence(raw,earth)
    add('RTE-039','板边有一圈地过孔',open<=want.fence*1.5,'沿板边走一圈，相邻地过孔最多隔 '+size(open)+(open<=want.fence*1.5?'。':'，资料建议不超过 5 mm，被接口挡住的地方可以不打。'))
  }
  return rows
}
// 一个拐点上刚好接着两段线时，看它们的夹角。分叉处不算。
function corners(tracks:RawBoard['tracks'],pads:RawPart['pads']) {
  const ends=new Map<string,{net:string;x:number;y:number;width:number}[]>()
  for (const t of tracks) for (const [x,y,u,v] of [[t.x1,t.y1,t.x2,t.y2],[t.x2,t.y2,t.x1,t.y1]] as const) {
    if (pads.some(q=>toPad({x,y},q)===0)) continue
    const key=[t.net,t.layer,Math.round(x),Math.round(y)].join()
    ends.set(key,[...ends.get(key) ?? [],{net:t.net,x:u-x,y:v-y,width:t.width}])
  }
  return [...ends.values()].filter(e=>e.length===2).flatMap(([a,b])=>{
    const long=Math.hypot(a!.x,a!.y)*Math.hypot(b!.x,b!.y)
    return long && (a!.x*b!.x+a!.y*b!.y)/long>-0.1?[a!.net]:[]
  })
}
// 把靠边的地过孔按走到的位置排成一圈，找最大的空当。
function fence(raw:RawBoard,vias:Point[]) {
  const {left,top,width,height}=bounds(raw),round=2*(width+height)
  const spots=vias.flatMap(v=>{
    const x=v.x-left,y=top-v.y,d=[y,width-x,height-y,x],k=d.indexOf(Math.min(...d))
    return d[k]!>150?[]:[[x,width+y,width+height+width-x,2*width+height+height-y][k]!]
  }).sort((a,b)=>a-b)
  return spots.length?Math.max(...spots.map((s,i)=>(spots[i+1] ?? spots[0]!+round)-s)):round
}
