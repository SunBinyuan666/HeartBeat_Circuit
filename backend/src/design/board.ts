import {setTimeout as delay} from 'node:timers/promises'
import {bounds,mm,placed,same,type RawBoard} from '../pcb/board.ts'
import {drcIssues} from '../pcb/check.ts'
import type {Execute} from '../pcb/scripts.ts'
import type {PcbIssue} from '../pcb/types.ts'
import {fine,groundVias,mend} from './ground.ts'
import {layout,limits,type Layout} from './layout.ts'
import type {Design} from './model.ts'
import {clockZone} from './review.ts'

export type BoardStage='import'|'place'|'route'|'pour'|'check'
export type BoardEvent={stage:BoardStage;block?:string;refs:string[];raw:RawBoard;again?:boolean;grown?:true;issues?:PcbIssue[]}
export type BoardResult={ok:boolean;raw:RawBoard;layout?:Layout;issues:PcbIssue[];hints:PcbIssue[];layers:2|4;grow:number}
const order:BoardStage[]=['import','place','route','pour','check']

// 逐项核对电路板和设计。嘉立创的规则检查只管线距和断线，用途上的要求由这里查。
export function inspectBoard(d:Design,raw:RawBoard,stage:BoardStage='check') {
  const issues:PcbIssue[]=[],upTo=order.indexOf(stage)
  const add=(id:string,title:string,message:string,...refs:string[])=>issues.push({id:[id,...refs].join(':'),title,message,refs,
    ...(['edge','near','apart'].includes(id) && {soft:true})})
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
  if (upTo>=3) {
    const gnd=ground(d),has=(layer:number,net:string)=>raw.pours.some(p=>p.layer===layer && p.net===net)
    for (const layer of [1,2]) if (!has(layer,gnd)) add('pour'+layer,'缺少地铜',(layer===1?'正面':'背面')+' 还没有铺地铜。')
    if (raw.layers===4) {
      const power=plane(d)
      if (!has(15,gnd)) add('pour15','缺少内层地平面','内层地平面（15 层）还没有铺 '+gnd+' 铜。')
      if (!has(16,power)) {
        const name=power===gnd?'内层地平面':'内层电源平面'
        add('pour16','缺少'+name,name+'（16 层）还没有铺 '+power+' 铜。')
      }
    }
  }
  return issues
}
// 除了地和电源平面，还剩这么多条以内没连上就自己补。
const few=4
// 一条电源线上收窄的部分加起来最多 8 mm。
const neck=8/0.0254
const ground=(d:Design)=>d.nets.find(n=>n.kind==='ground')?.name ?? 'GND'
const plane=(d:Design)=>d.nets.filter(n=>n.kind==='power').sort((a,b)=>b.pins.length-a.pins.length)[0]?.name ?? ground(d)

