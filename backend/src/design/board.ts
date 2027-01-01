import {setTimeout as delay} from 'node:timers/promises'
import {bounds,mm,placed,same,type RawBoard} from '../pcb/board.ts'
import {drcIssues} from '../pcb/check.ts'
import type {Execute} from '../pcb/scripts.ts'
import type {PcbIssue} from '../pcb/types.ts'
import {fine,groundVias} from './ground.ts'
import {layout,limits,type Layout} from './layout.ts'
import type {Design} from './model.ts'
import {clockZone} from './review.ts'

export type BoardStage='import'|'place'|'route'|'pour'|'check'
export type BoardEvent={stage:BoardStage;block?:string;refs:string[];raw:RawBoard;again?:boolean;issues?:PcbIssue[]}
export type BoardResult={ok:boolean;raw:RawBoard;layout?:Layout;issues:PcbIssue[]}
const order:BoardStage[]=['import','place','route','pour','check']

// 逐项核对电路板和设计。嘉立创的规则检查只管线距和断线，用途上的要求由这里查。
export function inspectBoard(d:Design,raw:RawBoard,stage:BoardStage='check') {
  const issues:PcbIssue[]=[],upTo=order.indexOf(stage)
  const add=(id:string,title:string,message:string,...refs:string[])=>issues.push({id:[id,...refs].join(':'),title,message,refs})
  const net=new Map(d.nets.flatMap(n=>n.pins.map(p=>[p,n.name] as const)))
  for (const p of d.parts) {
    const found=raw.parts.filter(q=>q.ref===p.ref),q=found[0]
    if (!q || found.length>1) {add('net','与原理图不一致',p.ref+' 缺失或位号重复，请重新导入原理图。',p.ref);continue}
    if (q.supplier && q.supplier!==p.device.lcsc) add('net','与原理图不一致',p.ref+' 的型号和设计不同。',p.ref)
    for (const {number} of p.device.pins) {
      const pads=q.pads.filter(a=>a.number===number),want=net.get(p.ref+'.'+number) ?? null
      const wrong=pads.find(a=>(a.net?.toUpperCase() ?? null)!==want)
      if (!pads.length || wrong) {
        add('net','与原理图不一致',p.ref+' 的 '+number+' 脚应接 '+(want ?? '空脚')+'，读到 '+(wrong?.net || (pads.length?'未连接':'没有这个焊盘'))+'。',p.ref)
        break
      }
    }
  }
  for (const p of raw.parts) if (!d.parts.some(q=>q.ref===p.ref)) add('net','多了元件',p.ref+' 不在设计里。',p.ref)
  if (!raw.outlines.length) add('outline','没有板框','请画好闭合的板框。')
  if (upTo>=1) {
    const {left,top,width,height}=bounds(raw),diagonal=Math.hypot(width,height)
    const edges=(p:RawBoard['parts'][number])=>Math.min(p.box[0]-left,left+width-p.box[2],top-p.box[3],p.box[1]-top+height)
    const between=(a:RawBoard['parts'][number],b:RawBoard['parts'][number])=>
      Math.max(a.box[0]-b.box[2],b.box[0]-a.box[2],a.box[1]-b.box[3],b.box[1]-a.box[3])
    for (const [i,p] of raw.parts.entries()) {
      if (edges(p)<-1) add('outside','元件超出板框',p.ref+' 要整个放在板框里。',p.ref)
      for (const q of raw.parts.slice(0,i)) if (between(p,q)<0) add('overlap','元件重叠',p.ref+' 和 '+q.ref+' 要分开。',p.ref,q.ref)
      const plug=d.parts.find(q=>q.ref===p.ref)?.kind==='connector'
      if (plug && edges(p)>limits.edge) add('edge','接口离板边太远',p.ref+' 离板边 '+mm(edges(p)).toFixed(1)+' mm，线不好插。',p.ref)
    }
    const part=(ref:string)=>raw.parts.find(p=>p.ref===ref)
    for (const {ref,to,why} of d.layout.near) {
      const a=part(ref),b=part(to)
      if (a && b && between(a,b)>limits.near) add('near','离得太远',ref+' 离 '+to+' '+mm(between(a,b)).toFixed(1)+' mm：'+why,ref,to)
    }
    for (const {ref,from,why} of d.layout.apart) {
      const a=part(ref),b=part(from)
      if (a && b && between(a,b)<limits.apart(diagonal)) add('apart','离得太近',ref+' 和 '+from+' 只隔 '+mm(Math.max(0,between(a,b))).toFixed(1)+' mm：'+why,ref,from)
    }
  }
  if (upTo>=2) {
    if (raw.rats.length) {
      const nets=[...new Set(raw.rats.map(r=>r.net))]
      add('rats','还有飞线',raw.rats.length+' 条没有连上：'+nets.join('、'),...raw.parts.filter(p=>p.pads.some(q=>q.net && nets.includes(q.net))).map(p=>p.ref))
    }
    // 平时线宽不低于 0.25 mm。引脚很密的芯片旁边布线器要把线收窄才出得来，放宽到 0.127 mm：
    // 嘉立创双面板最细能做 0.10 mm（jlcpcb.com/capabilities，2027-01 查）。电源线只许短短一截。
    const dense=fine(raw),thin=raw.tracks.filter(t=>t.width<(dense?4.9:9.5))
    if (thin.length) add('width','走线过细',thin.length+' 段走线不到 '+(dense?'0.127':'0.25')+' mm，请加宽。')
    if (dense) for (const n of d.nets.filter(n=>n.kind==='power' || n.kind==='load')) {
      const long=raw.tracks.filter(t=>t.net===n.name && t.width<9.5).reduce((s,t)=>s+Math.hypot(t.x2-t.x1,t.y2-t.y1),0)
      if (long>neck) add('neck','电源线收窄太长',n.name+' 有 '+mm(long).toFixed(1)+' mm 不到 0.25 mm，请加宽。')
    }
  }
  if (upTo>=3) for (const layer of [1,2]) if (!raw.pours.some(p=>p.layer===layer && p.net===ground(d)))
    add('pour'+layer,'缺少地铜',(layer===1?'正面':'背面')+' 还没有铺地铜。')
  return issues
}
// 一条电源线上收窄的部分加起来最多 8 mm。
const neck=8/0.0254
const ground=(d:Design)=>d.nets.find(n=>n.kind==='ground')?.name ?? 'GND'

// 从空白 PCB 做到检查通过。板上已有别的东西时不动手，免得盖掉用户画的。
export async function makeBoard(d:Design,projectId:string,execute:Execute,{signal,onEvent,pause=600}:
  {signal?:AbortSignal;onEvent?:(e:BoardEvent)=>void;pause?:number}={}):Promise<BoardResult> {
  let raw=(await execute(projectId,{kind:'read'},undefined,signal)).raw
  if (raw.parts.length || raw.tracks.length || raw.outlines.length || raw.pours.length || raw.vias.length)
    throw Error('这个 PCB 上已经有内容，请换一个空白工程。')
  const stop=(stage:BoardStage)=>inspectBoard(d,raw,stage)
  const tell=(stage:BoardStage,refs:string[]=[],block?:string)=>onEvent?.({stage,refs,block,raw})
  const run=async(op:Parameters<Execute>[1])=>{
    signal?.throwIfAborted()
    return execute(projectId,op,raw,signal)
  }
  tell('import')
  // 先导入才知道封装多大，板框等摆放算完再画。
  raw=(await run({kind:'board',importParts:true,frame:false,holes:[],keep:[]})).raw
  const wrong=stop('import').filter(i=>!i.id.startsWith('outline'))
  if (wrong.length) return {ok:false,raw,issues:wrong}
  const plan=await layout(d,raw,signal),size={width:plan.width,height:plan.height}
  raw=(await run({kind:'board',importParts:false,frame:true,holes:plan.holes,keep:[],size})).raw
  for (const {block,moves} of plan.groups) {
    const refs=moves.map(m=>m.ref)
    tell('place',refs,block)
    raw=(await run({kind:'place',moves})).raw
    if (!moves.every(m=>placed(raw,m))) throw Error(refs.join('、')+' 没有摆到位，请检查电路板。')
    tell('place',refs,block)
    await delay(pause,undefined,{signal})
  }
  let issues=stop('place')
  if (issues.length) return {ok:false,raw,layout:plan,issues}
  const zones=d.parts.filter(p=>p.kind==='crystal').flatMap(({ref})=>{
    const part=raw.parts.find(p=>p.ref===ref),box=part && clockZone(part)
    return box?[{name:ref+' 下方不走线',box}]:[]
  })
  if (zones.length) raw=(await run({kind:'keepout',zones})).raw
  const net=ground(d),bare=raw
  const wide=d.nets.filter(n=>n.kind!=='signal' && n.name!==net).map(n=>n.name)
  // 布线器每次结果不同，没布通或规则没过就退回摆好的样子再布，电源线细一档。最后一次让布线器连地也一起布。
  // back 是走背面的代价：线尽量走正面，背面的地铜才不会被切碎，切断了就再加大。
  for (const [widths,back] of [[[40,25,15,10],2],[[25,15,10],4],[[25,15,10],0]] as const) {
    // 头一次让线离板边 1 mm（RTE-013），布不通就不强求，先保证连得上。
    const first=raw===bare
    if (!first) raw=(await run({kind:'undo',target:bare})).raw
    onEvent?.({stage:'route',refs:[],raw,again:widths[0]<40,issues})
    if (back) raw=(await run({kind:'ground',net,...groundVias(raw,net,size,'pins')})).raw
    raw=(await run(back?{kind:'route',config:{keepExisting:true,layers:[{id:1,cost:1},{id:2,cost:back}],skipNets:[net],rules:{clearance:8,padClearance:8,...(first && {edge:42})},
      classes:[{name:'power',nets:wide,widths,priority:5},{name:'sig',nets:['*'],width:fine(raw)?8:10}]}}
      :{kind:'route',power:[...wide,net],widths:[...widths]})).raw
    tell('pour')
    raw=(await run({kind:'ground',net,...groundVias(raw,net,size,'stitch')})).raw
    const routed=raw
    raw=(await run({kind:'pour',size,net})).raw
    issues=stop('pour')
    // 别的线都好了，只剩几个地脚被围住、铺铜流不进去：信号线不动，单独给地补几根线再铺，不用整板重来。
    if (issues.length && issues.every(i=>i.id.startsWith('rats')) && raw.rats.every(r=>r.net===net)) {
      onEvent?.({stage:'route',refs:[],raw,again:true,issues})
      raw=(await run({kind:'undo',target:routed})).raw
      raw=(await run({kind:'route',config:{keepExisting:true,rules:{clearance:8,padClearance:8},classes:[{name:'power',nets:[net],widths:[15,10],priority:5},{name:'sig',nets:['*'],width:fine(raw)?8:10}]}})).raw
      tell('pour')
      raw=(await run({kind:'ground',net,...groundVias(raw,net,size,'stitch')})).raw
      raw=(await run({kind:'pour',size,net})).raw
      issues=stop('pour')
    }
    if (issues.length) continue
    tell('check')
    const before=same(raw),result=await run({kind:'drc'})
    raw=result.raw
    if (before!==same(raw)) throw Error('检查时电路板变了，请重新检查。')
    issues=drcIssues(raw,result.violations ?? [{ruleName:'DRC 没有返回结果'}])
    if (!issues.length) break
  }
  return {ok:!issues.length,raw,layout:plan,issues}
}