// 从空白 PCB 做到检查通过。板上已有别的东西时不动手，免得盖掉用户画的。
export async function makeBoard(d:Design,projectId:string,execute:Execute,{signal,onEvent,pause=600,layers=2,grow=1}:
  {signal?:AbortSignal;onEvent?:(e:BoardEvent)=>void;pause?:number;layers?:2|4;grow?:number}={}):Promise<BoardResult> {
  let raw=(await execute(projectId,{kind:'read'},undefined,signal)).raw
  if (raw.parts.length || raw.tracks.length || raw.outlines.length || raw.pours.length || raw.vias.length ||
    raw.holes.length || raw.strings.length || raw.extra.length || raw.images?.length)
    throw Error('这个 PCB 上已经有内容，请换一个空白工程。')
  const tell=(stage:BoardStage,refs:string[]=[],block?:string)=>onEvent?.({stage,refs,block,raw})
  const run=async(op:Parameters<Execute>[1])=>{
    signal?.throwIfAborted()
    const result=await execute(projectId,op,raw,signal)
    raw=result.raw
    return result
  }
  const net=ground(d),power=layers===4?plane(d):net,planes=[...new Set([net,power])]
  const wide=d.nets.filter(n=>n.kind!=='signal' && n.name!==net).map(n=>n.name)
  tell('import')
  // 层数不在命令组和快照的还原范围里，导入前就要定好。
  if (layers===4 || raw.layers) await run({kind:'layers',count:layers,...(layers===4 && {names:[net,power===net?net+'2':power]})})
  if ((raw.layers ?? 2)!==layers) throw Error('铜层数回读不符，请检查电路板。')
  await run({kind:'board',importParts:true,frame:false,holes:[],keep:[]})
  const imported=raw,wrong=inspectBoard(d,raw,'import').filter(i=>i.id!=='outline')
  if (wrong.length) return {ok:false,raw,issues:wrong,hints:[],layers,grow}

  async function reset(factor=1) {
    await run({kind:'undo',target:imported})
    if (factor>1) {
      grow*=factor
      onEvent?.({stage:'place',refs:[],raw,grown:true})
    }
  }
  async function place(plan:Layout) {
    const size={width:plan.width,height:plan.height}
    await run({kind:'board',importParts:false,frame:true,holes:plan.holes,keep:[],size})
    for (const {block,moves} of plan.groups) {
      const refs=moves.map(m=>m.ref)
      tell('place',refs,block)
      await run({kind:'place',moves})
      if (!moves.every(m=>placed(raw,m))) throw Error(refs.join('、')+' 没有摆到位，请检查电路板。')
      tell('place',refs,block)
      await delay(pause,undefined,{signal})
    }
    const found=inspectBoard(d,raw,'place')
    return {plan,grow,issues:found.filter(i=>!i.soft),hints:found.filter(i=>i.soft)}
  }
  let best=await place(await layout(d,raw,signal,{grow}))
  for (let i=0;i<2 && (best.issues.length || i===0 && best.hints.length);i++) {
    await reset(1.25)
    const next=await place(await layout(d,raw,signal,{grow}))
    if (next.issues.length<best.issues.length || next.issues.length===best.issues.length && next.hints.length<best.hints.length) best=next
  }
  // 旧板框和安装孔已经删掉，不能直接恢复旧快照。重放算好的坐标，再核对实板。
  if (grow!==best.grow) {
    await reset()
    grow=best.grow
    best=await place(best.plan)
  }
  if (!best.issues.length) {
    best.issues=await route(best.plan)
    if (best.issues.length) {
      await reset(1.3)
      best=await place(await layout(d,raw,signal,{grow}))
      if (!best.issues.length) best.issues=await route(best.plan)
    }
  }
  return {ok:!best.issues.length,raw,layout:best.plan,issues:best.issues,hints:best.hints,layers,grow}

  async function route(plan:Layout) {
    const size={width:plan.width,height:plan.height}
    const zones=d.parts.filter(p=>p.kind==='crystal').flatMap(({ref})=>{
      const part=raw.parts.find(p=>p.ref===ref),box=part && clockZone(part)
      return box?[{name:ref+' 下方不走线',box}]:[]
    })
    const shy=zones.map(z=>z.box)
    if (zones.length) await run({kind:'keepout',zones})
    let bare=raw
    const pour={kind:'pour',size,net,...(layers===4 && {power})} as const
    const check=()=>inspectBoard(d,raw,'pour').filter(i=>!i.soft)
    let failed:PcbIssue[]=[]
    // 背面代价高一些，地铜就不容易被切碎。最后一次让布线器连地和电源一起布。
    for (const [widths,back] of [[[40,25,15,10],2],[[25,15,10],4],[[25,15,10],0]] as const) {
      const first=widths[0]===40
      if (!first) await run({kind:'undo',target:bare})
      onEvent?.({stage:'route',refs:[],raw,again:!first,issues:failed})
      if (back) for (const name of planes) await run({kind:'ground',net:name,...groundVias(raw,name,size,'pins',shy)})
      const nets=back?wide.filter(n=>!planes.includes(n)):[...wide,net]
      const config={
        layers:[{id:1,cost:1},{id:2,cost:back || 1},...(layers===4?[{id:15,use:'plane',net},{id:16,use:'plane',net:power}]:[])],
        ...(back && {keepExisting:true,skipNets:planes,rules:{clearance:8,padClearance:8,...(first && {edge:42})}}),
        classes:[{name:'power',nets,widths,priority:5},{name:'sig',nets:['*'],width:back && fine(raw)?8:10}]
      }
      try {
        await run(back || layers===4?{kind:'route',config}:{kind:'route',power:nets,widths:[...widths]})
      } catch (e) {
        // 只有布线器确认已停下时，才可以继续写板。
        const replaced=e instanceof Error && e.message.includes('有图元已被替换')
        if (!replaced && !(e instanceof Error && e.message.includes('自动布线未完成，请检查飞线后再试。'))) throw e
        // 布线器中途停下时会换掉先打好的过孔，没法逐个还原。元件还是原来的，就退到刚导入的样子，照算好的坐标重摆。
        if (replaced) {
          raw=(await execute(projectId,{kind:'read'},undefined,signal)).raw
          await reset()
          await place(plan)
          if (zones.length) await run({kind:'keepout',zones})
          bare=raw
        }
        failed=[{id:'route',title:'自动布线未完成',message:e.message,refs:[]}]
        continue
      }
      if (layers===4 && raw.tracks.some(t=>t.layer!==1 && t.layer!==2)) {
        failed=[{id:'inner',title:'内层有走线',message:'自动布线占用了内层平面，请只在顶层和底层走线。',refs:[]}]
        continue
      }
      tell('pour')
      await run({kind:'ground',net,...groundVias(raw,net,size,'stitch',shy)})
      let routed=raw
      await run(pour)
      failed=check()
      // 只差几条就不整板重来，自己补上。每补一个网络先读回，下一条线才会避开刚加的铜和孔。
      for (let k=0;k<2 && failed.length && failed.every(i=>i.id.startsWith('rats')) && raw.rats.filter(r=>!planes.includes(r.net)).length<=few;k++) {
        const groups=Map.groupBy(raw.rats,r=>r.net)
        let changed=false
        for (const [name,rats] of groups) {
          const more=mend(routed,rats,name,size,shy)
          if (!more) continue
          if (!changed) await run({kind:'undo',target:routed})
          await run({kind:'ground',net:name,...more})
          routed=raw
          changed=true
        }
        if (!changed) break
        await run(pour)
        failed=check()
      }
      if (failed.length) continue
      tell('check')
      const before=same(raw),result=await run({kind:'drc'})
      if (before!==same(raw)) throw Error('检查时电路板变了，请重新检查。')
      failed=drcIssues(raw,result.violations ?? [{ruleName:'DRC 没有返回结果'}])
      if (!failed.length) break
    }
    return failed
  }
}
